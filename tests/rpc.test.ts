/** RPC 通道注册回归测试（0.1.5：热安装不得依赖 apply 时的 provider 顺序）。
 *
 * 背景（用户上报）：插件在运行中的 profile 热安装后，面板报
 * `transport failure for /dsh-kylin-vibe/snapshot: HTTP 405`，必须重启宿主
 * 才恢复。根因：rpc 行在 apply 时一次性 resolve provider，热装时 provider 行
 * 与 rpc 行同批启动、顺序不保证，provider 尚未注册就永久放弃注册路由——请求
 * 落到 SPA fallback（GET/HEAD 之外一律 405）。修复：路由无条件注册，provider
 * 每次请求惰性解析。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type { Context } from '@deepseek-ai/cordis'

import { GraphRagServiceImpl, type GraphRagProvider } from '../src/index.ts'
import { apply, handleKbRpc, RPC_CHANNEL } from '../src/rpc.ts'

// ── 宿主桩：webServer.register 捕获路由，connection 围栏放行 ────────────────

interface Route {
  readonly kind: string
  readonly path: string
  readonly handler: (req: unknown, res: unknown) => void
}

interface HostStub {
  readonly ctx: Context
  readonly routes: Route[]
}

function hostStub(service: GraphRagServiceImpl): HostStub {
  const routes: Route[] = []
  const ctx = {
    effect(fn: () => unknown): () => void {
      const value = fn()
      return typeof value === 'function' ? value as () => void : () => {}
    },
    logger: { warn: (_message: string) => {} },
    graphrag: service,
    connection: { requestRejection: () => undefined },
    webServer: {
      register(route: Route): () => void {
        routes.push(route)
        return () => {
          const at = routes.indexOf(route)
          if (at !== -1) routes.splice(at, 1)
        }
      },
    },
  }
  return { ctx: ctx as unknown as Context, routes }
}

function fakeProvider(): GraphRagProvider {
  return {
    id: 'fake',
    listKbs: () => [],
  } as unknown as GraphRagProvider
}

// ── HTTP 桩 ─────────────────────────────────────────────────────────────────

interface FakeResponse {
  statusCode: number
  headers: Record<string, string>
  body: string
  writableEnded: boolean
  writeHead(status: number, headers?: Record<string, string>): FakeResponse
  end(chunk?: string): void
  on(): FakeResponse
  destroy(): void
}

function request(method: string, path: string, body?: unknown): unknown {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    url: path,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function response(): FakeResponse {
  const res: FakeResponse = {
    statusCode: 0,
    headers: {},
    body: '',
    writableEnded: false,
    writeHead(status: number, headers?: Record<string, string>): FakeResponse {
      res.statusCode = status
      Object.assign(res.headers, headers ?? {})
      return res
    },
    end(chunk?: string): void {
      if (chunk !== undefined) res.body += chunk
      res.writableEnded = true
    },
    on(): FakeResponse { return res },
    destroy(): void { res.writableEnded = true },
  }
  return res
}

/** 等 handler 把响应写完（serveRpcRequest 是 void 启动的异步函数）。 */
async function settle(res: FakeResponse): Promise<void> {
  for (let i = 0; i < 200 && !res.writableEnded; i++) {
    await new Promise(resolve => { setTimeout(resolve, 1) })
  }
}

function envelope(method: string, payload: unknown = {}): unknown {
  return { type: 'client-request', rpcId: 'test-1', method, payload }
}

describe('rpc 响应兜底（v0.1.11）', () => {
  test('handler 在 reply 前抛错 → 500 JSON 信封，而不是让连接层报 invalid server-response', async () => {
    const service = new GraphRagServiceImpl()
    service.register(fakeProvider())
    const host = hostStub(service)
    ;(host.ctx as unknown as { connection: unknown }).connection = { requestRejection: () => { throw new Error('fence exploded') } }
    await apply(host.ctx)
    const res = response()
    host.routes[0]!.handler(request('POST', `${RPC_CHANNEL}/snapshot`, envelope('snapshot')), res)
    await settle(res)
    assert.equal(res.statusCode, 500)
    const body = JSON.parse(res.body) as { type: string; rpcId: string; result: { ok: boolean; error: { code: string; message: string } } }
    assert.equal(body.type, 'server-response')
    assert.equal(body.rpcId, 'internal-error')
    assert.equal(body.result.ok, false)
    assert.equal(body.result.error.code, 'internal')
    assert.match(body.result.error.message, /fence exploded/)
  })

  test('结果里漏出 BigInt → 序列化为数字（此前 JSON.stringify 抛错、body 为空）', async () => {
    const service = new GraphRagServiceImpl()
    service.register({
      id: 'fake',
      listKbs: () => [{ id: 'kb', name: 'x', roots: [], description: null, managed: 'user', createdAt: 1n, lastIndexedAt: null }],
      status: async () => ({ files: { indexed: 0, stale: 0, quarantined: 0 }, graph: { entities: 0, relations: 0, communities: 0 } }),
      progress: () => null,
    } as unknown as GraphRagProvider)
    const host = hostStub(service)
    await apply(host.ctx)
    const res = response()
    host.routes[0]!.handler(request('POST', `${RPC_CHANNEL}/snapshot`, envelope('snapshot')), res)
    await settle(res)
    assert.equal(res.statusCode, 200)
    assert.ok(res.body.includes('"createdAt":1'), res.body)
  })
})

// ── 用例 ────────────────────────────────────────────────────────────────────

describe('rpc channel registration', () => {
  test('热安装序：provider 尚未注册时 apply 仍注册路由（旧实现返回 405 的根因）', async () => {
    const service = new GraphRagServiceImpl()
    const host = hostStub(service)

    apply(host.ctx)

    const route = host.routes.find(entry => entry.path === RPC_CHANNEL)
    assert.ok(route, 'apply 必须无条件注册 /dsh-kylin-vibe 路由')
    assert.equal(route.kind, 'prefix')

    // provider 行稍后 apply：路由已在，请求随即可用（面板轮询下轮即恢复）。
    service.register(fakeProvider())
    const res = response()
    route.handler(request('POST', `${RPC_CHANNEL}/snapshot`, envelope('snapshot')), res as unknown as never)
    await settle(res)

    assert.equal(res.statusCode, 200)
    assert.deepEqual(JSON.parse(res.body), {
      type: 'server-response',
      rpcId: 'test-1',
      result: { ok: true, value: { kbs: [] } },
    })
  })

  test('provider 暂缺时返回 NO_PROVIDER 结果信封，而不是传输层失败', async () => {
    const service = new GraphRagServiceImpl()
    const host = hostStub(service)
    apply(host.ctx)

    const result = await handleKbRpc(pin => service.resolve(pin), 'snapshot', {}, new AbortController().signal)
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error.code, 'NO_PROVIDER')
  })

  test('provider 已注册时行为不变：snapshot 走真实路由', async () => {
    const service = new GraphRagServiceImpl()
    service.register(fakeProvider())
    const host = hostStub(service)
    apply(host.ctx)

    const route = host.routes.find(entry => entry.path === RPC_CHANNEL)
    assert.ok(route)
    const res = response()
    route.handler(request('POST', `${RPC_CHANNEL}/snapshot`, envelope('snapshot')), res as unknown as never)
    await settle(res)

    assert.equal(res.statusCode, 200)
    const payload = JSON.parse(res.body) as { result: { ok: boolean } }
    assert.equal(payload.result.ok, true)
  })

  test('非 POST 仍是 405（围栏契约不变）', async () => {
    const service = new GraphRagServiceImpl()
    service.register(fakeProvider())
    const host = hostStub(service)
    apply(host.ctx)

    const route = host.routes.find(entry => entry.path === RPC_CHANNEL)
    assert.ok(route)
    const res = response()
    route.handler(request('GET', `${RPC_CHANNEL}/snapshot`), res as unknown as never)
    await settle(res)
    assert.equal(res.statusCode, 405)
  })
})

describe('v0.2 rpc proactive 设置/快照', () => {
  function providerWithProactive(): { provider: GraphRagProvider; current: () => { mode: string; disabledKbIds: string[] } } {
    let settings: { mode: 'off' | 'hint' | 'evidence'; disabledKbIds: string[] } = { mode: 'off', disabledKbIds: [] }
    const stats = () => ({ settings: { mode: settings.mode, disabledKbIds: [...settings.disabledKbIds] }, last: null, recent: [], totals: { attempts: 0, withResults: 0, hints: 0, evidence: 0 } })
    const provider = {
      id: 'fake',
      listKbs: () => [{ id: 'kb1', name: '库一', roots: ['/ws'], description: null, managed: 'user', createdAt: 1, lastIndexedAt: null }],
      status: async () => ({
        files: { indexed: 1, stale: 0, quarantined: 0, skippedBinary: 0 },
        graph: { entities: 2, relations: 1, communities: 1 },
        cost: { llmCalls: 3, tokensIn: 100, tokensOut: 20, batches: 1, failedBatches: 0, abortedBatches: 0, lastBatchAt: 10 },
        indexer: { version: 'v-test', configHash: 'abcdef012345', codeExtract: 'hybrid', lastDeterministicFiles: 1, recordedAt: 10, configStale: false },
      }),
      progress: () => null,
      proactiveStats: () => stats(),
      setProactiveSettings: (patch: { mode?: 'off' | 'hint' | 'evidence'; disabledKbIds?: string[] }) => {
        settings = { mode: patch.mode ?? settings.mode, disabledKbIds: patch.disabledKbIds ?? settings.disabledKbIds }
        return stats()
      },
      exportOkf: async () => ({
        format: 'okf-markdown-v1', kbName: '库一', outDir: '/tmp/okf-out', generatedAt: 1, files: [],
        stats: { entities: 2, relations: 1, communities: 1, files: 0, bytes: 0 }, note: '只读',
      }),
      identityOverview: async () => ({ kbName: '库一', ruleVersion: 'norm-name-v1', entities: [], merges: [], aliasAudit: [] }),
      addEntityAlias: async () => ({ entity: { id: 1, name: '实体', type: 'module', degree: 0, communityId: null, aliases: ['别名'] }, changed: true }),
      removeEntityAlias: async () => ({ entity: { id: 1, name: '实体', type: 'module', degree: 0, communityId: null, aliases: [] }, changed: true }),
      mergeEntities: async () => ({
        audit: { id: 7, sourceId: 1, targetId: 2, sourceName: 'A', targetName: 'B', rule: 'manual-merge', score: 1, at: 1, undoneAt: null, canUndo: true },
        target: { id: 2, name: 'B', type: 'module', degree: 1, communityId: null, aliases: ['A'] },
      }),
      undoMerge: async () => ({
        audit: { id: 7, sourceId: 1, targetId: 2, sourceName: 'A', targetName: 'B', rule: 'manual-merge', score: 1, at: 1, undoneAt: 2, canUndo: false },
        restored: [],
      }),
      splitAutoMerge: async () => ({
        audit: { id: 8, sourceId: 3, targetId: 2, sourceName: 'A2', targetName: 'B', rule: 'norm-split', score: 1, at: 2, undoneAt: null, canUndo: false, splitAt: 2, canSplit: false },
        target: { id: 2, name: 'B', type: 'module', degree: 1, communityId: null, aliases: [] },
        restored: { id: 3, name: 'A2', type: 'module', degree: 0, communityId: null, aliases: [] },
        movedMentions: 1,
      }),
    } as unknown as GraphRagProvider
    return { provider, current: () => settings }
  }

  test('snapshot 带 proactive 统计 + 每库 cost/indexer；setProactive 更新并校验', async () => {
    const service = new GraphRagServiceImpl()
    const { provider, current } = providerWithProactive()
    service.register(provider)
    const resolve = (pin?: string): GraphRagProvider => service.resolve(pin)
    const signal = new AbortController().signal

    const snap = await handleKbRpc(resolve, 'snapshot', {}, signal) as { ok: true; value: any }
    assert.equal(snap.ok, true)
    assert.equal(snap.value.proactive.settings.mode, 'off')
    assert.equal(snap.value.kbs[0].cost.llmCalls, 3)
    assert.equal(snap.value.kbs[0].indexer.configHash, 'abcdef012345')

    const set = await handleKbRpc(resolve, 'setProactive', { mode: 'hint', disabledKbIds: ['kb1', 'kb2'] }, signal) as { ok: true; value: any }
    assert.equal(set.ok, true)
    assert.equal(set.value.settings.mode, 'hint')
    assert.deepEqual(set.value.settings.disabledKbIds, ['kb1', 'kb2'])
    assert.deepEqual(current(), { mode: 'hint', disabledKbIds: ['kb1', 'kb2'] })

    const bad = await handleKbRpc(resolve, 'setProactive', { mode: 'always' }, signal) as { ok: false; error: { code: string } }
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'INVALID')
    assert.equal(current().mode, 'hint', '非法模式不得写入')
    const exp = await handleKbRpc(resolve, 'exportOkf', { id: 'kb1' }, signal) as { ok: true; value: { format: string; outDir: string; stats: { files: number } } }
    assert.equal(exp.ok, true)
    assert.equal(exp.value.format, 'okf-markdown-v1')
    assert.equal(exp.value.outDir, '/tmp/okf-out')

    const ids = await handleKbRpc(resolve, 'identity', { id: 'kb1', query: '实', limit: 10 }, signal) as { ok: true; value: { ruleVersion: string } }
    assert.equal(ids.ok, true)
    assert.equal(ids.value.ruleVersion, 'norm-name-v1')
    const addA = await handleKbRpc(resolve, 'addAlias', { id: 'kb1', entityId: 1, alias: '别名' }, signal) as { ok: true; value: { changed: boolean } }
    assert.equal(addA.ok, true)
    assert.equal(addA.value.changed, true)
    const badA = await handleKbRpc(resolve, 'addAlias', { id: 'kb1', entityId: 0, alias: 'x' }, signal) as { ok: false; error: { code: string } }
    assert.equal(badA.ok, false)
    assert.equal(badA.error.code, 'INVALID')
    const rmA = await handleKbRpc(resolve, 'removeAlias', { id: 'kb1', entityId: 1, alias: '别名' }, signal) as { ok: true; value: { changed: boolean } }
    assert.equal(rmA.ok, true)
    const mg = await handleKbRpc(resolve, 'mergeEntities', { id: 'kb1', sourceId: 1, targetId: 2 }, signal) as { ok: true; value: { audit: { id: number; rule: string } } }
    assert.equal(mg.ok, true)
    assert.equal(mg.value.audit.id, 7)
    assert.equal(mg.value.audit.rule, 'manual-merge')
    const un = await handleKbRpc(resolve, 'undoMerge', { id: 'kb1', auditId: 7 }, signal) as { ok: true; value: { audit: { canUndo: boolean } } }
    assert.equal(un.ok, true)
    assert.equal(un.value.audit.canUndo, false)
    const badMg = await handleKbRpc(resolve, 'mergeEntities', { id: 'kb1', sourceId: 0, targetId: 2 }, signal) as { ok: false; error: { code: string } }
    assert.equal(badMg.ok, false)
    assert.equal(badMg.error.code, 'INVALID')
    const sp = await handleKbRpc(resolve, 'splitMerge', { id: 'kb1', auditId: 8 }, signal) as { ok: true; value: { audit: { rule: string }; movedMentions: number } }
    assert.equal(sp.ok, true)
    assert.equal(sp.value.audit.rule, 'norm-split')
    assert.equal(sp.value.movedMentions, 1)
    const badSp = await handleKbRpc(resolve, 'splitMerge', { id: 'kb1', auditId: 0 }, signal) as { ok: false; error: { code: string } }
    assert.equal(badSp.ok, false)
    assert.equal(badSp.error.code, 'INVALID')
  })

  test('recall 支持 asOf 透传（schema v4 bi-temporal）', async () => {
    const service = new GraphRagServiceImpl()
    const seen: Array<{ asOf?: string | number }> = []
    const provider = {
      id: 'fake',
      query: async (_t: unknown, q: { asOf?: string | number }) => {
        seen.push(q)
        return { mode: 'local', question: 'q', entities: [], relations: [], chunks: [], communities: [], meta: { mode: 'local', llmCalls: 0 } }
      },
    } as unknown as GraphRagProvider
    service.register(provider)
    const resolve = (pin?: string): GraphRagProvider => service.resolve(pin)
    const signal = new AbortController().signal
    const r1 = await handleKbRpc(resolve, 'recall', { id: 'kb1', question: 'q', topK: 5, asOf: '2020-01-01T00:00:00Z' }, signal) as { ok: boolean }
    assert.equal(r1.ok, true)
    assert.equal(seen[0]!.asOf, '2020-01-01T00:00:00Z')
    const r2 = await handleKbRpc(resolve, 'recall', { id: 'kb1', question: 'q', asOf: 1234 }, signal) as { ok: boolean }
    assert.equal(r2.ok, true)
    assert.equal(seen[1]!.asOf, 1234)
    // 非法类型：忽略（不透传），不 500
    const r3 = await handleKbRpc(resolve, 'recall', { id: 'kb1', question: 'q', asOf: true }, signal) as { ok: boolean }
    assert.equal(r3.ok, true)
    assert.equal(seen[2]!.asOf, undefined)
    // 任意字符串原样透传；时间合法性由 core（parseAsOf → INVALID）在真实 provider 路径校验（tool.test.ts 已覆盖）
    const r4 = await handleKbRpc(resolve, 'recall', { id: 'kb1', question: 'q', asOf: 'zzz' }, signal) as { ok: boolean }
    assert.equal(r4.ok, true)
    assert.equal(seen[3]!.asOf, 'zzz')
  })

  test('provider 无 setProactiveSettings → INVALID（旧 provider 兼容降级）', async () => {
    const service = new GraphRagServiceImpl()
    service.register(fakeProvider())
    const res = await handleKbRpc(pin => service.resolve(pin), 'setProactive', { mode: 'hint' }, new AbortController().signal) as { ok: false; error: { code: string } }
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'INVALID')
    const snap = await handleKbRpc(pin => service.resolve(pin), 'snapshot', {}, new AbortController().signal) as { ok: true; value: Record<string, unknown> }
    assert.equal(snap.ok, true)
    assert.equal('proactive' in snap.value, false, '旧 provider 快照不带 proactive 字段（JSON 也会省略）')
  })
})
