import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../src/core/graphstore.ts'
import { shortCjkTerms } from '../src/core/lexical.ts'

let dir: string
let store: SqliteGraphStore

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-store-lexical-'))
  store = new SqliteGraphStore(join(dir, 'test.db'))
})

after(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const chunk = (ordinal: number, text: string): ChunkInput => ({
  ordinal, startLine: 1, endLine: 2, startCol: 0, endCol: 10, text, tokenEst: 8,
})

function seedFile(path: string, text: string): { sourceId: number; chunkId: number } {
  const src = store.upsertSource({ path, absPath: `/ws/${path}`, contentHash: `h-${path}`, sizeBytes: 100, mtimeMs: 1 })
  store.replaceChunks(src.id, [chunk(0, text)])
  const chunks = store.getChunks(src.id)
  return { sourceId: src.id, chunkId: chunks[0]!.id }
}

function delta(sourceId: number, chunkId: number,
  entities: ExtractionDelta['entities']): ExtractionDelta {
  return { sourceId, chunkId, entities, relations: [], mentions: [] }
}

describe('实体短词 LIKE 兜底（0302 F5）', () => {
  test('2 字实体名 terms=[] shorts=[梯度] 可召回；LIKE 命中排在 FTS 之后', () => {
    const { sourceId, chunkId } = seedFile('grad.md', '梯度下降优化器说明')
    store.applyExtraction(delta(sourceId, chunkId, [
      { normName: '梯度', name: '梯度', type: 'concept', description: '优化器', confidence: 0.8 },
    ]))

    // 无 FTS 词：仅 shorts 也能召回
    const byShort = store.findEntitiesByLexical([], 5, shortCjkTerms('梯度'))
    assert.equal(byShort.length, 1)
    assert.equal(byShort[0]!.entity.name, '梯度')

    // FTS + shorts 并存：LIKE 命中排在 FTS 命中之后
    const { sourceId: s2, chunkId: c2 } = seedFile('mix.md', '订单服务的流转说明')
    store.applyExtraction(delta(s2, c2, [
      { normName: '订单服务', name: '订单服务', type: 'module', description: null, confidence: 0.8 },
    ]))
    const mixed = store.findEntitiesByLexical(['订单服'], 5, shortCjkTerms('梯度'))
    assert.ok(mixed.length >= 2)
    assert.equal(mixed[0]!.entity.name, '订单服务')
    assert.equal(mixed.find(h => h.entity.name === '梯度')?.score, 0)
  })

  test('searchEntityCards：terms 为空时 shorts 兜底', () => {
    const cards = store.searchEntityCards([], 5, shortCjkTerms('梯度'))
    assert.ok(cards.some(c => c.name === '梯度'))
  })
})