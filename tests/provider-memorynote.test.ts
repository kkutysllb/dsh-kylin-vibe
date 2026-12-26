/** P2 受控写入（graphrag_remember）provider/RPC 往返测试。
 *
 * 覆盖：rememberNote 只落 pending（检索隔离）；approveNote 合入后 query(local)
 * 可命中笔记 chunk（path+lines）；rejectNote 不落任何来源；错误码
 * NOTE_NOT_FOUND/NOTE_ALREADY_REVIEWED；RPC 端点 listPendingNotes/approveNote/
 * rejectNote 与非法参数。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { handleKbRpc } from '../src/rpc.ts'
import { clampConfig, LocalGraphRagProvider } from '../src/provider.ts'
import type { LlmCompleter } from '../src/core/extractor.ts'
import type { GraphRagProvider } from '../src/index.ts'

const KNOWN = ['网关服务', '监控平台']
function oracleLlm(calls: { n: number }): LlmCompleter {
  return {
    complete: async (_sys, user) => {
      calls.n++
      const found = KNOWN.filter(n => user.includes(n))
      return JSON.stringify({
        entities: found.map(n => ({ n, t: 'module', d: null, c: 0.8 })),
        relations: found.length >= 2 ? [{ s: found[0]!, r: 'uses', o: found[1]!, d: null, c: 0.8 }] : [],
      })
    },
  }
}

let dir: string
let provider: LocalGraphRagProvider
let kbId = ''
const calls = { n: 0 }
const resolve = (): GraphRagProvider => provider as unknown as GraphRagProvider

async function rpc(endpoint: string, payload: Record<string, unknown>): Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string } }> {
  return await handleKbRpc(resolve, endpoint, payload, new AbortController().signal) as never
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-remember-'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'a.md'), '网关服务使用监控平台完成告警汇聚。\n')
  provider = new LocalGraphRagProvider(
    clampConfig({ dataDir: join(dir, 'data'), roots: [dir] }),
    { ctx: null, llm: oracleLlm(calls) },
  )
  const kb = provider.createKb({ name: 'remember-测试库', roots: [dir] })
  kbId = kb.id
  await provider.index({ id: kbId }, {}, new AbortController().signal)
})

after(() => {
  provider.dispose()
  rmSync(dir, { recursive: true, force: true })
})

describe('受控写入 provider 方法', () => {
  test('rememberNote → pending；不进 listKnowledge、query 检索不到', async () => {
    const written = provider.rememberNote({ id: kbId }, {
      note: '结论：告警汇聚链路是 网关服务 → 监控平台。',
      title: '告警链路结论', tags: ['告警'], sourceRef: 'docs/a.md',
    })
    assert.equal(written.status, 'pending')
    assert.equal(written.kb, 'remember-测试库')
    const pending = provider.listPendingNotes({ id: kbId })
    assert.equal(pending.length, 1)
    assert.equal(pending[0]!.title, '告警链路结论')
    // 隔离：合入前来源清单无笔记、local 检索无该结论
    assert.equal(provider.listKnowledge({ id: kbId }).some(s => s.path.startsWith('memory-note://')), false)
    const pack = await provider.query({ id: kbId }, { question: '告警汇聚链路是 什么', mode: 'local' })
    assert.equal(pack.chunks.some(c => c.path.startsWith('memory-note://')), false)
  })

  test('approveNote → 合入受控来源，query(local) 可检索并带 path+lines', async () => {
    const pending = provider.listPendingNotes({ id: kbId })
    const approved = provider.approveNote({ id: kbId }, pending[0]!.id)
    assert.equal(approved.status, 'approved')
    assert.ok(approved.sourcePath !== null && approved.sourcePath.startsWith('memory-note://'))
    assert.equal(provider.listPendingNotes({ id: kbId }).length, 0)
    const pack = await provider.query({ id: kbId }, { question: '告警汇聚链路', mode: 'local' })
    const hit = pack.chunks.find(c => c.path.startsWith('memory-note://'))
    assert.ok(hit !== undefined, '合入后笔记可被 local 检索')
    assert.match(hit.lines, /^\d+-\d+$/, '证据带 path+lines')
    // 不污染抽取：图谱实体仍只有原文抽取的两个（笔记不产生 mention/实体）
    const status = await provider.status({ id: kbId })
    assert.equal(status.graph.entities, 2)
  })

  test('rejectNote → 状态 rejected，不落来源；重复复核报错', () => {
    const w = provider.rememberNote({ id: kbId }, { note: '一条会被拒绝的猜测。' })
    const rejected = provider.rejectNote({ id: kbId }, w.noteId, '证据不足')
    assert.equal(rejected.status, 'rejected')
    assert.equal(provider.listKnowledge({ id: kbId }).some(s => s.path === rejected.sourcePath), false)
    assert.throws(() => provider.approveNote({ id: kbId }, w.noteId), /NOTE_ALREADY_REVIEWED/)
    assert.throws(() => provider.approveNote({ id: kbId }, 'missing-id'), /NOTE_NOT_FOUND/)
  })
})

describe('受控写入 RPC 往返', () => {
  test('listPendingNotes / approveNote / rejectNote 与错误信封', async () => {
    const w = provider.rememberNote({ id: kbId }, { note: 'RPC 往返验证笔记。' })
    const listed = await rpc('listPendingNotes', { id: kbId })
    assert.equal(listed.ok, true)
    assert.ok((listed.value as { id: string }[]).some(n => n.id === w.noteId))
    const bad = await rpc('listPendingNotes', { id: 42 })
    assert.equal(bad.ok, false)
    assert.equal(bad.error?.code, 'INVALID')
    const approved = await rpc('approveNote', { id: kbId, noteId: w.noteId })
    assert.equal(approved.ok, true)
    const again = await rpc('approveNote', { id: kbId, noteId: w.noteId })
    assert.equal(again.ok, false)
    assert.equal(again.error?.code, 'NOTE_ALREADY_REVIEWED')
    const missing = await rpc('rejectNote', { id: kbId, noteId: 'ghost' })
    assert.equal(missing.ok, false)
    assert.equal(missing.error?.code, 'NOTE_NOT_FOUND')
    const w2 = provider.rememberNote({ id: kbId }, { note: 'RPC 拒绝验证。' })
    const rejected = await rpc('rejectNote', { id: kbId, noteId: w2.noteId, reason: '不成立' })
    assert.equal(rejected.ok, true)
    assert.equal((rejected.value as { status: string }).status, 'rejected')
  })
})
