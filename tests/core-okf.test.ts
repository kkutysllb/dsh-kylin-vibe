/** P2 OKF/Markdown 只读导出构建器（0309 后第二切片）。 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../src/core/graphstore.ts'
import { buildOkfBundle } from '../src/core/okf.ts'

const chunkAt = (startLine: number, endLine: number, text: string): ChunkInput => ({
  ordinal: 0, startLine, endLine, startCol: 0, endCol: text.length, text, tokenEst: 10,
})

test('buildOkfBundle：实体/社区/事实表/索引、frontmatter 来源/置信度/别名/有效期占位，只读无副作用', () => {
  const dir = mkdtempSync(join(tmpdir(), 'graphrag-okf-'))
  const store = new SqliteGraphStore(join(dir, 'okf.db'))
  try {
    const src = store.upsertSource({ path: 'docs/design.md', absPath: '/ws/docs/design.md', contentHash: 'h-okf', sizeBytes: 42, mtimeMs: 1 })
    store.replaceChunks(src.id, [chunkAt(5, 9, 'Order Service 使用 库存服务；订单编排。')])
    const chunkId = store.getChunks(src.id)[0]!.id
    const delta: ExtractionDelta = {
      sourceId: src.id, chunkId,
      entities: [
        { normName: 'orderservice', name: 'Order Service', type: 'module', description: '订单编排（二手描述）', confidence: 0.8 },
        { normName: '库存服务', name: '库存服务', type: 'module', description: null, confidence: 0.8 },
        { normName: '孤立节点', name: '孤立节点', type: 'concept', description: null, confidence: 0.5 },
      ],
      relations: [{ srcNorm: 'orderservice', dstNorm: '库存服务', type: 'uses', description: null, confidence: 0.9 }],
      mentions: [
        { normName: 'orderservice', spanStart: 0, spanEnd: 13 },
        { normName: '库存服务', spanStart: 18, spanEnd: 22 },
      ],
    }
    store.applyExtraction(delta)
    const order = store.getEntity('orderservice')!
    const inv = store.getEntity('库存服务')!
    const cid = store.putCommunity({ level: 0, label: 1, fingerprint: 'fp-okf', memberCount: 2 })
    store.assignCommunity(order.id, cid)
    store.assignCommunity(inv.id, cid)
    store.putSummary({ communityId: cid, summary: '订单与库存协作（LLM 摘要，二手）', entitiesTop: ['Order Service', '库存服务'], fingerprintAt: 'fp-okf' })
    const before = store.counts()
    const t = Date.UTC(2026, 11, 26, 4, 0, 0)
    const bundle = buildOkfBundle(store, '导出库', t)
    assert.equal(bundle.format, 'okf-markdown-v1')
    assert.equal(bundle.kbName, '导出库')
    assert.equal(bundle.generatedAt, t)
    assert.deepEqual(bundle.warnings, [])
    assert.equal(bundle.stats.entities, 3)
    assert.equal(bundle.stats.relations, 1)
    assert.equal(bundle.stats.communities, 1)
    assert.equal(bundle.stats.files, 6)
    const byPath = new Map(bundle.files.map(f => [f.path, f.content]))
    assert.ok(byPath.has('index.md') && byPath.has('relations.md'))
    assert.ok([...byPath.keys()].some(p => /^entities\/1-Order-Service\.md$/.test(p)))
    assert.ok([...byPath.keys()].some(p => /^communities\/community-\d+\.md$/.test(p)))
    assert.equal([...byPath.keys()].filter(p => p.startsWith('entities/')).length, 3)

    const index = byPath.get('index.md')!
    assert.match(index, /^---\n/)
    assert.ok(index.includes('type: "index"') && index.includes('kb: "导出库"'))
    assert.ok(index.includes('validity: {"from":null,"to":null,"asOf":null'))
    assert.ok(index.includes('OKF/Markdown 导出') && index.includes('OKF/Markdown 只读导出快照'.replace('只读导出快照', '导出')))
    assert.ok(index.includes('[Order Service](entities/1-Order-Service.md)'))
    assert.ok(index.includes('relations.md'))

    const ent = byPath.get('entities/1-Order-Service.md')!
    assert.ok(ent.includes('type: "entity"') && ent.includes('name: "Order Service"') && ent.includes('entity_type: "module"'))
    assert.ok(ent.includes('aliases: ["Order Service"]'), '别名来自 entity_alias')
    assert.ok(ent.includes('confidence: null'), '实体无独立置信度')
    assert.ok(ent.includes('validity: {"from":null,"to":null,"asOf":null,"status":"untracked'))
    assert.ok(ent.includes('sources: [{"path":"docs/design.md","lines":"5-9"}]'), '来源 path:lines')
    assert.ok(ent.includes('docs/design.md:5-9') && ent.includes('使用'))
    assert.ok(ent.includes('→') && ent.includes('uses') && ent.includes('confidence 0.90'))
    assert.ok(ent.includes('订单编排（二手描述）'))
    assert.ok(ent.includes('Community ' + cid))

    const comm = byPath.get('communities/community-' + cid + '.md')!
    assert.ok(comm.includes('type: "community"') && comm.includes('member_count: 2'))
    assert.ok(comm.includes('订单与库存协作（LLM 摘要，二手）'))
    assert.ok(comm.includes('LLM') && comm.includes('二手'))
    assert.ok(comm.includes('sources: [{"path":"docs/design.md","lines":"5-9"}]'))
    assert.ok(comm.includes('aliases: []') && comm.includes('validity: {"from":null'))

    const rel = byPath.get('relations.md')!
    assert.ok(rel.includes('type: "relation-index"') && rel.includes('count: 1'))
    assert.ok(rel.includes('| 1 | [Order Service](entities/1-Order-Service.md) | uses | [库存服务](entities/2-库存服务.md) | 1 | 0.90 | no | docs/design.md:5-9 |'))
    assert.ok(rel.includes('validity: {"from":null'))
    assert.deepEqual(store.counts(), before, '导出不得修改图谱')
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('buildOkfBundle：空图谱仅 index/relations 并带警告', () => {
  const dir = mkdtempSync(join(tmpdir(), 'graphrag-okf-empty-'))
  const store = new SqliteGraphStore(join(dir, 'e.db'))
  try {
    const bundle = buildOkfBundle(store, '空库', 1700000000000)
    assert.deepEqual(bundle.stats, { entities: 0, relations: 0, communities: 0, files: 2, bytes: bundle.stats.bytes })
    assert.ok(bundle.warnings.some(w => w.includes('图谱为空')))
    assert.deepEqual(bundle.files.map(f => f.path), ['index.md', 'relations.md'])
    assert.ok(bundle.files[0]!.content.includes('## 警告') && bundle.files[0]!.content.includes('空库'))
    assert.ok(bundle.stats.bytes > 0)
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})
