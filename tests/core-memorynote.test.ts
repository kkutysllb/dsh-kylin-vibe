/** 记忆笔记（P2 受控写入）store 状态机/隔离/合入测试。
 *
 * 铁律：pending 绝不进检索（FTS/chunks）；approve 落受控来源 state='note'
 * + 单 chunk + FTS（可被 local 检索，path=memory-note://<id>）；reject 不落任何行；
 * 状态机只允许 pending 一次复核；memory-note:// 虚拟路径不被 diff 判删。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { MEMORY_NOTE_PATH_PREFIX, SqliteGraphStore } from '../src/core/graphstore.ts'
import { diffAgainstIndex } from '../src/core/scanner.ts'
import { searchLocal } from '../src/core/search.ts'

let dir: string
let store: SqliteGraphStore

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-memnote-'))
  store = new SqliteGraphStore(join(dir, 'g.db'))
})

after(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('memory_note 状态机与检索隔离', () => {
  test('addMemoryNote → pending，不产生 source/chunk/FTS（pending 不进检索）', () => {
    const row = store.addMemoryNote({
      id: 'n-1', title: '依赖结论', note: '网关服务依赖监控平台的告警聚合。',
      tags: ['依赖'], evidence: 'docs/a.md#L1', sourceRef: 'docs/a.md', createdAt: 1000,
    })
    assert.equal(row.status, 'pending')
    assert.deepEqual(row.tags, ['依赖'])
    assert.equal(store.listSources().length, 0, 'pending 不落 source')
    assert.equal(store.searchChunks(['网关服务'], 10).length, 0, 'pending 不进 FTS')
    assert.equal(store.listMemoryNotes('pending').length, 1)
  })

  test('approve：落受控来源 + chunk + FTS，可被 local 检索并带 path/lines；source state=note', () => {
    const approved = store.reviewMemoryNote('n-1', 'approve', { actor: 'tester' })
    assert.equal(approved.status, 'approved')
    assert.equal(approved.reviewActor, 'tester')
    assert.ok(approved.sourceId !== null && approved.chunkId !== null)
    const src = store.getSource(MEMORY_NOTE_PATH_PREFIX + 'n-1')
    assert.ok(src !== null)
    assert.equal(src.state, 'note')
    const chunk = store.getChunkById(approved.chunkId as number)
    assert.ok(chunk !== null)
    assert.equal(chunk.sourcePath, MEMORY_NOTE_PATH_PREFIX + 'n-1')
    assert.equal(chunk.startLine, 1)
    assert.ok(chunk.endLine >= 1)
    const hits = store.searchChunks(['网关服务'], 10)
    assert.equal(hits.length, 1, '合入后 FTS 可检索')
    const pack = searchLocal(store, '网关服务和监控平台的关系', { seedLimit: 5 })
    assert.ok(pack.chunks.some(c => c.path === MEMORY_NOTE_PATH_PREFIX + 'n-1'), 'local 检索证据包含笔记 chunk')
  })

  test('状态机：重复复核 → NOTE_ALREADY_REVIEWED；未知 id → NOTE_NOT_FOUND', () => {
    assert.throws(() => store.reviewMemoryNote('n-1', 'approve', { actor: 'x' }), /NOTE_ALREADY_REVIEWED/)
    assert.throws(() => store.reviewMemoryNote('n-1', 'reject', { actor: 'x' }), /NOTE_ALREADY_REVIEWED/)
    assert.throws(() => store.reviewMemoryNote('nope', 'approve', { actor: 'x' }), /NOTE_NOT_FOUND/)
  })

  test('reject：只改状态，不落任何来源/chunk（拒绝不留污染）', () => {
    store.addMemoryNote({ id: 'n-2', title: '猜测', note: '未经证实的猜测内容。', tags: [], evidence: null, sourceRef: null, createdAt: 2000 })
    const rejected = store.reviewMemoryNote('n-2', 'reject', { actor: 'tester', reason: '证据不足' })
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.reviewReason, '证据不足')
    assert.equal(rejected.sourceId, null)
    assert.equal(store.listSources().length, 1, '拒绝后仍只有 n-1 的受控来源')
    assert.equal(store.listMemoryNotes('pending').length, 0)
  })

  test('迁移幂等：重开库数据与 schema_version=4 保持', () => {
    const again = new SqliteGraphStore(join(dir, 'g.db'))
    assert.equal(again.meta('schema_version'), '4')
    assert.equal(again.listMemoryNotes().length, 2)
    assert.equal(again.getSource(MEMORY_NOTE_PATH_PREFIX + 'n-1')?.state, 'note')
    again.close()
  })

  test('scanner diff：memory-note:// 虚拟来源绝不判 removed（不被增量索引回收）', () => {
    const notePath = MEMORY_NOTE_PATH_PREFIX + 'n-1'
    const diff = diffAgainstIndex(
      [{ path: 'docs/a.md', absPath: '/docs/a.md', contentHash: 'h1', sizeBytes: 10, mtimeMs: 1 }],
      [
        { path: 'docs/a.md', contentHash: 'h1', state: 'merged' },
        { path: notePath, contentHash: 'h', state: 'note' },
      ],
    )
    assert.deepEqual(diff.removed, [], '笔记来源不进 removed 删除集')
    assert.deepEqual(diff.added, [])
  })
})
