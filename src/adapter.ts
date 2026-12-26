/** 宿主适配层（docs/02-design/0205 §1）：dsh 与 QiLin 的差异全部收敛于此。
 *
 * - resolveDataDir：GRAPHRAG_DATA_DIR → $DSH_HOME/graphrag → ~/.dsh/graphrag
 *   （QiLin 分支 M3 实测落定，0103 §4）
 * - callerFrom：exec 防御性解构（automation callerFrom 模式）
 * - llmCompleterOf：ctx.llm.stream → LlmCompleter（chunk 鸭子型防御读取、
 *   失败码路由、RATE_LIMIT 指数退避 ≤3）
 */

import { createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'

import type { LlmCompleter } from './core/extractor.ts'
import { GraphRagError } from './core/types.ts'

// ── 数据目录 ─────────────────────────────────────────────────────────────────

export function resolveDataDir(configured: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  if (configured !== undefined && configured !== '') return configured
  const fromEnv = env['GRAPHRAG_DATA_DIR']
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const dshHome = env['DSH_HOME']
  if (dshHome !== undefined && dshHome !== '') return join(dshHome, 'graphrag')
  return join(homedir(), '.dsh', 'graphrag')
}

/** 工作区隔离：一个 cwd 一张图（0201 §4）。路径 hash 而非明文（0202 §7）。 */
export function workspaceDir(dataDir: string, cwd: string): string {
  const hash = createHash('sha256').update(cwd).digest('hex').slice(0, 16)
  return join(dataDir, 'workspaces', hash)
}

// ── 调用者身份 ───────────────────────────────────────────────────────────────

export interface ToolCaller {
  readonly cwd?: string | undefined
  readonly sessionId?: string | undefined
}

export function callerFrom(exec: unknown): ToolCaller {
  const agent = (exec as {
    agent?: { session?: { id?: unknown; header?: { cwd?: unknown } } } } | null | undefined
  )?.agent
  const id = agent?.session?.id
  const cwd = agent?.session?.header?.cwd
  const out: { sessionId?: string; cwd?: string } = {}
  if (typeof id === 'string') out.sessionId = id
  if (typeof cwd === 'string') out.cwd = cwd
  return out
}

// ── 审批策略探测 ─────────────────────────────────────────────────────────────

/** 宿主审批策略（dsh-user-approval / QiLin user-approval 同源契约）：
 * 'ask' 交互决策；'never' 禁用审批提示，每个 ask 被确定性自动拒绝。 */
export type ApprovalPolicy = 'ask' | 'never'

/** ApprovalService 读取面（鸭子型）：会话覆盖 + 部署默认。 */
interface ApprovalServiceLike {
  readonly config?: { readonly policy?: unknown }
  readonly overrideOf?: (session: unknown) => unknown
}

/** 调用会话的有效审批策略（0204 §3 门控决策用）。
 *
 * 'never' 会话（委派子代理固定种子、headless/预设切换）里，宿主把每个 ask
 * 确定性解析为 'rejected' 并向模型显示 "the user rejected tool"——并非用户
 * 拒绝。审批门需据此改走拒绝路径给出可操作文案，而不是问一个必败的问题。
 * 读取顺序：会话 `approval/policy` 覆盖（overrideOf）→ 服务默认（config.policy）。
 * 服务缺席、方法缺失、读取抛错一律返回 undefined——由调用方按 'ask' 处理，
 * 保持既有审批门行为（0205 §1 适配层永不抛错纪律）。 */
export function approvalPolicyOf(ctx: Context, exec: unknown): ApprovalPolicy | undefined {
  try {
    const c = ctx as Context & { get?: (name: string) => unknown }
    const raw = c.reflect?.get?.('approval', false)
      ?? c.get?.('approval')
      ?? (ctx as { approval?: unknown }).approval
    if (raw === null || typeof raw !== 'object') return undefined
    const service = raw as ApprovalServiceLike
    const session = (exec as { agent?: { session?: unknown } } | null | undefined)?.agent?.session
    let policy: unknown
    if (session !== undefined && typeof service.overrideOf === 'function') policy = service.overrideOf(session)
    if (policy === undefined) policy = service.config?.policy
    return policy === 'never' || policy === 'ask' ? policy : undefined
  } catch {
    return undefined
  }
}

// ── 沙箱模式探测 ─────────────────────────────────────────────────────────────

/** 会话沙箱模式（dsh-sandbox / QiLin sandbox 同源契约）。 */
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

const SANDBOX_MODE_VALUES: readonly SandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']

/** SandboxPolicy 读取面（鸭子型）：resolve 返回会话当前生效策略。 */
interface SandboxPolicyLike {
  readonly resolve?: (query: unknown) => { readonly mode?: unknown } | undefined
}

/** 调用会话的有效沙箱模式（0204 §3 门控决策用）。
 *
 * 「完全权限」权限预设 = `sandbox: danger-full-access` + `approval: never`
 * 两旋钮同写（两引擎 base bundle 同款）；引擎原生工具的约定是
 * 「danger-full-access 权限**或** approval 二选一」——权限已放开就不再问
 * （如 plugin-manager：`requires danger-full-access permission or approval`）。
 * 审批门据此区分预设语义：full-access + never 是桌面预授权（放行），
 * confined + never 才是无人值守 fail-closed（拒绝）。
 * 读取顺序与降级纪律同 approvalPolicyOf：任何异常返回 undefined。 */
export function sandboxModeOf(ctx: Context, exec: unknown): SandboxMode | undefined {
  try {
    const c = ctx as Context & { get?: (name: string) => unknown }
    const raw = c.reflect?.get?.('sandboxPolicy', false)
      ?? c.get?.('sandboxPolicy')
      ?? (ctx as { sandboxPolicy?: unknown }).sandboxPolicy
    if (raw === null || typeof raw !== 'object') return undefined
    const service = raw as SandboxPolicyLike
    if (typeof service.resolve !== 'function') return undefined
    const session = (exec as { agent?: { session?: unknown } } | null | undefined)?.agent?.session
    const policy = service.resolve(session === undefined ? {} : { session })
    const mode = (policy as { mode?: unknown } | undefined | null)?.mode
    return SANDBOX_MODE_VALUES.includes(mode as SandboxMode) ? mode as SandboxMode : undefined
  } catch {
    return undefined
  }
}

// ── 能力探测 ─────────────────────────────────────────────────────────────────

export interface HostCapabilities {
  readonly llm: boolean
}

/** 非严格读取宿主 llm 服务（0.2.0 实测：未 inject 的服务属性访问会抛
 * "cannot get property without inject"，必须走 reflect.get(name, false)）。 */
export function llmServiceOf(ctx: Context): Context['llm'] | null {
  try {
    const viaReflect = ctx.reflect?.get?.('llm', false)
    if (viaReflect != null) return viaReflect as Context['llm']
    return ctx.llm ?? null
  } catch {
    return null
  }
}

export function capabilities(ctx: Context): HostCapabilities {
  return { llm: llmServiceOf(ctx) != null }
}

// ── Skill 注册面（v0.2：可选服务；缺席/异常一律返回 null，不阻断工具激活）──

export interface SkillsLike {
  register(definition: unknown): unknown
}

/** 读取宿主 skills 服务：先 reflect.get 非严格读，退而尝试直接属性读取。 */
export function skillsServiceOf(ctx: Context): SkillsLike | null {
  try {
    const viaReflect = ctx.reflect?.get?.('skills', false)
    if (viaReflect !== null && typeof viaReflect === 'object' && typeof (viaReflect as SkillsLike).register === 'function') {
      return viaReflect as SkillsLike
    }
  } catch { /* 继续退化路径 */ }
  try {
    const direct = (ctx as { skills?: unknown }).skills
    if (direct !== null && typeof direct === 'object' && typeof (direct as SkillsLike).register === 'function') {
      return direct as SkillsLike
    }
  } catch { /* 服务未注入时属性读取可能抛错 */ }
  return null
}

// ── 会话模型路由跟随（0.1.3：插件 model 配置缺省时跟随宿主当前选择）────────

export interface SessionRouteWatcher {
  /** 触发会话的当前路由；无会话上下文（面板触发）时回落最近一次见到的路由。 */
  routeFor(sessionId?: string): LlmRoute | null
}

/** 宿主 session/event 的 request/header 事件携带该会话请求头里的模型路由
 * （header.config.{provider, model}；kylin-memory 同款先例，真机验证过的形）。 */
export function routeFromSessionEvent(event: unknown): LlmRoute | null {
  const e = event as { type?: unknown; data?: { header?: { config?: { provider?: unknown; model?: unknown } } } } | null | undefined
  if (e === null || e === undefined || e.type !== 'request/header') return null
  const provider = e.data?.header?.config?.provider
  const model = e.data?.header?.config?.model
  return typeof provider === 'string' && provider !== '' && typeof model === 'string' && model !== ''
    ? { provider, model }
    : null
}

/** 路由持久化面（v0.1.11）：插件热重载/宿主重启后监听器重建，内存里的「全局
 * 最近路由」随之丢失——面板触发的索引没有会话 id 可跟随，立刻 NO_PROVIDER
 * （2026-12-22 真机：0.1.10 更新后首次索引失败）。上次见到的路由落盘后跨重载
 * 保留。load 返回 null = 无记录；save 由实现方吞错。 */
export interface SessionRouteStore {
  load?(): LlmRoute | null
  save?(route: LlmRoute): void
}

/** 监听宿主会话事件流记录模型路由：按会话各留最新一条，另留全局最新一条
 * （可跨重载持久化）。纯观察者——事件面缺席/载荷形变/注册抛错一律静默降级，
 * 绝不影响宿主事件总线；监听挂不上时仍返回 watcher（至少能用持久化路由）。 */
export function watchSessionRoutes(ctx: Context, store: SessionRouteStore = {}): SessionRouteWatcher {
  const bySession = new Map<string, LlmRoute>()
  let latest: LlmRoute | null = loadRouteSafely(store)
  const on = (ctx as { on?: unknown } & Context).on
  if (typeof on === 'function') {
    try {
      ;(on as (name: string, handler: (session: unknown, event: unknown) => void) => unknown).call(ctx, 'session/event', (session: unknown, event: unknown) => {
        try {
          const route = routeFromSessionEvent(event)
          if (route === null) return
          const id = (session as { id?: unknown } | null | undefined)?.id
          if (typeof id === 'string') bySession.set(id, route)
          if (latest === null || JSON.stringify(latest) !== JSON.stringify(route)) {
            latest = route
            try { store.save?.(route) } catch { /* 持久化失败不影响内存态 */ }
          }
        } catch { /* 载荷形变：忽略本条 */ }
      })
    } catch { /* 事件面缺席：只剩持久化路由 */ }
  }
  return {
    routeFor(sessionId?: string): LlmRoute | null {
      if (sessionId !== undefined) {
        const r = bySession.get(sessionId)
        if (r !== undefined) return r
      }
      return latest
    },
  }
}

function loadRouteSafely(store: SessionRouteStore): LlmRoute | null {
  try { return store.load?.() ?? null } catch { return null }
}

// ── 路由持久化文件：<dataDir>/last-route.json（只有 provider/model 名，无凭据）──

export function lastRouteFile(dataDir: string): string {
  return join(dataDir, 'last-route.json')
}

export function loadLastRoute(dataDir: string): LlmRoute | null {
  try {
    const raw = JSON.parse(readFileSync(lastRouteFile(dataDir), 'utf8')) as Partial<LlmRoute>
    if (typeof raw.provider === 'string' && raw.provider !== '' && typeof raw.model === 'string' && raw.model !== '') {
      return typeof raw.maxTokens === 'number' ? { provider: raw.provider, model: raw.model, maxTokens: raw.maxTokens } : { provider: raw.provider, model: raw.model }
    }
    return null
  } catch {
    return null
  }
}

/** 原子写（tmp + rename），每次路由变化调用；调用方已吞错。 */
export function saveLastRoute(dataDir: string, route: LlmRoute): void {
  const target = lastRouteFile(dataDir)
  const tmp = `${target}.tmp`
  writeFileSync(tmp, JSON.stringify(route))
  renameSync(tmp, target)
}

// ── ctx.llm → LlmCompleter ──────────────────────────────────────────────────

export interface LlmRoute {
  readonly provider: string
  readonly model: string
  readonly maxTokens?: number
}

export interface LlmRetryPolicy {
  readonly rateLimitRetries?: number
  readonly baseDelayMs?: number
}

const LATEX_BACKOFF = 2

/** 防御性读取一个流 chunk：文本增量或终止失败（鸭子型，见垫片注释）。 */
function chunkText(chunk: unknown): string | undefined {
  const c = chunk as { text?: unknown } | undefined
  return typeof c?.text === 'string' ? c.text : undefined
}
function chunkFailure(chunk: unknown): { code?: string; message?: string } | undefined {
  const c = chunk as { failure?: { code?: unknown; message?: unknown } } | undefined
  if (c?.failure === undefined || c.failure === null) return undefined
  const f = c.failure
  return {
    code: typeof f.code === 'string' ? f.code : undefined,
    message: typeof f.message === 'string' ? f.message : undefined,
  }
}

function mapLlmFailure(code: string | undefined, message: string | undefined): GraphRagError {
  if (code === 'MISSING_CREDENTIAL' || code === 'INVALID_CREDENTIAL') {
    return new GraphRagError('MISSING_CREDENTIAL', message ?? '宿主模型凭据缺失')
  }
  if (code === 'NO_ADAPTER') {
    return new GraphRagError('NO_PROVIDER', message ?? '宿主未配置模型 provider')
  }
  // 上下文超限是可自愈失败：ingest 对该 chunk 对半细分重试一次（0203 §1.5）
  if (code === 'CONTEXT_WINDOW_EXCEEDED' || code === 'CONTEXT_LENGTH_EXCEEDED') {
    return new GraphRagError('CONTEXT_WINDOW', message ?? '文本块超出模型上下文窗口')
  }
  return new GraphRagError('NO_PROVIDER', message ?? `模型调用失败（${code ?? 'UNKNOWN'}）`)
}

// ── 流消费护栏（0.1.2 实测：无超时的辅助调用会被挂起的 API 流冻结整个
// 后台索引——AIDC 重索引 14 分钟零进度实证）。空闲超时（无增量）+ 总时长
// 超时双护栏；触发即 abort 底层请求并抛 LLM_TIMEOUT（extractChunk 归入
// LLM_ERROR → 文件级失败，ingest 继续下一文件）。

const STREAM_IDLE_MS = 90_000
const STREAM_TOTAL_MS = 300_000

/** 消费一个流：文本增量累积、失败码透传，带空闲/总时长护栏。 */
async function consumeStream(
  stream: AsyncIterable<unknown>,
  opts: { readonly idleMs: number; readonly totalMs: number; readonly onTimeout?: () => void },
): Promise<{ text: string; failure?: { code?: string; message?: string } }> {
  const iter = stream[Symbol.asyncIterator]()
  const deadline = Date.now() + opts.totalMs
  let text = ''
  let failure: { code?: string; message?: string } | undefined
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      opts.onTimeout?.()
      throw new GraphRagError('LLM_TIMEOUT', `LLM 流总时长超过 ${Math.round(opts.totalMs / 1000)}s`)
    }
    let idle: ReturnType<typeof setTimeout> | undefined
    const idleRace = new Promise<never>((_, reject) => {
      idle = setTimeout(
        () => reject(new GraphRagError('LLM_TIMEOUT', `LLM 流空闲超过 ${Math.round(opts.idleMs / 1000)}s`)),
        Math.min(opts.idleMs, remaining),
      )
    })
    try {
      const next = (await Promise.race([iter.next(), idleRace])) as IteratorResult<unknown>
      if (next.done) return { text, failure }
      const chunk = next.value
      const t = chunkText(chunk)
      if (t !== undefined) { text += t; continue }
      const f = chunkFailure(chunk)
      if (f !== undefined) failure = f
    } catch (err) {
      opts.onTimeout?.()
      throw err
    } finally {
      if (idle !== undefined) clearTimeout(idle)
    }
  }
}

/** 组合外部 signal 与内部超时 abort。 */
function linkedSignal(signal: AbortSignal | undefined): { readonly signal: AbortSignal; readonly abort: () => void } {
  const ac = new AbortController()
  const onOuter = (): void => ac.abort()
  if (signal !== undefined) {
    if (signal.aborted) ac.abort()
    else signal.addEventListener('abort', onOuter, { once: true })
  }
  return { signal: ac.signal, abort: () => { ac.abort(); signal?.removeEventListener('abort', onOuter) } }
}

/** 把 ctx.llm.stream 包成核心库的 LlmCompleter。RATE_LIMIT 指数退避重试
 * ≤ rateLimitRetries（默认 3，0203 §1.5：llm-retry 挂在 agent 步骤，
 * 不覆盖辅助调用，插件自管）。 */
export function llmCompleterOf(
  ctx: Context,
  route: LlmRoute,
  policy: LlmRetryPolicy = {},
): LlmCompleter {
  const maxRetries = policy.rateLimitRetries ?? 3
  const baseDelay = policy.baseDelayMs ?? 500
  // 服务实例在创建期一次性解析（llmServiceOf 走 reflect.get 非严格读取）；
  // 调用期不得再触碰 ctx.llm 属性——未 inject 的属性访问在宿主上会抛错
  // （0.2.0 实测，面板触发索引时暴露）。
  const llmService = llmServiceOf(ctx)
  if (llmService === null || llmService === undefined) {
    throw new GraphRagError('NO_PROVIDER', '宿主 llm 服务不可用')
  }

  return {
    complete: async (system, user, signal) => {
      let lastRateLimitMessage = ''
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (signal?.aborted) throw new GraphRagError('ABORTED', '已中止')
        const linked = linkedSignal(signal)
        const stream = llmService.stream({
          provider: route.provider,
          model: route.model,
          maxTokens: route.maxTokens,
          messages: [
            { role: 'system', content: [{ type: 'text', text: system }] },
            { role: 'user', content: [{ type: 'text', text: user }] },
          ],
          signal: linked.signal,
        })
        const { out, failure } = await consumeStream(stream, {
          idleMs: STREAM_IDLE_MS, totalMs: STREAM_TOTAL_MS, onTimeout: linked.abort,
        }).then(
          r => ({ out: r.text, failure: r.failure }),
          err => { linked.abort(); throw err },
        )
        if (failure === undefined) return out
        if (failure.code === 'RATE_LIMIT' && attempt < maxRetries) {
          lastRateLimitMessage = failure.message ?? ''
          const delay = baseDelay * Math.pow(LATEX_BACKOFF, attempt)
          await new Promise<void>(resolve => setTimeout(resolve, delay))
          continue
        }
        throw mapLlmFailure(failure.code, failure.message)
      }
      throw new GraphRagError('NO_PROVIDER', `RATE_LIMIT 重试耗尽：${lastRateLimitMessage}`)
    },
  }
}

/** 图片附件的最小形状（核心层不感知附件服务契约，这里只做透明传递）。 */
export type VisionRef = unknown

export interface VisionDeps {
  readonly attachments: {
    saveImages(inputs: readonly { data: Uint8Array; mediaType: string; name?: string }[]): Promise<readonly unknown[]>
  }
  readonly llm: NonNullable<ReturnType<typeof llmServiceOf>>
}

/** 宿主视觉链路 → 核心库 VisionCompleter：
 * 图片经 attachments.saveImages 成为持久引用（ImageAttachmentRef），
 * llm stream 以 `{type:'image', attachment}` 内容块随 user 消息发送
 * （pi-ai/deepseek 路线原生支持；模型需具备 image 输入能力）。
 * 附件服务缺席返回 null——ingest 据此降级（failed/vision-unavailable）。 */
export function visionCompleterOf(ctx: Context, route: LlmRoute, policy: LlmRetryPolicy = {}): (import('./core/extractor.ts').VisionCompleter) | null {
  const maxRetries = policy.rateLimitRetries ?? 1
  const baseDelay = policy.baseDelayMs ?? 500
  // 创建期一次性解析（同 llmCompleterOf 纪律）：附件与 llm 服务缺席 → null
  let attachments: VisionDeps['attachments'] | null = null
  try {
    attachments = (ctx.reflect?.get?.('attachments', false) ?? null) as VisionDeps['attachments'] | null
  } catch {
    attachments = null
  }
  const llm = llmServiceOf(ctx)
  if (attachments === null || attachments === undefined || llm === null || llm === undefined) return null
  const llmSvc: NonNullable<typeof llm> = llm

  const streamOnce = async (system: string, user: string, ref: unknown, signal?: AbortSignal): Promise<string> => {
    const linked = linkedSignal(signal)
    const stream = llmSvc.stream({
      provider: route.provider,
      model: route.model,
      maxTokens: route.maxTokens,
      messages: [
        { role: 'system', content: [{ type: 'text', text: system }] },
        { role: 'user', content: [
          { type: 'text', text: user },
          { type: 'image', attachment: ref },
        ] },
      ],
      signal: linked.signal,
    })
    const { text: out, failure } = await consumeStream(stream, {
      idleMs: STREAM_IDLE_MS, totalMs: STREAM_TOTAL_MS, onTimeout: linked.abort,
    }).catch(err => { linked.abort(); throw err })
    if (failure === undefined) return out
    if (failure.code === 'RATE_LIMIT' && maxRetries > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, baseDelay))
      return streamOnce(system, user, ref, signal)
    }
    throw mapLlmFailure(failure.code, failure.message)
  }

  return {
    save: async ({ data, mime, name }) => {
      const refs = await attachments!.saveImages([{ data, mediaType: mime, name }])
      return refs[0]
    },
    complete: (system, user, ref, signal) => streamOnce(system, user, ref, signal),
  }
}
