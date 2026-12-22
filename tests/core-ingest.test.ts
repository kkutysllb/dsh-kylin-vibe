import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { runIngest, type CommunitySummarizer } from '../src/core/ingest.ts'
import { SqliteGraphStore } from '../src/core/graphstore.ts'
import { GraphRagError } from '../src/core/types.ts'
import { assertAuthorized } from '../src/core/scanner.ts'
import { estimateTokens } from '../src/core/chunker.ts'
import { EXTRACTION_SYSTEM, buildExtractionUser, type LlmCompleter, type VisionCompleter } from '../src/core/extractor.ts'

let dir: string
let store: SqliteGraphStore

/** 微型 oracle LLM：从 chunk 文本中识别已知实体名并产出关系 JSON。 */
const KNOWN = ['甲服务', '乙服务', '丙服务', '丁服务']
function oracleJson(text: string): string {
  const found = KNOWN.filter(n => text.includes(n))
  const rels: { s: string; r: string; o: string; d: null; c: number }[] = []
  for (let i = 0; i + 1 < found.length; i += 2) {
    rels.push({ s: found[i] as string, r: 'uses', o: found[i + 1] as string, d: null, c: 0.8 })
  }
  return JSON.stringify({
    entities: found.map(n => ({ n, t: 'module', d: null, c: 0.8 })),
    relations: rels,
  })
}

function oracleLlm(calls: { n: number }): LlmCompleter {
  return {
    complete: async (_sys, user) => {
      calls.n++
      return oracleJson(user)
    },
  }
}

const summarize: CommunitySummarizer = async input =>
  `社区：${input.members.map(m => m.name).join('、')}`

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-ingest-'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'a.md'), '# 甲\n\n甲服务使用乙服务完成编排。\n')
  writeFileSync(join(dir, 'docs', 'b.md'), '# 乙\n\n乙服务使用丙服务落地存储。\n')
  mkdirSync(join(dir, 'state'), { recursive: true })
  store = new SqliteGraphStore(join(dir, 'state', 'g.db'))
})

after(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('runIngest 全管线', () => {

  test('首次索引：建源/建图/社区/摘要 + 成本报告', async () => {
    const calls = { n: 0 }
    const report = await runIngest(store, { authorizedRoots: [join(dir, 'docs')] }, { llm: oracleLlm(calls), summarize })
    assert.equal(report.aborted, false)
    assert.equal(report.files.new, 2)
    assert.equal(report.files.deleted, 0)
    assert.ok(report.graphDelta.entitiesAdded >= 3)
    assert.ok(report.graphDelta.relationsAdded >= 2)
    assert.ok(report.graphDelta.communitiesRebuilt >= 1)
    assert.ok(report.graphDelta.summariesRecomputed >= 1)
    assert.equal(report.cost.llmCalls, calls.n + report.graphDelta.summariesRecomputed) // 摘要调用计入成本
    assert.ok(store.getEntity('甲服务'))
    assert.ok(store.allRelations().some(r => r.type === 'uses'))
    assert.ok(store.allSummaries().length >= 1)
    assert.deepEqual(store.listSources().map(s => s.state), ['merged', 'merged'])
  })

  test('稳态增量：无变更 → 零 LLM 调用', async () => {
    const calls = { n: 0 }
    const report = await runIngest(store, { authorizedRoots: [join(dir, 'docs')] }, { llm: oracleLlm(calls), summarize })
    assert.equal(report.files.new, 0)
    assert.equal(report.files.changed, 0)
    assert.equal(report.cost.llmCalls, 0)
  })

  test('文件变更：只处理脏文件', async () => {
    writeFileSync(join(dir, 'docs', 'a.md'), '# 甲 v2\n\n甲服务使用丁服务的新链路。\n')
    const calls = { n: 0 }
    const report = await runIngest(store, { authorizedRoots: [join(dir, 'docs')] }, { llm: oracleLlm(calls), summarize })
    assert.equal(report.files.changed, 1)
    assert.ok(report.cost.llmCalls >= 1)
    assert.ok(store.getEntity('丁服务'))
  })

  test('文件删除：级联清源', async () => {
    unlinkSync(join(dir, 'docs', 'b.md'))
    const report = await runIngest(store, { authorizedRoots: [join(dir, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize })
    assert.equal(report.files.deleted, 1)
    assert.equal(store.getSource('b.md'), null)
  })

  test('排除模式：.env* 与 node_modules 不入库', async () => {
    mkdirSync(join(dir, 'docs', 'node_modules', 'x'), { recursive: true })
    writeFileSync(join(dir, 'docs', 'node_modules', 'x', 'm.js'), '甲服务')
    writeFileSync(join(dir, 'docs', '.env.local'), 'SECRET=1')
    const report = await runIngest(store, { authorizedRoots: [join(dir, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize })
    assert.equal(store.getSource('.env.local'), null)
    assert.equal(store.getSource('node_modules/x/m.js'), null)
    assert.equal(report.files.new, 0)
  })

  test('未授权根 → 整根拒绝（报告非异常）+ assertAuthorized 抛错', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'graphrag-out-'))
    writeFileSync(join(outside, 'secret.md'), '甲服务')
    try {
      const report = await runIngest(store, { authorizedRoots: [join(dir, 'docs')], roots: [outside] }, { llm: oracleLlm({ n: 0 }), summarize })
      assert.equal(report.files.new, 0) // 整根被拒，无文件入库
      assert.throws(() => assertAuthorized(outside, [join(dir, 'docs')]),
        (e: unknown) => e instanceof GraphRagError && e.code === 'NOT_AUTHORIZED')
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test('abort 中断 → 可续跑且终态与一次跑完一致', async () => {
    // 重建独立目录与库
    const d2 = mkdtempSync(join(tmpdir(), 'graphrag-abort-'))
    mkdirSync(join(d2, 'docs'), { recursive: true })
    writeFileSync(join(d2, 'docs', 'a.md'), '# 甲\n\n甲服务使用乙服务。\n')
    writeFileSync(join(d2, 'docs', 'b.md'), '# 乙\n\n乙服务使用丙服务。\n')
    writeFileSync(join(d2, 'docs', 'c.md'), '# 丙\n\n丙服务使用丁服务。\n')
    const s2 = new SqliteGraphStore(join(d2, 'g.db'))
    try {
      const controller = new AbortController()
      const slowLlm: LlmCompleter = {
        complete: async (_s, u) => {
          if (u.includes('丙服务')) controller.abort() // 在第 2 个文件处理中触发
          return oracleJson(u)
        },
      }
      const r1 = await runIngest(s2, { authorizedRoots: [join(d2, 'docs')] }, { llm: slowLlm, summarize }, controller.signal)
      assert.equal(r1.aborted, true)
      // 终态不一致：存在非 merged 源
      const states = s2.listSources().map(x => x.state)
      assert.ok(states.some(st => st !== 'merged'), JSON.stringify(states))

      // 续跑：从断点补齐
      const calls = { n: 0 }
      const r2 = await runIngest(s2, { authorizedRoots: [join(d2, 'docs')] }, { llm: oracleLlm(calls), summarize })
      assert.equal(r2.aborted, false)
      assert.ok(r2.cost.llmCalls > 0, '续跑应处理未完成文件')
      assert.deepEqual(s2.listSources().map(x => x.state).every(st => st === 'merged'), true)
      for (const n of KNOWN) assert.ok(s2.getEntity(n), `续跑后 ${n} 应存在`)

      // 对照组：一次跑完的图与其一致（实体集 + 关系数）
      const d3 = mkdtempSync(join(tmpdir(), 'graphrag-full-'))
      mkdirSync(join(d3, 'docs'), { recursive: true })
      for (const f of ['a.md', 'b.md', 'c.md']) writeFileSync(join(d3, 'docs', f), readFileSync(join(d2, 'docs', f), 'utf8'))
      const s3 = new SqliteGraphStore(join(d3, 'g.db'))
      await runIngest(s3, { authorizedRoots: [join(d3, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize })
      assert.deepEqual(
        [...s2.allEntities().map(e => e.normName)].sort(),
        [...s3.allEntities().map(e => e.normName)].sort(),
      )
      assert.equal(s2.counts().relations, s3.counts().relations)
      s3.close()
      rmSync(d3, { recursive: true, force: true })
    } finally {
      s2.close()
      rmSync(d2, { recursive: true, force: true })
    }
  })

  test('畸形输出 → 隔离区计数且不污染主图', async () => {
    const d4 = mkdtempSync(join(tmpdir(), 'graphrag-q-'))
    mkdirSync(join(d4, 'docs'), { recursive: true })
    writeFileSync(join(d4, 'docs', 'bad.md'), '甲服务使用乙服务。')
    const s4 = new SqliteGraphStore(join(d4, 'g.db'))
    try {
      const garbage: LlmCompleter = { complete: async () => '我不是 JSON' }
      const report = await runIngest(s4, { authorizedRoots: [join(d4, 'docs')] }, { llm: garbage, summarize })
      assert.equal(report.quarantined, 1)
      assert.equal(s4.quarantineList().length, 1)
      assert.equal(s4.counts().entities, 0)
      assert.deepEqual(s4.listSources().map(x => x.state), ['quarantined'])
    } finally {
      s4.close()
      rmSync(d4, { recursive: true, force: true })
    }
  })
})

describe('CONTEXT_WINDOW 对半细分（0203 §1.5 调用纪律）', () => {

  test('整块超窗 → 行边界对半各抽一次成功；不再隔离', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-cw-'))
    try {
      mkdirSync(join(d, 'docs'), { recursive: true })
      writeFileSync(join(d, 'docs', 'big.md'), '甲服务使用乙服务完成编排。\n\n' + '背景说明填充内容。'.repeat(20) + '\n丙服务使用丁服务。\n')
      const st = new SqliteGraphStore(join(d, 'g.db'))
      try {
        let full = 0
        let halves = 0
        const llm: LlmCompleter = {
          complete: async (_sys, user) => {
            // 整块同时含首尾两段（甲…与丙…）；对半后任一半只含其一
            if (user.includes('甲服务') && user.includes('丙服务')) {
              full++
              throw new GraphRagError('CONTEXT_WINDOW', '文本块超出模型上下文窗口')
            }
            halves++
            return oracleJson(user)
          },
        }
        const report = await runIngest(st, { authorizedRoots: [join(d, 'docs')] }, { llm, summarize })
        assert.ok(full >= 1, '整块调用触发超窗')
        assert.ok(halves >= 2, '对半后各半至少各抽一次')
        assert.equal(report.quarantined, 0)
        assert.ok(st.listSources().every(s => s.state === 'merged'))
        assert.ok(st.getEntity('甲服务'))
      } finally { st.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
})

describe('F2 僵尸批次：异常不杀批次（0302 §4 F2）', () => {

  test('某文件处理抛意外异常 → 该文件 failed、其余继续、批次 done', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-f2-'))
    try {
      mkdirSync(join(d, 'docs'), { recursive: true })
      writeFileSync(join(d, 'docs', 'a.md'), '甲服务使用乙服务。')
      writeFileSync(join(d, 'docs', 'b.md'), '丙服务使用丁服务。')
      const st = new SqliteGraphStore(join(d, 'g.db'))
      try {
        let firstSource: number | null = null
        // 代理 store：首文件放行，其余文件 applyExtraction 时抛意外异常
        const evil = new Proxy(st, {
          get(target, prop, receiver) {
            if (prop === 'applyExtraction') {
              return (delta: unknown) => {
                const sid = (delta as { sourceId: number }).sourceId
                if (firstSource === null) firstSource = sid
                else if (sid !== firstSource) throw new Error('模拟意外异常')
                return target.applyExtraction(delta as Parameters<SqliteGraphStore['applyExtraction']>[0])
              }
            }
            return Reflect.get(target, prop, receiver)
          },
        })
        const report = await runIngest(evil, { authorizedRoots: [join(d, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize })
        const states = st.listSources()
        const failedOnes = states.filter(s => s.state === 'failed')
        const mergedOnes = states.filter(s => s.state === 'merged')
        assert.equal(failedOnes.length, 1)
        assert.equal(mergedOnes.length, 1)
        assert.match(failedOnes[0]!.error ?? '', /^unexpected: 模拟意外异常/)
        assert.equal(report.aborted, false)
        const batch = st.listBatches().at(-1)
        assert.equal(batch?.status, 'done')
        assert.ok(st.listBatches().every(b => b.status !== 'running'), '无残留 running 批次')
      } finally { st.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })

  test('致命异常（阶段 B 尾 store.forget 抛错）→ 批次 failed 并 rethrow', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-f2-fatal-'))
    try {
      mkdirSync(join(d, 'docs'), { recursive: true })
      writeFileSync(join(d, 'docs', 'a.md'), '甲服务使用乙服务。')
      const st = new SqliteGraphStore(join(d, 'g.db'))
      try {
        // 预置一个只在索引库、不在磁盘上的 source → diff.removed → 阶段 B 尾 store.forget
        // 位于逐文件 try 之外、整体 try 之内 → 应收敛批次为 failed 并 rethrow
        const src = st.upsertSource({ path: 'gone.md', absPath: join(d, 'docs', 'gone.md'), contentHash: 'h', sizeBytes: 1, mtimeMs: 1 })
        void src
        let forgetCalls = 0
        const evil = new Proxy(st, {
          get(target, prop, receiver) {
            if (prop === 'forget') {
              return () => { forgetCalls++; throw new Error('模拟致命异常') }
            }
            return Reflect.get(target, prop, receiver)
          },
        })
        await assert.rejects(
          runIngest(evil, { authorizedRoots: [join(d, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize }),
          /模拟致命异常/,
        )
        assert.equal(forgetCalls, 1)
        assert.equal(st.listBatches().at(-1)?.status, 'failed')
        assert.ok(st.listBatches().every(b => b.status !== 'running'), '无残留 running 批次')
      } finally { st.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
})

describe('M2：成本口径 / edgeDelta / 摘要循环 / 图片隔离', () => {

  test('tokensIn/tokensOut 等于 extractor 报告值（成功路径也记账）', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-m2-cost-'))
    try {
      mkdirSync(join(d, 'docs'), { recursive: true })
      const text = '甲服务在此。'
      writeFileSync(join(d, 'docs', 'a.md'), text)
      const raw = JSON.stringify({ entities: [{ n: '甲服务', t: 'module', d: null, c: 0.8 }], relations: [] })
      const seen: { sys: string; user: string }[] = []
      const llm: LlmCompleter = { complete: async (sys, user) => { seen.push({ sys, user }); return raw } }
      const st = new SqliteGraphStore(join(d, 'g.db'))
      try {
        const report = await runIngest(st, { authorizedRoots: [join(d, 'docs')] }, { llm, summarize })
        // 单文件单 chunk、零关系（不触发社区/摘要）→ cost 即单次调用成本
        assert.equal(seen.length, 1)
        assert.equal(report.cost.tokensIn, estimateTokens(seen[0]!.sys) + estimateTokens(seen[0]!.user))
        assert.equal(report.cost.tokensOut, estimateTokens(raw))
        assert.ok(report.cost.tokensOut > 0, '成功路径 outputTokens 不再记 0')
      } finally { st.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })

  test('edgeDelta：被删文件的边按 2 倍计（删除仍触发社区重算）', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-m2-edge-'))
    try {
      mkdirSync(join(d, 'docs'), { recursive: true })
      writeFileSync(join(d, 'docs', 'a.md'), '甲服务使用乙服务。')
      writeFileSync(join(d, 'docs', 'b.md'), '丙服务使用丁服务。')
      const st = new SqliteGraphStore(join(d, 'g.db'))
      try {
        await runIngest(st, { authorizedRoots: [join(d, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize })
        assert.equal(st.counts().relations, 2)
        unlinkSync(join(d, 'docs', 'b.md'))
        // 修复后：removedEdges=1 → edgeDelta = 1−2+2×1 = 1 → 触发重算；旧公式（+removed.length=1）得 0 → 不重算
        const report = await runIngest(st, { authorizedRoots: [join(d, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize })
        assert.equal(report.files.deleted, 1)
        assert.ok(report.graphDelta.communitiesRebuilt >= 1, `edgeDelta 应触发社区重算（实际 ${report.graphDelta.communitiesRebuilt}）`)
      } finally { st.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })

  test('摘要循环：allSummaries 只查一次（Map 物化，O(n)）', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-m2-sum-'))
    try {
      mkdirSync(join(d, 'docs'), { recursive: true })
      writeFileSync(join(d, 'docs', 'a.md'), '甲服务使用乙服务。')
      writeFileSync(join(d, 'docs', 'b.md'), '丙服务使用丁服务。')
      const st = new SqliteGraphStore(join(d, 'g.db'))
      try {
        let allSummariesCalls = 0
        const spy = new Proxy(st, {
          get(target, prop, receiver) {
            if (prop === 'allSummaries') return () => { allSummariesCalls++; return target.allSummaries() }
            return Reflect.get(target, prop, receiver)
          },
        })
        const report = await runIngest(spy, { authorizedRoots: [join(d, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize })
        assert.equal(report.graphDelta.summariesRecomputed, 2, '两个孤立连通分量 → 2 社区')
        assert.equal(allSummariesCalls, 1, '循环前物化一次，循环内不再全表扫')
      } finally { st.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })

  test('图片 VLM 失败 → 隔离区（chunkId=null）且 source=quarantined', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-m2-img-'))
    try {
      mkdirSync(join(d, 'docs', 'img'), { recursive: true })
      writeFileSync(join(d, 'docs', 'img', 'p.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]))
      const vision: VisionCompleter = {
        save: async () => ({ refId: 1 }),
        complete: async () => { throw new Error('VLM 超时') },
      }
      const st = new SqliteGraphStore(join(d, 'g.db'))
      try {
        const report = await runIngest(st, { authorizedRoots: [join(d, 'docs')] }, { llm: oracleLlm({ n: 0 }), summarize, vision })
        assert.equal(st.listSources().find(s => s.path === 'img/p.png')?.state, 'quarantined')
        const q = st.quarantineList()
        assert.equal(q.length, 1)
        assert.equal(q[0]!.chunkId, null)
        assert.equal(q[0]!.errorCode, 'LLM_ERROR')
        assert.ok(q[0]!.rawInput.includes('img/p.png'))
        assert.equal(report.quarantined, 1)
      } finally { st.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
})
