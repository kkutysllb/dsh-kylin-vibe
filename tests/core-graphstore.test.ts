import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../src/core/graphstore.ts'

let dir: string
let store: SqliteGraphStore

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-store-'))
  store = new SqliteGraphStore(join(dir, 'test.db'))
})

after(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const chunk = (ordinal: number, text: string): ChunkInput => ({
  ordinal, startLine: 1, endLine: 3, startCol: 0, endCol: 10, text, tokenEst: 10,
})

/** 便捷：建 source + 1 chunk + 返回 delta 构造器。 */
function seedFile(path: string, text: string): { sourceId: number; chunkId: number } {
  const src = store.upsertSource({ path, absPath: `/ws/${path}`, contentHash: `h-${path}`, sizeBytes: 100, mtimeMs: 1 })
  store.replaceChunks(src.id, [chunk(0, text)])
  const chunks = store.getChunks(src.id)
  assert.ok(chunks.length === 1)
  return { sourceId: src.id, chunkId: chunks[0]!.id }
}

function delta(sourceId: number, chunkId: number,
  entities: ExtractionDelta['entities'], relations: ExtractionDelta['relations'] = [],
  mentions: ExtractionDelta['mentions'] = []): ExtractionDelta {
  return { sourceId, chunkId, entities, relations, mentions }
}

describe('source / chunk 生命周期', () => {

  test('upsertSource 幂等：同路径更新 hash 并回到 pending', () => {
    const a = store.upsertSource({ path: 'a.md', absPath: '/ws/a.md', contentHash: 'h1', sizeBytes: 1, mtimeMs: 1 })
    const b = store.upsertSource({ path: 'a.md', absPath: '/ws/a.md', contentHash: 'h2', sizeBytes: 2, mtimeMs: 2 })
    assert.equal(b.id, a.id)
    assert.equal(store.getSource('a.md')?.contentHash, 'h2')
    assert.equal(store.getSource('a.md')?.state, 'pending')
  })

  test('replaceChunks 替换语义 + FTS 同步（旧 chunk 文本不再可检索）', () => {
    const { sourceId } = seedFile('b.md', '订单服务负责订单状态机')
    store.replaceChunks(sourceId, [chunk(0, '全新的库存对账文本')])
    const hits = store.searchChunks(['订单服', '状态机'], 5)
    assert.equal(hits.length, 0)
    const hits2 = store.searchChunks(['库存对', '对账文'], 5)
    assert.equal(hits2.length, 1)
    assert.equal(hits2[0]!.chunk.text, '全新的库存对账文本')
  })

  test('chunk 检索带路径与行号（举证面）', () => {
    seedFile('c.md', '支付服务对接渠道适配层')
    const hits = store.searchChunks(['支付服', '渠道适'], 3)
    assert.ok(hits.length >= 1)
    assert.equal(hits[0]!.chunk.sourcePath, 'c.md')
    assert.equal(typeof hits[0]!.chunk.startLine, 'number')
  })
})

describe('applyExtraction：归并与聚合', () => {

  test('实体 upsert + 别名 + 关系加权聚合 + mention 落库', () => {
    const { sourceId, chunkId } = seedFile('d.md', '订单服务使用库存服务')
    store.applyExtraction(delta(sourceId, chunkId,
      [
        { normName: '订单服务', name: '订单服务', type: 'module', description: '订单编排', confidence: 0.8 },
        { normName: '库存服务', name: '库存服务', type: 'module', description: null, confidence: 0.8 },
      ],
      [{ srcNorm: '订单服务', dstNorm: '库存服务', type: 'uses', description: '下单扣减', confidence: 0.8 }],
      [{ normName: '订单服务', spanStart: 0, spanEnd: 4 }, { normName: '库存服务', spanStart: 5, spanEnd: 9 }],
    ))
    const order = store.getEntity('订单服务')
    assert.ok(order)
    assert.equal(order.type, 'module')
    assert.equal(order.degree >= 1, true)

    // 第二次抽取同一关系：weight 聚合、置信度加权均值
    const { sourceId: s2, chunkId: c2 } = seedFile('e.md', '订单服务再次使用库存服务')
    store.applyExtraction(delta(s2, c2,
      [
        { normName: '订单服务', name: 'OrderService', type: 'module', description: null, confidence: 0.6 },
        { normName: '库存服务', name: '库存服务', type: 'module', description: '库存管理', confidence: 0.6 },
      ],
      [{ srcNorm: '订单服务', dstNorm: '库存服务', type: 'uses', description: null, confidence: 1.0 }],
      [{ normName: '订单服务', spanStart: 0, spanEnd: 4 }],
    ))
    const rels = store.allRelations()
    assert.equal(rels.length, 1)
    assert.equal(rels[0]!.weight, 2)
    assert.ok(Math.abs(rels[0]!.confidence - (0.8 + 1.0) / 2) < 1e-9)
    // 描述：先到先得，后来者不覆盖
    assert.equal(store.getEntity('订单服务')?.description, '订单编排')
    assert.equal(store.getEntity('库存服务')?.description, '库存管理')
    // chunk 级证据
    const chunksForOrder = store.chunksForEntities([store.getEntity('订单服务')!.id], 5)
    assert.equal(chunksForOrder.length, 2)
  })

  test('updateRelationEnds：人工更正端点/类型（实体按名 upsert + 清排除态 + 置信度 1）', () => {
    // 全程用独立命名 + 末尾 forget 还原现场（其他测试对 store 做全局断言）
    const { sourceId, chunkId } = seedFile('g.md', '更正库存服务推送更正通知服务')
    store.applyExtraction(delta(sourceId, chunkId,
      [
        { normName: '更正库存服务', name: '更正库存服务', type: 'module', description: null, confidence: 0.7 },
        { normName: '更正通知服务', name: '更正通知服务', type: 'module', description: null, confidence: 0.7 },
      ],
      [{ srcNorm: '更正库存服务', dstNorm: '更正通知服务', type: 'uses', description: '推送变更', confidence: 0.7 }],
      [{ normName: '更正库存服务', spanStart: 0, spanEnd: 6 }],
    ))
    const rel = store.allRelations().find(r => r.type === 'uses' && r.description === '推送变更')!
    store.excludeRelation(rel.id)
    const excludedBefore = store.excludedRelationCount()
    // 人工更正宾语：更正通知服务 → 更正短信网关（新实体，concept）
    const res = store.updateRelationEnds(rel.id, { dstName: '更正短信网关' })
    assert.equal(res.changed, true)
    assert.equal(store.excludedRelationCount(), excludedBefore - 1, '更正应清除该关系排除态')
    const relAfter = store.allRelations().find(r => r.id === rel.id)!
    assert.equal(Number(relAfter.confidence), 1, '人工确认置信度置 1')
    const gateway = store.getEntity('更正短信网关')!
    assert.equal(relAfter.dstId, gateway.id)
    assert.equal(gateway.type, 'concept', '缺失实体按 concept 建立')
    // 改类型 + 无实际变化分支
    assert.equal(store.updateRelationEnds(rel.id, { type: 'depends_on' }).changed, true)
    assert.equal(store.allRelations().find(r => r.id === rel.id)?.type, 'depends_on')
    assert.equal(store.updateRelationEnds(rel.id, {}).changed, false)
    // 还原共享 store：证据清扫删关系，孤儿实体（无 mention）随之清除
    store.forget({ kind: 'file', path: 'g.md' })
    assert.equal(store.allRelations().some(r => r.id === rel.id), false)
  })

  test('relationEvidence：同 chunk 双端点 mention 去重（JOIN 扇出回归）', () => {
    const { sourceId, chunkId } = seedFile('h.md', '更正库存服务推送更正通知服务')
    store.applyExtraction(delta(sourceId, chunkId,
      [
        { normName: '更正库存服务', name: '更正库存服务', type: 'module', description: null, confidence: 0.7 },
        { normName: '更正通知服务', name: '更正通知服务', type: 'module', description: null, confidence: 0.7 },
      ],
      [{ srcNorm: '更正库存服务', dstNorm: '更正通知服务', type: 'uses', description: '推送', confidence: 0.7 }],
      [
        { normName: '更正库存服务', spanStart: 0, spanEnd: 6 },
        { normName: '更正库存服务', spanStart: 10, spanEnd: 16 },
        { normName: '更正通知服务', spanStart: 7, spanEnd: 13 },
      ],
    ))
    const rel = store.allRelations().find(r => r.type === 'uses' && r.description === '推送')!
    const ev = store.relationEvidence(rel.id)
    assert.equal(ev.length, 1, '一个 chunk 一条证据，不被 mention 条数翻倍')
    assert.equal(ev[0]!.startLine, 1)
    store.forget({ kind: 'file', path: 'h.md' })
  })

  test('关系端点缺失时跳过，不炸批次', () => {
    const { sourceId, chunkId } = seedFile('f.md', '幽灵关系')
    const before = store.allRelations().length
    store.applyExtraction(delta(sourceId, chunkId, [],
      [{ srcNorm: '不存在甲', dstNorm: '不存在乙', type: 'uses', description: null, confidence: 0.9 }], []))
    assert.equal(store.allRelations().length, before)
  })

  test('findEntitiesByLexical 命中实体 FTS', () => {
    const hits = store.findEntitiesByLexical(['订单服'], 5)
    assert.ok(hits.length >= 1)
    assert.equal(hits[0]!.entity.normName, '订单服务')
  })

  test('neighbors 双向 + 类型过滤', () => {
    const inv = store.getEntity('库存服务')!
    const inbound = store.neighbors(inv.id, 'in', ['uses'])
    assert.equal(inbound.length, 1)
    assert.equal(inbound[0]!.srcName, '订单服务')
    const none = store.neighbors(inv.id, 'in', ['imports'])
    assert.equal(none.length, 0)
  })

  test('bfs 多跳 + 节点预算截断', () => {
    // 链：甲 → 乙 → 丙
    const { sourceId, chunkId } = seedFile('g.md', '甲使用乙，乙使用丙')
    store.applyExtraction(delta(sourceId, chunkId, [
      { normName: '甲', name: '甲', type: 'concept', description: null, confidence: 1 },
      { normName: '乙', name: '乙', type: 'concept', description: null, confidence: 1 },
      { normName: '丙', name: '丙', type: 'concept', description: null, confidence: 1 },
    ], [
      { srcNorm: '甲', dstNorm: '乙', type: 'uses', description: null, confidence: 1 },
      { srcNorm: '乙', dstNorm: '丙', type: 'uses', description: null, confidence: 1 },
    ], []))
    const jia = store.getEntity('甲')!
    const two = store.bfs([jia.id], 2, 'out', undefined, 100)
    assert.equal(two.nodes.length, 3)
    assert.equal(two.edges.length, 2)
    assert.equal(two.truncated, false)
    const capped = store.bfs([jia.id], 2, 'out', undefined, 2)
    assert.equal(capped.truncated, true)
    assert.ok(capped.nodes.length <= 2)
  })
})

describe('事务与恢复', () => {

  test('applyExtraction 异常整体回滚（mention 指向不存在的 chunk 触发外键违约）', () => {
    const countsBefore = store.counts()
    const { sourceId } = seedFile('h.md', '回滚用')
    assert.throws(() => store.applyExtraction(delta(sourceId, 999999,
      [{ normName: '回滚实体', name: '回滚实体', type: 'concept', description: null, confidence: 1 }], [],
      [{ normName: '回滚实体', spanStart: 0, spanEnd: 2 }])),
      /FOREIGN KEY/)
    // 实体未落库（回滚）
    assert.equal(store.getEntity('回滚实体'), null)
    assert.equal(store.counts().entities, countsBefore.entities)
  })

  test('重开库：迁移幂等 + 数据持久', () => {
    const dbPath = join(dir, 'reopen.db')
    const s1 = new SqliteGraphStore(dbPath)
    const { sourceId, chunkId } = (() => {
      const src = s1.upsertSource({ path: 'r.md', absPath: '/ws/r.md', contentHash: 'h', sizeBytes: 1, mtimeMs: 1 })
      s1.replaceChunks(src.id, [chunk(0, '重开测试：搜索服务使用库存服务')])
      const c = s1.getChunks(src.id)[0]!
      return { sourceId: src.id, chunkId: c.id }
    })()
    s1.applyExtraction(delta(sourceId, chunkId, [
      { normName: '搜索服务', name: '搜索服务', type: 'module', description: null, confidence: 0.8 },
      { normName: '库存服务', name: '库存服务', type: 'module', description: null, confidence: 0.8 },
    ], [{ srcNorm: '搜索服务', dstNorm: '库存服务', type: 'uses', description: null, confidence: 0.8 }],
      [{ normName: '搜索服务', spanStart: 0, spanEnd: 4 }]))
    s1.close()
    // 重开：migrate() 幂等执行，不抛错，数据在
    const s2 = new SqliteGraphStore(dbPath)
    assert.equal(s2.counts().entities, 2)
    assert.ok(s2.getEntity('搜索服务'))
    assert.equal(s2.searchChunks(['搜索服', '库存服'], 3).length, 1)
    assert.equal(s2.meta('schema_version'), '4')
    s2.close()
  })

  test('批次 checkpoint + 恢复扫描标记 aborted', () => {
    const b1 = store.startBatch(3)
    store.finishBatch(b1, 'done', { llmCalls: 2, tokensIn: 100, tokensOut: 50 })
    const b2 = store.startBatch(5)
    const recovered = store.recoverInterruptedBatches()
    assert.equal(recovered, 1)
    const batches = store.listBatches()
    assert.equal(batches.find(b => b.id === b2)?.status, 'aborted')
    assert.equal(batches.find(b => b.id === b1)?.status, 'done')
  })

  test('recoverInterruptedBatches(olderThanMs)：只收敛足够老的 running 批次（F2）', () => {
    const bNew = store.startBatch(1)
    const bOld = store.startBatch(2)
    // 直改 started_at：把 bOld 回拨 1 小时（db 为私有，测试内显式断言访问）
    const raw = (store as unknown as { db: { prepare: (sql: string) => { run: (...v: unknown[]) => unknown } } }).db
    raw.prepare('UPDATE extraction_batch SET started_at=? WHERE id=?').run(BigInt(Date.now() - 3_600_000), BigInt(bOld))
    assert.equal(store.recoverInterruptedBatches(3_600_000), 1)
    assert.equal(store.listBatches().find(b => b.id === bOld)?.status, 'aborted')
    assert.equal(store.listBatches().find(b => b.id === bNew)?.status, 'running')
    // 默认 0：保持既有语义，所有 running 一律收敛
    assert.equal(store.recoverInterruptedBatches(), 1)
    assert.equal(store.listBatches().find(b => b.id === bNew)?.status, 'aborted')
  })
})

describe('隔离区', () => {

  test('quarantine 存取 + 过滤已解决', () => {
    const { chunkId } = seedFile('i.md', '解析失败样本')
    store.quarantinePut(chunkId, '原始输入', '畸形输出', 'PARSE_FAILED', 'unexpected token')
    store.quarantinePut(null, '另一输入', null, 'LLM_ERROR', 'RATE_LIMIT')
    assert.equal(store.quarantineList().length, 2)
    const first = store.quarantineList()[0]!
    store.quarantineResolve(first.id)
    assert.equal(store.quarantineList().length, 1)
    assert.equal(store.quarantineList(true).length, 2)
  })
})

describe('forget 级联', () => {

  test('forget(file)：证据清扫 → 零证据关系删除 → 孤儿实体清理', () => {
    const { sourceId: s1, chunkId: c1 } = seedFile('j1.md', '风控服务使用用户服务')
    store.applyExtraction(delta(s1, c1, [
      { normName: '风控服务', name: '风控服务', type: 'module', description: null, confidence: 0.8 },
      { normName: '用户服务', name: '用户服务', type: 'module', description: null, confidence: 0.8 },
    ], [{ srcNorm: '风控服务', dstNorm: '用户服务', type: 'uses', description: null, confidence: 0.8 }],
      [{ normName: '风控服务', spanStart: 0, spanEnd: 4 }]))
    const { sourceId: s2, chunkId: c2 } = seedFile('j2.md', '用户服务独立文档')
    store.applyExtraction(delta(s2, c2, [], [],
      [{ normName: '用户服务', spanStart: 0, spanEnd: 4 }]))

    assert.ok(store.getEntity('风控服务'))
    const report = store.forget({ kind: 'file', path: 'j1.md' })
    assert.equal(report.deleted.chunks, 1)
    assert.equal(report.deleted.entities, 1) // 风控服务成为孤儿被清
    assert.equal(store.getEntity('风控服务'), null)
    // 用户服务仍有 j2 的 mention，保留
    assert.ok(store.getEntity('用户服务'))
    // 关系因零证据被删
    assert.equal(store.allRelations().filter(r => r.type === 'uses' && r.srcId === store.getEntity('用户服务')?.id).length, 0)
  })

  test('forget(file)：仅本文件证据的关系计入 deleted.relations；跨文件证据的关系不计（M2）', () => {
    const a = seedFile('m2a.md', '营销服务使用订单服务，订单服务使用库存服务')
    const b = seedFile('m2b.md', '订单服务使用库存服务（复核）')
    // 实体名加 M2 前缀：避免与共享 store 中此前测试的同名关系证据串扰
    const ents = ['M2营销服务', 'M2订单服务', 'M2库存服务'].map(n => ({ normName: n, name: n, type: 'module' as const, description: null, confidence: 0.8 }))
    // A：跨文件共享关系（订单→库存，证据在 A 与 B）+ A 独有关系（营销→订单）
    store.applyExtraction(delta(a.sourceId, a.chunkId, ents, [
      { srcNorm: 'M2订单服务', dstNorm: 'M2库存服务', type: 'uses', description: null, confidence: 0.8 },
      { srcNorm: 'M2营销服务', dstNorm: 'M2订单服务', type: 'uses', description: null, confidence: 0.8 },
    ], []))
    // B：共享关系再补一条证据
    store.applyExtraction(delta(b.sourceId, b.chunkId, ents.filter(e => e.normName !== 'M2营销服务'), [
      { srcNorm: 'M2订单服务', dstNorm: 'M2库存服务', type: 'uses', description: null, confidence: 0.8 },
    ], []))
    // 共享 store：用相对量断言（此前测试遗留关系不计）
    const base = store.counts().relations

    const rep = store.forget({ kind: 'file', path: 'm2a.md' })
    assert.equal(rep.deleted.relations, 1, '只删「证据全部来自 A」的 M2营销→M2订单')
    assert.equal(store.counts().relations, base - 1, '跨文件证据的 M2订单→M2库存仍存活')

    const rep2 = store.forget({ kind: 'file', path: 'm2b.md' })
    assert.equal(rep2.deleted.relations, 1)
    assert.equal(store.counts().relations, base - 2)
  })

  test('forget(entity)：级联删除关系与 mention', () => {
    const { sourceId, chunkId } = seedFile('k.md', '促销服务使用用户服务')
    store.applyExtraction(delta(sourceId, chunkId, [
      { normName: '促销服务', name: '促销服务', type: 'module', description: null, confidence: 0.8 },
      { normName: '用户服务', name: '用户服务', type: 'module', description: null, confidence: 0.8 },
    ], [{ srcNorm: '促销服务', dstNorm: '用户服务', type: 'uses', description: null, confidence: 0.8 }],
      [{ normName: '促销服务', spanStart: 0, spanEnd: 4 }]))
    const report = store.forget({ kind: 'entity', name: '促销服务' })
    assert.equal(report.deleted.entities, 1)
    assert.equal(report.deleted.relations, 1)
    assert.equal(store.getEntity('促销服务'), null)
  })

  test('forget(graph)：全量重置', () => {
    const report = store.forget({ kind: 'graph' })
    assert.ok(report.deleted.entities >= 1)
    const c = store.counts()
    assert.equal(c.entities, 0)
    assert.equal(c.relations, 0)
    assert.equal(c.sources, 0)
  })
})

describe('来源 lineage 与 forget dry-run（P1）', () => {

  test('source_derived：抽取写 entity/relation；replaceChunks 清旧 lineage；未知来源 null', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-lineage-'))
    const s = new SqliteGraphStore(join(d, 't.db'))
    try {
      const src = s.upsertSource({ path: 'lin.md', absPath: '/ws/lin.md', contentHash: 'h1', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [chunk(0, 'L1甲使用L1乙')])
      const cid = s.getChunks(src.id)[0]!.id
      s.applyExtraction(delta(src.id, cid, [
        { normName: 'l1甲', name: 'L1甲', type: 'module', description: null, confidence: 0.8 },
        { normName: 'l1乙', name: 'L1乙', type: 'module', description: null, confidence: 0.8 },
      ], [{ srcNorm: 'l1甲', dstNorm: 'l1乙', type: 'uses', description: null, confidence: 0.8 }],
      [{ normName: 'l1甲', spanStart: 0, spanEnd: 3 }]))
      const sum = s.sourceDerived(src.id)
      assert.ok(sum)
      assert.equal(sum.path, 'lin.md')
      assert.deepEqual(sum.counts, { entities: 2, relations: 1, communities: 0 })
      assert.deepEqual(sum.entities.map(e => e.name).sort(), ['L1乙', 'L1甲'])
      assert.equal(sum.relations[0]!.src, 'L1甲')
      assert.equal(sum.relations[0]!.type, 'uses')
      assert.equal(sum.truncated, false)
      assert.deepEqual(s.derivedLineageCounts(), { entities: 2, relations: 1, dangling: 0 })
      // 重切块 = 旧证据/mention/lineage 作废（新抽取重新写入）
      s.replaceChunks(src.id, [chunk(0, '重来')])
      assert.deepEqual(s.sourceDerived(src.id)!.counts, { entities: 0, relations: 0, communities: 0 })
      assert.deepEqual(s.derivedLineageCounts(), { entities: 0, relations: 0, dangling: 0 })
      assert.equal(s.sourceDerived(999999), null)
    } finally { s.close(); rmSync(d, { recursive: true, force: true }) }
  })

  test('forget dry-run：事务内同逻辑后回滚——计数/sourceImpact/limit 正确且零副作用；真实删除才清理', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-dryrun-'))
    const s = new SqliteGraphStore(join(d, 't.db'))
    try {
      const src = s.upsertSource({ path: 'dry.md', absPath: '/ws/dry.md', contentHash: 'h2', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [chunk(0, 'DRY甲使用DRY乙')])
      const cid = s.getChunks(src.id)[0]!.id
      s.applyExtraction(delta(src.id, cid, [
        { normName: 'dry甲', name: 'DRY甲', type: 'module', description: null, confidence: 0.8 },
        { normName: 'dry乙', name: 'DRY乙', type: 'module', description: null, confidence: 0.8 },
      ], [{ srcNorm: 'dry甲', dstNorm: 'dry乙', type: 'uses', description: null, confidence: 0.8 }],
      [{ normName: 'dry甲', spanStart: 0, spanEnd: 4 }, { normName: 'dry乙', spanStart: 5, spanEnd: 9 }]))
      const c = s.putCommunity({ level: 0, label: 1, fingerprint: 'fp-dry', memberCount: 2 })
      s.assignCommunity(s.getEntity('dry甲')!.id, c)
      s.assignCommunity(s.getEntity('dry乙')!.id, c)
      const beforeCounts = s.counts()
      const beforeLineage = s.derivedLineageCounts()
      const dry = s.forget({ kind: 'file', path: 'dry.md' }, { dryRun: true, limit: 1 })
      assert.equal(dry.dryRun, true)
      assert.deepEqual(dry.deleted, { chunks: 1, mentions: 2, relations: 1, entities: 2, summaries: 0 })
      assert.ok(dry.sourceImpact)
      assert.equal(dry.sourceImpact.path, 'dry.md')
      assert.deepEqual(dry.sourceImpact.counts, { entities: 2, relations: 1, communities: 1 })
      assert.equal(dry.sourceImpact.entities.length, 1, 'limit=1 列表截断')
      assert.equal(dry.sourceImpact.truncated, true)
      assert.deepEqual(dry.sourceImpact.communityIds, [c])
      assert.deepEqual(s.counts(), beforeCounts, 'dry-run 必须完整回滚')
      assert.deepEqual(s.derivedLineageCounts(), beforeLineage)
      assert.equal(s.sourceDerived(src.id)!.counts.relations, 1)
      // entity dry-run 也回滚
      const dryEnt = s.forget({ kind: 'entity', name: 'DRY甲' }, { dryRun: true })
      assert.equal(dryEnt.dryRun, true)
      assert.equal(dryEnt.deleted.entities, 1)
      assert.equal(dryEnt.sourceImpact, undefined)
      assert.ok(s.getEntity('dry甲'))
      // 真实删除：不带 dryRun 字段（向后兼容形状），lineage 无悬挂
      const real = s.forget({ kind: 'file', path: 'dry.md' })
      assert.equal(real.dryRun, undefined)
      assert.equal(real.deleted.relations, 1)
      assert.equal(s.sourceDerived(src.id), null)
      assert.deepEqual(s.derivedLineageCounts(), { entities: 0, relations: 0, dangling: 0 })
    } finally { s.close(); rmSync(d, { recursive: true, force: true }) }
  })

  test('schema v1 → v4 迁移：由 mention/relation_evidence 回填 lineage，幂等重开', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-migrate-'))
    const path = join(d, 'm.db')
    const s = new SqliteGraphStore(path)
    try {
      const src = s.upsertSource({ path: 'mig.md', absPath: '/ws/mig.md', contentHash: 'h3', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [chunk(0, 'MIG甲使用MIG乙')])
      const cid = s.getChunks(src.id)[0]!.id
      s.applyExtraction(delta(src.id, cid, [
        { normName: 'mig甲', name: 'MIG甲', type: 'module', description: null, confidence: 0.8 },
        { normName: 'mig乙', name: 'MIG乙', type: 'module', description: null, confidence: 0.8 },
      ], [{ srcNorm: 'mig甲', dstNorm: 'mig乙', type: 'uses', description: null, confidence: 0.8 }],
      [{ normName: 'mig甲', spanStart: 0, spanEnd: 4 }]))
      // 模拟旧库：lineage 表为空且 schema_version=1
      const raw = s as unknown as { db: { exec: (sql: string) => void } }
      raw.db.exec("DELETE FROM source_derived; UPDATE meta SET value = '1' WHERE key = 'schema_version'")
    } finally { s.close() }
    const s2 = new SqliteGraphStore(path)
    try {
      assert.equal(s2.meta('schema_version'), '4')
      assert.equal(s2.meta('merge_rule_version'), 'norm-name-v1')
      const sum = s2.sourceDerived(s2.getSource('mig.md')!.id)
      assert.ok(sum)
      // 实体来自 mention（甲）∪ 关系两端（甲、乙）；关系来自 relation_evidence
      assert.deepEqual(sum.counts, { entities: 2, relations: 1, communities: 0 })
      assert.deepEqual(sum.entities.map(e => e.name).sort(), ['MIG乙', 'MIG甲'])
    } finally { s2.close(); rmSync(d, { recursive: true, force: true }) }
  })
})

describe('知识缺口（P2·只读启发式）', () => {

  test('孤儿/孤立社区/低置信/陈旧来源/连通分量与建议，且不影响图谱', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-gaps-'))
    const s = new SqliteGraphStore(join(d, 'g.db'))
    try {
      const src = s.upsertSource({ path: 'gap.md', absPath: '/ws/gap.md', contentHash: 'hg', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [chunk(0, 'Gap甲低置信使用Gap乙')])
      const cid = s.getChunks(src.id)[0]!.id
      const ents = ['Gap甲', 'Gap乙', 'Gap丙', 'Gap丁', 'Gap孤儿'].map(n => ({ normName: n.toLowerCase(), name: n, type: 'module' as const, description: null, confidence: 0.8 }))
      s.applyExtraction(delta(src.id, cid, ents, [
        { srcNorm: 'gap甲', dstNorm: 'gap乙', type: 'uses', description: null, confidence: 0.2 },
        { srcNorm: 'gap乙', dstNorm: 'gap丙', type: 'calls', description: null, confidence: 0.8 },
        { srcNorm: 'gap丙', dstNorm: 'gap丁', type: 'depends_on', description: null, confidence: 0.8 },
      ], ents.map(e => ({ normName: e.normName, spanStart: 0, spanEnd: 3 }))))
      s.setSourceState(src.id, 'merged')
      s.upsertSource({ path: 'gap-stale.md', absPath: '/ws/gap-stale.md', contentHash: 'hs', sizeBytes: 5, mtimeMs: 1 })
      const cA = s.putCommunity({ level: 0, label: 1, fingerprint: 'cA', memberCount: 2 })
      const cB = s.putCommunity({ level: 0, label: 2, fingerprint: 'cB', memberCount: 2 })
      const cIso = s.putCommunity({ level: 0, label: 3, fingerprint: 'cIso', memberCount: 1 })
      s.assignCommunity(s.getEntity('gap丙')!.id, cA)
      s.assignCommunity(s.getEntity('gap丁')!.id, cA)
      s.assignCommunity(s.getEntity('gap甲')!.id, cB)
      s.assignCommunity(s.getEntity('gap乙')!.id, cB)
      s.assignCommunity(s.getEntity('gap孤儿')!.id, cIso)
      const before = s.counts()
      const gaps = s.knowledgeGaps('Gap库', 2)
      assert.equal(gaps.kbName, 'Gap库')
      assert.equal(gaps.heuristic, true)
      assert.match(gaps.note, /启发式/)
      assert.deepEqual(gaps.counts, { orphanEntities: 1, isolatedCommunities: 1, lowConfidenceRelations: 1, staleFiles: 1, components: 2 })
      assert.deepEqual(gaps.orphanEntities, [{ name: 'Gap孤儿', type: 'module', degree: 0 }])
      assert.deepEqual(gaps.isolatedCommunities, [{ id: cIso, memberCount: 1, sample: ['Gap孤儿'] }])
      assert.equal(gaps.lowConfidenceRelations.length, 1)
      assert.equal(gaps.lowConfidenceRelations[0]!.src, 'Gap甲')
      assert.equal(gaps.lowConfidenceRelations[0]!.dst, 'Gap乙')
      assert.equal(gaps.lowConfidenceRelations[0]!.confidence, 0.2)
      assert.deepEqual(gaps.staleFiles, [{ path: 'gap-stale.md', state: 'pending' }])
      assert.equal(gaps.componentsTop.length, 2)
      assert.equal(gaps.componentsTop[0]!.size, 4)
      assert.equal(gaps.componentsTop[1]!.size, 1)
      assert.ok(gaps.componentsTop[1]!.sample.includes('Gap孤儿'))
      assert.ok(gaps.recommendations.some(r => r.includes('孤儿实体')))
      assert.ok(gaps.recommendations.some(r => r.includes('低置信关系')))
      assert.ok(gaps.recommendations.some(r => r.includes('陈旧')))
      assert.deepEqual(s.counts(), before, 'gap 分析只读')
    } finally { s.close(); rmSync(d, { recursive: true, force: true }) }
  })
})

describe('性能预算（0202 §6 设计点抽检）', () => {

  test('1.5 万实体 / 4 万边量级写入与遍历在预算内', () => {
    const t0 = performance.now()
    const { sourceId, chunkId } = seedFile('perf.md', '性能测试基准文件')
    // 批量构造：500 组 × 30 实体链
    for (let g = 0; g < 500; g++) {
      const entities = Array.from({ length: 30 }, (_, i) => ({
        normName: `perf${g}x${i}`, name: `Perf${g}X${i}`, type: 'concept' as const, description: null, confidence: 0.8,
      }))
      const relations = Array.from({ length: 29 }, (_, i) => ({
        srcNorm: `perf${g}x${i}`, dstNorm: `perf${g}x${i + 1}`, type: 'uses' as const, description: null, confidence: 0.8,
      }))
      store.applyExtraction(delta(sourceId, chunkId, entities, relations, []))
    }
    const writeMs = performance.now() - t0
    assert.equal(store.counts().entities, 15000)
    assert.equal(store.counts().relations, 14500)

    const t1 = performance.now()
    const start = store.getEntity('perf0x0')!
    const sub = store.bfs([start.id], 2, 'out', undefined, 500)
    const bfsMs = performance.now() - t1
    assert.ok(sub.nodes.length >= 3)
    // 预算：写 < 30s（含 500 事务），遍历 < 1s（宽松 CI 上界；设计预算 100ms 量级）
    assert.ok(writeMs < 30_000, `write ${writeMs}ms`)
    assert.ok(bfsMs < 1_000, `bfs ${bfsMs}ms`)
  })
})

describe('审查排除与别名（审计修复回归）', () => {

  test('excludeRelation 后：neighbors/relationsAmong/sampleRelations 一律过滤', () => {
    const { sourceId, chunkId } = seedFile('excl.md', '甲服务调用乙服务')
    store.applyExtraction(delta(sourceId, chunkId,
      [{ normName: '甲服务', name: '甲服务', type: 'module', description: null, confidence: 0.8 },
        { normName: '乙服务', name: '乙服务', type: 'module', description: null, confidence: 0.7 }],
      [{ srcNorm: '甲服务', dstNorm: '乙服务', type: 'uses', description: null, confidence: 0.7 }]))
    const a = store.getEntity('甲服务')!
    const b = store.getEntity('乙服务')!
    const rel = store.allRelations().find(r => r.srcId === a.id && r.dstId === b.id)!
    assert.ok(store.neighbors(a.id, 'both').length >= 1)
    assert.ok(store.relationsAmong(new Set([a.id, b.id])).length >= 1)
    store.excludeRelation(rel.id)
    assert.equal(store.neighbors(a.id, 'both').length, 0)
    assert.equal(store.relationsAmong(new Set([a.id, b.id])).length, 0)
    // 重启语义：排除态持久于 confidence<0，抽样不再翻出（无内存排除表也一样）
    assert.equal(store.sampleRelations(10, []).some(x => x.relation.id === rel.id), false)
    assert.equal(store.excludedRelationCount(), 1)
  })

  test('别名并入 FTS 行后，按首见名检索仍命中（rebuild 不丢行）', () => {
    const { sourceId, chunkId } = seedFile('alias.md', 'ApiGateway 是入口')
    store.applyExtraction(delta(sourceId, chunkId,
      [{ normName: 'apigateway', name: 'ApiGateway', type: 'api', description: null, confidence: 0.8 }]))
    // 第二次以同 norm 变体名出现（大小写/符号差异）→ 追加别名并重建 FTS 行
    store.applyExtraction(delta(sourceId, chunkId,
      [{ normName: 'apigateway', name: 'API Gateway', type: 'api', description: null, confidence: 0.9 }]))
    const ent = store.getEntity('apigateway')!
    assert.equal(ent.name, 'ApiGateway') // 首见展示名保留
    const hits = store.findEntitiesByLexical(['apigateway'], 5)
    assert.ok(hits.some(h => h.entity.id === ent.id))
  })
})
describe('身份管理：别名与合并审计（schema v3）', () => {

  test('别名增删：trim/去重/校验/审计，FTS 种子随别名加入与移除更新', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-id-alias-'))
    const s = new SqliteGraphStore(join(d, 'id.db'))
    try {
      const src = s.upsertSource({ path: 'alias2.md', absPath: '/ws/alias2.md', contentHash: 'ha', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [chunk(0, '订单服务负责编排')])
      const cid = s.getChunks(src.id)[0]!.id
      s.applyExtraction(delta(src.id, cid, [
        { normName: '订单服务', name: '订单服务', type: 'module', description: null, confidence: 0.8 },
      ], [], [{ normName: '订单服务', spanStart: 0, spanEnd: 4 }]))
      const id = s.getEntity('订单服务')!.id
      assert.deepEqual(s.aliasesOf(id), [])
      const r = s.addAlias(id, '  订单中心  ')
      assert.equal(r.changed, true)
      assert.equal(r.entity.name, '订单服务')
      assert.deepEqual(r.entity.aliases, ['订单中心'])
      assert.ok(s.findEntitiesByLexical(['订单中心'], 5).some(h => h.entity.id === id), '别名进入 FTS 种子扩展')
      assert.equal(s.addAlias(id, ' 订单中心 ').changed, false)
      assert.equal(s.addAlias(id, '订单服务').changed, false)
      assert.throws(() => s.addAlias(id, '   '), /INVALID_ALIAS/)
      assert.throws(() => s.addAlias(id, 'x'.repeat(121)), /INVALID_ALIAS/)
      assert.throws(() => s.addAlias(id, 'a\nb'), /INVALID_ALIAS/)
      assert.throws(() => s.addAlias(999999, 'alias'), /ENTITY_NOT_FOUND/)
      const a1 = s.listAliasAudit(10)
      assert.equal(a1[0]!.alias, '订单中心')
      assert.equal(a1[0]!.action, 'add')
      assert.equal(a1[0]!.actor, 'user')
      assert.equal(a1[0]!.entityId, id)
      const rr = s.removeAlias(id, '订单中心')
      assert.equal(rr.changed, true)
      assert.deepEqual(rr.entity.aliases, [])
      assert.equal(s.findEntitiesByLexical(['订单中心'], 5).some(h => h.entity.id === id), false, '移除别名后 FTS 不再命中')
      assert.equal(s.listAliasAudit(10)[0]!.action, 'remove')
      assert.equal(s.removeAlias(id, '订单中心').changed, false)
    } finally { s.close(); rmSync(d, { recursive: true, force: true }) }
  })

  test('手动合并：迁移 mentions/aliases/relations/lineage、碰撞合并、自环丢弃、审计记录与完整撤销', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-id-merge-'))
    const s = new SqliteGraphStore(join(d, 'merge.db'))
    try {
      const c = (text: string): ChunkInput => chunk(0, text)
      const src1 = s.upsertSource({ path: 'm1.md', absPath: '/ws/m1.md', contentHash: 'hm1', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src1.id, [c('合并甲使用合并丙，并调用合并乙')])
      const c1 = s.getChunks(src1.id)[0]!.id
      const e = (n: string): ExtractionDelta['entities'][number] => ({ normName: n, name: n, type: 'module', description: null, confidence: 0.8 })
      s.applyExtraction(delta(src1.id, c1, [e('合并甲'), e('合并乙'), e('合并丙')], [
        { srcNorm: '合并甲', dstNorm: '合并丙', type: 'uses', description: '旧证据', confidence: 0.8 },
        { srcNorm: '合并甲', dstNorm: '合并乙', type: 'calls', description: null, confidence: 0.7 },
      ], [{ normName: '合并甲', spanStart: 0, spanEnd: 3 }]))
      const src2 = s.upsertSource({ path: 'm2.md', absPath: '/ws/m2.md', contentHash: 'hm2', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src2.id, [c('合并乙使用合并丙并依赖合并丁')])
      const c2 = s.getChunks(src2.id)[0]!.id
      s.applyExtraction(delta(src2.id, c2, [e('合并乙'), e('合并丙'), e('合并丁')], [
        { srcNorm: '合并乙', dstNorm: '合并丙', type: 'uses', description: null, confidence: 0.4 },
        { srcNorm: '合并乙', dstNorm: '合并丁', type: 'depends_on', description: null, confidence: 0.9 },
      ], [{ normName: '合并乙', spanStart: 0, spanEnd: 3 }]))
      const aId = s.getEntity('合并甲')!.id; const bId = s.getEntity('合并乙')!.id
      const cId = s.getEntity('合并丙')!.id; const dId = s.getEntity('合并丁')!.id
      assert.equal(s.addAlias(aId, '旧称甲').changed, true)
      assert.equal(s.addAlias(bId, '旧称乙').changed, true)
      const beforeEntities = JSON.stringify([...s.allEntities()].sort((x, y) => x.id - y.id))
      const beforeRelations = JSON.stringify([...s.allRelations()].sort((x, y) => x.id - y.id))
      const beforeLineage1 = JSON.stringify(s.sourceDerived(src1.id))
      const beforeLineage2 = JSON.stringify(s.sourceDerived(src2.id))
      const rBC = s.allRelations().find(r => r.srcId === bId && r.dstId === cId && r.type === 'uses')!

      const merged = s.mergeEntities(aId, bId)
      assert.equal(merged.audit.rule, 'manual-merge')
      assert.equal(merged.audit.sourceId, aId)
      assert.equal(merged.audit.targetId, bId)
      assert.equal(merged.audit.sourceName, '合并甲')
      assert.equal(merged.audit.targetName, '合并乙')
      assert.equal(merged.audit.score, 1)
      assert.equal(merged.audit.undoneAt, null)
      assert.equal(merged.audit.canUndo, true)
      assert.equal(merged.target.id, bId)
      assert.equal(s.getEntity('合并甲'), null, '源实体删除')
      assert.deepEqual([...merged.target.aliases].sort(), ['合并甲', '旧称乙', '旧称甲'].sort())
      assert.ok(s.findEntitiesByLexical(['合并甲'], 5).some(h => h.entity.id === bId), '源实体名变为目标别名并可命中')
      // mentions 迁移：chunk1 原属于甲，现指向乙
      assert.ok(s.entitiesInChunk(c1).includes(bId) && !s.entitiesInChunk(c1).includes(aId))
      // 关系：rAC 与 rBC 碰撞合并 → 保留 rBC，weight 2，置信度 (0.8+0.4)/2=0.6；A→B calls 自环丢弃
      const rels = s.allRelations()
      assert.equal(rels.length, 2)
      const mergedRel = rels.find(r => r.id === rBC.id)!
      assert.equal(mergedRel.weight, 2)
      assert.ok(Math.abs(mergedRel.confidence - 0.6) < 1e-9)
      assert.equal(mergedRel.description, '旧证据')
      assert.deepEqual(s.relationEvidence(rBC.id).map(ev => ev.path).sort(), ['m1.md', 'm2.md'])
      assert.ok(!rels.some(r => r.type === 'calls'), '自环丢弃')
      assert.ok(rels.some(r => r.srcId === bId && r.dstId === dId && r.type === 'depends_on'))
      const afterTarget = s.getEntityById(bId)!
      assert.equal(afterTarget.degree, 2)
      // lineage：source1 指向乙（含关系碰撞后的 rBC）
      const lin = s.sourceDerived(src1.id)!
      assert.ok(lin.entities.some(x => x.id === bId), '源 lineage 并入目标实体')
      assert.ok(lin.relations.some(x => x.id === rBC.id), '碰撞关系 lineage 指向保留关系')
      assert.deepEqual(s.derivedLineageCounts().dangling, 0)

      const undone = s.undoMerge(merged.audit.id)
      assert.ok((undone.audit.undoneAt ?? 0) > 0)
      assert.equal(undone.audit.canUndo, false)
      assert.deepEqual(undone.restored.map(x => x.name).sort(), ['合并乙', '合并甲'])
      assert.equal(JSON.stringify([...s.allEntities()].sort((x, y) => x.id - y.id)), beforeEntities, '实体/度/quota 快照完整恢复')
      assert.equal(JSON.stringify([...s.allRelations()].sort((x, y) => x.id - y.id)), beforeRelations, '关系/权重/置信度/证据完整恢复')
      assert.equal(JSON.stringify(s.sourceDerived(src1.id)), beforeLineage1, 'source lineage 恢复')
      assert.equal(JSON.stringify(s.sourceDerived(src2.id)), beforeLineage2)
      assert.deepEqual(s.aliasesOf(aId), ['旧称甲'])
      assert.deepEqual(s.aliasesOf(bId), ['旧称乙'])
      assert.ok(s.findEntitiesByLexical(['旧称甲'], 5).some(h => h.entity.id === aId), '撤销后 FTS 恢复源实体别名')
      assert.ok(s.entitiesInChunk(c1).includes(aId) && !s.entitiesInChunk(c1).includes(bId))
      assert.throws(() => s.undoMerge(merged.audit.id), /MERGE_ALREADY_UNDONE/)
      assert.throws(() => s.undoMerge(999999), /MERGE_NOT_FOUND/)
      assert.equal(s.listMergeAudit(10)[0]!.canUndo, false)
    } finally { s.close(); rmSync(d, { recursive: true, force: true }) }
  })

  test('自动 norm-name 归并留痕（不可撤销）；后续别名编辑使手动合并快照失效', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-id-auto-'))
    const s = new SqliteGraphStore(join(d, 'auto.db'))
    try {
      const src = s.upsertSource({ path: 'auto.md', absPath: '/ws/auto.md', contentHash: 'hauto', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [chunk(0, 'Order Service 使用 库存服务')])
      const cid = s.getChunks(src.id)[0]!.id
      const first = { sourceId: src.id, chunkId: cid, entities: [
        { normName: 'orderservice', name: 'Order Service', type: 'module' as const, description: null, confidence: 0.8 },
        { normName: '库存服务', name: '库存服务', type: 'module' as const, description: null, confidence: 0.8 },
      ], relations: [], mentions: [] }
      s.applyExtraction(first)
      const id = s.getEntity('orderservice')!.id
      assert.equal(s.listMergeAudit().length, 0, '新建实体不记归并')
      assert.ok(s.listAliasAudit().some(a => a.alias === 'Order Service' && a.actor === 'auto' && a.action === 'add'))
      s.applyExtraction({ ...first, entities: [
        { normName: 'orderservice', name: 'order-service', type: 'module', description: null, confidence: 0.8 },
        { normName: '库存服务', name: '库存服务', type: 'module', description: null, confidence: 0.8 },
      ] })
      const auto = s.listMergeAudit()[0]!
      assert.equal(auto.rule, 'norm-name')
      assert.equal(auto.sourceId, null)
      assert.equal(auto.targetId, id)
      assert.equal(auto.sourceName, 'order-service')
      assert.equal(auto.targetName, 'Order Service')
      assert.equal(auto.canUndo, false)
      assert.throws(() => s.undoMerge(auto.id), /MERGE_NOT_UNDOABLE/)
      assert.ok(s.listAliasAudit().some(a => a.alias === 'order-service' && a.actor === 'auto'))
      assert.equal(s.meta('merge_rule_version'), 'norm-name-v1')
      const ov = s.identityOverview('审计库', 'order', 10)
      assert.equal(ov.ruleVersion, 'norm-name-v1')
      assert.ok(ov.entities.some(e => e.id === id && e.aliases.includes('order-service')))

      // 快照失效：同 store 再建两实体手动合并，然后编辑别名 → 不可撤销
      const b1 = s.upsertSource({ path: 'auto2.md', absPath: '/ws/auto2.md', contentHash: 'hauto2', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(b1.id, [chunk(0, '失效甲使用失效乙')])
      const bcid = s.getChunks(b1.id)[0]!.id
      s.applyExtraction({ sourceId: b1.id, chunkId: bcid, entities: [
        { normName: '失效甲', name: '失效甲', type: 'module', description: null, confidence: 0.8 },
        { normName: '失效乙', name: '失效乙', type: 'module', description: null, confidence: 0.8 },
      ], relations: [{ srcNorm: '失效甲', dstNorm: '失效乙', type: 'uses', description: null, confidence: 0.8 }], mentions: [] })
      const xId = s.getEntity('失效甲')!.id; const yId = s.getEntity('失效乙')!.id
      const mm = s.mergeEntities(xId, yId)
      assert.equal(mm.audit.canUndo, true)
      assert.equal(s.addAlias(yId, '最新别名').changed, true)
      assert.equal(s.listMergeAudit()[0]!.canUndo, false, '别名编辑后旧撤销快照失效')
      assert.throws(() => s.undoMerge(mm.audit.id), /MERGE_NOT_UNDOABLE/)
    } finally { s.close(); rmSync(d, { recursive: true, force: true }) }
  })
})

describe('自动 norm-name 归并拆分（0319）', () => {

  test('端到端：auto merge → split → mentions/别名/FTS/lineage/degree 恢复与隔离；错误边界与幂等；拆分后可再手动合并并撤销', () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-split-'))
    const s = new SqliteGraphStore(join(d, 'split.db'))
    try {
      const src1 = s.upsertSource({ path: 's1.md', absPath: '/ws/s1.md', contentHash: 'hs1', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src1.id, [chunk(0, 'OrderSvc 调用库存服务')])
      const c1 = s.getChunks(src1.id)[0]!.id
      s.applyExtraction(delta(src1.id, c1, [
        { normName: 'ordersvc', name: 'OrderSvc', type: 'module' as const, description: '订单编排', confidence: 0.8 },
        { normName: '库存服务', name: '库存服务', type: 'module' as const, description: null, confidence: 0.8 },
      ], [{ srcNorm: 'ordersvc', dstNorm: '库存服务', type: 'uses' as const, description: null, confidence: 0.8 }],
        [{ normName: 'ordersvc', spanStart: 0, spanEnd: 8 }]))
      const targetId = s.getEntity('ordersvc')!.id
      // 第二次抽取：同 norm 新展示名 → 自动 norm-name 归并（别名 + 留痕）
      s.applyExtraction(delta(src1.id, c1, [
        { normName: 'ordersvc', name: 'Order Service', type: 'module' as const, description: null, confidence: 0.9 },
      ]))
      const auto = s.listMergeAudit().find(a => a.rule === 'norm-name')!
      assert.ok(auto)
      assert.equal(auto.canSplit, true)
      // 第三个来源：以拆分目标名出现的 mention（span 文本精确命中）
      const src2 = s.upsertSource({ path: 's2.md', absPath: '/ws/s2.md', contentHash: 'hs2', sizeBytes: 10, mtimeMs: 2 })
      s.replaceChunks(src2.id, [chunk(0, 'Order Service 又被提到')])
      const c2 = s.getChunks(src2.id)[0]!.id
      s.applyExtraction(delta(src2.id, c2, [], [], [{ normName: 'ordersvc', spanStart: 0, spanEnd: 13 }]))

      const split = s.splitAutoMerge(auto.id)
      const restored = split.restored
      assert.equal(restored.name, 'Order Service')
      assert.equal(restored.type, 'module')
      assert.equal(restored.degree, 0)
      assert.equal(split.movedMentions, 1)
      assert.notEqual(restored.id, targetId)
      // 规范名：复用该名称的规范化名（与目标不同 norm）；若与目标同 norm 则加拆分作用域后缀（表内唯一）
      const restoredNorm = s.getEntityById(restored.id)!.normName
      assert.ok(restoredNorm.startsWith('orderservice'))
      assert.notEqual(restoredNorm, 'ordersvc')
      // 别名已从目标移除
      assert.ok(!s.aliasesOf(targetId).includes('Order Service'))
      // mentions：命中的迁到新实体，未命中的保留在目标
      const pairs = s.mentionPairs(1000)
      assert.ok(pairs.some(p => p.entityId === restored.id && p.chunkId === c2))
      assert.ok(pairs.some(p => p.entityId === targetId && p.chunkId === c1))
      // 关系/证据保守保留在目标（不伪造归属）
      const rel = s.allRelations().find(r => r.srcId === targetId)
      assert.ok(rel !== undefined && rel.dstId === s.getEntity('库存服务')!.id)
      // FTS：新实体按展示名可召回；目标 FTS 行已重建（不再含该别名）
      assert.ok(s.findEntitiesByLexical(['Order Service'], 5).some(h => h.entity.id === restored.id))
      assert.ok(!s.findEntitiesByLexical(['Order Service'], 5).some(h => h.entity.id === targetId))
      assert.ok(s.findEntitiesByLexical(['ordersvc'], 5).some(h => h.entity.id === targetId))
      // lineage：迁移 mention 所在来源 → 新实体；目标 lineage 不丢
      assert.ok(s.sourceDerived(src2.id)!.entities.some(e => e.id === restored.id))
      assert.ok(s.sourceDerived(src1.id)!.entities.some(e => e.id === targetId))
      // 度数：目标保留 uses 关系度 1，新实体 0
      assert.equal(s.getEntityById(targetId)!.degree, 1)
      // 审计：原行标记 split_at / canSplit=false；新行 rule=norm-split
      const autoAfter = s.listMergeAudit().find(a => a.id === auto.id)!
      assert.ok(autoAfter.splitAt !== null)
      assert.equal(autoAfter.canSplit, false)
      const splitAudit = s.listMergeAudit().find(a => a.rule === 'norm-split')!
      assert.equal(splitAudit.sourceId, restored.id)
      assert.equal(splitAudit.targetId, targetId)
      // 错误边界与幂等
      assert.throws(() => s.splitAutoMerge(splitAudit.id), /SPLIT_NOT_AUTO_MERGE/)
      assert.throws(() => s.splitAutoMerge(auto.id), /SPLIT_ALREADY_DONE/)
      assert.throws(() => s.splitAutoMerge(999999), /SPLIT_NOT_FOUND/)
      assert.throws(() => s.splitAutoMerge(0), /INVALID_SPLIT/)
      // 别名被移除后再拆另一条同类审计 → 保守拒绝
      s.applyExtraction(delta(src1.id, c1, [{ normName: 'ordersvc', name: 'Order-Svc', type: 'module' as const, description: null, confidence: 0.8 }]))
      const auto2 = s.listMergeAudit().find(a => a.rule === 'norm-name' && a.canSplit)!
      s.removeAlias(targetId, 'Order-Svc', 'user')
      assert.throws(() => s.splitAutoMerge(auto2.id), /SPLIT_SOURCE_MISSING/)
      // 拆分后可再手动合并并撤销（既有流程不受破坏）
      const rem = s.mergeEntities(restored.id, targetId)
      assert.equal(rem.audit.rule, 'manual-merge')
      assert.ok(s.aliasesOf(targetId).includes('Order Service'))
      const undone = s.undoMerge(rem.audit.id)
      assert.ok(undone.restored.some(e => e.id === restored.id))
      assert.ok(s.getEntityById(restored.id))
    } finally { s.close(); rmSync(d, { recursive: true, force: true }) }
  })

  test('旧库无快照：snapshot_json 为空也能拆（按 mentions/原文重建）；新自动归并行的轻量快照不被图变更清空', async () => {
    const d = mkdtempSync(join(tmpdir(), 'graphrag-split-old-'))
    const s = new SqliteGraphStore(join(d, 'old.db'))
    try {
      const src = s.upsertSource({ path: 'o.md', absPath: '/ws/o.md', contentHash: 'ho', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [chunk(0, 'OrderSvc 出现')])
      const cid = s.getChunks(src.id)[0]!.id
      s.applyExtraction(delta(src.id, cid, [
        { normName: 'ordersvc', name: 'OrderSvc', type: 'module' as const, description: null, confidence: 0.8 },
      ], [], [{ normName: 'ordersvc', spanStart: 0, spanEnd: 8 }]))
      s.applyExtraction(delta(src.id, cid, [
        { normName: 'ordersvc', name: 'Order Service', type: 'module' as const, description: null, confidence: 0.8 },
      ]))
      const { DatabaseSync } = await import('node:sqlite')
      const readAudit = (): Array<Record<string, unknown>> => {
        const raw = new DatabaseSync(join(d, 'old.db'))
        try {
          raw.exec('PRAGMA busy_timeout = 5000')
          return raw.prepare('SELECT rule, snapshot_json, split_at FROM entity_merge_audit ORDER BY id DESC').all() as Array<Record<string, unknown>>
        } finally { raw.close() }
      }
      // 模拟旧库：清空自动归并行快照（无 before 快照）
      const raw1 = new DatabaseSync(join(d, 'old.db'))
      raw1.exec("UPDATE entity_merge_audit SET snapshot_json = NULL WHERE rule = 'norm-name'")
      raw1.close()
      s.close()
      const s2 = new SqliteGraphStore(join(d, 'old.db'))
      try {
        const auto = s2.listMergeAudit().find(a => a.rule === 'norm-name')!
        assert.equal(auto.canSplit, true)
        const split = s2.splitAutoMerge(auto.id)
        assert.equal(split.restored.name, 'Order Service')
        // 新写入的自动归并行带轻量快照；后续图变更不清空（仅 manual-merge 快照失效）
        s2.applyExtraction(delta(src.id, cid, [
          { normName: 'ordersvc', name: 'Order.Svc', type: 'module' as const, description: null, confidence: 0.8 },
        ]))
        const rows = readAudit()
        const newer = rows.find(r => r.rule === 'norm-name' && r.split_at === null)!
        assert.ok(typeof newer.snapshot_json === 'string' && newer.snapshot_json.includes('norm-merge'))
      } finally { s2.close() }
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
})
