/** v0.2 构建侧：确定性代码抽取接入 + status 累计成本/索引器版本/配置指纹 + query auto。 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

import type { LlmCompleter } from '../src/core/extractor.ts'
import { clampConfig, INDEXER_VERSION, LocalGraphRagProvider } from '../src/provider.ts'

const CALC_TS = [
  "import { helper } from './util'",
  'export function add(a: number, b: number): number { return helper(a) + b }',
  'export function twice(a: number): number { return add(a, a) }',
  'export function unrelated(): string { return "add(1) inside a string is not a call" }',
].join('\n')

const UTIL_TS = [
  'export function helper(x: number): number {',
  '  return x + 1',
  '}',
].join('\n')

function spyLlm(): { llm: LlmCompleter; extractionCalls: () => number; summaryCalls: () => number } {
  let extract = 0
  let summary = 0
  const llm: LlmCompleter = {
    complete: async (system, user) => {
      if (system.includes('社区相关性打分') || user.includes('相关性打分')) return JSON.stringify({ scores: [] })
      if (system.includes('知识库摘要器') || user.includes('社区主题摘要')) {
        summary++
        return JSON.stringify({ summary: '代码模块社区主题', top: ['add'] })
      }
      extract++
      return JSON.stringify({ entities: [], relations: [] })
    },
  }
  return { llm, extractionCalls: () => extract, summaryCalls: () => summary }
}

function corpusOf(): { dir: string; corpus: string } {
  const dir = mkdtempSync(join(tmpdir(), 'graphrag-v02-'))
  const corpus = join(dir, 'corpus')
  mkdirSync(join(corpus, 'src'), { recursive: true })
  writeFileSync(join(corpus, 'src', 'calc.ts'), CALC_TS + '\n')
  writeFileSync(join(corpus, 'src', 'util.ts'), UTIL_TS + '\n')
  return { dir, corpus }
}

describe('v0.2 确定性代码抽取 + status 成本/版本 + query auto', () => {
  test('hybrid：确定性结构边入图 + LLM 仍抽取；status 暴露累计成本/索引器版本/配置指纹', async () => {
    const { dir, corpus } = corpusOf()
    const spy = spyLlm()
    const dataDir = join(dir, 'state')
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir, codeExtract: 'hybrid' }), { ctx: null, llm: spy.llm })
    try {
      const kb = p.createKb({ name: '代码库', roots: [corpus] })
      const report = await p.index({ id: kb.id }, {}, new AbortController().signal)
      assert.equal(report.deterministicFiles, 2, '两个 TS 文件均走确定性抽取')
      assert.ok(report.cost.llmCalls >= 2, 'hybrid 仍调用 LLM 抽取')
      assert.ok(spy.extractionCalls() >= 2, 'LLM 抽取被调用')

      const g = p.graphAll({ id: kb.id })
      const byName = new Map(g.nodes.map(n => [n.name, n]))
      const calcFile = byName.get('src/calc.ts')
      const utilFile = byName.get('src/util.ts')
      const add = byName.get('add')
      const twice = byName.get('twice')
      assert.ok(calcFile !== undefined && utilFile !== undefined, '文件实体应入图')
      assert.ok(add !== undefined && add.type === 'function', 'add 应为 function 实体')
      assert.ok(twice !== undefined && twice.type === 'function', 'twice 应为 function 实体')
      assert.ok(byName.has('helper'), 'util.ts 的 helper 应入图')
      const hasEdge = (s: number | undefined, t: number | undefined, type: string): boolean => g.edges.some(e => e.s === s && e.t === t && e.type === type)
      assert.ok(hasEdge(calcFile?.id, utilFile?.id, 'imports'), '相对 import → imports 边')
      assert.ok(hasEdge(calcFile?.id, add?.id, 'defines'), '文件 defines add')
      assert.ok(hasEdge(twice?.id, add?.id, 'calls'), '同文件 twice calls add')
      assert.ok(!g.edges.some(e => e.s === byName.get('unrelated')?.id && e.t === add?.id && e.type === 'calls'), '字符串中的 add(1) 不应算调用')

      const status = await p.status({ id: kb.id })
      assert.ok(status.cost !== undefined)
      assert.equal(status.cost?.llmCalls, report.cost.llmCalls)
      assert.equal(status.cost?.tokensIn, report.cost.tokensIn)
      assert.equal(status.cost?.tokensOut, report.cost.tokensOut)
      assert.equal(status.cost?.batches, 1)
      assert.equal(status.cost?.failedBatches, 0)
      assert.ok((status.cost?.lastBatchAt ?? 0) > 0)
      assert.ok(status.indexer !== undefined)
      assert.equal(status.indexer?.version, INDEXER_VERSION)
      assert.match(status.indexer?.configHash ?? '', /^[0-9a-f]{12}$/)
      assert.equal(status.indexer?.codeExtract, 'hybrid')
      assert.equal(status.indexer?.lastDeterministicFiles, 2)
      assert.equal(status.indexer?.configStale, false)
      assert.ok((status.indexer?.recordedAt ?? 0) > 0)

      // 配置漂移：同 dataDir 换 codeExtract → stored 指纹 vs 当前指纹对比 configStale=true
      const p2 = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir, codeExtract: 'llm' }), { ctx: null, llm: spy.llm })
      try {
        const st2 = await p2.status({ id: kb.id })
        assert.equal(st2.indexer?.configStale, true)
        assert.notEqual(st2.indexer?.currentConfigHash, st2.indexer?.configHash)
      } finally { p2.dispose() }
    } finally { p.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })

  test('deterministic-only：代码文件不再调用抽取 LLM（仅可能的社区摘要调用）；LLM 抽取计数为 0', async () => {
    const { dir, corpus } = corpusOf()
    const spy = spyLlm()
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir: join(dir, 'state2'), codeExtract: 'deterministic' }), { ctx: null, llm: spy.llm })
    try {
      const kb = p.createKb({ name: '纯确定性', roots: [corpus] })
      const report = await p.index({ id: kb.id }, {}, new AbortController().signal)
      assert.equal(report.deterministicFiles, 2)
      assert.equal(spy.extractionCalls(), 0, 'deterministic 模式不应触发抽取 LLM')
      assert.equal(report.cost.llmCalls, spy.summaryCalls(), '仅社区摘要可调用 LLM')
      const g = p.graphAll({ id: kb.id })
      assert.ok(g.nodes.some(n => n.name === 'add') && g.edges.some(e => e.type === 'imports'))
      const st = await p.status({ id: kb.id })
      assert.equal(st.indexer?.codeExtract, 'deterministic')
      assert.equal(st.indexer?.lastDeterministicFiles, 2)
    } finally { p.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })

  test('graphrag_query mode=auto：全局/主题问题 → global，关系问题 → local，meta 记录路由依据', async () => {
    const { dir, corpus } = corpusOf()
    const spy = spyLlm()
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir: join(dir, 'state3') }), { ctx: null, llm: spy.llm })
    try {
      const kb = p.createKb({ name: '路由库', roots: [corpus] })
      await p.index({ id: kb.id }, {}, new AbortController().signal)
      const globalPack = await p.query({ id: kb.id }, { question: '整体架构和主要主题是什么？', mode: 'auto' })
      assert.equal(globalPack.mode, 'global')
      assert.equal(globalPack.meta.requestedMode, 'auto')
      assert.equal(globalPack.meta.routeReason, 'global-cue')
      const localPack = await p.query({ id: kb.id }, { question: 'add 和 twice 如何协作？', mode: 'auto' })
      assert.equal(localPack.mode, 'local')
      assert.equal(localPack.meta.requestedMode, 'auto')
      assert.notEqual(localPack.meta.routeReason, 'global-cue')
      // 显式指定不受 auto 规则影响且不带 auto meta
      const explicit = await p.query({ id: kb.id }, { question: 'add 和 twice 如何协作', mode: 'local' })
      assert.equal(explicit.mode, 'local')
      assert.equal(explicit.meta.requestedMode, undefined)
    } finally { p.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })

  test('proactive 设置持久化（跨 provider 实例）与非法模式拒绝', async () => {
    const { dir, corpus } = corpusOf()
    const dataDir = join(dir, 'state4')
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir }), { ctx: null, llm: spyLlm().llm })
    try {
      const kb = p.createKb({ name: '设置库', roots: [corpus] })
      assert.equal(p.proactiveStats().settings.mode, 'evidence', '无已保存设置时默认 evidence')
      // 旧语义：已保存的 off 必须优先于新默认 evidence（迁移不覆盖用户选择）
      assert.equal(p.setProactiveSettings({ mode: 'off' }).settings.mode, 'off')
      const pLegacy = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir }), { ctx: null, llm: spyLlm().llm })
      try {
        assert.deepEqual(pLegacy.proactiveStats().settings, { mode: 'off', disabledKbIds: [] }, '已保存 off 不被默认 evidence 覆盖')
      } finally { pLegacy.dispose() }
      p.setProactiveSettings({ mode: 'hint', disabledKbIds: [kb.id, 'ghost-kb'] })
      assert.deepEqual(p.proactiveStats().settings, { mode: 'hint', disabledKbIds: [kb.id] }, '未知 KB id 应被过滤')
      assert.throws(() => p.setProactiveSettings({ mode: 'always' as unknown as 'hint' }), /INVALID/)
      const p2 = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir }), { ctx: null, llm: spyLlm().llm })
      try {
        assert.deepEqual(p2.proactiveStats().settings, { mode: 'hint', disabledKbIds: [kb.id] }, '设置跨实例持久化')
        assert.equal(p2.proactiveStats().last, null)
        assert.equal(p2.proactiveStats().totals.attempts, 0)
      } finally { p2.dispose() }
    } finally { p.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })

  test('retrieval 配置：默认 rrf/chunkNodes/5000/tripleWeights，访问参数钳制', () => {
    const dir = mkdtempSync(join(tmpdir(), 'graphrag-retrieval-cfg-'))
    try {
      const d = clampConfig({ dataDir: dir })
      assert.deepEqual(d.retrieval, { chunkFusion: 'rrf', chunkNodes: true, maxChunkNodes: 5000, tripleWeights: true })
      const c = clampConfig({ dataDir: dir, retrieval: { chunkFusion: 'append', chunkNodes: false, maxChunkNodes: 0, tripleWeights: false } })
      assert.deepEqual(c.retrieval, { chunkFusion: 'append', chunkNodes: false, maxChunkNodes: 1, tripleWeights: false })
      const c2 = clampConfig({ dataDir: dir, retrieval: { chunkFusion: 'weird', chunkNodes: 0, maxChunkNodes: 9e9, tripleWeights: 'no' } })
      assert.deepEqual(c2.retrieval, { chunkFusion: 'rrf', chunkNodes: true, maxChunkNodes: 1_000_000, tripleWeights: true })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
describe('P1·0319 拆分自动归并（provider）', () => {
  test('splitAutoMerge：identity 概览 canSplit → 拆分恢复独立实体 → 错误映射 INVALID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'graphrag-v02-split-'))
    const dataDir = join(dir, 'state-split')
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir, codeExtract: 'deterministic' }), { ctx: null, llm: spyLlm().llm })
    try {
      const kb = p.createKb({ name: '拆分库', roots: [join(dir, 'corpus-empty')] })
      mkdirSync(join(dir, 'corpus-empty'), { recursive: true })
      // 直接在 provider 的库文件里构造自动 norm-name 归并状态（复用旧库迁移测试的 seed 手法）
      const { SqliteGraphStore } = await import('../src/core/graphstore.ts')
      const dbPath = join(dataDir, 'kbs', kb.id, 'graphrag.db')
      const seed = new SqliteGraphStore(dbPath)
      const src = seed.upsertSource({ path: 'a.md', absPath: '/ws/a.md', contentHash: 'ha', sizeBytes: 10, mtimeMs: 1 })
      seed.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: 8, text: 'OrderSvc 调用库存服务', tokenEst: 10 }])
      const cid = seed.getChunks(src.id)[0]!.id
      seed.applyExtraction({ sourceId: src.id, chunkId: cid,
        entities: [{ normName: 'ordersvc', name: 'OrderSvc', type: 'module', description: null, confidence: 0.8 }],
        relations: [], mentions: [{ normName: 'ordersvc', spanStart: 0, spanEnd: 8 }] })
      seed.applyExtraction({ sourceId: src.id, chunkId: cid,
        entities: [{ normName: 'ordersvc', name: 'Order Service', type: 'module', description: null, confidence: 0.8 }],
        relations: [], mentions: [] })
      seed.close()
      const ov = await p.identityOverview({ id: kb.id }, '', 50)
      const autoAudit = ov.merges.find(m => m.rule === 'norm-name')!
      assert.ok(autoAudit && autoAudit.canSplit)
      const split = await p.splitAutoMerge({ id: kb.id }, autoAudit.id)
      assert.equal(split.restored.name, 'Order Service')
      assert.equal(split.audit.rule, 'norm-split')
      assert.ok(!split.target.aliases.includes('Order Service'))
      const ov2 = await p.identityOverview({ id: kb.id }, 'Order Service', 50)
      assert.ok(ov2.entities.some(e => e.id === split.restored.id))
      assert.ok(ov2.merges.some(m => m.rule === 'norm-split'))
      assert.equal(ov2.merges.find(m => m.id === autoAudit.id)!.canSplit, false)
      await assert.rejects(() => p.splitAutoMerge({ id: kb.id }, 999999), /SPLIT_NOT_FOUND|INVALID/)
      await assert.rejects(() => p.splitAutoMerge({ id: kb.id }, split.audit.id), /SPLIT_NOT_AUTO_MERGE|INVALID/)
    } finally { p.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('P2 OKF/Markdown 只读导出', () => {

  test('exportOkf：写实体/社区/事实表/index 文件并返回清单；不改图谱；支持自定义 outDir', async () => {
    const { dir, corpus } = corpusOf()
    const dataDir = join(dir, 'state-okf')
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir, codeExtract: 'deterministic' }), { ctx: null, llm: spyLlm().llm })
    try {
      const kb = p.createKb({ name: '导出 库/OKF', roots: [corpus] })
      await p.index({ id: kb.id }, {}, new AbortController().signal)
      const graphBefore = JSON.stringify(p.graphAll({ id: kb.id }))
      const status = await p.status({ id: kb.id })
      const res = await p.exportOkf({ id: kb.id })
      assert.equal(res.format, 'okf-markdown-v1')
      assert.equal(res.kbName, '导出 库/OKF')
      assert.ok(res.outDir.startsWith(join(dataDir, 'exports')), '默认落在 dataDir/exports')
      assert.ok(existsSync(join(res.outDir, 'index.md')))
      assert.ok(existsSync(join(res.outDir, 'relations.md')))
      assert.equal(res.stats.entities, status.graph.entities)
      assert.equal(res.stats.relations, status.graph.relations)
      assert.equal(res.stats.communities, status.graph.communities)
      assert.equal(res.stats.files, res.files.length)
      assert.equal(res.stats.files, res.stats.entities + res.stats.communities + 2)
      assert.equal(res.stats.bytes, res.files.reduce((n, f) => n + f.bytes, 0))
      assert.ok(res.files.some(f => f.path.startsWith('entities/')))
      assert.ok(res.files.some(f => f.path === 'index.md'))
      assert.ok(res.files.some(f => f.path === 'relations.md'))
      assert.match(res.note, /只读/)
      const index = readFileSync(join(res.outDir, 'index.md'), 'utf8')
      assert.ok(index.includes('type: "index"') && index.includes('导出 库/OKF'))
      assert.ok(index.includes('validity: {"from":null'))
      const entFile = res.files.find(f => f.path.startsWith('entities/'))!
      const ent = readFileSync(join(res.outDir, entFile.path), 'utf8')
      assert.ok(ent.includes('type: "entity"'))
      assert.ok(ent.includes('validity: {"from":null,"to":null,"asOf":null'))
      assert.ok(ent.includes('sources: ['), '实体 frontmatter 带来源 path:lines')
      assert.ok(ent.includes('confidence: null'), '实体独立置信度为 null')
      assert.ok(ent.includes('src/calc.ts') || ent.includes('src/util.ts'))
      const rel = readFileSync(join(res.outDir, 'relations.md'), 'utf8')
      assert.ok(rel.includes('| id | 源实体 |') && rel.includes('confidence'))
      assert.equal(JSON.stringify(p.graphAll({ id: kb.id })), graphBefore, '导出不得修改图谱')
      // 自定义 outDir（相对/绝对按 resolvePath 规范化）
      const custom = join(dir, 'my-okf-out')
      const res2 = await p.exportOkf({ id: kb.id }, { outDir: custom })
      assert.equal(res2.outDir, custom)
      assert.ok(existsSync(join(custom, 'index.md')) && existsSync(join(custom, 'relations.md')))
    } finally { p.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })
})
describe('P1 身份管理：别名与合并审计（provider）', () => {
  test('identityOverview/addEntityAlias/mergeEntities/undoMerge 与错误映射', async () => {
    const { dir, corpus } = corpusOf()
    const dataDir = join(dir, 'state-identity')
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir, codeExtract: 'deterministic' }), { ctx: null, llm: spyLlm().llm })
    try {
      const kb = p.createKb({ name: '身份库', roots: [corpus] })
      await p.index({ id: kb.id }, {}, new AbortController().signal)
      const g = p.graphAll({ id: kb.id })
      const add = g.nodes.find(n => n.name === 'add')!
      const twice = g.nodes.find(n => n.name === 'twice')!
      assert.ok(add !== undefined && twice !== undefined)
      const ov0 = await p.identityOverview({ id: kb.id }, '', 50)
      assert.equal(ov0.kbName, '身份库')
      assert.equal(ov0.ruleVersion, 'norm-name-v1')
      assert.ok(ov0.entities.some(e => e.id === add.id))
      const added = await p.addEntityAlias({ id: kb.id }, add.id, '加法助手')
      assert.equal(added.changed, true)
      assert.ok(added.entity.aliases.includes('加法助手'))
      const found = await p.identityOverview({ id: kb.id }, '加法助手', 10)
      assert.ok(found.entities.some(e => e.id === add.id && e.aliases.includes('加法助手')))
      assert.equal(found.aliasAudit[0]!.alias, '加法助手')
      assert.equal(found.aliasAudit[0]!.actor, 'user')
      const removed = await p.removeEntityAlias({ id: kb.id }, add.id, '加法助手')
      assert.equal(removed.changed, true)
      assert.ok(!removed.entity.aliases.includes('加法助手'))
      const merged = await p.mergeEntities({ id: kb.id }, twice.id, add.id)
      assert.equal(merged.audit.rule, 'manual-merge')
      assert.equal(merged.audit.sourceId, twice.id)
      assert.equal(merged.audit.targetId, add.id)
      assert.equal(merged.audit.canUndo, true)
      assert.ok(merged.target.aliases.includes('twice'))
      const ov1 = await p.identityOverview({ id: kb.id }, '', 50)
      assert.ok(ov1.entities.some(e => e.id === add.id) && !ov1.entities.some(e => e.id === twice.id))
      assert.equal(ov1.merges[0]!.id, merged.audit.id)
      const undone = await p.undoMerge({ id: kb.id }, merged.audit.id)
      assert.equal(undone.audit.canUndo, false)
      assert.deepEqual(undone.restored.map(e => e.name).sort(), ['add', 'twice'])
      const ov2 = await p.identityOverview({ id: kb.id }, '', 50)
      assert.ok(ov2.entities.some(e => e.id === twice.id))
      await assert.rejects(() => p.addEntityAlias({ id: kb.id }, add.id, '   '), /INVALID/)
      await assert.rejects(() => p.mergeEntities({ id: kb.id }, 999999, add.id), /ENTITY_NOT_FOUND|INVALID/)
      await assert.rejects(() => p.undoMerge({ id: kb.id }, 999999), /MERGE_NOT_FOUND|INVALID/)
    } finally { p.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })
})
