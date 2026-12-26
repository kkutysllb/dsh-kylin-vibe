/** Client bundle 契约测试：模块表装载 + inject 导出 + slots 注册（0207 §3）。
 * 用 node:test + 模拟 __ModuleLoader__ 壳，react 从本包 node_modules 解析。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createKbRuntime } from '../src/client/runtime.ts'
import { createHostBridge } from '../src/client/bridge.ts'
import { dictionaries, en, NS, zh } from '../src/client/locales.ts'
import { PROACTIVE_MODE_ORDER } from '../src/client/proactive-options.ts'
import { installStyles } from '../src/client/styles.ts'

test('runtime：快照轮询 + 动作刷新（RPC 桩）', async () => {
  const calls: { endpoint: string; payload: unknown }[] = []
  let snapshot = { kbs: [{ id: 'kb1', name: '冒烟库', roots: ['/tmp'], description: null, managed: 'user', createdAt: 1, lastIndexedAt: null, progress: null }] }
  const runtime = createKbRuntime({
    bridge: createHostBridge({}),
    t: (key: string) => key,
    rpc: { call: async (_channel, endpoint, payload) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'snapshot') return { ok: true, value: snapshot }
      if (endpoint === 'createKb') { snapshot = { kbs: [...snapshot.kbs, { id: 'kb2', name: '新库', roots: ['/x'], description: null, managed: 'user', createdAt: 2, lastIndexedAt: null, progress: null }] }; return { ok: true, value: { id: 'kb2' } } }
      if (endpoint === 'index') return { ok: true, value: { started: true } }
      if (endpoint === 'exportOkf') return { ok: true, value: { outDir: '/tmp/okf-out', stats: { files: 5 } } }
      return { ok: false, error: { code: 'not-found', message: 'unknown' } }
    } },
  })
  await runtime.refresh()
  const s1 = runtime.source.getSnapshot()
  assert.equal(s1.phase, 'ready')
  assert.equal(s1.snapshot?.kbs.length, 1)
  await runtime.create({ name: '新库', roots: ['/x'] })
  assert.equal(runtime.source.getSnapshot().snapshot?.kbs.length, 2)
  await runtime.startIndex('kb2')
  assert.ok(calls.some(c => c.endpoint === 'index'))
  await runtime.exportOkf('kb1')
  assert.ok(calls.some(c => c.endpoint === 'exportOkf' && (c.payload as { id?: string }).id === 'kb1'))
  assert.ok(runtime.notice.getSnapshot()?.includes('noticeOkfExported') ?? false, '导出成功应将路径/文件数提示给用户')
  // 错误信封 → notice
  await runtime.remove('missing').catch(() => {})
  assert.ok(runtime.notice.getSnapshot()?.includes('noticeKbDeleteFailed') ?? false, 'notice 应携带失败文案（经词典 key 本地化）')
})

test('runtime：RPC 失败 → error 相位', async () => {
  const runtime = createKbRuntime({ bridge: createHostBridge({}), t: (key: string) => key, rpc: { call: async () => { throw new Error('channel dead') } } })
  await runtime.refresh()
  assert.equal(runtime.source.getSnapshot().phase, 'error')
  assert.match(runtime.source.getSnapshot().error ?? '', /channel dead/)
})

test('styles：返回清理函数（DOM 缺席环境跳过）', () => {
  if (typeof document === 'undefined') return
  const dispose = installStyles()
  assert.equal(typeof dispose, 'function')
  dispose()
})

test('styles：幂等注入（同一 id 不重复落 <style>）', () => {
  if (typeof document === 'undefined') return
  const d1 = installStyles()
  const d2 = installStyles()
  assert.equal(document.querySelectorAll('style#ky-graphrag-styles').length, 1)
  d1()
  d2()
})

test('locales：zh/en 键完全对齐 + NS 命名空间 + 占位符一致', () => {
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(enKeys, zhKeys)
  assert.ok(Object.values({ ...zh, ...en }).every(v => typeof v === 'string' && v.length > 0))
  assert.match(NS, /^[A-Za-z]+$/)
  // 占位符集合必须逐键一致（{name} 这类参数漏译会在运行时露出花括号原文）
  for (const key of Object.keys(zh) as (keyof typeof zh)[]) {
    const ph = (s: string) => new Set(s.match(/\{(\w+)\}/g) ?? [])
    assert.deepEqual(ph(en[key]), ph(zh[key]), `占位符不一致: ${key}`)
  }
  assert.equal(Object.keys(dictionaries).sort().join(','), 'en,zh')
  // 0307 拍板后：无已保存设置时默认 evidence；面板仍按 off → evidence（推荐）→ hint（轻量：位置+≤280 字摘要）
  assert.deepEqual([...PROACTIVE_MODE_ORDER], ['off', 'evidence', 'hint'])
  assert.ok(zh.proactiveMode_evidence.includes('推荐') && en.proactiveMode_evidence.toLowerCase().includes('recommended'))
  assert.ok(zh.proactiveDesc.includes('推荐') && en.proactiveDesc.toLowerCase().includes('recommended'))
  assert.ok(!zh.proactiveMode_hint.includes('推荐') && !en.proactiveMode_hint.toLowerCase().includes('recommend'))
  assert.ok(zh.proactiveMode_hint.includes('轻量') && en.proactiveMode_hint.toLowerCase().includes('light'))
  assert.ok(zh.proactiveDesc.includes('280') && en.proactiveDesc.includes('280'), '说明应写明轻量提示 1 段 ≤280 字摘要')
  assert.ok(zh.proactiveDesc.includes('默认开启') && en.proactiveDesc.toLowerCase().includes('on by default'), '说明应写明默认开启')
  assert.ok(zh.proactiveNone.includes('默认开启') && en.proactiveNone.toLowerCase().includes('by default'), '空状态应说明默认开启')
})

test('runtime v0.2：setProactive 写入设置并刷新快照（mode / disabledKbIds）', async () => {
  const calls: { endpoint: string; payload: unknown }[] = []
  let proactive = {
    settings: { mode: 'off', disabledKbIds: [] as string[] },
    last: null as null | { results: number },
    recent: [],
    totals: { attempts: 0, withResults: 0, hints: 0, evidence: 0 },
  }
  const runtime = createKbRuntime({
    bridge: createHostBridge({}),
    t: (key: string) => key,
    rpc: { call: async (_channel, endpoint, payload) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'snapshot') return { ok: true, value: { kbs: [], proactive } }
      if (endpoint === 'setProactive') {
        const p = payload as { mode?: 'off' | 'hint' | 'evidence'; disabledKbIds?: string[] }
        proactive = { ...proactive, settings: { mode: p.mode ?? proactive.settings.mode, disabledKbIds: p.disabledKbIds ?? proactive.settings.disabledKbIds } }
        return { ok: true, value: proactive }
      }
      return { ok: false, error: { code: 'not-found', message: 'unknown' } }
    } },
  })
  await runtime.refresh()
  assert.equal(runtime.source.getSnapshot().snapshot?.proactive?.settings.mode, 'off')
  await runtime.setProactive({ mode: 'hint', disabledKbIds: ['kb1'] })
  assert.ok(calls.some(c => c.endpoint === 'setProactive' && JSON.stringify(c.payload) === JSON.stringify({ mode: 'hint', disabledKbIds: ['kb1'] })))
  assert.equal(calls.filter(c => c.endpoint === 'snapshot').length, 2, '写入后应刷新快照')
  assert.equal(runtime.source.getSnapshot().snapshot?.proactive?.settings.mode, 'hint')
  assert.deepEqual(runtime.source.getSnapshot().snapshot?.proactive?.settings.disabledKbIds, ['kb1'])
  assert.ok(runtime.notice.getSnapshot()?.includes('noticeProactiveSaved') ?? false)
})
