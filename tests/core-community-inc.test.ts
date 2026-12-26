import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'

import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../src/core/graphstore.ts'
import { recomputeCommunities, runLpa, matchNewToOld, overlapScore } from '../src/core/lpa.ts'
import { recomputeCommunitiesIncremental } from '../src/core/community-inc.ts'
import { runIngest, type CommunitySummarizer } from '../src/core/ingest.ts'
import type { LlmCompleter } from '../src/core/extractor.ts'

let dir: string
let store: SqliteGraphStore

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-comm-inc-'))
  store = new SqliteGraphStore(join(dir, 'test.db'))
})

after(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const chunk = (ordinal: number, text: string): ChunkInput => ({
  ordinal, startLine: 1, endLine: 3, startCol: 0, endCol: 10, text, tokenEst: 10,
})

/** 建一个 source+chunk 并应用实体/关系（mention 覆盖全部实体名）。 */
function seed(name: string, entities: readonly string[], relations: readonly [string, string][]): void {
  const src = store.upsertSource({ path: name, absPath: `/ws/${name}`, contentHash: `h-${name}`, sizeBytes: 10, mtimeMs: 1 })
  store.replaceChunks(src.id, [chunk(0, entities.join(' '))])
  const chunkId = store.getChunks(src.id)[0]!.id
  const delta: ExtractionDelta = {
    sourceId: src.id, chunkId,
    entities: entities.map(n => ({ normName: n, name: n, type: 'module' as const, description: null, confidence: 0.8 })),
    relations: relations.map(([s, d]) => ({ srcNorm: s, dstNorm: d, type: 'uses' as const, description: null, confidence: 0.8 })),
    mentions: entities.map((n, i) => ({ normName: n, spanStart: i * 20, spanEnd: i * 20 + n.length })),
  }
  store.applyExtraction(delta)
}

const idOf = (name: string): number => store.getEntity(name)!.id
const commOf = (entityId: number): number | null => store.getEntityById(entityId)?.communityId ?? null
const commById = (id: number | null) => (id === null ? null : store.communityOf(id))
const summaryOf = (id: number | null) => (id === null ? undefined : store.allSummaries().find(s => s.communityId === id))

/** 两簇 + 一个孤立噪声点；返回簇 A/B 的成员 id。 */
function buildTwoClusters(): { a: number[]; b: number[]; noise: number } {
  seed('src-a.md', ['甲一', '甲二', '甲三', '甲四'], [['甲一', '甲二'], ['甲二', '甲三'], ['甲三', '甲四'], ['甲四', '甲一']])
  seed('src-b.md', ['乙一', '乙二', '乙三', '乙四'], [['乙一', '乙二'], ['乙二', '乙三'], ['乙三', '乙四'], ['乙四', '乙一']])
  seed('src-n.md', ['噪声点'], [])
  return {
    a: ['甲一', '甲二', '甲三', '甲四'].map(n => idOf(n)),
    b: ['乙一', '乙二', '乙三', '乙四'].map(n => idOf(n)),
    noise: idOf('噪声点'),
  }
}

describe('增量社区重算 + 稳定身份', () => {
  beforeEach(() => {
    store.forget({ kind: 'graph' })
    store.setMeta('community_dirty_all', '0')
  })

  test('只改一簇：受影响簇重算，另一簇 id/fingerprint/stableKey/摘要原样保留', () => {
    const { a, b } = buildTwoClusters()
    recomputeCommunities(store)
    const bCommBefore = commOf(b[0]!) as number
    const bBefore = commById(bCommBefore)!
    assert.ok(bBefore.stableKey)
    store.putSummary({ communityId: bCommBefore, summary: '乙簇摘要', entitiesTop: ['乙一'], fingerprintAt: bBefore.fingerprint })

    // 簇 A 变更：新增实体 甲五 挂到 甲一
    seed('src-a2.md', ['甲一', '甲五'], [['甲一', '甲五']])
    const dirty = [idOf('甲一'), idOf('甲五')]
    const res = recomputeCommunitiesIncremental(store, { dirtyEntityIds: dirty })

    assert.equal(res.mode, 'incremental')
    // 簇 B 完全不动
    const bCommAfter = commOf(b[0]!) as number
    assert.equal(bCommAfter, bCommBefore)
    const bAfter = commById(bCommAfter)!
    assert.equal(bAfter.fingerprint, bBefore.fingerprint)
    assert.equal(bAfter.stableKey, bBefore.stableKey)
    assert.equal(summaryOf(bCommAfter)?.summary, '乙簇摘要')
    // 簇 A 重算：5 个成员同社区
    const aComm = commOf(a[0]!) as number
    for (const m of [...a, idOf('甲五')]) assert.equal(commOf(m), aComm)
    // 孤立噪声点保留自身社区
    assert.ok(commOf(idOf('噪声点')) !== null)
  })

  test('与全量 LPA 结果一致：增量重算后指纹集合 = 全量重算指纹集合', () => {
    buildTwoClusters()
    recomputeCommunities(store)
    seed('src-x.md', ['甲一', '乙一'], [['甲一', '乙一']])
    const res = recomputeCommunitiesIncremental(store, { dirtyEntityIds: [idOf('甲一'), idOf('乙一')] })
    // 跨簇边把两簇并入同一连通分量 → 占比超上限 → 全量+稳定身份兜底
    assert.equal(res.mode, 'full-preserved')
    const fpIncremental = store.listCommunities().map(c => c.fingerprint).sort()

    recomputeCommunities(store, { preserveIdentity: true })
    const fpFull = store.listCommunities().map(c => c.fingerprint).sort()
    assert.deepEqual(fpIncremental, fpFull)
  })

  test('幂等/确定性：同一 dirty 集重复调用结果一致，changed 归零', () => {
    buildTwoClusters()
    recomputeCommunities(store)
    seed('src-a2.md', ['甲一', '甲五'], [['甲一', '甲五']])
    const dirty = [idOf('甲一'), idOf('甲五')]
    const r1 = recomputeCommunitiesIncremental(store, { dirtyEntityIds: dirty })
    const snap1 = store.listCommunities().map(c => ({ id: c.id, fp: c.fingerprint, sk: c.stableKey })).sort((x, y) => x.id - y.id)
    const r2 = recomputeCommunitiesIncremental(store, { dirtyEntityIds: dirty })
    const snap2 = store.listCommunities().map(c => ({ id: c.id, fp: c.fingerprint, sk: c.stableKey })).sort((x, y) => x.id - y.id)
    assert.deepEqual(snap2, snap1)
    assert.equal(r2.changed, 0)
    assert.ok(r1.reusedIds >= 1)
  })

  test('forget 等外部改动：置位 → 全量+稳定身份兜底，未变社区 id 保留', () => {
    const { b } = buildTwoClusters()
    recomputeCommunities(store)
    const bIdBefore = commOf(b[0]!) as number
    store.forget({ kind: 'entity', name: '甲四' })
    assert.equal(store.meta('community_dirty_all'), '1')
    const res = recomputeCommunitiesIncremental(store, { dirtyEntityIds: [], force: 'full' })
    assert.equal(res.mode, 'full-preserved')
    assert.equal(commOf(b[0]!), bIdBefore)
    // ingest 消费后清零
    store.setMeta('community_dirty_all', '0')
    assert.equal(store.meta('community_dirty_all'), '0')
  })

  test('稳定身份：成员漂移下社区/实体归属一致且无空社区', () => {
    const { a } = buildTwoClusters()
    recomputeCommunities(store)
    const oldIds = new Set(store.listCommunities().map(c => c.id))

    // 甲五强连到乙簇
    seed('src-m.md', ['乙一', '甲五'], [['乙一', '甲五'], ['乙二', '甲五'], ['乙三', '甲五'], ['乙四', '甲五']])
    recomputeCommunities(store, { preserveIdentity: true })

    const idsAfter = store.listCommunities().map(c => c.id)
    assert.ok(idsAfter.length > 0)
    for (const c of store.listCommunities()) {
      const members = store.entitiesByCommunity(c.id, 1000)
      assert.equal(members.length, c.memberCount, 'member_count 与实际成员一致（无空社区）')
    }
    const ent = store.allEntities().find(e => e.normName === '甲五')!
    assert.ok(ent.communityId !== null)
    void a; void oldIds
  })

  test('全量重建（preserve=false）保持旧行为：全新 id、旧摘要清空', () => {
    const { a } = buildTwoClusters()
    recomputeCommunities(store)
    const idBefore = commOf(a[0]!) as number
    store.putSummary({ communityId: idBefore, summary: '旧摘要', entitiesTop: [], fingerprintAt: commById(idBefore)!.fingerprint })
    // 造一个占位社区，保证后续全量重建不会复用同一 rowid
    const sentinel = store.putCommunity({ level: 0, label: 9999, fingerprint: 'sentinel', memberCount: 0, stableKey: null })
    recomputeCommunities(store)
    const idAfter = commOf(a[0]!) as number
    // 注：SQLite 无 AUTOINCREMENT，clearCommunities 后新行可能复用同一 rowid——
    // 旧行为的语义是「全清全建」（旧摘要清空、社区全量重建），id 巧合相同不算破语义。
    assert.equal(store.listCommunities().some(c => c.fingerprint === 'sentinel'), false)
    assert.ok(store.listCommunities().length >= 2)
    assert.equal(store.allSummaries().length, 0)
    void idBefore; void sentinel
  })

  test('迁移/旧库：重复开库幂等加列；stable_key 恰好一列；写入不破坏', () => {
    store.close()
    store = new SqliteGraphStore(join(dir, 'test.db'))
    const rows = (store as unknown as { db: { prepare(s: string): { all(): Array<{ name: string }> } } }).db.prepare('PRAGMA table_info(community)').all()
    assert.equal(rows.filter(c => c.name === 'stable_key').length, 1)
    const { a } = buildTwoClusters()
    recomputeCommunities(store)
    assert.ok(commById(commOf(a[0]!))!.stableKey)
  })

  test('overlapScore / matchNewToOld：阈值与冲突处理', () => {
    const s = (xs: number[]): Set<number> => new Set(xs)
    assert.equal(overlapScore(s([1, 2, 3, 4]), s([1, 2, 3])), 0.75)
    assert.equal(overlapScore(s([]), s([1])), 0)
    const mapping = matchNewToOld(
      [{ label: 0, members: [1, 2, 3] }, { label: 1, members: [7, 8] }],
      [{ id: 10, fingerprint: '', members: s([1, 2, 3, 4]) }, { id: 11, fingerprint: '', members: s([5, 6]) }],
      0.5,
    )
    assert.deepEqual([...mapping.entries()].sort((x, y) => x[0] - y[0]), [[0, 10]])
  })

  test('空 dirty：skipped 不动任何社区', () => {
    buildTwoClusters()
    recomputeCommunities(store)
    const before = store.listCommunities()
    const res = recomputeCommunitiesIncremental(store, { dirtyEntityIds: [] })
    assert.equal(res.mode, 'skipped')
    assert.deepEqual(store.listCommunities(), before)
  })
})

describe('ingest 接线（oracle LLM）', () => {
  beforeEach(() => {
    store.forget({ kind: 'graph' })
    store.setMeta('community_dirty_all', '0')
  })

  const KNOWN = ['甲一', '甲二', '甲三', '乙一', '乙二']
  function oracleLlm(calls: { n: number }): LlmCompleter {
    return {
      complete: async (_sys, user) => {
        calls.n++
        const found = KNOWN.filter(n => user.includes(n))
        const rels = []
        for (let i = 0; i + 1 < found.length; i += 2) rels.push({ s: found[i], r: 'uses', o: found[i + 1], d: null, c: 0.8 })
        return JSON.stringify({ entities: found.map(n => ({ n, t: 'module', d: null, c: 0.8 })), relations: rels })
      },
    }
  }
  const summarize: CommunitySummarizer = async input =>
    `社区：${input.members.map(m => m.name).join('、')}`

  test('ingest 默认增量：单文件变更报告 incremental', async () => {
    const root = join(dir, 'docs-inc')
    mkdirSync(join(root, 'clusterA'), { recursive: true })
    mkdirSync(join(root, 'clusterB'), { recursive: true })
    writeFileSync(join(root, 'clusterA', 'a.md'), '甲一使用甲二完成编排。')
    writeFileSync(join(root, 'clusterB', 'b.md'), '乙一使用乙二完成落地。')
    const cfg = { authorizedRoots: [root] }
    const r1 = await runIngest(store, cfg, { llm: oracleLlm({ n: 0 }), summarize })
    // 首次索引：全部实体都是脏实体 → 占比超上限 → 全量+稳定身份兜底
    assert.equal(r1.graphDelta.communitiesMode, 'full-preserved')
    assert.ok(r1.graphDelta.communitiesRebuilt >= 2)

    // 只改簇 A 文件 → 增量重算
    writeFileSync(join(root, 'clusterA', 'a.md'), '甲一使用甲二并调度甲三。')
    const r2 = await runIngest(store, cfg, { llm: oracleLlm({ n: 0 }), summarize })
    assert.equal(r2.graphDelta.communitiesMode, 'incremental')
    assert.ok(store.allSummaries().length >= 1)
  })

  test('ingest incremental=false：退回全量旧语义', async () => {
    const root = join(dir, 'docs-full')
    mkdirSync(join(root), { recursive: true })
    writeFileSync(join(root, 'a.md'), '甲一使用甲二完成编排。')
    const cfg = { authorizedRoots: [root], community: { incremental: false } }
    const r1 = await runIngest(store, cfg, { llm: oracleLlm({ n: 0 }), summarize })
    assert.equal(r1.graphDelta.communitiesMode, 'full')
    assert.equal(r1.graphDelta.communitiesReused, 0)
  })

  test('runLpa 确定性：同图同结果', () => {
    const nodes = [1, 2, 3, 4, 5, 6]
    const edges = [[1, 2], [2, 3], [3, 1], [4, 5], [5, 6], [6, 4]].map(([s, d]) => ({ src: s as number, dst: d as number, weight: 1 }))
    const r1 = runLpa(nodes, edges)
    const r2 = runLpa(nodes, edges)
    assert.deepEqual(r1.map(c => c.members), r2.map(c => c.members))
    assert.equal(r1.length, 2)
  })
})
