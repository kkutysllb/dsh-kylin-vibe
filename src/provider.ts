/** 本地引擎 Provider v2（docs/02-design/0207）：多知识库 + 宿主 llm 惰性解析。
 *
 * 职责边界：KB 注册表（kbs.json）、按库隔离的 SQLite store、配置声明合并、
 * 降级矩阵（无 llm：词法/遍历可用，抽取/摘要/索引返回 NO_PROVIDER）。
 * 不触碰工具面（tool.ts）。
 */

import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'

import { llmCompleterOf, llmServiceOf, loadLastRoute, resolveDataDir, saveLastRoute, visionCompleterOf, watchSessionRoutes, type SessionRouteWatcher } from './adapter.ts'
import { estimateTokens } from './core/chunker.ts'
import type { ChunkOptions } from './core/chunker.ts'
import { extractChunk, type LlmCompleter, type VisionCompleter } from './core/extractor.ts'
import { runIngest, type CodeExtractMode, type CommunitySummarizer, type IngestConfig } from './core/ingest.ts'
import { routeQueryMode } from './core/query-router.ts'
import { buildOkfBundle } from './core/okf.ts'
import {
  DEFAULT_PROACTIVE_MODE, effectiveProactiveMode, isProactiveMode, normalizeProactiveSettings,
  type ProactiveEvent, type ProactiveMode, type ProactivePrecheckInput, type ProactivePrecheckResult,
  type ProactiveSetPatch, type ProactiveSettings, type ProactiveStats, type ProactiveTotals,
} from './core/proactive.ts'
import { extractTerms } from './core/lexical.ts'
import { KbRegistry, migrateLegacyWorkspaces } from './core/kb.ts'
import { MEMORY_NOTE_PATH_PREFIX, SqliteGraphStore, type MemoryNoteRow } from './core/graphstore.ts'
import { diffAgainstIndex, scanRoots } from './core/scanner.ts'
import { lexicalGlobalScorer, searchGlobal, searchLocal, searchTraversal, type GlobalScorer } from './core/search.ts'
import {
  GraphRagError,
  type AliasMutationResult, type EvidencePack, type ForgetOptions, type ForgetReport, type ForgetTarget, type IdentityOverview, type IndexCostSummary, type IndexerInfo, type KnowledgeGaps,
  type MergeEntitiesResult, type OkfExportOptions, type OkfExportResult, type SplitAutoMergeResult, type UndoMergeResult,
  type IndexProgress, type KnowledgeBase, type IndexReport, type IndexStatus, type Subgraph,
} from './core/types.ts'
import type { Context } from '@deepseek-ai/cordis'
import { GraphRagServiceImpl, type EntityCard, type GraphRagProvider, type HealthReport, type IndexOptions, type KbRef, type MemoryNoteView, type QueryInput, type ReviewSample, type TraverseInput } from './index.ts'

// ── 配置（0205 §7 / 0207 §2：防御性钳制）───────────────────────────────────

function noteViewOf(row: MemoryNoteRow): MemoryNoteView {
  return {
    id: row.id, title: row.title, note: row.note, tags: row.tags,
    evidence: row.evidence, sourceRef: row.sourceRef, status: row.status,
    createdAt: row.createdAt, reviewedAt: row.reviewedAt,
    reviewActor: row.reviewActor, reviewReason: row.reviewReason,
    sourcePath: row.sourceId === null ? null : MEMORY_NOTE_PATH_PREFIX + row.id,
  }
}

export interface ProviderConfigInput {
  /** patch 行 config 是普通对象：字段按 unknown 防御钳制。 */
  readonly roots?: readonly unknown[]
  readonly excludes?: readonly unknown[]
  readonly dataDir?: string
  readonly model?: { readonly provider?: unknown; readonly model?: unknown; readonly maxTokens?: number } | null
  readonly extract?: { readonly minConfidence?: number; readonly repairRetries?: number }
  readonly community?: { readonly recomputeThreshold?: number; readonly incremental?: unknown }
  readonly chunk?: ChunkOptions
  readonly retry?: { readonly rateLimitRetries?: number; readonly baseDelayMs?: number }
  /** v0.2：代码文件抽取策略（llm|hybrid|deterministic，缺省 hybrid）。 */
  readonly codeExtract?: unknown
  /** v0.2：自动预检初始档位（off|hint|evidence，缺省 off；面板持久化设置优先）。 */
  readonly proactiveMode?: unknown
  /** 检索消融/部署调优：默认 rrf + chunkNodes true + maxChunkNodes 5000 + tripleWeights true。 */
  readonly retrieval?: { readonly chunkFusion?: unknown; readonly chunkNodes?: unknown; readonly maxChunkNodes?: unknown; readonly tripleWeights?: unknown }
  /** 配置声明的知识库（托管库：面板只读）。 */
  readonly kbs?: readonly {
    readonly name?: unknown
    readonly roots?: readonly unknown[]
    readonly description?: unknown
  }[]
}

export interface ProviderConfig {
  readonly excludes?: readonly string[]
  readonly dataDir: string
  readonly model: { readonly provider: string; readonly model: string; readonly maxTokens?: number } | null
  readonly extract: { readonly minConfidence: number; readonly repairRetries: number }
  readonly community: { readonly recomputeThreshold: number; readonly incremental: boolean }
  readonly chunk?: ChunkOptions
  readonly retry: { readonly rateLimitRetries: number; readonly baseDelayMs: number }
  readonly codeExtract: CodeExtractMode
  readonly proactiveMode: ProactiveMode
  readonly retrieval: RetrievalConfig
}

export interface RetrievalConfig {
  readonly chunkFusion: 'rrf' | 'append'
  readonly chunkNodes: boolean
  readonly maxChunkNodes: number
  readonly tripleWeights: boolean
}

/** 抽取模型彻底无来源（显式配置与会话路由跟随都落空）时的错误指引：
 * 面向 agent 转述——写清两条可行路径，agent 可据此直接指导用户。 */
const NO_PROVIDER_GUIDANCE =
  '抽取模型不可用：插件未配置 dsh-kylin-vibe/provider 的 model.{provider, model}，也未捕获到宿主会话的当前模型路由。二选一：' +
  '①在宿主会话里发送一条消息（建库表单选定的模型会随 agent 代建自动生效），然后重新发起索引；' +
  '②在插件配置中显式设置 model.provider 与 model.model（两项都必填）' +
  '。插件刚热重载或宿主刚重启时，会话路由监听器尚未收到事件——发一条消息即可（v0.1.11 起上次见到的路由会跨重载保留）'

/** patch 行 config 是普通对象：逐字段防御钳制（学 automation Config 处理）。 */
export function clampConfig(raw: ProviderConfigInput, env: NodeJS.ProcessEnv = process.env): ProviderConfig {  const model = raw.model != null
    && typeof raw.model.provider === 'string' && raw.model.provider !== ''
    && typeof raw.model.model === 'string' && raw.model.model !== ''
    ? { provider: raw.model.provider, model: raw.model.model, maxTokens: raw.model.maxTokens }
    : null
  return {
    excludes: Array.isArray(raw.excludes) ? raw.excludes.filter((x): x is string => typeof x === 'string') : undefined,
    dataDir: resolveDataDir(typeof raw.dataDir === 'string' ? raw.dataDir : undefined, env),
    model,
    extract: {
      minConfidence: clampNum(raw.extract?.minConfidence, 0.1, 1, 0.6),
      repairRetries: Math.trunc(clampNum(raw.extract?.repairRetries, 0, 2, 1)),
    },
    community: {
      recomputeThreshold: clampNum(raw.community?.recomputeThreshold, 0, 1, 0.05),
      // 0320：社区增量重算开关（缺省 true；显式 false 退回全量 LPA 旧语义）
      incremental: typeof raw.community?.incremental === 'boolean' ? raw.community.incremental : true,
    },
    chunk: raw.chunk,
    retry: {
      rateLimitRetries: Math.trunc(clampNum(raw.retry?.rateLimitRetries, 0, 5, 3)),
      baseDelayMs: Math.trunc(clampNum(raw.retry?.baseDelayMs, 0, 30_000, 500)),
    },
    codeExtract: raw.codeExtract === 'llm' || raw.codeExtract === 'deterministic' || raw.codeExtract === 'hybrid' ? raw.codeExtract : 'hybrid',
    proactiveMode: isProactiveMode(raw.proactiveMode) ? raw.proactiveMode : DEFAULT_PROACTIVE_MODE,
    retrieval: {
      chunkFusion: raw.retrieval?.chunkFusion === 'append' ? 'append' : 'rrf',
      chunkNodes: raw.retrieval?.chunkNodes !== false,
      maxChunkNodes: Math.trunc(clampNum(raw.retrieval?.maxChunkNodes, 1, 1_000_000, 5000)),
      tripleWeights: raw.retrieval?.tripleWeights !== false,
    },
  }
}

/** v0.2：索引器语义版本（prompt/分块/归并/确定性抽取任一变化时递增，status 可见）。 */
export const INDEXER_VERSION = 'graphrag-indexer-v0.3'

function clampNum(v: unknown, min: number, max: number, dflt: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt
}

/** 配置声明的 KB（托管）：名称/roots 逐项钳制，非法项跳过。 */
export function declaredKbsOf(raw: ProviderConfigInput): { name: string; roots: string[]; description: string | null }[] {
  const out: { name: string; roots: string[]; description: string | null }[] = []
  if (!Array.isArray(raw.kbs)) return out
  for (const k of raw.kbs) {
    const name = typeof k?.name === 'string' && k.name.trim() !== '' ? k.name.trim() : null
    const roots = Array.isArray(k?.roots)
      ? (k.roots as readonly unknown[]).filter((r: unknown): r is string => typeof r === 'string' && r !== '')
      : []
    if (name === null || roots.length === 0) continue
    out.push({ name, roots, description: typeof k?.description === 'string' ? k.description : null })
  }
  return out
}

// ── 社区摘要（0203 §1.8 prompt 契约）───────────────────────────────────────

function summarizerOf(llm: LlmCompleter): CommunitySummarizer {
  return async ({ members, topEdges }) => {
    const memberText = members.map(m => `${m.name}（${m.type}）${m.description ?? ''}`).join('\n')
    const edgeText = topEdges.map(e => `${e.s} -[${e.r}]-> ${e.o}`).join('\n')
    const out = await llm.complete(
      '你是知识库摘要器。基于以下实体、关系与描述，生成 ≤150 字的社区主题摘要：该社区代表什么、内部主要关系、与外部的边界。仅输出 JSON：{"summary":"...","top":["代表实体名", ...]}',
      `实体：\n${memberText}\n\n关系：\n${edgeText}`,
    )
    try {
      const parsed = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)) as { summary?: unknown }
      const summary = typeof parsed.summary === 'string' ? parsed.summary : out
      return summary
    } catch {
      return out // 解析失败退回原文（摘要层容忍降级）
    }
  }
}

/** global 的 LLM 打分器（0203 §2.2 map）：摘要 10 个/批送 LLM 打 0-10 分；
 * 单批解析失败回落该批词法分（检索可用性优先于打分质量）。成本（调用数/
 * token）随结果返回进 QueryMeta。 */
export function llmGlobalScorer(llm: LlmCompleter, batchSize = 10): GlobalScorer {
  return {
    score: lexicalGlobalScorer.score,
    async scoreAll(question, summaries) {
      const scores = summaries.map(() => 0)
      let llmCalls = 0
      let tokensIn = 0
      let tokensOut = 0
      for (let i = 0; i < summaries.length; i += batchSize) {
        const batch = summaries.slice(i, i + batchSize)
        const user = `问题：${question}\n\n${batch.map((s, j) => `[${i + j}] ${s}`).join('\n\n')}`
        llmCalls++
        tokensIn += estimateTokens(user)
        try {
          const out = await llm.complete(
            '你是知识社区相关性打分器。给定问题与若干社区摘要，为每条摘要打 0-10 的整数相关分（10=直接回答该问题，0=无关）。仅输出 JSON：{"scores":[9, 3, …]}，数组长度与输入条数一致。',
            user,
          )
          tokensOut += estimateTokens(out)
          const parsed = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)) as { scores?: unknown }
          if (Array.isArray(parsed.scores)) {
            parsed.scores.forEach((v, j) => {
              if (typeof v === 'number' && Number.isFinite(v) && i + j < scores.length) scores[i + j] = Math.min(10, Math.max(0, v))
            })
            continue
          }
        } catch {
          tokensOut += 0 // 调用失败：该批回落词法分
        }
        batch.forEach((s, j) => { scores[i + j] = lexicalGlobalScorer.score(question, s) })
      }
      return { scores, llmCalls, tokensIn, tokensOut }
    },
  }
}

// ── Provider 实现 ────────────────────────────────────────────────────────────

export interface LocalProviderDeps {
  /** 宿主 ctx（用于 llm 非严格读取）；无 llm 时传 null 进降级矩阵。 */
  readonly ctx: Context | null
  /** 直注 completer（测试/嵌入用；优先于 ctx.llm 路由）。 */
  readonly llm?: LlmCompleter | null
  /** 会话模型路由跟随（配置 model 缺省时的抽取模型来源；apply 装配）。 */
  readonly routes?: SessionRouteWatcher | null
}

/** 抽样审查统计（0207 §4.2）：持久化到 `<kbDir>/review.json`。 */
interface ReviewStats {
  readonly sampled: number
  readonly correct: number
  readonly corrected: number
  /** 低置信区间（<0.8）单独统计。 */
  readonly lowConfSampled: number
  readonly lowConfCorrect: number
}

const EMPTY_REVIEW_STATS: ReviewStats = { sampled: 0, correct: 0, corrected: 0, lowConfSampled: 0, lowConfCorrect: 0 }

interface ProactiveFileState {
  settings: ProactiveSettings
  last: ProactiveEvent | null
  recent: ProactiveEvent[]
  totals: ProactiveTotals
}

export class LocalGraphRagProvider implements GraphRagProvider {
  readonly id = 'local-sqlite'
  private readonly registry: KbRegistry
  private readonly stores = new Map<string, SqliteGraphStore>()
  private readonly directLlm: LlmCompleter | null
  private cachedLlm: LlmCompleter | null | undefined
  /** 审查状态（按 KB）：排除的关系 id 集（内存视图，权威在库 confidence<0）
   * + 抽样统计（持久化 review.json，0207 §4.2）。 */
  private readonly reviewExclude = new Map<string, Set<number>>()
  private readonly reviewStats = new Map<string, ReviewStats>()
  /** v0.2 自动预检设置/统计（持久化 <dataDir>/proactive.json，惰性加载）。 */
  private proactiveState: ProactiveFileState | null = null

  constructor(private readonly config: ProviderConfig, private readonly deps: LocalProviderDeps, declared: readonly { name: string; roots: string[]; description: string | null }[] = []) {
    this.directLlm = deps.llm ?? null
    this.cachedLlm = this.directLlm !== null ? this.directLlm : undefined
    mkdirSync(config.dataDir, { recursive: true })
    this.registry = KbRegistry.load(config.dataDir)
    migrateLegacyWorkspaces(config.dataDir, this.registry, declared[0]?.roots ?? [])
    for (const d of declared) {
      if (this.registry.byName(d.name) === undefined) {
        this.registry.create({ name: d.name, roots: d.roots, description: d.description }, 'config')
      }
    }
  }

  /** 调用时惰性解析（0.2.0 宿主实测：未 inject 的服务属性访问会抛错，
   * 必须走 reflect.get 非严格读取；且插件 apply 可能早于 llm provide）。
   * 模型路由解析序：显式配置 model（两项都非空）> 会话路由跟随（优先触发
   * 索引的会话，面板触发回落最近一次会话请求头）——配置缺省不再直接拒绝。
   * 跟随路由不缓存（宿主当前选择可变）；解析失败不缓存 null（llm 可能后到）。 */
  private completer(sessionId?: string): LlmCompleter | null {
    if (this.directLlm !== null) return this.directLlm
    const ctx = this.deps.ctx
    if (ctx === null) return null
    if (llmServiceOf(ctx) === null) return null
    const fixed = this.config.model
    if (fixed !== null) {
      if (this.cachedLlm === undefined || this.cachedLlm === null) {
        this.cachedLlm = llmCompleterOf(ctx, fixed, this.config.retry)
      }
      return this.cachedLlm
    }
    const route = this.deps.routes?.routeFor(sessionId) ?? null
    if (route === null) return null
    return llmCompleterOf(ctx, route, this.config.retry)
  }

  /** 抽取模型不可用的原因（status 暴露，面板/agent 可见；null = 可用）。
   * 与 completer() 同一判定序：直注 > 宿主 llm 服务 > 显式 model > 会话路由。 */
  llmUnavailableReason(): 'no-llm-service' | 'no-route' | null {
    if (this.directLlm !== null) return null
    const ctx = this.deps.ctx
    if (ctx === null || llmServiceOf(ctx) === null) return 'no-llm-service'
    if (this.config.model !== null) return null
    return (this.deps.routes?.routeFor(undefined) ?? null) === null ? 'no-route' : null
  }

  /** 视觉链路（可选）：附件服务缺席或模型路由未定 → null（ingest 据此降级）。
   * 视觉只在显式配置 model 时启用：跟随会话路由可能选中无视觉能力的模型，
   * 让图片文件以 LLM_ERROR 失败不如明确降级为 vision-unavailable。 */
  private cachedVision: VisionCompleter | null | undefined
  private visionOf(): VisionCompleter | null {
    if (this.cachedVision !== undefined) return this.cachedVision
    const ctx = this.deps.ctx
    const model = this.config.model
    if (ctx === null || model === null) {
      this.cachedVision = null
      return null
    }
    this.cachedVision = visionCompleterOf(ctx, model, this.config.retry)
    return this.cachedVision
  }

  /** global 打分器（0203 §2.2）：llm 可用时注入分批 LLM 打分（10 个/批，
   * 词法兜底）；不可用时回落纯词法——查询零 LLM 的降级语义保持可用。 */
  private globalScorer(): GlobalScorer {
    const llm = this.completer()
    return llm === null ? lexicalGlobalScorer : llmGlobalScorer(llm)
  }

  // ── KB 管理面 ─────────────────────────────────────────────────────────────

  listKbs(): readonly KnowledgeBase[] {
    return this.registry.list()
  }

  createKb(input: { readonly name: string; readonly roots: readonly string[]; readonly description?: string }): KnowledgeBase {
    const kb = this.registry.create({ name: input.name, roots: input.roots, description: input.description ?? null }, 'user')
    mkdirSync(this.kbDir(kb.id), { recursive: true })
    return kb
  }

  updateKb(id: string, patch: { readonly name?: string; readonly roots?: readonly string[]; readonly description?: string | null }): KnowledgeBase {
    return this.registry.update(id, patch)
  }

  /** P1：读 KB 自定义 schema（无配置返回 { schema: null } = 纯内置类型集）。 */
  getKbSchema(id: string): { readonly schema: import('./core/schema.ts').KbSchema | null } {
    return { schema: this.registry.schemaOf(id) }
  }

  /** P1：设置/清除 KB 自定义 schema。schema=null 清除；非法配置抛 INVALID_SCHEMA。
   * 更新 schema 不要求重建图谱（旧图谱中的历史类型字符串保持可读），仅影响后续抽取。 */
  setKbSchema(id: string, schema: unknown): KnowledgeBase {
    return this.registry.setSchema(id, schema)
  }

  deleteKb(id: string): ForgetReport {
    const before = this.storeById(id).counts()
    this.stores.get(id)?.close()
    this.stores.delete(id)
    rmSync(this.kbDir(id), { recursive: true, force: true })
    this.registry.remove(id)
    return {
      deleted: {
        chunks: before.chunks, mentions: before.mentions, relations: before.relations,
        entities: before.entities, summaries: before.summaries,
      },
      communitiesRebuilt: before.communities,
    }
  }

  /** KB 解析链（0207 §2.2）：id → name → ①cwd 命中唯一库 → ②唯一库 → ③候选。 */
  resolveKb(ref: KbRef | undefined, cwd?: string): KnowledgeBase {
    if (ref?.id !== undefined && ref.id !== '') {
      const kb = this.registry.byId(ref.id)
      if (kb === undefined) throw new GraphRagError('KB_AMBIGUOUS', `未找到知识库 id：${ref.id}；可用：${this.kbNames()}`)
      return kb
    }
    if (ref?.name !== undefined && ref.name !== '') {
      const kb = this.registry.byName(ref.name)
      if (kb === undefined) throw new GraphRagError('KB_AMBIGUOUS', `未找到知识库：${ref.name}；可用：${this.kbNames()}`)
      return kb
    }
    const all = this.registry.list()
    if (cwd !== undefined) {
      let cwdReal = cwd
      try { cwdReal = realpathSync(cwd) } catch { /* 保持原值 */ }
      const byCwd = this.registry.byCwd(cwdReal)
      if (byCwd !== undefined) return byCwd
    }
    if (all.length === 1) return all[0] as KnowledgeBase
    if (all.length === 0) throw new GraphRagError('NOT_INDEXED', '尚无任何知识库；先在面板创建，或调用 graphrag_index（kb + create）')
    throw new GraphRagError('KB_AMBIGUOUS', `存在多个知识库，请指定 kb：${this.kbNames()}`)
  }

  private kbNames(): string {
    return this.registry.list().map(k => k.name).join(' / ') || '（无）'
  }

  // ── 按库存储 ──────────────────────────────────────────────────────────────

  private kbDir(kbId: string): string {
    return `${this.config.dataDir}/kbs/${kbId}`
  }

  private storeById(kbId: string): SqliteGraphStore {
    const existing = this.stores.get(kbId)
    if (existing) return existing
    const dir = this.kbDir(kbId)
    mkdirSync(dir, { recursive: true })
    const store = new SqliteGraphStore(`${dir}/graphrag.db`)
    this.stores.set(kbId, store)
    return store
  }

  private storeOf(kb: KnowledgeBase): SqliteGraphStore {
    return this.storeById(kb.id)
  }

  dispose(): void {
    for (const s of this.stores.values()) s.close()
    this.stores.clear()
  }

  // ── 索引器版本 / 配置指纹 / 累计成本（v0.2）──────────────────────────────────

  private currentIndexer(): { version: string; configHash: string; codeExtract: CodeExtractMode } {
    const cfg = {
      version: INDEXER_VERSION, chunk: this.config.chunk ?? null,
      extract: this.config.extract, community: this.config.community, codeExtract: this.config.codeExtract,
    }
    return {
      version: INDEXER_VERSION,
      configHash: createHash('sha256').update(JSON.stringify(cfg)).digest('hex').slice(0, 12),
      codeExtract: this.config.codeExtract,
    }
  }

  private recordIndexer(store: SqliteGraphStore, deterministicFiles: number): void {
    try {
      store.setMeta('indexer-info', JSON.stringify({
        ...this.currentIndexer(), lastDeterministicFiles: deterministicFiles, recordedAt: Date.now(),
      }))
    } catch { /* meta 写入失败不阻断索引结果 */ }
  }

  private indexerInfoOf(store: SqliteGraphStore): IndexerInfo {
    const cur = this.currentIndexer()
    const raw = store.meta('indexer-info')
    if (raw !== null) {
      try {
        const p = JSON.parse(raw) as Partial<IndexerInfo>
        if (typeof p.version === 'string' && typeof p.configHash === 'string'
          && (p.codeExtract === 'llm' || p.codeExtract === 'hybrid' || p.codeExtract === 'deterministic')) {
          return {
            version: p.version, configHash: p.configHash, codeExtract: p.codeExtract,
            lastDeterministicFiles: typeof p.lastDeterministicFiles === 'number' && Number.isFinite(p.lastDeterministicFiles) ? p.lastDeterministicFiles : 0,
            recordedAt: typeof p.recordedAt === 'number' && Number.isFinite(p.recordedAt) ? p.recordedAt : null,
            currentConfigHash: cur.configHash,
            configStale: p.version !== cur.version || p.configHash !== cur.configHash,
          }
        }
      } catch { /* 损坏 meta → 回落当前默认 */ }
    }
    return { ...cur, lastDeterministicFiles: 0, recordedAt: null, currentConfigHash: cur.configHash, configStale: false }
  }

  // ── 自动预检（push 通道，v0.2）：设置 / 统计 / 单次预检 ──────────────────────

  private proactiveFilePath(): string {
    return join(this.config.dataDir, 'proactive.json')
  }

  private proactiveStateLoad(): ProactiveFileState {
    if (this.proactiveState !== null) return this.proactiveState
    let st: ProactiveFileState = {
      settings: { mode: this.config.proactiveMode, disabledKbIds: [] },
      last: null, recent: [], totals: { attempts: 0, withResults: 0, hints: 0, evidence: 0 },
    }
    const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0)
    try {
      const raw = JSON.parse(readFileSync(this.proactiveFilePath(), 'utf8')) as Record<string, unknown>
      const settings = normalizeProactiveSettings(raw['settings'], this.config.proactiveMode)
      const totalsRaw = (typeof raw['totals'] === 'object' && raw['totals'] !== null ? raw['totals'] : {}) as Record<string, unknown>
      const parseEvent = (v: unknown): ProactiveEvent | null => {
        if (typeof v !== 'object' || v === null) return null
        const e = v as Record<string, unknown>
        if (typeof e['kbId'] !== 'string' || typeof e['kbName'] !== 'string' || (e['mode'] !== 'hint' && e['mode'] !== 'evidence') || typeof e['at'] !== 'number') return null
        const out: { -readonly [K in keyof ProactiveEvent]: ProactiveEvent[K] } = {
          at: e['at'], kbId: e['kbId'], kbName: e['kbName'], mode: e['mode'],
          question: typeof e['question'] === 'string' ? e['question'].slice(0, 120) : '',
          results: n(e['results']), entities: n(e['entities']), relations: n(e['relations']), staleFiles: n(e['staleFiles']),
        }
        if (typeof e['sessionId'] === 'string') out.sessionId = e['sessionId']
        if (typeof e['intent'] === 'string') out.intent = e['intent']
        if (typeof e['intentLabel'] === 'string') out.intentLabel = e['intentLabel']
        return out
      }
      const last = parseEvent(raw['last'])
      const recent = Array.isArray(raw['recent'])
        ? raw['recent'].map(parseEvent).filter((x): x is ProactiveEvent => x !== null).slice(0, 20)
        : []
      st = {
        settings, last, recent,
        totals: { attempts: n(totalsRaw['attempts']), withResults: n(totalsRaw['withResults']), hints: n(totalsRaw['hints']), evidence: n(totalsRaw['evidence']) },
      }
    } catch { /* 无文件/损坏 → 默认值 */ }
    this.proactiveState = st
    return st
  }

  private proactiveSave(): void {
    const st = this.proactiveState
    if (st === null) return
    try {
      mkdirSync(this.config.dataDir, { recursive: true })
      writeFileSync(this.proactiveFilePath(), JSON.stringify({ version: 1, ...st }, null, 2))
    } catch { /* 写失败保留内存态 */ }
  }

  proactiveStats(): ProactiveStats {
    const st = this.proactiveStateLoad()
    return {
      settings: { mode: st.settings.mode, disabledKbIds: [...st.settings.disabledKbIds] },
      last: st.last, recent: [...st.recent], totals: { ...st.totals },
    }
  }

  setProactiveSettings(patch: ProactiveSetPatch): ProactiveStats {
    const st = this.proactiveStateLoad()
    if (patch.mode !== undefined && !isProactiveMode(patch.mode)) {
      throw new GraphRagError('INVALID', 'proactive mode 必须是 off|hint|evidence')
    }
    let disabled = st.settings.disabledKbIds
    if (patch.disabledKbIds !== undefined) {
      const known = new Set(this.registry.list().map(k => k.id))
      disabled = [...new Set(patch.disabledKbIds.filter((id): id is string => typeof id === 'string' && known.has(id)))].slice(0, 200)
    }
    st.settings = normalizeProactiveSettings({ mode: patch.mode ?? st.settings.mode, disabledKbIds: disabled }, this.config.proactiveMode)
    this.proactiveSave()
    return this.proactiveStats()
  }

  private recordProactiveEvent(event: ProactiveEvent): void {
    const st = this.proactiveStateLoad()
    const e: ProactiveEvent = {
      at: event.at, kbId: event.kbId, kbName: event.kbName, mode: event.mode,
      question: event.question.slice(0, 120), results: event.results, entities: event.entities,
      relations: event.relations, staleFiles: event.staleFiles,
      ...(event.sessionId !== undefined ? { sessionId: event.sessionId } : {}),
      ...(event.intent !== undefined ? { intent: event.intent } : {}),
      ...(event.intentLabel !== undefined ? { intentLabel: event.intentLabel } : {}),
    }
    st.last = e
    st.recent = [e, ...st.recent].slice(0, 20)
    st.totals = {
      attempts: st.totals.attempts + 1,
      withResults: st.totals.withResults + (e.results > 0 ? 1 : 0),
      hints: st.totals.hints + (e.mode === 'hint' ? 1 : 0),
      evidence: st.totals.evidence + (e.mode === 'evidence' ? 1 : 0),
    }
    this.proactiveSave()
  }

  /** 确定性意图预检：只在 cwd 命中唯一 KB 时工作；local 检索零 LLM；不触发索引/删除。 */
  async proactivePrecheck(input: ProactivePrecheckInput): Promise<ProactivePrecheckResult> {
    const st = this.proactiveStateLoad()
    let kb: KnowledgeBase | undefined
    try { kb = this.registry.byCwd(realpathSync(input.cwd)) ?? this.registry.byCwd(input.cwd) } catch { kb = this.registry.byCwd(input.cwd) }
    if (kb === undefined) return { triggered: false, reason: 'no-kb' }
    const mode = effectiveProactiveMode(st.settings, kb.id)
    if (mode === 'off') return { triggered: false, reason: 'off', kbId: kb.id, kbName: kb.name }
    const store = this.storeOf(kb)
    if (store.counts().sources === 0) return { triggered: false, reason: 'not-indexed', kbId: kb.id, kbName: kb.name }
    const staleFiles = store.listSources().filter(s => s.state !== 'merged' && s.state !== 'deleted' && s.state !== 'disabled').length
    let pack: EvidencePack
    try {
      pack = searchLocal(store, input.question.slice(0, 500), {
        maxTokens: mode === 'evidence' ? 1400 : 900, chunkLimit: 4, topK: 20, chunkPerEntity: 1,
        chunkFusion: this.config.retrieval.chunkFusion,
        ppr: { chunkNodes: this.config.retrieval.chunkNodes, maxChunkNodes: this.config.retrieval.maxChunkNodes, tripleWeights: this.config.retrieval.tripleWeights },
      })
    } catch (error) {
      const reason = error instanceof GraphRagError && error.code === 'NO_SEED' ? 'no-seed' : 'error'
      this.recordProactiveEvent({ at: Date.now(), kbId: kb.id, kbName: kb.name, mode, intent: input.intent, intentLabel: input.intentLabel, sessionId: input.sessionId, question: input.question.slice(0, 120), results: 0, entities: 0, relations: 0, staleFiles })
      return { triggered: false, reason, kbId: kb.id, kbName: kb.name, mode }
    }
    const chunks = pack.chunks.map(c => ({ path: c.path, lines: c.lines, text: c.text }))
    const topEntities = pack.entities.slice(0, 5).map(e => e.name)
    this.recordProactiveEvent({ at: Date.now(), kbId: kb.id, kbName: kb.name, mode, intent: input.intent, intentLabel: input.intentLabel, sessionId: input.sessionId, question: input.question.slice(0, 120), results: chunks.length, entities: pack.entities.length, relations: pack.relations.length, staleFiles })
    if (chunks.length === 0) return { triggered: false, reason: 'no-seed', kbId: kb.id, kbName: kb.name, mode }
    return { triggered: true, kbId: kb.id, kbName: kb.name, mode, chunks, entityCount: pack.entities.length, relationCount: pack.relations.length, staleFiles, topEntities }
  }

  // ── 审查统计持久化（review.json，0207 §4.2）─────────────────────────────

  private reviewFileOf(kbId: string): string {
    return join(this.kbDir(kbId), 'review.json')
  }

  /** 读（带缓存）；文件损坏回落零值不阻塞审查。 */
  private reviewStatsOf(kbId: string): ReviewStats {
    const cached = this.reviewStats.get(kbId)
    if (cached !== undefined) return cached
    let stats = EMPTY_REVIEW_STATS
    try {
      const raw = JSON.parse(readFileSync(this.reviewFileOf(kbId), 'utf8')) as Partial<ReviewStats>
      if (typeof raw.sampled === 'number' && Number.isFinite(raw.sampled)) {
        stats = {
          sampled: raw.sampled,
          correct: typeof raw.correct === 'number' ? raw.correct : 0,
          corrected: typeof raw.corrected === 'number' ? raw.corrected : 0,
          lowConfSampled: typeof raw.lowConfSampled === 'number' ? raw.lowConfSampled : 0,
          lowConfCorrect: typeof raw.lowConfCorrect === 'number' ? raw.lowConfCorrect : 0,
        }
      }
    } catch { /* 无文件/损坏：零值起步 */ }
    this.reviewStats.set(kbId, stats)
    return stats
  }

  private saveReviewStats(kbId: string, stats: ReviewStats): void {
    this.reviewStats.set(kbId, stats)
    try {
      mkdirSync(this.kbDir(kbId), { recursive: true })
      writeFileSync(this.reviewFileOf(kbId), JSON.stringify({ version: 1, ...stats }, null, 2))
    } catch { /* 写失败保留内存态 */ }
  }

  // ── 后台索引与进度（0207 §3.2 面板数据源）─────────────────────────────

  private readonly progressRecords = new Map<string, IndexProgress>()
  private readonly controllers = new Map<string, AbortController>()

  /** 面板触发的后台索引：立即返回，进度经 progress() 轮询。同库互斥。
   * sessionId：agent 工具触发时传入（抽取模型跟随该会话当前路由）；面板触发不传（回落全局最新路由）。 */
  indexBackground(target: KbRef, opts: IndexOptions, sessionId?: string): { readonly started: boolean } {
    const kb = this.resolveKb(target)
    const running = this.progressRecords.get(kb.id)
    if (running !== undefined && running.phase !== 'done' && running.phase !== 'error') {
      return { started: false }
    }
    if (this.effectiveRoots(kb).length === 0) {
      throw new GraphRagError('NOT_AUTHORIZED', `知识库「${kb.name}」未配置授权 roots；请在面板或配置中添加`)
    }
    // 路由在启动时定格一次：长索引期间用户切换会话模型不影响本次抽取一致性
    const llm = this.completer(sessionId)
    if (llm === null) {
      throw new GraphRagError('NO_PROVIDER', NO_PROVIDER_GUIDANCE)
    }
    const store = this.storeOf(kb)
    if (opts.retryQuarantined) {
      for (const s of store.listSources()) {
        if (s.state === 'quarantined') store.setSourceState(s.id, 'pending')
      }
      for (const q of store.quarantineList()) store.quarantineResolve(q.id)
    }
    const record: { -readonly [K in keyof IndexProgress]: IndexProgress[K] } = {
      kbId: kb.id, kbName: kb.name, phase: 'scanning',
      filesDone: 0, filesTotal: 0, currentFile: null,
      llmCalls: 0, tokensIn: 0, tokensOut: 0, quarantined: 0,
      startedAt: Date.now(), finishedAt: null, error: null, report: null,
    }
    this.progressRecords.set(kb.id, record)
    const controller = new AbortController()
    this.controllers.set(kb.id, controller)
    const cfg: IngestConfig = {
      authorizedRoots: this.effectiveRoots(kb),
      roots: opts.roots,
      excludes: this.config.excludes,
      chunk: this.config.chunk,
      extract: this.config.extract,
      schema: this.registry.schemaOf(kb.id),
      community: this.config.community,
      codeExtract: this.config.codeExtract,
    }
    void runIngest(store, cfg, { llm, summarize: summarizerOf(llm), vision: this.visionOf() ?? undefined }, controller.signal, p => {
      record.phase = p.phase
      record.filesDone = p.filesDone
      record.filesTotal = p.filesTotal
      record.currentFile = p.currentFile ?? null
      record.quarantined = p.quarantined
    }).then(report => {
      record.phase = 'done'
      record.report = report
      record.finishedAt = Date.now()
      this.recordIndexer(store, report.deterministicFiles ?? 0)
      store.setMeta('last-index-at', String(record.finishedAt))
      this.registry.touchIndexed(kb.id, record.finishedAt)
    }).catch(err => {
      record.phase = 'error'
      record.error = err instanceof Error ? err.message : String(err)
      record.finishedAt = Date.now()
    }).finally(() => {
      this.controllers.delete(kb.id)
    })
    return { started: true }
  }

  progress(kbId: string): IndexProgress | null {
    const rec = this.progressRecords.get(kbId) ?? null
    // F2 兜底：本进程无活跃索引记录时，顺手收敛残留 running 僵尸批次（0302 §3#2）
    try {
      this.convergeStale(this.resolveKb({ id: kbId }))
    } catch { /* 未知 kb / 打开库失败：不影响进度查询 */ }
    return rec
  }

  /** 本进程无活跃内存记录（或记录已终态）时，把库内残留 running 批次收敛为 aborted。 */
  private convergeStale(kb: KnowledgeBase): void {
    const rec = this.progressRecords.get(kb.id)
    if (rec !== undefined && rec.phase !== 'done' && rec.phase !== 'error') return
    try {
      this.storeOf(kb).recoverInterruptedBatches()
    } catch { /* 打开库失败不影响调用方主路径 */ }
  }

  cancelIndex(kbId: string): boolean {
    const controller = this.controllers.get(kbId)
    if (controller === undefined) return false
    controller.abort()
    return true
  }

  // ── 状态（单库 / 总览）────────────────────────────────────────────────────

  private statusOf(kb: KnowledgeBase): IndexStatus {
    const store = this.storeOf(kb)
    this.convergeStale(kb)
    const sources = store.listSources()
    const c = store.counts()
    return {
      provider: this.id,
      kbName: kb.name,
      files: {
        indexed: sources.filter(s => s.state === 'merged').length,
        stale: sources.filter(s => s.state !== 'merged' && s.state !== 'deleted').length,
        quarantined: sources.filter(s => s.state === 'quarantined').length,
        skippedBinary: sources.filter(s => s.error === 'skipped-binary').length,
      },
      graph: { entities: c.entities, relations: c.relations, communities: c.communities },
      lastIndexAt: kb.lastIndexedAt,
      staleness: { changedSinceIndex: sources.filter(s => s.state === 'pending' || s.state === 'extracting').length },
      llmAvailable: this.llmUnavailableReason() === null,
      llmUnavailableReason: this.llmUnavailableReason(),
      kbsOverview: [],
      cost: store.cumulativeCost(),
      indexer: this.indexerInfoOf(store),
    }
  }

  async status(target?: KbRef): Promise<IndexStatus> {
    if (target !== undefined && (target.id !== undefined || target.name !== undefined)) {
      return this.statusOf(this.resolveKb(target))
    }
    // 总览：聚合计数 + 每库概览（0204 v2：不传 kb = 列出全部 KB）
    const kbs = this.registry.list()
    let indexed = 0
    let stale = 0
    let quarantined = 0
    let skipped = 0
    let entities = 0
    let relations = 0
    let communities = 0
    const totalCost = { llmCalls: 0, tokensIn: 0, tokensOut: 0, batches: 0, failedBatches: 0, abortedBatches: 0, lastBatchAt: null as number | null }
    const overview = kbs.map(kb => {
      const store = this.storeOf(kb)
      const sources = store.listSources()
      const c = store.counts()
      const cost = store.cumulativeCost()
      totalCost.llmCalls += cost.llmCalls
      totalCost.tokensIn += cost.tokensIn
      totalCost.tokensOut += cost.tokensOut
      totalCost.batches += cost.batches
      totalCost.failedBatches += cost.failedBatches
      totalCost.abortedBatches += cost.abortedBatches
      if (cost.lastBatchAt !== null && (totalCost.lastBatchAt === null || cost.lastBatchAt > totalCost.lastBatchAt)) totalCost.lastBatchAt = cost.lastBatchAt
      const kbIndexed = sources.filter(s => s.state === 'merged').length
      indexed += kbIndexed
      stale += sources.filter(s => s.state !== 'merged' && s.state !== 'deleted').length
      quarantined += sources.filter(s => s.state === 'quarantined').length
      skipped += sources.filter(s => s.error === 'skipped-binary').length
      entities += c.entities
      relations += c.relations
      communities += c.communities
      return { name: kb.name, filesIndexed: kbIndexed, entities: c.entities, lastIndexAt: kb.lastIndexedAt }
    })
    return {
      provider: this.id, kbName: null,
      files: { indexed, stale, quarantined, skippedBinary: skipped },
      graph: { entities, relations, communities },
      lastIndexAt: null,
      staleness: { changedSinceIndex: 0 },
      llmAvailable: this.llmUnavailableReason() === null,
      llmUnavailableReason: this.llmUnavailableReason(),
      kbsOverview: overview,
      cost: totalCost,
    }
  }

  // ── 索引 / 查询 / 遍历 / 遗忘 ─────────────────────────────────────────────

  async index(target: KbRef, opts: IndexOptions, signal: AbortSignal, sessionId?: string): Promise<IndexReport> {
    const kb = this.resolveKb(target)
    if (this.effectiveRoots(kb).length === 0) {
      throw new GraphRagError('NOT_AUTHORIZED', `知识库「${kb.name}」未配置授权 roots；请在面板或配置中添加`)
    }
    const llm = this.completer(sessionId)
    if (llm === null) {
      throw new GraphRagError('NO_PROVIDER', `${NO_PROVIDER_GUIDANCE}；词法检索与遍历不受影响`)
    }
    const store = this.storeOf(kb)
    if (opts.retryQuarantined) {
      for (const s of store.listSources()) {
        if (s.state === 'quarantined') store.setSourceState(s.id, 'pending')
      }
      for (const q of store.quarantineList()) store.quarantineResolve(q.id)
    }
    const cfg: IngestConfig = {
      authorizedRoots: this.effectiveRoots(kb),
      roots: opts.roots,
      excludes: this.config.excludes,
      chunk: this.config.chunk,
      extract: this.config.extract,
      schema: this.registry.schemaOf(kb.id),
      community: this.config.community,
      codeExtract: this.config.codeExtract,
    }
    const report = await runIngest(store, cfg, { llm, summarize: summarizerOf(llm), vision: this.visionOf() ?? undefined }, signal)
    const finished = Date.now()
    this.recordIndexer(store, report.deterministicFiles ?? 0)
    store.setMeta('last-index-at', String(finished))
    this.registry.touchIndexed(kb.id, finished)
    return report
  }

  async query(target: KbRef | undefined, q: QueryInput, cwd?: string): Promise<EvidencePack> {
    const kb = this.resolveKb(target, cwd)
    const store = this.storeOf(kb)
    if (store.counts().sources === 0) {
      throw new GraphRagError('NOT_INDEXED', `知识库「${kb.name}」尚未建立图谱；先调用 graphrag_index（需审批）`)
    }
    const route = q.mode === 'auto' ? routeQueryMode(q.question) : null
    const mode: 'local' | 'global' = route !== null ? route.mode : q.mode === 'global' ? 'global' : 'local'
    const pack = mode === 'global'
      ? await searchGlobal(store, q.question, { maxTokens: q.maxTokens, scorer: this.globalScorer() })
      : searchLocal(store, q.question, {
        maxTokens: q.maxTokens, chunkLimit: q.topK, asOf: q.asOf,
        chunkFusion: this.config.retrieval.chunkFusion,
        ppr: { chunkNodes: this.config.retrieval.chunkNodes, maxChunkNodes: this.config.retrieval.maxChunkNodes, tripleWeights: this.config.retrieval.tripleWeights },
      })
    return route !== null
      ? { ...pack, meta: { ...pack.meta, requestedMode: 'auto', routeReason: route.reason } }
      : pack
  }

  async traverse(target: KbRef | undefined, t: TraverseInput, cwd?: string): Promise<Subgraph> {
    const kb = this.resolveKb(target, cwd)
    const store = this.storeOf(kb)
    if (store.counts().sources === 0) {
      throw new GraphRagError('NOT_INDEXED', `知识库「${kb.name}」尚未建立图谱；先调用 graphrag_index（需审批）`)
    }
    return searchTraversal(store, t.seed, t)
  }

  async forget(target: KbRef | undefined, inner: ForgetTarget, cwd?: string, opts?: ForgetOptions): Promise<ForgetReport> {
    return this.storeOf(this.resolveKb(target, cwd)).forget(inner, opts)
  }

  /** P2：只读知识缺口分析（孤儿实体/孤立社区/低置信边/陈旧来源/连通分量）。 */
  async gaps(target: KbRef | undefined, cwd?: string, limit = 10): Promise<KnowledgeGaps> {
    const kb = this.resolveKb(target, cwd)
    return this.storeOf(kb).knowledgeGaps(kb.name, limit)
  }

  /** P2：OKF/Markdown 只读导出（每实体/社区一页 + relations.md + index.md）。
   * 只写导出文件，不修改图谱；默认落 <dataDir>/exports/okf-<kb>-<ts>/。 */
  async exportOkf(target: KbRef | undefined, opts: OkfExportOptions = {}): Promise<OkfExportResult> {
    const kb = this.resolveKb(target, opts.cwd)
    const store = this.storeOf(kb)
    const generatedAt = Date.now()
    const bundle = buildOkfBundle(store, kb.name, generatedAt)
    const stem = kb.name.normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'kb'
    const outDir = opts.outDir !== undefined ? resolvePath(opts.outDir) : join(this.config.dataDir, 'exports', 'okf-' + stem + '-' + generatedAt)
    mkdirSync(outDir, { recursive: true })
    const files: Array<{ path: string; bytes: number }> = []
    for (const f of bundle.files) {
      if (f.path.startsWith('/') || f.path.split('/').includes('..')) throw new GraphRagError('INVALID', '导出文件名不合法：' + f.path)
      const dest = join(outDir, f.path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, f.content, 'utf8')
      files.push({ path: f.path, bytes: Buffer.byteLength(f.content, 'utf8') })
    }
    return {
      format: bundle.format, kbName: kb.name, outDir, generatedAt, files,
      stats: { ...bundle.stats, files: files.length },
      note: '只读单向 OKF/Markdown 导出：未修改图谱、不自动同步、无路径写回；validity.from/to/asOf 尚未实现（显式 null）；community 摘要为 LLM 二手信息。',
    }
  }

  // ── 身份管理：别名与合并审计（v0.3 P1）────────────────────────────────────

  private identityOrThrow<T>(fn: () => T): T {
    try { return fn() } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new GraphRagError('INVALID', message)
    }
  }

  async identityOverview(target: KbRef | undefined, query = '', limit = 30, cwd?: string): Promise<IdentityOverview> {
    const kb = this.resolveKb(target, cwd)
    return this.storeOf(kb).identityOverview(kb.name, query, limit)
  }

  async addEntityAlias(target: KbRef | undefined, entityId: number, alias: string, cwd?: string): Promise<AliasMutationResult> {
    const kb = this.resolveKb(target, cwd)
    const store = this.storeOf(kb)
    return this.identityOrThrow(() => store.addAlias(entityId, alias, 'user'))
  }

  async removeEntityAlias(target: KbRef | undefined, entityId: number, alias: string, cwd?: string): Promise<AliasMutationResult> {
    const kb = this.resolveKb(target, cwd)
    const store = this.storeOf(kb)
    return this.identityOrThrow(() => store.removeAlias(entityId, alias, 'user'))
  }

  async mergeEntities(target: KbRef | undefined, sourceId: number, targetId: number, cwd?: string): Promise<MergeEntitiesResult> {
    const kb = this.resolveKb(target, cwd)
    const store = this.storeOf(kb)
    return this.identityOrThrow(() => store.mergeEntities(sourceId, targetId))
  }

  async undoMerge(target: KbRef | undefined, auditId: number, cwd?: string): Promise<UndoMergeResult> {
    const kb = this.resolveKb(target, cwd)
    const store = this.storeOf(kb)
    return this.identityOrThrow(() => store.undoMerge(auditId))
  }

  /** 拆分自动 norm-name 归并（0319）：把被自动并入的展示名恢复为独立实体。 */
  async splitAutoMerge(target: KbRef | undefined, auditId: number, cwd?: string): Promise<SplitAutoMergeResult> {
    const kb = this.resolveKb(target, cwd)
    const store = this.storeOf(kb)
    return this.identityOrThrow(() => store.splitAutoMerge(auditId))
  }

  // ── 浏览与审查面（0207 §3.3/§3.4）────────────────────────────────────

  /** 浏览页：实体搜索（含邻居与原文引用）。 */
  browseEntities(target: KbRef, query: string, limit: number): readonly EntityCard[] {
    const kb = this.resolveKb(target)
    const store = this.storeOf(kb)
    const terms = extractTerms(query)
    const raws = terms.length > 0
      ? store.searchEntityCards(terms, limit)
      : (store.allEntities().slice(0, limit) as unknown as Array<{ id: number | bigint; norm_name: string; name: string; type: string; description: string | null; community_id: number | bigint | null; degree: number | bigint }>)
    return raws.map(r => {
      const e = this.mapEntityPublic(r)
      const neighbors = store.neighbors(e.id, 'both').map(edge => {
        const rel = edge.relation
        const evidence = store.relationEvidence(rel.id).slice(0, 1).map(ev => ({ path: ev.path, lines: `${ev.startLine}-${ev.endLine}` }))
        return {
          dir: rel.srcId === e.id ? ('out' as const) : ('in' as const),
          type: rel.type,
          weight: rel.weight,
          other: rel.srcId === e.id ? edge.dstName : edge.srcName,
          otherId: rel.srcId === e.id ? rel.dstId : rel.srcId,
          otherType: rel.srcId === e.id ? edge.dstType : edge.srcType,
          evidence,
        }
      })
      return { id: e.id, name: e.name, type: e.type, description: e.description, degree: e.degree, communityId: e.communityId, neighbors }
    })
  }

  /** 审查页：分层抽样（低置信优先，排除已判）。 */
  sampleForReview(target: KbRef, limit: number): readonly ReviewSample[] {
    const kb = this.resolveKb(target)
    const store = this.storeOf(kb)
    const excluded = [...(this.reviewExclude.get(kb.id) ?? [])]
    return store.sampleRelations(limit, excluded).map(x => ({
      id: x.relation.id,
      s: x.srcName,
      r: x.relation.type,
      o: x.dstName,
      confidence: x.relation.confidence,
      evidence: store.relationEvidence(x.relation.id).map(ev => ({ path: ev.path, startLine: ev.startLine, endLine: ev.endLine, text: ev.text })),
    }))
  }

  /** 面板补充知识的落地目录（provider 托管，索引时并入授权根）。 */
  private notesDirOf(kb: { readonly id: string }): string {
    return join(this.config.dataDir, 'kbs', kb.id, 'notes')
  }

  /** 导入区（文档导入落点）：面板选择的文件复制到此，随授权根一并索引。 */
  private importsDirOf(kb: { readonly id: string }): string {
    return join(this.config.dataDir, 'kbs', kb.id, 'imports')
  }

  /** 该库生效的授权根：显式 roots + notes/imports（存在才并入）。 */
  private effectiveRoots(kb: { readonly id: string; readonly roots: readonly string[] }): string[] {
    const out = [...kb.roots]
    for (const d of [this.notesDirOf(kb), this.importsDirOf(kb)]) {
      if (existsSync(d)) out.push(d)
    }
    return out
  }

  /** 补充新知识：用户粘贴文本落为笔记文件并后台增量索引。 */
  addTextKnowledge(target: KbRef, title: string, text: string): { readonly file: string; readonly started: boolean } {
    const kb = this.resolveKb(target)
    const cleanTitle = title.trim() !== '' ? title.trim() : '补充知识'
    const slug = cleanTitle.replaceAll(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40)
    const dir = this.notesDirOf(kb)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${Date.now()}-${slug}.md`)
    writeFileSync(file, `# ${cleanTitle}\n\n${text}\n`, 'utf8')
    let started = false
    try {
      started = this.indexBackground({ id: kb.id }, {}).started
    } catch { /* 模型不可用等：文件已落，下次索引自动收编 */ }
    return { file, started }
  }

  // ── P2 受控写入（graphrag_remember / 待复核笔记）─────────────────────────
  // 只写 memory_note 队列（pending），绝不直接进图谱/检索；合入走 approveNote。
  rememberNote(
    target: KbRef | undefined,
    input: { readonly note: string; readonly title?: string; readonly tags?: readonly string[]; readonly evidence?: string; readonly sourceRef?: string },
    cwd?: string,
  ): { readonly noteId: string; readonly status: 'pending'; readonly kb: string } {
    const kb = this.resolveKb(target, cwd)
    const note = input.note.trim()
    if (note === '') throw new GraphRagError('INVALID', 'note 不能为空')
    if (note.length > 8000) throw new GraphRagError('INVALID', 'note 超过 8000 字符上限')
    const title = (input.title ?? '').trim() !== '' ? (input.title as string).trim().slice(0, 120) : '未命名笔记'
    const tags = (input.tags ?? [])
      .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
      .map(t => t.trim().slice(0, 40))
      .slice(0, 16)
    const row = this.storeOf(kb).addMemoryNote({
      id: randomUUID(),
      title,
      note,
      tags,
      evidence: input.evidence === undefined || input.evidence.trim() === '' ? null : input.evidence.trim().slice(0, 2000),
      sourceRef: input.sourceRef === undefined || input.sourceRef.trim() === '' ? null : input.sourceRef.trim().slice(0, 400),
      createdAt: Date.now(),
    })
    return { noteId: row.id, status: 'pending', kb: kb.name }
  }

  /** 待复核清单（面板「待复核笔记」区块；支持按 KB 定位）。 */
  listPendingNotes(target: KbRef | undefined, cwd?: string): readonly MemoryNoteView[] {
    const kb = this.resolveKb(target, cwd)
    return this.storeOf(kb).listMemoryNotes('pending').map(noteViewOf)
  }

  /** 审批合入：pending → approved，落受控来源 state='note' + 单 chunk + FTS。
   * 不触发抽取/归并/社区（不污染原文抽取）；错误码 NOTE_NOT_FOUND /
   * NOTE_ALREADY_REVIEWED 语义见 graphstore.reviewMemoryNote。 */
  approveNote(target: KbRef | undefined, noteId: string, cwd?: string, actor = 'panel'): MemoryNoteView {
    const kb = this.resolveKb(target, cwd)
    const row = this.storeOf(kb).reviewMemoryNote(noteId, 'approve', { actor })
    return noteViewOf(row)
  }

  /** 拒绝：pending → rejected。不写任何来源/chunk（拒绝不留污染）。 */
  rejectNote(target: KbRef | undefined, noteId: string, reason: string | null, cwd?: string, actor = 'panel'): MemoryNoteView {
    const kb = this.resolveKb(target, cwd)
    const row = this.storeOf(kb).reviewMemoryNote(noteId, 'reject', { actor, reason })
    return noteViewOf(row)
  }

  /** 单条笔记复核状态（含合入来源 path/chunk；面板详情与审计用）。 */
  getMemoryNote(target: KbRef | undefined, noteId: string, cwd?: string): MemoryNoteView | null {
    const kb = this.resolveKb(target, cwd)
    const row = this.storeOf(kb).getMemoryNote(noteId)
    return row === null ? null : noteViewOf(row)
  }

  /** 已入库来源清单（含陈旧/失败，供面板管理）。isNote 用 realpath 比较
   * （scanner 存 realpath，而 notesDir 未经解析——macOS /var 符号差异）。 */
  listKnowledge(target: KbRef): readonly {
    readonly path: string; readonly absPath: string; readonly state: string; readonly isNote: boolean
    readonly ext: string; readonly mtimeMs: number; readonly error: string | null
    readonly stats: { readonly chunks: number; readonly entities: number; readonly relations: number }
  }[] {
    const kb = this.resolveKb(target)
    const raw = this.notesDirOf(kb)
    const notesDir = existsSync(raw) ? realpathSync(raw) : raw
    const rawImports = this.importsDirOf(kb)
    const importsDir = existsSync(rawImports) ? realpathSync(rawImports) : rawImports
    const store = this.storeOf(kb)
    return store.listSources().map(s => {
      const ext = s.path.includes('.') ? s.path.slice(s.path.lastIndexOf('.')).toLowerCase() : ''
      const origin = s.absPath.startsWith(notesDir) ? 'note' : s.absPath.startsWith(importsDir) ? 'import' : 'root'
      return {
        path: s.path,
        absPath: s.absPath,
        state: s.state,
        isNote: origin === 'note',
        ext,
        mtimeMs: s.mtimeMs,
        error: s.error,
        stats: store.sourceStats(s.id),
      }
    })
  }

  /** 单文件重新索引：来源置回 pending，后台索引只续跑它（其余皆终态）。 */
  reindexKnowledge(target: KbRef, path: string): { readonly started: boolean } {
    const kb = this.resolveKb(target)
    const store = this.storeOf(kb)
    const src = store.getSource(path)
    if (src === null) throw new GraphRagError('INVALID', `来源不存在：${path}`)
    store.resetSourceToPending(src.id)
    return { started: this.indexBackground({ id: kb.id }, {}).started }
  }

  /** 停用/启用来源：停用=排除检索不删数据（diff 与恢复循环均尊重停用态）；
   * 启用=置回 pending 并自动续索引。 */
  setKnowledgeEnabled(target: KbRef, path: string, enabled: boolean): { readonly started: boolean } {
    const kb = this.resolveKb(target)
    const store = this.storeOf(kb)
    const src = store.getSource(path)
    if (src === null) throw new GraphRagError('INVALID', `来源不存在：${path}`)
    if (enabled) {
      store.resetSourceToPending(src.id)
      return { started: this.indexBackground({ id: kb.id }, {}).started }
    }
    store.setSourceState(src.id, 'disabled')
    return { started: false }
  }

  /** 文件导入：面板选择器给出的绝对路径复制进导入区并后台索引。
   * 授权语义 = 用户经宿主选择器显式挑选（与 createKb 选目录同一信任链）。 */
  importFiles(target: KbRef, paths: readonly string[]): { readonly imported: number; readonly skipped: readonly { readonly path: string; readonly reason: string }[]; readonly started: boolean } {
    const kb = this.resolveKb(target)
    const dir = this.importsDirOf(kb)
    mkdirSync(dir, { recursive: true })
    const skipped: { path: string; reason: string }[] = []
    let imported = 0
    for (const p of paths) {
      try {
        const st = statSync(p)
        if (!st.isFile()) { skipped.push({ path: p, reason: '不是常规文件' }); continue }
        if (st.size > 50 * 1024 * 1024) { skipped.push({ path: p, reason: '超过 50MB 上限' }); continue }
        // 落在 imports/files/ 子层：扫描根相对路径带 files/ 前缀，避免与
        // 其他授权根的同名文件在 source.path 上冲突
        const base = p.split('/').pop() ?? p
        const filesDir = join(dir, 'files')
        mkdirSync(filesDir, { recursive: true })
        let dest = join(filesDir, base)
        let n = 1
        while (existsSync(dest)) { dest = join(filesDir, `${n}-${base}`); n++ }
        copyFileSync(p, dest)
        imported++
      } catch (err) {
        skipped.push({ path: p, reason: err instanceof Error ? err.message : String(err) })
      }
    }
    const started = imported > 0 ? this.indexBackground({ id: kb.id }, {}).started : false
    return { imported, skipped, started }
  }

  /** 目录导入：把所选目录下的常规文件（非递归）复制进导入区并后台索引。
   * 隐藏文件跳过（与扫描器纪律一致）。 */
  importDirectory(target: KbRef, dir: string): { readonly imported: number; readonly skipped: readonly { readonly path: string; readonly reason: string }[]; readonly started: boolean } {
    const st = statSync(dir)
    if (!st.isDirectory()) throw new GraphRagError('INVALID', `不是目录：${dir}`)
    const paths: string[] = []
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue
      const full = join(dir, name)
      if (statSync(full).isFile()) paths.push(full)
    }
    return this.importFiles(target, paths)
  }

  /** 变更同步预览：扫描 diff（纯本地零 LLM），供面板"有变更"提示与一键增量。 */
  changesPreview(target: KbRef): {
    readonly added: number; readonly changed: readonly string[]; readonly removed: readonly string[]
  } {
    const kb = this.resolveKb(target)
    const store = this.storeOf(kb)
    const scan = scanRoots(this.effectiveRoots(kb), this.effectiveRoots(kb), this.config.excludes)
    const diff = diffAgainstIndex(scan.files, store.listSources())
    return {
      added: diff.added.length,
      changed: diff.changed.slice(0, 20).map(f => f.path),
      removed: diff.removed.slice(0, 20),
    }
  }

  /** 点击邻居边 → 展开源 chunk 原文（0207 §3.3：行列号 + 文件路径定位）。 */
  evidenceText(target: KbRef, path: string, lines: string): { readonly path: string; readonly lines: string; readonly text: string } | null {
    const store = this.storeOf(this.resolveKb(target))
    const src = store.getSource(path)
    if (src === null) return null
    const m = lines.match(/(\d+)-(\d+)/)
    if (m === null) return null
    const startLine = Number(m[1])
    const endLine = Number(m[2])
    let best: { text: string; lines: string } | null = null
    for (const c of store.getChunks(src.id)) {
      if (c.startLine <= startLine && c.endLine >= endLine) {
        best = { text: c.text, lines: c.startLine + '-' + c.endLine }
        break
      }
    }
    return best === null ? null : { path, lines: best.lines, text: best.text }
  }

  /** 社区列表（0207 §3.3）：摘要 + 成员实体（按规模降序）。 */
  communityList(target: KbRef, limit: number): readonly {
    readonly id: number; readonly size: number; readonly summary: string | null; readonly top: readonly string[]
  }[] {
    const store = this.storeOf(this.resolveKb(target))
    const rows = store.listCommunities()
      .map(c => {
        const summary = store.allSummaries().find(x => x.communityId === c.id) ?? null
        const members = store.entitiesByCommunity(c.id, 8)
        return { id: c.id, size: c.memberCount, summary: summary === null ? null : summary.summary, top: members.map(m => m.name) }
      })
      .sort((a, b) => b.size - a.size)
      .slice(0, Math.min(Math.max(limit, 1), 50))
    return rows
  }

  /** 图谱视图：全量图谱（与卡片头 counts 同源，两处统计天然一致）。 */
  graphAll(target: KbRef): {
    readonly nodes: readonly { readonly id: number; readonly name: string; readonly type: string; readonly degree: number }[]
    readonly edges: readonly { readonly s: number; readonly t: number; readonly type: string; readonly weight: number }[]
  } {
    const store = this.storeOf(this.resolveKb(target))
    return {
      nodes: store.allEntities().map(e => ({ id: e.id, name: e.name, type: e.type, degree: e.degree })),
      edges: store.allRelations().map(r => ({ s: r.srcId, t: r.dstId, type: r.type, weight: r.weight })),
    }
  }

  /** 图谱视图增量展开（Neo4j Browser 模式）：节点一跳邻居与边。 */
  expandNode(target: KbRef, nodeId: number): {
    readonly node: { readonly id: number; readonly name: string; readonly type: string; readonly degree: number } | null
    readonly neighbors: readonly { readonly id: number; readonly name: string; readonly type: string; readonly degree: number }[]
    readonly edges: readonly { readonly s: number; readonly t: number; readonly type: string; readonly weight: number; readonly evidence: string }[]
  } {
    const store = this.storeOf(this.resolveKb(target))
    const center = store.getEntityById(nodeId)
    if (center === null) throw new GraphRagError('INVALID', `实体不存在：${nodeId}`)
    const edges = store.neighbors(nodeId, 'both').map(edge => {
      const rel = edge.relation
      const ev = store.relationEvidence(rel.id)[0]
      return {
        s: rel.srcId, t: rel.dstId, type: rel.type, weight: rel.weight,
        evidence: ev !== undefined ? `${ev.path}:${ev.startLine}-${ev.endLine}` : '',
      }
    })
    const seen = new Set<number>()
    const neighbors: { readonly id: number; readonly name: string; readonly type: string; readonly degree: number }[] = []
    for (const e of edges) {
      const otherId = e.s === nodeId ? e.t : e.s
      if (seen.has(otherId)) continue
      seen.add(otherId)
      const ent = store.getEntityById(otherId)
      if (ent === null) continue
      neighbors.push({ id: ent.id, name: ent.name, type: ent.type, degree: ent.degree })
    }
    return { node: { id: center.id, name: center.name, type: center.type, degree: center.degree }, neighbors, edges }
  }

  /** 删除旧知识：整文件图谱级联清除；笔记文件同时删除物理文件。 */
  async forgetKnowledge(target: KbRef, path: string): Promise<{ readonly deleted: { chunks: number; relations: number; entities: number } }> {
    const kb = this.resolveKb(target)
    const raw = this.notesDirOf(kb)
    const notesDir = existsSync(raw) ? realpathSync(raw) : raw
    const src = this.storeOf(kb).getSource(path)
    if (src !== null && src.absPath.startsWith(notesDir) && existsSync(src.absPath)) {
      rmSync(src.absPath)
    }
    return this.forget({ id: kb.id }, { kind: 'file', path }).then(report => ({ deleted: report.deleted }))
  }

  /** 选区更正建议：对用户滑选的原文片段跑同款 SPO 抽取，返回候选三元组
   * 供更正编辑器预填。模型不可用/解析失败返回空三元组（前端回落手动填写）。 */
  async correctFromSelection(target: KbRef | undefined, text: string): Promise<{ readonly triples: ReadonlyArray<{ s: string; r: string; o: string }> }> {
    const clipped = text.length > 2000 ? text.slice(0, 2000) : text
    if (clipped.trim() === '') return { triples: [] }
    const llm = this.completer()
    if (llm === null) throw new GraphRagError('NO_PROVIDER', `${NO_PROVIDER_GUIDANCE}（也可直接手动填写更正）`)
    const result = await extractChunk(llm, clipped, '面板更正选区', { minConfidence: 0.6, repairRetries: 0 })
    if (!result.ok) return { triples: [] }
    return {
      triples: result.items.relations
        .filter(rel => rel.s.trim() !== '' && rel.o.trim() !== '')
        .slice(0, 5)
        .map(rel => ({ s: rel.s.trim(), r: rel.r.trim(), o: rel.o.trim() })),
    }
  }

  /** 审查判定：correct/wrong 计入抽样统计（低置信 <0.8 区间单列）；
   * wrong 进排除清单（置信度置 -1，检索面过滤）。correction 非空且有实际
   * 变化时改写关系端点/类型（人工确认置信度置 1、清除排除态），计入
   * corrected 统计，且不再排除。统计持久化 review.json（0207 §4.2）。 */
  reviewRelation(
    target: KbRef,
    relationId: number,
    verdict: 'correct' | 'wrong' | 'unsure',
    correction?: { readonly s?: string; readonly r?: string; readonly o?: string },
  ): { readonly excluded: boolean; readonly corrected: boolean } {
    const kb = this.resolveKb(target)
    const store = this.storeOf(kb)
    const rel = store.relationById(relationId)
    const lowConf = rel !== null && rel.confidence > 0 && rel.confidence < 0.8
    let corrected = false
    if (correction !== undefined) {
      const next: { srcName?: string; type?: string; dstName?: string } = {}
      if (correction.s !== undefined && correction.s.trim() !== '') next.srcName = correction.s.trim()
      if (correction.r !== undefined && correction.r.trim() !== '') next.type = correction.r.trim()
      if (correction.o !== undefined && correction.o.trim() !== '') next.dstName = correction.o.trim()
      if (Object.keys(next).length > 0) {
        const res = store.updateRelationEnds(relationId, next)
        corrected = res.changed
        if (corrected) {
          this.reviewExclude.get(kb.id)?.delete(relationId)
          const s = this.reviewStatsOf(kb.id)
          this.saveReviewStats(kb.id, { ...s, sampled: s.sampled + 1, corrected: s.corrected + 1 })
          return { excluded: false, corrected: true }
        }
      }
    }
    if (verdict === 'unsure') return { excluded: false, corrected: false }
    const s = this.reviewStatsOf(kb.id)
    this.saveReviewStats(kb.id, {
      ...s,
      sampled: s.sampled + 1,
      correct: s.correct + (verdict === 'correct' ? 1 : 0),
      lowConfSampled: s.lowConfSampled + (lowConf ? 1 : 0),
      lowConfCorrect: s.lowConfCorrect + (lowConf && verdict === 'correct' ? 1 : 0),
    })
    if (verdict !== 'wrong') return { excluded: false, corrected: false }
    const set = this.reviewExclude.get(kb.id) ?? new Set<number>()
    set.add(relationId)
    this.reviewExclude.set(kb.id, set)
    store.excludeRelation(relationId)
    return { excluded: true, corrected: false }
  }

  /** 体检报告（0207 §3.4 结论卡）：覆盖/隔离率/抽样精确率（总 + 低置信
   * 区间单列）/排除数/roots 外逃逸检查/最后索引时间。 */
  healthReport(target: KbRef): HealthReport {
    const kb = this.resolveKb(target)
    const store = this.storeOf(kb)
    const sources = store.listSources()
    const indexed = sources.filter(s => s.state === 'merged').length
    const stale = sources.filter(s => s.state !== 'merged' && s.state !== 'deleted').length
    const quarantined = sources.filter(s => s.state === 'quarantined').length
    const review = this.reviewStatsOf(kb.id)
    const excluded = this.reviewExclude.get(kb.id)
    const excludedCount = excluded !== undefined && excluded.size > 0 ? excluded.size : store.excludedRelationCount()
    // roots 外逃逸检查：absPath 不再落在任何生效授权根内的来源数
    const rootsReal: string[] = []
    for (const r of this.effectiveRoots(kb)) {
      try { rootsReal.push(realpathSync(r)) } catch { rootsReal.push(r) }
    }
    const escaped = sources.filter(s =>
      s.state !== 'deleted' && !rootsReal.some(r => s.absPath === r || s.absPath.startsWith(`${r}/`))).length
    const scannedTotal = indexed + stale
    return {
      kbName: kb.name,
      files: { indexed, stale, quarantined },
      coverage: scannedTotal === 0 ? null : indexed / scannedTotal,
      quarantineRate: (indexed + quarantined) === 0 ? null : quarantined / (indexed + quarantined),
      sampled: review.sampled,
      correct: review.correct,
      corrected: review.corrected,
      samplePrecision: review.sampled === 0 ? null : review.correct / review.sampled,
      lowConfSampled: review.lowConfSampled,
      lowConfCorrect: review.lowConfCorrect,
      lowConfPrecision: review.lowConfSampled === 0 ? null : review.lowConfCorrect / review.lowConfSampled,
      excludedRelations: excludedCount,
      escapedSources: escaped,
      lastIndexAt: kb.lastIndexedAt,
    }
  }

  private mapEntityPublic(r: { id: number | bigint; norm_name: string; name: string; type: string; description: string | null; community_id: number | bigint | null; degree: number | bigint }) {
    return {
      id: Number(r.id),
      name: r.name,
      type: r.type,
      description: r.description,
      communityId: r.community_id === null ? null : Number(r.community_id),
      degree: Number(r.degree),
    }
  }

  estimate(target: KbRef | undefined, opts: IndexOptions): { readonly files: number; readonly estCalls: number } {
    const kb = this.resolveKb(target)
    if (kb.roots.length === 0) return { files: 0, estCalls: 0 }
    const roots = opts.roots ?? kb.roots
    const scan = scanRoots(roots, kb.roots, this.config.excludes)
    const store = this.storeOf(kb)
    const dirty = diffAgainstIndex(scan.files, store.listSources())
    const resumeCount = store.listSources()
      .filter(s => ['pending', 'chunked', 'extracting', 'extracted', 'failed'].includes(s.state)
        && scan.files.some(f => f.path === s.path)).length
    const files = dirty.added.length + dirty.changed.length + resumeCount
    // 成本模型（0203 §5）：每 chunk 一次抽取 + 受影响社区一次摘要；文件级粗估 = 文件数 + 10% 摘要余量
    return { files, estCalls: files + Math.ceil(files * 0.1) }
  }
}

// ── 插件入口：注册进 seam（0201 §2 provider 行）────────────────────────────

export const name = 'dsh-kylin-vibe/provider'

/** 依赖 seam（dsh-ragflow 跨入口模式）；llm 鸭子型可选（降级矩阵）。 */
export const inject = ['graphrag'] as const

export function apply(ctx: Context, rawConfig: ProviderConfigInput = {}): void {
  const mounted = ctx as Context & { graphrag?: GraphRagServiceImpl }
  const service = mounted.graphrag
  if (service === undefined) {
    ctx.logger?.warn('dsh-kylin-vibe/provider: seam 未挂载（graphrag 行缺失或未先加载），provider 未注册')
    return
  }
  const config = clampConfig(rawConfig)
  // 会话模型路由跟随：显式配置 model 缺省时，抽取自动用宿主会话当前模型
  // （建库表单选定的模型经 agent 代建 → 会话 durable 选择 → 此处捕获，全链路打通）
  // 路由跨热重载保留（v0.1.11）：上次见到的会话路由落盘，重载后面板触发的索引不再立刻 NO_PROVIDER
  const provider = new LocalGraphRagProvider(
    config,
    { ctx, routes: watchSessionRoutes(ctx, { load: () => loadLastRoute(config.dataDir), save: route => saveLastRoute(config.dataDir, route) }) },
    declaredKbsOf(rawConfig),
  )
  ctx.effect(() => service.register(provider), 'dsh-kylin-vibe: provider registration')
}
