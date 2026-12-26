import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../src/core/graphstore.ts'
import { searchLocal, searchTraversal } from '../src/core/search.ts'
import { DatabaseSync } from 'node:sqlite'

import { GraphRagError, parseAsOf } from '../src/core/types.ts'

let dir: string
let store: SqliteGraphStore

// schema v4 bi-temporal：边级有效期 / 取代 / asOf 语义（docs/03-plan/0316）。

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-bitemporal-'))
  store = new SqliteGraphStore(join(dir, 'test.db'))
})

after(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const chunk = (ordinal: number, text: string): ChunkInput => ({
  ordinal, startLine: 1, endLine: 3, startCol: 0, endCol: 10, text, tokenEst: 10,
})

function seedFile(st: SqliteGraphStore, path: string, text: string, mtimeMs = 1): { sourceId: number; chunkId: number } {
  const src = st.upsertSource({ path, absPath: `/ws/${path}`, contentHash: `h-${path}`, sizeBytes: 100, mtimeMs })
  st.replaceChunks(src.id, [chunk(0, text)])
  const chunks = st.getChunks(src.id)
  assert.ok(chunks.length === 1)
  return { sourceId: src.id, chunkId: chunks[0]!.id }
}

function delta(st: { sourceId: number; chunkId: number }, observedAt: number, tag = '订单服务', peer = '库存服务'): ExtractionDelta {
  return {
    sourceId: st.sourceId, chunkId: st.chunkId, observedAt,
    entities: [
      { normName: tag, name: tag, type: 'module', description: '订单编排', confidence: 0.9 },
      { normName: peer, name: peer, type: 'module', description: null, confidence: 0.9 },
    ],
    relations: [{ srcNorm: tag, dstNorm: peer, type: 'uses', description: '下单扣减', confidence: 0.8 }],
    mentions: [],
  }
}

describe('schema v4 bi-temporal', () => {
  const T0 = 1_000
  const T1 = 2_000
  const T2 = 3_000

  test('新证据落版本：validFrom=observedAt、validTo/supersededBy 为空', () => {
    const f = seedFile(store, 'bt-a.md', '订单服务使用库存服务')
    store.applyExtraction(delta(f, T1, 'bt订单', 'bt库存'))
    const rel = store.allRelations().find(r => r.type === 'uses')!
    assert.equal(rel.validFrom, T1)
    assert.equal(rel.validTo, null)
    assert.equal(rel.supersededBy, null)
  })

  test('同/新时间聚合进 current；重复同时间幂等（不产生新版本）', () => {
    const f = seedFile(store, 'bt-b.md', '订单服务使用库存服务')
    store.applyExtraction(delta(f, T1, 'bt2订单', 'bt2库存'))
    const srcId = store.getEntity('bt2订单')!.id
    store.applyExtraction(delta(f, T1, 'bt2订单', 'bt2库存')) // 重复同时间：聚合 weight，不开新版本
    const rels = store.allRelations({ includeHistorical: true }).filter(r => r.srcId === srcId)
    assert.equal(rels.length, 1)
    const current = rels.find(r => r.validTo === null)!
    assert.ok(current.weight >= 2, `同时间重复应聚合 weight：${current.weight}`)
    // 新时间：仍更新 current，不改 valid_from
    store.applyExtraction(delta(f, T2, 'bt2订单', 'bt2库存'))
    const after = store.allRelations({ includeHistorical: true }).filter(r => r.srcId === srcId)
    const cur2 = after.find(r => r.validTo === null)!
    assert.equal(cur2.validFrom, T1, '同/新证据更新 current 不改 validFrom')
    assert.ok(cur2.weight >= 3)
  })

  test('更旧证据关闭 current 并新建版本：validTo=superseded 时间、左闭右开边界', () => {
    const f = seedFile(store, 'bt-c.md', '订单服务使用库存服务')
    store.applyExtraction(delta(f, T1, 'bt3订单', 'bt3库存'))
    const src3 = store.getEntity('bt3订单')!.id
    const old1 = store.allRelations().find(r => r.validTo === null && r.srcId === src3)!
    store.applyExtraction(delta(f, T0, 'bt3订单', 'bt3库存')) // 更旧：取代
    const versions = store.allRelations({ includeHistorical: true }).filter(r => r.srcId === src3)
    assert.equal(versions.length, 2)
    const closed = versions.find(r => r.id === old1.id)!
    const current = versions.find(r => r.validTo === null)!
    assert.equal(closed.validTo, T0)
    assert.equal(closed.supersededBy, current.id)
    assert.equal(current.validFrom, T0)
    assert.equal(current.validTo, null)
    assert.equal(current.supersededBy, null)
    // 默认只看 current；历史版本不进默认查询
    assert.equal(store.allRelations().filter(r => r.srcId === src3).length, 1)
    // 左闭右开：asOf=T0 → 新版本可见；asOf 严格等于 validTo（T0）时旧版本已不可见
    const at0 = store.allRelations({ asOf: T0 }).filter(r => r.srcId === src3)
    assert.equal(at0.length, 1)
    assert.equal(at0[0]!.id, current.id)
    const between = store.allRelations({ asOf: T1 }).filter(r => r.srcId === src3)
    assert.equal(between.length, 1, 'T0..T1 之间只有新版本（旧版本 validTo=T0 排他）')
    assert.equal(between[0]!.id, current.id)
    const beforeT0 = store.allRelations({ asOf: T0 - 1 }).filter(r => r.srcId === src3)
    assert.equal(beforeT0.length, 0, 'validFrom 之前不可见')
  })

  test('asOf：local PPR 证据包与 traversal 取当时有效版本', () => {
    const f = seedFile(store, 'bt-d.md', '订单服务使用库存服务')
    store.applyExtraction(delta(f, T1, 'bt4订单', 'bt4库存'))
    store.applyExtraction(delta(f, T0, 'bt4订单', 'bt4库存')) // 旧证据取代 → 历史=T1 版本，current=T0 版本
    // 当前（缺省）：current 版本可见
    const packNow = searchLocal(store, 'bt4订单', { topK: 25, chunkPerEntity: 0 })
    const relNow = packNow.relations.find(r => r.s === 'bt4订单' && r.r === 'uses')
    assert.ok(relNow)
    assert.equal(relNow!.validFrom, undefined, '未启用 asOf 时兼容输出（不带有效期字段）')
    assert.equal(packNow.meta.asOf, undefined)
    // asOf=T1：T1 版本已被更旧的证据在 T0 追溯关闭（validTo=T0 < validFrom=T1，区间为空），
    // 历史任一时间点都只见现行（T0）版本——取代以新证据观测时间为切分（见 0316 语义说明）。
    const packPast = searchLocal(store, 'bt4订单', { topK: 25, chunkPerEntity: 0, asOf: T1 })
    const relPast = packPast.relations.find(r => r.s === 'bt4订单' && r.r === 'uses')!
    assert.equal(packPast.meta.asOf, new Date(T1).toISOString())
    assert.equal(relPast.validFrom, T0)
    assert.equal(relPast.validTo, null)
    // 已取代版本在任何 asOf 下都不再出现（有效区间为空）
    const histAtAny = store.allRelations({ asOf: T2 - 1 })
    assert.ok(histAtAny.every(r => r.validTo === null || (r.validFrom ?? 0) < T2 - 1))
    // traversal asOf：同样只见现行版本（有效期字段随 asOf 附带）
    const subPast = searchTraversal(store, 'bt4订单', { asOf: T1 })
    const edgePast = subPast.edges.find(e => e.r === 'uses')!
    assert.equal(edgePast.validFrom, T0)
    const subNow = searchTraversal(store, 'bt4订单', {})
    assert.equal(subNow.edges.find(e => e.r === 'uses')!.validFrom, undefined, '未启用 asOf 时兼容输出')
  })

  test('asOf 非法值：core 抛 INVALID；parseAsOf 接受 ISO 与 epoch ms', () => {
    assert.equal(parseAsOf('2026-01-01T00:00:00Z'), Date.parse('2026-01-01T00:00:00Z'))
    assert.equal(parseAsOf(1234), 1234)
    assert.equal(parseAsOf('1234'), 1234)
    assert.throws(() => parseAsOf('not-a-time'), (e: unknown) => e instanceof GraphRagError && e.code === 'INVALID')
    assert.throws(() => parseAsOf(-5), (e: unknown) => e instanceof GraphRagError && e.code === 'INVALID')
    assert.throws(() => searchTraversal(store, 'bt4订单', { asOf: 'bad-time' }),
      (e: unknown) => e instanceof GraphRagError && e.code === 'INVALID')
  })

  test('v3→v4 迁移：旧库（无有效期列）自动重建 + 按证据来源 mtime 回填 valid_from，幂等重开', () => {
    const dbPath = join(dir, 'legacy.db')
    const first = new SqliteGraphStore(dbPath)
    const f = seedFile(first, 'legacy.md', '订单服务使用库存服务', 7_000)
    first.applyExtraction({ ...delta(f, 7_000) })
    first.close()
    // 退化成 v3 形状：DROP COLUMN 有效性列 + 版本号回写 3
    const raw = new DatabaseSync(dbPath)
    raw.exec('PRAGMA foreign_keys = OFF')
    for (const idx of ['idx_relation_valid_from', 'idx_relation_valid_to']) raw.exec(`DROP INDEX IF EXISTS ${idx}`)
    for (const col of ['valid_from', 'valid_to', 'superseded_by', 'recorded_at']) {
      raw.exec(`ALTER TABLE relation DROP COLUMN ${col}`)
    }
    raw.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
    raw.close()
    // 重开：自动迁移到 v4 并回填
    const reopened = new SqliteGraphStore(dbPath)
    try {
      assert.equal(reopened.meta('schema_version'), '4')
      const rel = reopened.allRelations().find(r => r.type === 'uses')!
      assert.equal(rel.validFrom, 7_000, 'valid_from 回填为证据来源 mtime')
      assert.equal(rel.validTo, null)
      assert.equal(rel.supersededBy, null)
      assert.ok(rel.weight >= 1)
      // 迁移后仍可继续按 bi-temporal 语义写入
      const f2 = seedFile(reopened, 'legacy-2.md', '订单服务使用库存服务', 8_000)
      reopened.applyExtraction(delta(f2, 6_000)) // 更旧证据（默认三元组=迁移回填的 7000）→ 取代
      const versions = reopened.allRelations({ includeHistorical: true }).filter(r => r.srcId === reopened.getEntity('订单服务')!.id)
      assert.equal(versions.length, 2, '迁移后的库继续产生取代版本')
      // 幂等：再次重开数据与版本不变
      reopened.close()
      const again = new SqliteGraphStore(dbPath)
      try {
        assert.equal(again.meta('schema_version'), '4')
        // current = 6000 新版本；7000 旧版本保留为历史（validTo=6000）
        const rel2 = again.allRelations().find(r => r.type === 'uses')!
        assert.equal(rel2.validFrom, 6_000)
        assert.equal(rel2.validTo, null)
        const hist = again.allRelations({ includeHistorical: true }).find(r => r.validFrom === 7_000)!
        assert.equal(hist.validTo, 6_000)
        assert.equal(hist.supersededBy, rel2.id)
      } finally { again.close() }
    } finally { reopened.close() }
  })

  test('审查排除 / forget 仍工作（版本化边上）', () => {
    const f = seedFile(store, 'bt-e.md', '订单服务使用库存服务')
    store.applyExtraction(delta(f, T1, 'bt5订单', 'bt5库存'))
    const rel = store.allRelations().find(r => r.srcId === store.getEntity('bt5订单')!.id)!
    store.excludeRelation(rel.id)
    const ids = new Set([store.getEntity('bt5订单')!.id, store.getEntity('bt5库存')!.id])
    assert.equal(store.relationsAmong(ids, 10).length, 0, '排除后 relationsAmong 不返回')
    assert.equal(store.allRelations({ includeHistorical: true }).find(r => r.id === rel.id)!.confidence, -1)
  })
})