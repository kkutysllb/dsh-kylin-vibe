/** Seam：GraphRagService 契约 + provider 注册表（docs/02-design/0201 §2/§4）。
 *
 * 三角色中的 Service Definition：只拥有 `ctx.graphrag` 注册表与顺序无关
 * 选择；provider（./provider.ts）与 consumer（./tool.ts，M2-W2）只依赖
 * 本 seam，互不依赖——替换引擎 = 换 patch 一行（ADR-7）。
 *
 * 宿主挂载说明：直接属性挂载 + ctx.effect 清理（零运行时导入纪律）。
 * 与宿主 TypertRemoteService 服务基类的对齐在 M2-W3 真实宿主冒烟中
 * 验证，必要时替换挂载方式（风险已记 0301）。
 */

import type { Context } from '@deepseek-ai/cordis'

import { GraphRagError, type AliasMutationResult, type EvidencePack, type ForgetOptions, type ForgetReport, type ForgetTarget, type IdentityOverview, type IndexReport, type IndexStatus, type KnowledgeGaps, type MergeEntitiesResult, type OkfExportOptions, type OkfExportResult, type SplitAutoMergeResult, type Subgraph, type UndoMergeResult } from './core/types.ts'
import type { ProactivePrecheckInput, ProactivePrecheckResult, ProactiveSetPatch, ProactiveStats } from './core/proactive.ts'

// ── 服务契约（0201 §4 + 0207 v2：多知识库）──────────────────────────────────

/** KB 定位：id 或 name 任一；undefined = 默认解析链（cwd 命中唯一库 / 唯一库）。 */
export interface KbRef {
  readonly id?: string
  readonly name?: string
}

export interface IndexOptions {
  /** 本次索引的已授权子路径；缺省 = KB roots 全部。 */
  readonly roots?: readonly string[]
  /** 同时重放隔离区（0204 §2.4）。 */
  readonly retryQuarantined?: boolean
}

export interface QueryInput {
  readonly question: string
  /** auto（v0.2）：由确定性规则在 local（关系/细节，零 LLM）与 global（主题/架构）间选择。 */
  readonly mode: 'local' | 'global' | 'auto'
  readonly maxTokens?: number
  /** 召回测试：证据 chunk 数上限（local，默认 12，钳 5..50）。 */
  readonly topK?: number
  /** schema v4 bi-temporal（可选）：按此时间点取当时有效的关系版本（epoch ms 或 ISO 8601 字符串）；缺省只看当前。global 模式忽略（摘要不含关系版本）。 */
  readonly asOf?: string | number
}

export interface TraverseInput {
  readonly seed: string
  readonly direction?: 'out' | 'in' | 'both'
  readonly hops?: number
  readonly relationTypes?: readonly string[]
  readonly maxNodes?: number
  /** schema v4 bi-temporal（可选）：按此时间点遍历当时有效的边版本（epoch ms 或 ISO 8601 字符串）。 */
  readonly asOf?: string | number
}

/** 浏览页实体卡（含邻居边）。 */
export interface EntityCard {
  readonly id: number
  readonly name: string
  readonly type: string
  readonly description: string | null
  readonly degree: number
  readonly communityId: number | null
  readonly neighbors: readonly EntityNeighbor[]
}

export interface EntityNeighbor {
  readonly dir: 'out' | 'in'
  readonly type: string
  readonly weight: number
  readonly other: string
  /** 对端实体（图谱视图需要真实 id 与类型配色）。 */
  readonly otherId: number
  readonly otherType: string
  readonly evidence: readonly { readonly path: string; readonly lines: string }[]
}

  /** 审查页抽样关系卡。 */
  export interface ReviewSample {
    readonly id: number
    readonly s: string
    readonly r: string
    readonly o: string
    readonly confidence: number
    readonly evidence: readonly { readonly path: string; readonly startLine: number; readonly endLine: number; readonly text: string }[]
  }

  /** 体检报告（0207 §3.4 结论卡）。 */
  export interface HealthReport {
    readonly kbName: string
    readonly files: { readonly indexed: number; readonly stale: number; readonly quarantined: number }
    readonly coverage: number | null
    readonly quarantineRate: number | null
    readonly sampled: number
    readonly correct: number
    readonly corrected: number
    readonly samplePrecision: number | null
    /** 低置信区间（<0.8）单独抽样精确率（0207 §4.2）。 */
    readonly lowConfSampled: number
    readonly lowConfCorrect: number
    readonly lowConfPrecision: number | null
    readonly excludedRelations: number
    /** roots 外逃逸检查：absPath 已不在任何授权根内的来源数（0207 §3.4）。 */
    readonly escapedSources: number
    readonly lastIndexAt: number | null
  }

  /** 记忆笔记视图（P2 受控写入；provider/RPC/面板共享）。 */
  export interface MemoryNoteView {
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
export interface GraphRagProvider {
  readonly id: string
  // ── KB 管理面（0207 §2.2）──
  listKbs(): readonly import('./core/types.ts').KnowledgeBase[]
  createKb(input: { readonly name: string; readonly roots: readonly string[]; readonly description?: string }): import('./core/types.ts').KnowledgeBase
  updateKb(id: string, patch: { readonly name?: string; readonly roots?: readonly string[]; readonly description?: string | null }): import('./core/types.ts').KnowledgeBase
  /** P1：KB 级自定义 schema（读/设置；无配置 = { schema: null }）。 */
  getKbSchema?(id: string): { readonly schema: import('./core/schema.ts').KbSchema | null }
  setKbSchema?(id: string, schema: unknown): import('./core/types.ts').KnowledgeBase
  deleteKb(id: string): ForgetReport
  // ── 检索面（status 不传 target = 总览；query/traverse 缺省 = 默认解析链，
  // cwd 参与解析：caller 工作区命中唯一 KB 的 roots 时自动选中）──
  status(target?: KbRef): Promise<IndexStatus>
  /** sessionId：agent 工具触发时传调用会话 id（抽取模型跟随该会话当前路由）；
   * 面板触发不传（回落全局最近路由）。配置 model 显式指定时始终优先。 */
  index(target: KbRef, opts: IndexOptions, signal: AbortSignal, sessionId?: string): Promise<IndexReport>
  /** 面板触发的后台索引：立即返回（同库互斥），进度经 progress() 轮询。 */
  indexBackground(target: KbRef, opts: IndexOptions, sessionId?: string): { readonly started: boolean }
  progress(kbId: string): import('./core/types.ts').IndexProgress | null
  cancelIndex(kbId: string): boolean
  query(target: KbRef | undefined, q: QueryInput, cwd?: string): Promise<EvidencePack>
  traverse(target: KbRef | undefined, t: TraverseInput, cwd?: string): Promise<Subgraph>
  forget(target: KbRef | undefined, inner: ForgetTarget, cwd?: string, opts?: ForgetOptions): Promise<ForgetReport>
  /** P2 知识缺口（只读启发式；建议不是结论，不改图谱）。 */
  gaps(target: KbRef | undefined, cwd?: string, limit?: number): Promise<KnowledgeGaps>
  /** P2 OKF/Markdown 只读导出：写导出目录并返回文件清单/统计（不改图谱）。 */
  exportOkf(target: KbRef | undefined, opts?: OkfExportOptions): Promise<OkfExportResult>
  /** P1 身份管理：别名/归并审计概览、增删别名、手动合并实体（可撤销）。 */
  identityOverview(target: KbRef | undefined, query?: string, limit?: number, cwd?: string): Promise<IdentityOverview>
  addEntityAlias(target: KbRef | undefined, entityId: number, alias: string, cwd?: string): Promise<AliasMutationResult>
  removeEntityAlias(target: KbRef | undefined, entityId: number, alias: string, cwd?: string): Promise<AliasMutationResult>
  mergeEntities(target: KbRef | undefined, sourceId: number, targetId: number, cwd?: string): Promise<MergeEntitiesResult>
  undoMerge(target: KbRef | undefined, auditId: number, cwd?: string): Promise<UndoMergeResult>
  /** P1·0319：拆分自动 norm-name 归并，把被自动并入的展示名恢复为独立实体。 */
  splitAutoMerge(target: KbRef | undefined, auditId: number, cwd?: string): Promise<SplitAutoMergeResult>
  /** 审批卡 dry-run 成本估算（0204 §3）：将处理的脏文件数与预计 LLM 调用。
   * 同步实现（scan+diff 纯本地）。 */
  estimate(target: KbRef | undefined, opts: IndexOptions, cwd?: string): { readonly files: number; readonly estCalls: number }
  // ── 浏览与审查面（0207 §3.3/§3.4，面板专用）──
  browseEntities(target: KbRef, query: string, limit: number): readonly EntityCard[]
  /** 社区列表（0207 §3.3）：摘要 + 成员实体。 */
  communityList(target: KbRef, limit: number): readonly {
    readonly id: number; readonly size: number; readonly summary: string | null; readonly top: readonly string[]
  }[]
  /** 点击邻居边 → 展开源 chunk 原文（0207 §3.3：行列号 + 文件路径定位）。 */
  evidenceText(target: KbRef, path: string, lines: string): { readonly path: string; readonly lines: string; readonly text: string } | null
  sampleForReview(target: KbRef, limit: number): readonly ReviewSample[]
  /** 已入库来源清单（面板知识管理，含统计/类型/时间）。 */
  listKnowledge(target: KbRef): readonly {
    readonly path: string; readonly absPath: string; readonly state: string; readonly isNote: boolean
    readonly ext: string; readonly mtimeMs: number; readonly error: string | null
    readonly stats: { readonly chunks: number; readonly entities: number; readonly relations: number }
  }[]
  /** 补充新知识：粘贴文本落为笔记文件并后台增量索引。 */
  addTextKnowledge(target: KbRef, title: string, text: string): { readonly file: string; readonly started: boolean }
  /** 删除旧知识：按文件级联清除；笔记文件同时删物理文件。 */
  forgetKnowledge(target: KbRef, path: string): Promise<{ readonly deleted: { chunks: number; relations: number; entities: number } }>
  /** 单文件重新索引（其余皆终态，只续跑它）。 */
  reindexKnowledge(target: KbRef, path: string): { readonly started: boolean }
  /** 停用/启用来源：停用=排除检索不删数据；启用=置回待索引并自动续跑。 */
  setKnowledgeEnabled(target: KbRef, path: string, enabled: boolean): { readonly started: boolean }
  /** 文件导入：选择器路径复制进导入区并后台索引（授权=用户显式挑选）。 */
  importFiles(target: KbRef, paths: readonly string[]): { readonly imported: number; readonly skipped: readonly { readonly path: string; readonly reason: string }[]; readonly started: boolean }
  /** 目录导入：所选目录下的常规文件（非递归、跳过隐藏）复制进导入区并索引。 */
  importDirectory(target: KbRef, dir: string): { readonly imported: number; readonly skipped: readonly { readonly path: string; readonly reason: string }[]; readonly started: boolean }
  /** 变更同步预览：扫描 diff（零 LLM），供面板"有变更"提示。 */
  changesPreview(target: KbRef): { readonly added: number; readonly changed: readonly string[]; readonly removed: readonly string[] }
  /** 图谱视图：全量图谱（节点=全部实体，边=全部关系；与卡片头统计同源一致）。 */
  graphAll(target: KbRef): {
    readonly nodes: readonly { readonly id: number; readonly name: string; readonly type: string; readonly degree: number }[]
    readonly edges: readonly { readonly s: number; readonly t: number; readonly type: string; readonly weight: number }[]
  }
  /** 图谱视图增量展开：返回节点一跳邻居与边（Neo4j Browser 模式）。 */
  expandNode(target: KbRef, nodeId: number): {
    readonly node: { readonly id: number; readonly name: string; readonly type: string; readonly degree: number } | null
    readonly neighbors: readonly { readonly id: number; readonly name: string; readonly type: string; readonly degree: number }[]
    readonly edges: readonly { readonly s: number; readonly t: number; readonly type: string; readonly weight: number; readonly evidence: string }[]
  }
  /** 选区更正建议：对滑选原文跑 SPO 抽取返回候选三元组（面板更正预填）。 */

  correctFromSelection(target: KbRef | undefined, text: string): Promise<{ readonly triples: ReadonlyArray<{ s: string; r: string; o: string }> }>
  reviewRelation(
    target: KbRef,
    relationId: number,
    verdict: 'correct' | 'wrong' | 'unsure',
    correction?: { readonly s?: string; readonly r?: string; readonly o?: string },
  ): { readonly excluded: boolean; readonly corrected: boolean }
  healthReport(target: KbRef): HealthReport

  // ── 触达层（v0.2 可选；外部 provider 未实现时工具/面板自动降级）──
  proactiveStats?(): ProactiveStats
  setProactiveSettings?(patch: ProactiveSetPatch): ProactiveStats
  proactivePrecheck?(input: ProactivePrecheckInput): Promise<ProactivePrecheckResult>

  // ── P2 受控写入（graphrag_remember / 面板待复核笔记；可选降级面）──
  /** 受控写入：只落 KB 的待复核队列（pending），绝不直接进图谱/检索。 */
  rememberNote?(
    target: KbRef | undefined,
    input: { readonly note: string; readonly title?: string; readonly tags?: readonly string[]; readonly evidence?: string; readonly sourceRef?: string },
    cwd?: string,
  ): { readonly noteId: string; readonly status: 'pending'; readonly kb: string }
  /** 待复核清单（按 KB 定位）。 */
  listPendingNotes?(target: KbRef | undefined, cwd?: string): readonly MemoryNoteView[]
  /** 审批合入：pending → approved（受控来源 + chunk + FTS，可被 local 检索）。 */
  approveNote?(target: KbRef | undefined, noteId: string, cwd?: string, actor?: string): MemoryNoteView
  /** 拒绝：pending → rejected（不落任何来源/chunk）。 */
  rejectNote?(target: KbRef | undefined, noteId: string, reason: string | null, cwd?: string, actor?: string): MemoryNoteView
  /** 单条笔记复核状态（审计/详情）。 */
  getMemoryNote?(target: KbRef | undefined, noteId: string, cwd?: string): MemoryNoteView | null
}

export interface GraphRagService {
  /** 注册 provider；同 id 重复注册抛错（DUPLICATE 语义）。返回注销函数。 */
  register(provider: GraphRagProvider): () => void
  /** 顺序无关选择：恰一个 → 选中；多个 → 需 pin；零个 → NO_PROVIDER。 */
  resolve(pin?: string): GraphRagProvider
}

// ── 实现 ─────────────────────────────────────────────────────────────────────

export class GraphRagServiceImpl implements GraphRagService {
  private readonly providers = new Map<string, GraphRagProvider>()

  register(provider: GraphRagProvider): () => void {
    if (this.providers.has(provider.id)) {
      throw new GraphRagError('NO_PROVIDER', `provider 重复注册：${provider.id}`)
    }
    this.providers.set(provider.id, provider)
    return () => { this.providers.delete(provider.id) }
  }

  resolve(pin?: string): GraphRagProvider {
    if (pin !== undefined && pin !== '') {
      const p = this.providers.get(pin)
      if (p === undefined) throw new GraphRagError('NO_PROVIDER', `未注册的 provider：${pin}`)
      return p
    }
    if (this.providers.size === 1) return [...this.providers.values()][0] as GraphRagProvider
    if (this.providers.size === 0) {
      throw new GraphRagError('NO_PROVIDER', '没有已注册的 GraphRAG provider')
    }
    const ids = [...this.providers.keys()].join(', ')
    throw new GraphRagError('NO_PROVIDER', `多个 provider（${ids}），需在配置中指定 graphrag.provider pin`)
  }
}

// ── 插件入口 ─────────────────────────────────────────────────────────────────

export const name = 'dsh-kylin-vibe'

/** 零依赖（0.2.0 宿主实测：inject 必须是纯数组名，对象形式被当作服务名
 * 字面量导致 pending）。数据目录由 provider 配置决定，不经 storageDomain。 */
export const inject = [] as const

export interface SeamConfig {
  /** pin 的 provider id（多 provider 时必须）。 */
  readonly provider?: string
}

export function apply(ctx: Context, config: SeamConfig = {}): void {
  const service = new GraphRagServiceImpl()
  // 0.2.0 宿主实测：直接属性赋值抛 "cannot set property without provide"；
  // 必须经 reflect.provide 注册（返回 disposer，随 fiber 卸载自动清理）。
  ctx.reflect!.provide('graphrag', service)
  void config
}
