/** JSON 契约（与主机 RPC 通道 `/dsh-kylin-vibe` 对应）。自包含：不 import
 * 任何宿主模块，client bundle 保持零宿主依赖。
 */

export interface KbView {
  readonly id: string
  readonly name: string
  readonly roots: readonly string[]
  readonly description: string | null
  readonly managed: 'user' | 'config'
  readonly createdAt: number
  readonly lastIndexedAt: number | null
  /** P1：KB 自定义 schema（null = 纯内置类型集）。 */
  readonly schema?: SchemaViewKb | null
  readonly filesIndexed: number
  readonly stale: number
  readonly entities: number
  readonly relations: number
  readonly communities: number
  readonly progress: ProgressView | null
  /** v0.2：累计 LLM 成本 / 索引器版本与配置指纹（旧 provider 可缺省）。 */
  readonly cost?: KbCostView
  readonly indexer?: KbIndexerView
}

/** KB 自定义 schema 视图（与 core/schema.ts KbSchema 同形；client 零宿主依赖）。 */
export interface SchemaTypeDefView {
  readonly name: string
  readonly parent?: string
  readonly description?: string
}

export interface SchemaViewKb {
  readonly version: 1
  readonly updatedAt: number
  readonly entityTypes: readonly SchemaTypeDefView[]
  readonly relationTypes: readonly SchemaTypeDefView[]
}

export interface KbCostView {
  readonly llmCalls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly batches: number
  readonly failedBatches: number
  readonly abortedBatches: number
  readonly lastBatchAt: number | null
}

export interface KbIndexerView {
  readonly version: string
  readonly configHash: string
  readonly codeExtract: 'llm' | 'hybrid' | 'deterministic'
  readonly lastDeterministicFiles: number
  readonly recordedAt: number | null
  readonly currentConfigHash?: string
  readonly configStale?: boolean
}

export type ProactiveModeView = 'off' | 'hint' | 'evidence'

export interface ProactiveEventView {
  readonly at: number
  readonly sessionId?: string
  readonly kbId: string
  readonly kbName: string
  readonly mode: 'hint' | 'evidence'
  readonly intent?: string
  readonly intentLabel?: string
  readonly question: string
  readonly results: number
  readonly entities: number
  readonly relations: number
  readonly staleFiles: number
}

export interface ProactiveView {
  readonly settings: { readonly mode: ProactiveModeView; readonly disabledKbIds: readonly string[] }
  readonly last: ProactiveEventView | null
  readonly recent: readonly ProactiveEventView[]
  readonly totals: { readonly attempts: number; readonly withResults: number; readonly hints: number; readonly evidence: number }
}

/** P1 身份管理：别名 / 合并审计视图。 */
export interface IdentityEntityView {
  readonly id: number
  readonly name: string
  readonly type: string
  readonly degree: number
  readonly communityId: number | null
  readonly aliases: readonly string[]
}

export interface MergeAuditView {
  readonly id: number
  readonly sourceId: number | null
  readonly targetId: number
  readonly sourceName: string
  readonly targetName: string
  readonly rule: string
  readonly score: number
  readonly at: number
  readonly undoneAt: number | null
  readonly canUndo: boolean
  readonly splitAt: number | null
  readonly canSplit: boolean
}

export interface AliasAuditView {
  readonly id: number
  readonly entityId: number
  readonly alias: string
  readonly action: 'add' | 'remove'
  readonly actor: 'auto' | 'user'
  readonly at: number
}

export interface IdentityOverviewView {
  readonly kbName: string
  readonly ruleVersion: string
  readonly entities: readonly IdentityEntityView[]
  readonly merges: readonly MergeAuditView[]
  readonly aliasAudit: readonly AliasAuditView[]
}

export interface ProgressView {
  readonly kbId: string
  readonly kbName: string
  readonly phase: 'scanning' | 'extracting' | 'communities' | 'summarizing' | 'done' | 'error'
  readonly filesDone: number
  readonly filesTotal: number
  readonly currentFile: string | null
  readonly llmCalls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly quarantined: number
  readonly startedAt: number
  readonly finishedAt: number | null
  readonly error: string | null
  /** done 后的后台索引报告（服务端 IndexProgress.report）。 */
  readonly report: IndexReportView | null
}

export interface IndexReportView {
  readonly files: { readonly new: number; readonly changed: number; readonly deleted: number; readonly skipped: number }
  readonly graphDelta: { readonly entitiesAdded: number; readonly relationsAdded: number; readonly communitiesRebuilt: number; readonly summariesRecomputed: number }
  readonly cost: { readonly llmCalls: number; readonly tokensIn: number; readonly tokensOut: number }
  readonly quarantined: number
  readonly aborted: boolean
}

export interface Snapshot {
  readonly kbs: readonly KbView[]
  readonly proactive?: ProactiveView
}

export interface CreateKbInput {
  readonly name: string
  readonly roots: readonly string[]
  readonly description?: string
}

export interface UpdateKbInput {
  readonly id: string
  readonly name?: string
  readonly roots?: readonly string[]
  readonly description?: string
}

/** P1：保存 KB 自定义 schema（schema=null 清除；非法配置服务端返回 INVALID_SCHEMA）。 */
export interface SetKbSchemaInput {
  readonly id: string
  readonly schema: SchemaViewKb | null
}

export interface ClientRpc {
  call(channel: string, endpoint: string, payload: unknown): Promise<unknown>
}

export interface RpcFailure {
  readonly code: string
  readonly message: string
}

/** 解包主机 RPC 信封：{ok,value} / {ok,error}。 */
export async function unwrap<T>(promise: Promise<unknown>): Promise<T> {
  const raw = await promise as { ok?: unknown; value?: unknown; error?: { code?: unknown; message?: unknown } }
  if (raw?.ok === true) return raw.value as T
  const code = typeof raw?.error?.code === 'string' ? raw.error.code : 'unknown'
  const message = typeof raw?.error?.message === 'string' ? raw.error.message : String(raw?.error?.code ?? 'unknown')
  throw Object.assign(new Error(message), { code })
}

// ── 浏览与审查（0207 §3.3/§3.4）──────────────────────────────────────────

export interface EntityNeighbor {
  readonly dir: 'out' | 'in'
  readonly type: string
  readonly weight: number
  readonly other: string
  readonly evidence: readonly { readonly path: string; readonly lines: string }[]
}

export interface EntityCard {
  readonly id: number
  readonly name: string
  readonly type: string
  readonly description: string | null
  readonly degree: number
  readonly communityId: number | null
  readonly neighbors: readonly EntityNeighbor[]
}

export interface ReviewSample {
  readonly id: number
  readonly s: string
  readonly r: string
  readonly o: string
  readonly confidence: number
  readonly evidence: readonly { readonly path: string; readonly startLine: number; readonly endLine: number; readonly text: string }[]
}

export interface HealthReport {
  readonly kbName: string
  readonly files: { readonly indexed: number; readonly stale: number; readonly quarantined: number }
  readonly coverage: number | null
  readonly quarantineRate: number | null
  readonly sampled: number
  readonly correct: number
  readonly corrected: number
  readonly samplePrecision: number | null
  readonly lowConfSampled: number
  readonly lowConfCorrect: number
  readonly lowConfPrecision: number | null
  readonly excludedRelations: number
  readonly escapedSources: number
  readonly lastIndexAt: number | null
}

/** 社区列表（0207 §3.3：摘要 + 成员）。 */
export interface CommunityView {
  readonly id: number
  readonly size: number
  readonly summary: string | null
  readonly top: readonly string[]
}

/** 邻居边源 chunk 原文（点击边展开，0207 §3.3）。 */
export interface EvidenceTextResult {
  readonly path: string
  readonly lines: string
  readonly text: string
}

/** dry-run 成本估算（索引前预估卡，0207 §3.1）。 */
export interface EstimateView {
  readonly files: number
  readonly estCalls: number
}

/** 已入库来源行（管理表）。 */
export interface KnowledgeSource {
  readonly path: string
  readonly absPath: string
  readonly state: string
  readonly isNote: boolean
  readonly ext: string
  readonly mtimeMs: number
  readonly error: string | null
  readonly stats: { readonly chunks: number; readonly entities: number; readonly relations: number }
}

/** 待复核笔记（P2 受控写入；RPC listPendingNotes/approveNote/rejectNote）。 */
export interface PendingNoteView {
  readonly id: string
  readonly title: string
  readonly note: string
  readonly tags: readonly string[]
  readonly evidence: string | null
  readonly sourceRef: string | null
  readonly status: 'pending' | 'approved' | 'rejected'
  readonly createdAt: number
  readonly reviewedAt: number | null
  readonly reviewActor: string | null
  readonly reviewReason: string | null
  readonly sourcePath: string | null
}
