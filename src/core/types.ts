/** 领域类型：GraphRAG 核心库的公共词汇表。
 *
 * 对应 docs/02-design/0202（数据模型与存储设计）。这些类型是引擎无关的
 * 纯数据契约：SQLite 实现的行形态、抽取管线的中间产物、查询证据包都
 * 以这里为准。宿主面（Cordis ctx 等）不允许出现在本文件。
 */

// ── 实体与关系 ───────────────────────────────────────────────────────────────

import type { KbSchema } from './schema.ts'

/** 抽取目标实体的封闭类型集（0203 §1.5 prompt 契约）。 */
export const ENTITY_TYPES = [
  'module',
  'file',
  'function',
  'class',
  'type',
  'concept',
  'config',
  'cli',
  'api',
  'external_dependency',
  'test',
] as const
/** 兼容 KB 级自定义 schema（0105 P1）：字面量联合保持补全与内置约束，
 * 同时接受任意字符串（自定义类型名）；校验在 core/schema.ts 严格把关。 */
export type EntityType = (typeof ENTITY_TYPES)[number] | (string & {})

/** 关系类型的封闭集（0203 §1.5）。 */
export const RELATION_TYPES = [
  'defines',
  'uses',
  'calls',
  'imports',
  'depends_on',
  'configures',
  'tests',
  'relates_to',
] as const
export type RelationType = (typeof RELATION_TYPES)[number] | (string & {})

/** 实体规范化键：lowercase + 去除非字母数字外的符号（保留 CJK）。 */
export function normName(name: string): string {
  return name.trim().toLowerCase().replace(/[\s`*_\-./\\()[\]{}<>"'!?,;:]+/g, '')
}

export interface Entity {
  readonly id: number
  readonly normName: string
  readonly name: string
  readonly type: EntityType
  /** 合并后的描述——二手信息，证据包中需标记（0204 §2.1）。 */
  readonly description: string | null
  readonly communityId: number | null
  readonly degree: number
}

export interface EntityAlias {
  readonly entityId: number
  readonly alias: string
}

export interface Relation {
  readonly id: number
  readonly srcId: number
  readonly dstId: number
  readonly type: RelationType
  /** mention 聚合计数。 */
  readonly weight: number
  readonly description: string | null
  /** 抽取置信度的聚合均值。 */
  readonly confidence: number
  /**
   * 边级时序有效性（schema v4，bi-temporal P1）。validFrom/validTo 为 epoch ms；
   * 区间 **左闭右开**：[validFrom, validTo)，validTo=null 表示仍然生效（当前版本）。
   * supersededBy 指向取代本版本的新关系 id（仅作显式取代标记；可见性判断以 validTo 为准）。
   * 旧版本（已被取代）只保留最终聚合的 weight/confidence，不再参与任何默认查询。
   */
  readonly validFrom: number | null
  readonly validTo: number | null
  readonly supersededBy: number | null
}

// ── 源文件与文本块 ───────────────────────────────────────────────────────────

export type SourceState =
  | 'pending'
  | 'chunked'
  | 'extracting'
  | 'extracted'
  | 'merged'
  | 'failed'
  | 'quarantined'
  | 'disabled'
  | 'deleted'
  | 'note'

export interface SourceRow {
  readonly id: number
  /** 相对工作区根的规范路径。 */
  readonly path: string
  /** realpath 结果，审计用；不进任何 LLM 输入（0202 §7）。 */
  readonly absPath: string
  readonly contentHash: string
  readonly sizeBytes: number
  readonly mtimeMs: number
  readonly state: SourceState
  readonly error: string | null
}

export interface ChunkRef {
  readonly id: number
  readonly sourceId: number
  readonly sourcePath: string
  readonly ordinal: number
  readonly startLine: number
  readonly endLine: number
  readonly startCol: number
  readonly endCol: number
  readonly text: string
}

// ── 社区 ─────────────────────────────────────────────────────────────────────

export interface Community {
  readonly id: number
  /** 预留分层（ADR-4）：一期恒为 0。 */
  readonly level: number
  /** v0.3 P2 多层级：父社区 id（叶层/单层为 null；可选字段保持旧构造兼容）。 */
  readonly parentId?: number | null
  readonly label: number
  /** 成员规范名集合的排序 hash——摘要缓存失效判断（0203 §1.7）。 */
  readonly fingerprint: string
  readonly memberCount: number
  /** 稳定身份键：成员规范名排序 hash（0320 增量重算；旧库幂等加列，缺失为 null）。 */
  readonly stableKey?: string | null
}

export interface CommunitySummary {
  readonly communityId: number
  /** LLM 生成——二手信息。 */
  readonly summary: string
  readonly entitiesTop: readonly string[]
  readonly generatedAt: number
  readonly fingerprintAt: string
}

/** v0.3 P1：某来源（文件）→ 衍生对象反查摘要（forget dry-run / 影响面审计）。
 * 对象 ID 为当前图谱实体/关系 ID；列表按 ID 有界（limit），counts 为全量计数。 */
export interface SourceDerivedSummary {
  readonly sourceId: number
  readonly path: string
  readonly counts: { readonly entities: number; readonly relations: number; readonly communities: number }
  readonly entities: readonly { readonly id: number; readonly name: string; readonly type: EntityType }[]
  readonly relations: readonly { readonly id: number; readonly src: string; readonly dst: string; readonly type: RelationType }[]
  readonly communityIds: readonly number[]
  readonly truncated: boolean
}

export interface ForgetOptions {
  /** 只读预演：在事务内执行同一删除逻辑后回滚，不改变数据；返回 dryRun:true 与（file 目标）sourceImpact。 */
  readonly dryRun?: boolean
  /** dry-run 影响面列表上限（1..200，缺省 50）。 */
  readonly limit?: number
}

// ── 隔离区与批次 ─────────────────────────────────────────────────────────────

export type QuarantineErrorCode = 'PARSE_FAILED' | 'LLM_ERROR' | 'SCHEMA_INVALID'

export interface QuarantineEntry {
  readonly id: number
  readonly chunkId: number | null
  readonly rawInput: string
  readonly rawOutput: string | null
  readonly errorCode: QuarantineErrorCode
  readonly errorDetail: string | null
  readonly createdAt: number
  readonly resolved: boolean
}

export interface ExtractionBatch {
  readonly id: number
  readonly startedAt: number
  readonly finishedAt: number | null
  readonly status: 'running' | 'done' | 'aborted' | 'failed'
  readonly llmCalls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly filesTotal: number
  readonly filesDone: number
}

// ── 抽取产物（管线中间态）───────────────────────────────────────────────────

/** 单个 chunk 的一次 LLM 抽取解析后的产物（0203 §1.5 输出模式）。 */
export interface ExtractedItem {
  readonly entities: readonly {
    readonly n: string
    readonly t: EntityType
    readonly d: string | null
    readonly c: number
  }[]
  readonly relations: readonly {
    readonly s: string
    readonly r: RelationType
    readonly o: string
    readonly d: string | null
    readonly c: number
  }[]
}

// ── 查询面 ───────────────────────────────────────────────────────────────────

export type QueryMode = 'local' | 'global'

export interface EvidenceChunk {
  readonly path: string
  readonly lines: string
  readonly text: string
  /** 检索打分（local 的 FTS bm25，负值更相关）；无打分来源为 null。 */
  readonly score: number | null
}

export interface EvidenceEntity {
  readonly name: string
  readonly type: EntityType
  readonly description: string | null
  readonly community: string | null
}

export interface EvidenceRelation {
  readonly s: string
  readonly r: RelationType
  readonly o: string
  readonly w: number
  readonly evidence: readonly { readonly path: string; readonly lines: string }[]
  /** v0.3 schema v4：边有效期（epoch ms；validTo=null=仍生效）。缺省省略 = 未启用 asOf 的兼容输出。 */
  readonly validFrom?: number | null
  readonly validTo?: number | null
  readonly supersededBy?: number | null
}

export interface EvidenceCommunity {
  readonly summary: string
  readonly note: 'LLM 生成摘要，引用需回到 chunks'
  readonly top: readonly string[]
}

export interface QueryMeta {
  readonly mode: QueryMode
  readonly seedHits: number
  readonly pprIterations: number | null
  readonly llmCalls: number
  /** global LLM 打分的成本（0203 §2.2 第 4 步；词法路径为 0/缺省）。 */
  readonly tokensIn?: number
  readonly tokensOut?: number
  readonly coverage: string
  /** v0.2：auto 路由时记录请求模式与路由依据（显式 local/global 调用不带）。 */
  readonly requestedMode?: 'local' | 'global' | 'auto'
  readonly routeReason?: string
  /** P1：local PPR 段落节点数、被过滤/降权的三元组数（全局/旧路径缺省）。 */
  readonly pprChunkNodes?: number
  readonly pprChunkNodesSkipped?: boolean
  readonly chunkFusion?: 'rrf' | 'append'
  readonly relationsFiltered?: number
  readonly relationsDownweighted?: number
  /** v0.3 schema v4：本次查询生效的 asOf（ISO 8601 字符串）；缺省 = 只看当前有效版本。 */
  readonly asOf?: string
  /** v0.3 P2：动态选层诊断（global auto 路径；其余缺省）。 */
  readonly communityHierarchy?: {
    readonly enabled: boolean
    readonly levels: number
    readonly entryCommunities: number
    readonly drilled: number
    readonly upperSummariesGenerated: number
  }
}

/** local/global 查询的统一证据包（0204 §2.1）。分级呈现：结构理解层
 * （entities/relations/communities，二手）与原文证据层（chunks，一级）。 */
export interface EvidencePack {
  readonly mode: QueryMode
  readonly question: string
  readonly entities: readonly EvidenceEntity[]
  readonly relations: readonly EvidenceRelation[]
  readonly chunks: readonly EvidenceChunk[]
  readonly communities: readonly EvidenceCommunity[]
  readonly meta: QueryMeta
}

export interface SubgraphNode {
  readonly id: number
  readonly name: string
  readonly type: EntityType
  readonly degree: number
  readonly communityId: number | null
}

export interface SubgraphEdge {
  readonly srcId: number
  readonly dstId: number
  readonly s: string
  readonly r: RelationType
  readonly o: string
  readonly w: number
  readonly evidence: readonly { readonly path: string; readonly lines: string }[]
  /** v0.3 schema v4：边有效期（同 EvidenceRelation）。 */
  readonly validFrom?: number | null
  readonly validTo?: number | null
  readonly supersededBy?: number | null
}

/** `graphrag_graph` 的输出（0204 §2.2）。 */
export interface Subgraph {
  readonly seed: string
  readonly resolved: readonly string[]
  readonly direction: 'out' | 'in' | 'both'
  readonly hops: number
  readonly nodes: readonly SubgraphNode[]
  readonly edges: readonly SubgraphEdge[]
  readonly truncated: boolean
  /** seed 多命中时的候选列表（0204 §2.2 ambiguousSeeds）。 */
  readonly ambiguousSeeds: readonly string[]
}

// ── 知识库（0207：KB 一等实体）──────────────────────────────────────────────

export type KbManaged = 'user' | 'config'

export interface KnowledgeBase {
  /** 存储目录名（slug 化 + 去重）。 */
  readonly id: string
  /** 用户可读名，注册表内唯一（大小写不敏感匹配）。 */
  readonly name: string
  /** 授权目录（realpath 前缀校验在索引时执行）。 */
  readonly roots: readonly string[]
  readonly description: string | null
  /** config 声明的库由补丁托管（Web 只读），user 库由面板/工具创建。 */
  readonly managed: KbManaged
  readonly createdAt: number
  readonly lastIndexedAt: number | null
  /** P1：KB 级自定义 schema（可选；缺省/清理后为空 = 纯内置封闭类型集）。
   * 持久化在 kbs.json 条目上（version 仍为 1），形态见 core/schema.ts KbSchema。 */
  readonly schema?: KbSchema | null
}

// ── 索引进度（0207 §3.2 面板数据源）────────────────────────────────────────

export type IndexPhase = 'scanning' | 'extracting' | 'communities' | 'summarizing' | 'done' | 'error'

export interface IndexProgress {
  readonly kbId: string
  readonly kbName: string
  readonly phase: IndexPhase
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
  readonly report: IndexReport | null
}

// ── 治理面 ───────────────────────────────────────────────────────────────────

export interface IndexStatus {
  readonly provider: string
  /** 解析到的 KB 名（总览模式为 null）。 */
  readonly kbName: string | null
  readonly files: {
    readonly indexed: number
    readonly stale: number
    readonly quarantined: number
    readonly skippedBinary: number
  }
  readonly graph: {
    readonly entities: number
    readonly relations: number
    readonly communities: number
  }
  readonly lastIndexAt: number | null
  readonly staleness: { readonly changedSinceIndex: number }
  readonly llmAvailable: boolean
  /** v0.1.11 诊断：抽取模型不可用的原因（null = 可用）。热重载后路由监听器重建、
   * 内存里没有「最近路由」时面板触发的索引立刻 NO_PROVIDER，此前无从判断是
   * 宿主 llm 服务缺席还是路由未捕获。 */
  readonly llmUnavailableReason?: 'no-llm-service' | 'no-route' | null
  /** 总览模式（未指定 kb）：全部 KB 概览。 */
  readonly kbsOverview: readonly {
    readonly name: string
    readonly filesIndexed: number
    readonly entities: number
    readonly lastIndexAt: number | null
  }[]
  /** v0.2：累计 LLM 成本（来自 extraction_batch 汇总）与索引器版本/配置指纹。 */
  readonly cost?: IndexCostSummary
  readonly indexer?: IndexerInfo
}

/** 累计成本（单个 KB；提取批次汇总，包含 aborted 的已消耗成本）。 */
export interface IndexCostSummary {
  readonly llmCalls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly batches: number
  readonly failedBatches: number
  readonly abortedBatches: number
  readonly lastBatchAt: number | null
}

/** 索引器版本与配置指纹（v0.2）：索引完成后落 meta，status 可读。 */
export interface IndexerInfo {
  readonly version: string
  readonly configHash: string
  readonly codeExtract: 'llm' | 'hybrid' | 'deterministic'
  readonly lastDeterministicFiles: number
  readonly recordedAt: number | null
  /** 当前代码配置的指纹/是否已偏离上次索引（v0.2 status 对比）。 */
  readonly currentConfigHash?: string
  readonly configStale?: boolean
}

export interface IndexReport {
  readonly files: {
    readonly new: number
    readonly changed: number
    readonly deleted: number
    readonly skipped: number
  }
  readonly graphDelta: {
    readonly entitiesAdded: number
    readonly relationsAdded: number
    readonly communitiesRebuilt: number
    readonly summariesRecomputed: number
    /** 0320：本轮社区重算方式（skipped=未触发 / incremental=受影响分量 / full=全量新 id / full-preserved=全量+稳定身份匹配）。 */
    readonly communitiesMode?: 'skipped' | 'incremental' | 'full' | 'full-preserved'
    /** 0320：通过稳定身份匹配复用旧 community id 的社区数。 */
    readonly communitiesReused?: number
  }
  readonly cost: { readonly llmCalls: number; readonly tokensIn: number; readonly tokensOut: number }
  readonly quarantined: number
  readonly aborted: boolean
  /** F2：阶段 G 单社区摘要失败数（成功轮省略为 0 语义） */
  readonly summariesFailed?: number
  /** v0.2：本轮使用确定性抽取的代码文件数。 */
  readonly deterministicFiles?: number
}

export type ForgetTarget =
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'entity'; readonly name: string }
  | { readonly kind: 'graph' }

export interface ForgetReport {
  readonly deleted: {
    readonly chunks: number
    readonly mentions: number
    readonly relations: number
    readonly entities: number
    readonly summaries: number
  }
  readonly communitiesRebuilt: number
  /** 仅 dryRun 时出现：确认是只读预演。 */
  readonly dryRun?: true
  /** 仅 file 目标 dry-run 时出现：该来源当前衍生的实体/关系/社区与计数。 */
  readonly sourceImpact?: SourceDerivedSummary
}

/** P2 知识缺口分析（只读启发式；建议不是结论，不自动改图谱）。 */
export interface KnowledgeGaps {
  readonly kbName: string
  readonly generatedAt: number
  readonly heuristic: true
  readonly note: string
  readonly counts: {
    readonly orphanEntities: number
    readonly isolatedCommunities: number
    readonly lowConfidenceRelations: number
    readonly staleFiles: number
    readonly components: number
  }
  readonly orphanEntities: readonly { readonly name: string; readonly type: string; readonly degree: number }[]
  readonly isolatedCommunities: readonly { readonly id: number; readonly memberCount: number; readonly sample: readonly string[] }[]
  readonly lowConfidenceRelations: readonly { readonly id: number; readonly src: string; readonly dst: string; readonly type: string; readonly confidence: number }[]
  readonly staleFiles: readonly { readonly path: string; readonly state: string }[]
  readonly componentsTop: readonly { readonly size: number; readonly sample: readonly string[] }[]
  readonly recommendations: readonly string[]
}

/** P2 OKF/Markdown 只读导出（单向快照；不写回图谱）。 */
export interface OkfExportOptions {
  /** 输出目录；缺省 <dataDir>/exports/okf-<kb>-<timestamp>。 */
  readonly outDir?: string
  /** 可选 cwd，参与 KB 解析（面板调用传 id，不依赖 cwd）。 */
  readonly cwd?: string
}

export interface OkfExportResult {
  readonly format: 'okf-markdown-v1'
  readonly kbName: string
  /** 写入文件的绝对目录。 */
  readonly outDir: string
  readonly generatedAt: number
  readonly files: readonly { readonly path: string; readonly bytes: number }[]
  readonly stats: { readonly entities: number; readonly relations: number; readonly communities: number; readonly files: number; readonly bytes: number }
  readonly note: string
}

/** v0.3 P1：实体归并/别名身份管理（显式审计，可撤销手动合并）。 */
export const MERGE_RULE_VERSION = 'norm-name-v1'

export interface IdentityEntity {
  readonly id: number
  readonly name: string
  readonly type: EntityType
  readonly degree: number
  readonly communityId: number | null
  readonly aliases: readonly string[]
}

/** 归并审计：手动 merge 有 sourceId/targetId 且可 undo；自动 norm-name 归并 sourceId=null（仅留痕）。 */
export interface MergeAuditEntry {
  readonly id: number
  readonly sourceId: number | null
  readonly targetId: number
  readonly sourceName: string
  readonly targetName: string
  readonly rule: 'manual-merge' | 'norm-name' | 'norm-split'
  readonly score: number
  readonly at: number
  readonly undoneAt: number | null
  readonly canUndo: boolean
  /** 自动 norm-name 归并被拆分的时间（null=未拆分）。 */
  readonly splitAt: number | null
  /** 是否可执行「拆分回独立实体」（仅未拆分的自动 norm-name 归并）。 */
  readonly canSplit: boolean
}

export interface AliasAuditEntry {
  readonly id: number
  readonly entityId: number
  readonly alias: string
  readonly action: 'add' | 'remove'
  readonly actor: 'auto' | 'user'
  readonly at: number
}

export interface IdentityOverview {
  readonly kbName: string
  readonly ruleVersion: string
  readonly entities: readonly IdentityEntity[]
  readonly merges: readonly MergeAuditEntry[]
  readonly aliasAudit: readonly AliasAuditEntry[]
}

export interface AliasMutationResult {
  readonly entity: IdentityEntity
  readonly changed: boolean
}

export interface MergeEntitiesResult {
  readonly audit: MergeAuditEntry
  readonly target: IdentityEntity
}

export interface UndoMergeResult {
  readonly audit: MergeAuditEntry
  readonly restored: readonly IdentityEntity[]
}

/** 自动 norm-name 归并拆分（0319）：把被自动并入的展示名拆回独立实体。 */
export interface SplitAutoMergeResult {
  readonly audit: MergeAuditEntry
  readonly target: IdentityEntity
  /** 拆分恢复出的独立实体。 */
  readonly restored: IdentityEntity
  /** 从目标迁移到新实体的 mention 数（按 span 原文精确匹配该展示名）。 */
  readonly movedMentions: number
}

// ── 稳定错误码（0204 §5）────────────────────────────────────────────────────

export const ERROR_CODES = [
  'NOT_AUTHORIZED',
  'NOT_INDEXED',
  'INDEX_IN_PROGRESS',
  'NO_SEED',
  'AMBIGUOUS_SEED',
  'KB_AMBIGUOUS',
  'INVALID',
  'QUARANTINED',
  'NO_PROVIDER',
  'MISSING_CREDENTIAL',
  'ABORTED',
  'LLM_TIMEOUT',
  'CONTEXT_WINDOW',
  'SCHEMA_FUTURE',
  'INVALID_SCHEMA',
  'NOTE_NOT_FOUND',
  'NOTE_ALREADY_REVIEWED',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export class GraphRagError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(`[${code}] ${message}`)
    this.name = 'GraphRagError'
  }
}

/** asOf 解析（schema v4 P1 bi-temporal）：接受 epoch ms（number 或纯数字字符串）或
 * ISO 8601 字符串；非法/非有限值抛 INVALID。返回 epoch ms。 */
export function parseAsOf(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) throw new GraphRagError('INVALID', `asOf 必须为非负 epoch ms 或 ISO 时间字符串：${input}`)
    return Math.trunc(input)
  }
  const s = input.trim()
  if (s === '') throw new GraphRagError('INVALID', 'asOf 不能为空')
  if (/^-?\d+$/.test(s)) {
    const ms = Number(s)
    if (!Number.isFinite(ms) || ms < 0) throw new GraphRagError('INVALID', `asOf 数值非法：${s}`)
    return Math.trunc(ms)
  }
  const ms = Date.parse(s)
  if (Number.isNaN(ms)) throw new GraphRagError('INVALID', `asOf 无法解析为时间：${s}（接受 epoch ms 或 ISO 8601）`)
  return ms
}
