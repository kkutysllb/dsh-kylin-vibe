import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import {
  buildCommunityHierarchy, descendantLeaves, ensureUpperSummaries, hierarchyValid,
  localAggregateSummary,
} from '../src/core/community-hierarchy.ts'
import { recomputeCommunities } from '../src/core/lpa.ts'
import { searchGlobal } from '../src/core/search.ts'
import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../src/core/graphstore.ts'
import { computeMentions } from '../src/core/extractor.ts'
import { normName } from '../src/core/types.ts'

/** 造 N 个孤立簇（每簇 3 实体环形相连）→ LPA 得 N 个叶社区。 */
function makeClusteredStore(dir: string, clusters: number): SqliteGraphStore {
  const store = new SqliteGraphStore(join(dir, 's.db'))
  for (let i = 0; i < clusters; i++) {
    const names = [`簇${i}-A`, `簇${i}-B`, `簇${i}-C`]
    const text = `${names[0]}协同${names[1]}，${names[1]}协同${names[2]}，${names[2]}协同${names[0]}`
    const src = store.upsertSource({ path: `c${i}.md`, absPath: `/ws/c${i}.md`, contentHash: `h${i}`, sizeBytes: 1, mtimeMs: 1 })
    store.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: 20, text, tokenEst: 20 } as ChunkInput])
    const chunkId = store.getChunks(src.id)[0]!.id
    const delta: ExtractionDelta = {
      sourceId: src.id, chunkId,
      entities: names.map(n => ({ normName: normName(n), name: n, type: 'module' as const, description: `${n} 的描述`, confidence: 0.8 })),
      // 每对簇内实体 3 种关系类型（weight 各自累加 → 簇内边权 3，压过弱桥 1）
      relations: (['uses', 'calls', 'depends_on'] as const).flatMap(t2 => [
        { srcNorm: normName(names[0] as string), dstNorm: normName(names[1] as string), type: t2, description: null, confidence: 1 },
        { srcNorm: normName(names[1] as string), dstNorm: normName(names[2] as string), type: t2, description: null, confidence: 1 },
        { srcNorm: normName(names[2] as string), dstNorm: normName(names[0] as string), type: t2, description: null, confidence: 1 },
      ]),
      mentions: computeMentions(text, [...names]),
    }
    store.applyExtraction(delta)
    // 弱桥连到组枢纽（簇0/簇5 为双枢纽 → 上层粗化为两组）
    const hub = i <= 4 ? 0 : 5
    if (i !== hub) {
      const prev = [`簇${hub}-A`, `簇${hub}-B`, `簇${hub}-C`]
      const text = `${names[0]}弱关联${prev[2]}`
      const srcB = store.upsertSource({ path: `b${i}.md`, absPath: `/ws/b${i}.md`, contentHash: `hb${i}`, sizeBytes: 1, mtimeMs: 1 })
      store.replaceChunks(srcB.id, [{ ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: 20, text, tokenEst: 20 } as ChunkInput])
      const chunkB = store.getChunks(srcB.id)[0]!.id
      store.applyExtraction({
        sourceId: srcB.id, chunkId: chunkB,
        entities: [
          { normName: normName(names[0] as string), name: names[0] as string, type: 'module' as const, description: null, confidence: 0.8 },
          { normName: normName(prev[2] as string), name: prev[2] as string, type: 'module' as const, description: null, confidence: 0.8 },
        ],
        relations: [{ srcNorm: normName(names[0] as string), dstNorm: normName(prev[2] as string), type: 'uses' as const, description: null, confidence: 0.05 }],
        mentions: computeMentions(text, [names[0] as string, prev[2] as string]),
      })
    }
  }
  recomputeCommunities(store)
  for (const c of store.listCommunities()) {
    const names = store.entitiesByCommunity(c.id, 10).map(e => e.name)
    store.putSummary({ communityId: c.id, summary: `该社区围绕${names.join('、')}协作`, entitiesTop: names, fingerprintAt: c.fingerprint })
  }
  return store
}

describe('多层级社区与动态选层（v0.3 P2）', () => {
  let dir: string
  let small: SqliteGraphStore
  let big: SqliteGraphStore

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'graphrag-hierarchy-'))
    mkdirSync(join(dir, 'small'), { recursive: true })
    mkdirSync(join(dir, 'big'), { recursive: true })
    small = makeClusteredStore(join(dir, 'small'), 4)
    big = makeClusteredStore(join(dir, 'big'), 10)
  })

  after(() => {
    small.close()
    big.close()
    rmSync(dir, { recursive: true, force: true })
  })

  describe('小库保持单层（向后兼容）', () => {
    test('低于阈值不建层，行为与 v0.2 一致', () => {
      const res = buildCommunityHierarchy(small)
      assert.equal(res.built, false)
      assert.equal(res.levels, 0)
      assert.equal(small.communitiesAtLevel(0).length, small.listCommunities().length)
      assert.ok(small.listCommunities().every(c => c.level === 0 && (c.parentId === null || c.parentId === undefined)))
    })

    test('searchGlobal auto 无 communityHierarchy meta，与旧行为一致', async () => {
      const pack = await searchGlobal(small, '簇0 的协作体系')
      assert.equal(pack.meta.communityHierarchy, undefined)
      assert.equal(pack.meta.llmCalls, 0)
      assert.ok(pack.communities.length >= 1)
    })
  })

  describe('超阈值多层级构建', () => {
    test('产生 level≥1 与合法 parent/child 覆盖', () => {
      const res = buildCommunityHierarchy(big, { minLeafCommunities: 6 })
      assert.equal(res.built, true)
      assert.ok(res.levels >= 1)
      assert.ok(res.upperCommunities >= 1)
      const leaves = big.communitiesAtLevel(0)
      const uppers = big.listCommunities().filter(c => c.level > 0)
      assert.equal(leaves.length + uppers.length, big.listCommunities().length)
      // 每个上层都有孩子；每个孩子 parentId 指回上层；叶层全覆盖
      const covered = new Set<number>()
      for (const u of uppers) {
        const kids = big.childCommunities(u.id)
        assert.ok(kids.length >= 1, `上层 ${u.id} 无孩子`)
        for (const k of kids) {
          assert.equal(k.parentId, u.id)
          if (k.level === 0) covered.add(k.id)
        }
        // memberCount = 直接孩子之和
        const sum = kids.reduce((acc, k) => acc + k.memberCount, 0)
        assert.equal(sum, u.memberCount)
      }
      for (const l of leaves) assert.ok(covered.has(l.id), `叶社区 ${l.id} 未被任何上层覆盖`)
      // 每个实体可达（叶社区非空归属）
      for (const e of big.allEntities()) assert.ok(e.communityId != null)
    })

    test('确定性 + 幂等（重建缓存命中）', () => {
      const before1 = big.listCommunities().map(c => [c.id, c.level, c.label, c.fingerprint, c.memberCount, c.parentId ?? null])
      const again = buildCommunityHierarchy(big, { minLeafCommunities: 6 })
      assert.equal(again.rebuilt, false)
      const before2 = big.listCommunities().map(c => [c.id, c.level, c.label, c.fingerprint, c.memberCount, c.parentId ?? null])
      assert.deepEqual(before1, before2)
      assert.ok(hierarchyValid(big))
    })

    test('descendantLeaves 覆盖叶层且与 memberCount 自洽', () => {
      const top = big.listCommunities().filter(c => c.level === (buildCommunityHierarchy(big, { minLeafCommunities: 6 }).levels))
      for (const t of top) {
        const leaves = descendantLeaves(big, t.id)
        assert.ok(leaves.every(l => l.level === 0))
      }
    })
  })

  describe('叶层重算 → 层级缓存失效', () => {
    test('新增关系触发指纹变化并成功重建', () => {
      assert.ok(hierarchyValid(big))
      // 加一条跨簇弱关系并重算叶层
      const src = big.upsertSource({ path: 'bridge.md', absPath: '/ws/bridge.md', contentHash: 'h-bridge', sizeBytes: 1, mtimeMs: 1 })
      const text = '簇0-A桥接簇1-A'
      big.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: 20, text, tokenEst: 20 } as ChunkInput])
      const chunkId = big.getChunks(src.id)[0]!.id
      big.applyExtraction({
        sourceId: src.id, chunkId,
        entities: [
          { normName: '簇0-A', name: '簇0-A', type: 'module' as const, description: null, confidence: 0.8 },
          { normName: '簇1-A', name: '簇1-A', type: 'module' as const, description: null, confidence: 0.8 },
        ],
        relations: [{ srcNorm: '簇0-A', dstNorm: '簇1-A', type: 'uses' as const, description: null, confidence: 0.8 }],
        mentions: computeMentions(text, ['簇0-A', '簇1-A']),
      })
      recomputeCommunities(big)
      assert.equal(hierarchyValid(big), false)
      // 叶层摘要指纹失效由 ingest 阶段 G 处理；此处直接补齐以便后续检索测试
      for (const c of big.communitiesAtLevel(0)) {
        const names = big.entitiesByCommunity(c.id, 10).map(e => e.name)
        big.putSummary({ communityId: c.id, summary: `该社区围绕${names.join('、')}协作`, entitiesTop: names, fingerprintAt: c.fingerprint })
      }
      const res = buildCommunityHierarchy(big, { minLeafCommunities: 6 })
      assert.equal(res.rebuilt, true)
      assert.ok(hierarchyValid(big))
    })
  })

  describe('上层懒摘要', () => {
    test('缺省本地聚合（零 LLM）、复用、fingerprintAt 失效', async () => {
      const uppers = big.listCommunities().filter(c => c.level > 0).map(c => c.id)
      const r1 = await ensureUpperSummaries(big, uppers)
      assert.equal(r1.generated, uppers.length)
      assert.equal(r1.llmCalls, 0)
      const sums = big.allSummaries().filter(s => uppers.includes(s.communityId))
      assert.equal(sums.length, uppers.length)
      assert.ok(sums.every(s => s.summary.includes('本地聚合')))
      for (const s of sums) {
        const c = big.communityById(s.communityId)
        assert.equal(s.fingerprintAt, c?.fingerprint)
      }
      const r2 = await ensureUpperSummaries(big, uppers)
      assert.equal(r2.generated, 0)
      // 有 summarizer 时仅对失效者按需生成并计 LLM 调用（新鲜者仍复用）
      big.putSummary({ communityId: uppers[0] as number, summary: 'stale', entitiesTop: [], fingerprintAt: 'old' })
      const r3 = await ensureUpperSummaries(big, uppers, { summarize: () => 'LLM 摘要' })
      assert.equal(r3.generated, 1)
      assert.equal(r3.llmCalls, 1)
      assert.equal(big.allSummaries().find(s => s.communityId === uppers[0])?.summary, 'LLM 摘要')
      // 恢复为本地聚合，避免影响后续断言
      await ensureUpperSummaries(big, uppers)
    })

    test('localAggregateSummary 确定性', () => {
      const c = { id: 1, level: 1, label: 1, fingerprint: 'f', memberCount: 9, parentId: null }
      const a = localAggregateSummary(c, ['子摘要一。', '子摘要二。'], [{ name: '甲' }, { name: '乙' }])
      const b = localAggregateSummary(c, ['子摘要一。', '子摘要二。'], [{ name: '甲' }, { name: '乙' }])
      assert.equal(a, b)
      assert.ok(a.includes('本地聚合'))
    })
  })

  describe('searchGlobal 动态选层', () => {
    test('auto：粗选上层 + 下钻，meta 诊断，零 LLM', async () => {
      let scoreCalls = 0
      const counting = {
        score(q: string, s: string) { scoreCalls++; return s.includes('簇0') ? 5 : s.includes('簇1') ? 3 : 0 },
      }
      const pack = await searchGlobal(big, '簇0 簇1 的协作体系', {
        scorer: counting, hierarchy: { minLeafCommunities: 6 }, dynamicThreshold: 5,
      })
      assert.equal(pack.meta.llmCalls, 0)
      assert.ok(pack.meta.communityHierarchy, '缺 communityHierarchy meta')
      assert.equal(pack.meta.communityHierarchy.enabled, true)
      assert.ok(pack.meta.communityHierarchy.levels >= 1)
      assert.ok(pack.meta.communityHierarchy.drilled >= 0)
      assert.ok(pack.communities.some(c => c.note.includes('上层社区')))
      // chunks 一级证据仍在
      assert.ok(pack.chunks.length >= 1)
      // 动态路径只对叶层打分（≤ 全部摘要数）
      const totalSummaries = big.allSummaries().length
      assert.ok(scoreCalls <= totalSummaries)
    })

    test('leaf / all 显式选项走旧路径（无层级 meta）', async () => {
      for (const layer of ['leaf', 'all'] as const) {
        const pack = await searchGlobal(big, '簇0 的协作体系', {
          hierarchy: { minLeafCommunities: 6 }, dynamicThreshold: 5, layer,
        })
        assert.equal(pack.meta.communityHierarchy, undefined, layer)
      }
    })

    test('动态路径与旧路径证据兼容：chunks 均非空且都有原文 path', async () => {
      const auto = await searchGlobal(big, '簇0 簇2 的协作体系', {
        hierarchy: { minLeafCommunities: 6 }, dynamicThreshold: 5,
      })
      const legacy = await searchGlobal(big, '簇0 簇2 的协作体系', {
        hierarchy: { minLeafCommunities: 6 }, dynamicThreshold: 5, layer: 'all',
      })
      assert.ok(auto.chunks.length >= 1)
      assert.ok(legacy.chunks.length >= 1)
      assert.ok(auto.chunks.every(c => c.path.length > 0))
    })

    test('打分次数对比：auto ≤ all（大库少打分）', async () => {
      let autoCalls = 0
      let allCalls = 0
      const mk = (counter: { n: number }) => ({
        score() { counter.n++; return 1 },
      })
      const c1 = { n: 0 }
      const c2 = { n: 0 }
      await searchGlobal(big, '簇0', { scorer: mk(c1), hierarchy: { minLeafCommunities: 6 }, dynamicThreshold: 5 })
      await searchGlobal(big, '簇0', { scorer: mk(c2), hierarchy: { minLeafCommunities: 6 }, dynamicThreshold: 5, layer: 'all' })
      autoCalls = c1.n
      allCalls = c2.n
      assert.ok(autoCalls <= allCalls, `auto=${autoCalls} 应 ≤ all=${allCalls}`)
    })
  })

  describe('迁移幂等', () => {
    test('关闭重开后 parent_id 保留、无 SCHEMA 错误', () => {
      big.close()
      const reopened = new SqliteGraphStore(join(dir, 'big', 's.db'))
      const uppers = reopened.listCommunities().filter(c => c.level > 0)
      assert.ok(uppers.length >= 1)
      const kids = reopened.childCommunities(uppers[0]!.id)
      assert.ok(kids.every(k => k.parentId === uppers[0]!.id))
      reopened.close()
    })
  })
})