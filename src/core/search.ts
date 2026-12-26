/** 三模式检索编排（docs/02-design/0203 §2）：local（FTS 种子 + PPR）、
 * global（社区摘要排序）、traversal（BFS 遍历）。
 *
 * 铁律：图谱只导航、原文才举证（0102 §4.3）——chunks 是一级证据层，
 * entities/relations/communities 是结构理解层（二手信息标记）。
 * 一期 global 用词法打分器（零 LLM）；LLM 打分器由宿主 provider 注入
 * （接口见 GlobalScorer）。
 */

import { estimateTokens } from './chunker.ts'
import {
  buildCommunityHierarchy, descendantLeaves, ensureUpperSummaries,
  type HierarchyOptions, type UpperSummaryInput,
} from './community-hierarchy.ts'
import type { SqliteGraphStore } from './graphstore.ts'
import { extractTerms, shortCjkTerms } from './lexical.ts'
import { runPpr, type PprEdge } from './ppr.ts'
import {
  GraphRagError,
  normName,
  parseAsOf,
  type Entity, type EvidenceChunk, type EvidenceCommunity, type EvidenceEntity, type EvidencePack,
  type EvidenceRelation, type QueryMode, type Relation, type Subgraph, type SubgraphEdge, type SubgraphNode,
} from './types.ts'

/** asOf 选项（schema v4）：epoch ms 或 ISO 字符串；undefined = 只看当前有效版本。 */
export type AsOfInput = string | number

/** 统一解析 + 规范化 asOf：返回 [epochMs, ISO 字符串]；非法值抛 INVALID。 */
export function resolveAsOf(asOf: AsOfInput | undefined): { readonly ms: number; readonly iso: string } | null {
  if (asOf === undefined) return null
  const ms = parseAsOf(asOf)
  return { ms, iso: new Date(ms).toISOString() }
}

/** Relation → 证据/子图边的有效期字段（asOf 时附带；其余场景省略保持兼容）。 */
function validityOf(rel: Relation): Pick<EvidenceRelation, 'validFrom' | 'validTo' | 'supersededBy'> {
  return { validFrom: rel.validFrom, validTo: rel.validTo, supersededBy: rel.supersededBy }
}

// ── local ────────────────────────────────────────────────────────────────────

export interface LocalOptions {
  readonly seedLimit?: number
  readonly topK?: number
  readonly chunkPerEntity?: number
  readonly maxTokens?: number
  readonly chunkLimit?: number
  /** chunk 证据排序：rrf=词法 FTS 与 chunk PPR 做倒数秩融合（默认）；append=FTS 在前、PPR 补后（旧行为/消融）。 */
  readonly chunkFusion?: 'rrf' | 'append'
  readonly ppr?: { damping?: number; iterations?: number; tolerance?: number; chunkNodes?: boolean; tripleWeights?: boolean; maxChunkNodes?: number }
  /** schema v4 bi-temporal：按此时间点取当时有效的关系版本（epoch ms / ISO）；缺省只看当前。 */
  readonly asOf?: AsOfInput
}

/** 低信息量三元组降权/过滤（P1 HippoRAG 2 启发）：
 * confidence<0（人工排除/审查作废）不参与 PPR；泛化 relates_to ×0.25；低置信度按比例降权。 */
export const RELATES_TO_PPR_FACTOR = 0.25
export function tripleWeightForPpr(rel: { readonly type: string; readonly weight: number; readonly confidence: number }): {
  readonly weight: number; readonly filtered: boolean; readonly downweighted: boolean
} {
  if (!(rel.confidence >= 0)) return { weight: 0, filtered: true, downweighted: false }
  const typeFactor = rel.type === 'relates_to' ? RELATES_TO_PPR_FACTOR : 1
  const confFactor = Math.max(0.05, Math.min(1, rel.confidence))
  return { weight: Math.max(1, rel.weight) * typeFactor * confFactor, filtered: false, downweighted: rel.type === 'relates_to' }
}

export function searchLocal(store: SqliteGraphStore, question: string, opts: LocalOptions = {}): EvidencePack {
  const seedLimit = opts.seedLimit ?? 12
  const topK = opts.topK ?? 25
  const chunkPerEntity = opts.chunkPerEntity ?? 2
  const maxTokens = opts.maxTokens ?? 6000

  const asOf = resolveAsOf(opts.asOf)
  const relReadOpts = asOf === null ? undefined : { asOf: asOf.ms }
  const terms = extractTerms(question)
  const shorts = shortCjkTerms(question)
  // 种子两路（0203 §2.1）：实体 FTS 直接命中 + chunk FTS 命中后反查 mention
  const seedHits = store.findEntitiesByLexical(terms, seedLimit, shorts)
  const chunkHits = store.searchChunks(terms, 8)
  const chunkSeedIds = new Set<number>()
  for (const h of chunkHits) for (const id of store.entitiesInChunk(h.chunk.id)) chunkSeedIds.add(id)
  if (seedHits.length === 0 && chunkSeedIds.size === 0) {
    if (chunkHits.length === 0) {
    throw new GraphRagError('NO_SEED', `词法未命中实体（terms=${terms.length}）`)
    }
    // 纯 chunk FTS 命中、无实体 mention（如 P2 记忆笔记等受控来源）：证据直出，
    // 跳过实体/关系层与 PPR，chunk 证据仍带 path+lines（证据纪律不降级）。
  }

  const entities = store.allEntities()
  const relations = store.allRelations(relReadOpts)
  // 种子权重：实体 FTS 直击按 bm25 排名（seedLimit..1）；chunk 反查按**文档秩
  // 加权和**（rank r 的命中块贡献 1/r，伪相关反馈的秩加权惯例）——原始出现
  // 次数会被「枢纽实体高频出现于任意命中块」与 sitemap 类枚举页污染（对账
  // 曾以 count=14 压过词法直击的 12）。总量截到 seedLimit（0203 §2.1「种子
  // 实体集 S ≤ 12」），FTS 直击优先于反查。
  const seeds = new Map<number, number>()
  seedHits.forEach((h, i) => seeds.set(h.entity.id, seedLimit - i))
  const chunkRankW = new Map<number, number>()
  chunkHits.forEach((h, i) => {
    const w = 1 / (i + 1)
    for (const id of store.entitiesInChunk(h.chunk.id)) chunkRankW.set(id, (chunkRankW.get(id) ?? 0) + w)
  })
  const reverseSeeds = [...chunkRankW.entries()]
    .filter(([id]) => !seeds.has(id))
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
  for (const [id, w] of reverseSeeds) {
    if (seeds.size >= seedLimit) break
    seeds.set(id, w)
  }
  // meta 的 seedHits 用两路合计去重数
  const seedHitTotal = new Set([...seedHits.map(h => h.entity.id), ...chunkSeedIds]).size

  const pprNodes: number[] = entities.map(e => e.id)
  const entityNodeSet = new Set<number>(pprNodes)
  const pprEdges: PprEdge[] = []
  let relationsFiltered = 0
  let relationsDownweighted = 0
  const useTripleWeights = opts.ppr?.tripleWeights !== false
  for (const r of relations) {
    if (r.srcId === r.dstId) continue
    if (!useTripleWeights) {
      pprEdges.push({ src: r.srcId, dst: r.dstId, weight: r.weight })
      continue
    }
    const tw = tripleWeightForPpr(r)
    if (tw.filtered) { relationsFiltered++; continue }
    if (tw.downweighted) relationsDownweighted++
    pprEdges.push({ src: r.srcId, dst: r.dstId, weight: tw.weight })
  }
  // P1：chunk 节点入图（实体↔chunk 提及边，chunk 节点用负 ID 与实体 ID 隔离）
  // 大规模保护：chunk 节点超过 maxChunkNodes（默认 5000）自动跳过，避免全图 PPR 线性膨胀。
  const chunkNodesRequested = opts.ppr?.chunkNodes !== false
  const maxChunkNodes = Math.max(0, Math.floor(opts.ppr?.maxChunkNodes ?? 5000))
  const totalChunks = chunkNodesRequested ? store.counts().chunks : 0
  const useChunkNodes = chunkNodesRequested && totalChunks <= maxChunkNodes
  const pprChunkNodesSkipped = chunkNodesRequested && !useChunkNodes
  const chunkNodeIds = new Set<number>()
  if (useChunkNodes) {
    for (const pair of store.mentionPairs()) {
      if (!entityNodeSet.has(pair.entityId)) continue
      const node = -pair.chunkId
      if (!Number.isSafeInteger(node) || node === 0) continue
      if (!chunkNodeIds.has(node)) { chunkNodeIds.add(node); pprNodes.push(node) }
      pprEdges.push({ src: pair.entityId, dst: node, weight: 1 })
    }
  }
  const pprOpts = opts.ppr === undefined ? undefined : { damping: opts.ppr.damping, iterations: opts.ppr.iterations, tolerance: opts.ppr.tolerance }
  // chunk-FTS 直达块同时作为 PPR 种子：让段落 PPR 对题面词法命中敏感，而非只靠实体种子
  const pprSeeds = new Map<number, number>(seeds)
  if (useChunkNodes) {
    chunkHits.forEach((h, i) => {
      const node = -h.chunk.id
      if (pprSeeds.has(node)) return
      pprSeeds.set(node, (pprSeeds.get(node) ?? 0) + 4 / (i + 1))
    })
  }
  const { scores, iterations } = runPpr(pprNodes, pprEdges, pprSeeds, pprOpts)
  // 呈现序 = 种子分 ⊕ PPR 分的凸组合（各按最大值归一，各占一半）：
  // 纯 PPR 会把高度数枢纽排到被问实体之前，严格分层则把 PPR 强的桥接实体
  // 挡在种子层后——凸组合让「词法直击」（问题点名实体）与「图邻近」（多跳
  // 桥接）各执一半话语权（混合检索的标准融合公式，无调参）。
  let maxSeedW = 0
  for (const w of seeds.values()) if (w > maxSeedW) maxSeedW = w
  let maxPpr = 0
  for (const e of entities) { const v = scores.get(e.id) ?? 0; if (v > maxPpr) maxPpr = v }
  const combo = (id: number): number =>
    0.5 * ((seeds.get(id) ?? 0) / maxSeedW) + 0.5 * ((scores.get(id) ?? 0) / maxPpr)
  const topEntities = [...entities]
    .filter(e => scores.get(e.id) !== undefined)
    .sort((a, b) => combo(b.id) - combo(a.id) || a.id - b.id)
    .slice(0, topK)
  const topIds = new Set(topEntities.map(e => e.id))

  // 结构理解层
  const evidEntities: EvidenceEntity[] = topEntities.map(e => ({
    name: e.name, type: e.type, description: e.description,
    community: e.communityId === null ? null : store.communityOf(e.communityId)?.fingerprint ?? null,
  }))
  const edges = store.relationsAmong(topIds, 40, relReadOpts)
  const evidRelations: EvidenceRelation[] = edges.map(e => ({
    s: e.srcName, r: e.relation.type, o: e.dstName, w: e.relation.weight,
    evidence: [refFor(store, e.relation.srcId)],
    ...(asOf === null ? {} : validityOf(e.relation)),
  }))

  // 原文证据层（一级）：FTS 直击（bm25 分）与 PPR chunk 分融合；总量受 chunkLimit 钳制
  const chunkLimit = Math.min(Math.max(opts.chunkLimit ?? 12, 3), 50)
  const chunkFusion = opts.chunkFusion ?? 'rrf'
  const fallbackChunks = fitTokenBudget(store.chunksForEntities([...topIds], chunkPerEntity), maxTokens)
  let chunks: EvidenceChunk[]
  if (chunkFusion === 'append') {
    const ftsHits = store.searchChunks(terms, chunkLimit)
    chunks = ftsHits.map(h => toEvidenceChunk(h.chunk, h.score))
    const seenChunk = new Set(chunks.map(c => `${c.path}:${c.lines}`))
    if (useChunkNodes) {
      const rankedChunks = [...scores.entries()].filter(([node]) => node < 0)
        .sort((a, b) => b[1] - a[1] || b[0] - a[0])
      for (const [node] of rankedChunks) {
        if (chunks.length >= chunkLimit) break
        const c = store.getChunkById(-node)
        if (!c) continue
        const key = `${c.sourcePath}:${c.startLine}-${c.endLine}`
        if (seenChunk.has(key)) continue
        seenChunk.add(key)
        chunks.push(toEvidenceChunk(c))
      }
    }
    for (const c of fallbackChunks) {
      if (chunks.length >= chunkLimit) break
      const key = `${c.sourcePath}:${c.startLine}-${c.endLine}`
      if (seenChunk.has(key)) continue
      seenChunk.add(key)
      chunks.push(toEvidenceChunk(c))
    }
  } else {
    // 倒数秩融合（RRF, k=60）：FTS 词法秩与 chunk PPR 秩各出一票；
    // 补回被 FTS 截断的 PPR 相关段落，也避免直接按原始 bm25/PPR 量纲相加。
    const RRF_K = 60
    const ftsPool = Math.min(Math.max(chunkLimit * 4, 24), 200)
    const pprPool = Math.min(Math.max(chunkLimit * 4, 24), 200)
    interface FusedCandidate { key: string; chunk: { sourcePath: string; startLine: number; endLine: number; text: string }; score: number | null; ftsRank: number | null; pprRank: number | null; fallbackRank: number | null }
    const candidates = new Map<string, FusedCandidate>()
    const upsert = (key: string, chunk: FusedCandidate['chunk'], patch: Partial<FusedCandidate>): void => {
      let rec = candidates.get(key)
      if (rec === undefined) { rec = { key, chunk, score: null, ftsRank: null, pprRank: null, fallbackRank: null }; candidates.set(key, rec) }
      Object.assign(rec, patch)
    }
    const ftsHitsAll = store.searchChunks(terms, ftsPool)
    ftsHitsAll.forEach((h, i) => {
      const c = h.chunk
      upsert(`${c.sourcePath}:${c.startLine}-${c.endLine}`, c, { ftsRank: i + 1, score: h.score })
    })
    if (useChunkNodes) {
      const rankedChunks = [...scores.entries()].filter(([node]) => node < 0).sort((a, b) => b[1] - a[1] || b[0] - a[0])
      let pprRank = 0
      for (const [node] of rankedChunks) {
        if (pprRank >= pprPool) break
        const c = store.getChunkById(-node)
        if (!c) continue
        pprRank++
        const key = `${c.sourcePath}:${c.startLine}-${c.endLine}`
        const prior = candidates.get(key)
        if (prior !== undefined) prior.pprRank = pprRank
        else upsert(key, c, { pprRank })
      }
    }
    fallbackChunks.forEach((c, i) => {
      const key = `${c.sourcePath}:${c.startLine}-${c.endLine}`
      const prior = candidates.get(key)
      if (prior !== undefined) { if (prior.fallbackRank === null) prior.fallbackRank = i + 1 }
      else upsert(key, c, { fallbackRank: i + 1 })
    })
    const rrfFts = (rank: number | null): number => rank === null ? 0 : 0.85 / (RRF_K + rank)
    const rrfPpr = (rank: number | null): number => rank === null ? 0 : 0.15 / (RRF_K + rank)
    const rankedCandidates = [...candidates.values()].sort((a, b) => {
      const sa = rrfFts(a.ftsRank) + rrfPpr(a.pprRank)
      const sb = rrfFts(b.ftsRank) + rrfPpr(b.pprRank)
      if (sb !== sa) return sb - sa
      if (a.ftsRank !== b.ftsRank) {
        if (a.ftsRank !== null && b.ftsRank !== null) return a.ftsRank - b.ftsRank
        return a.ftsRank === null ? 1 : -1
      }
      if (a.pprRank !== b.pprRank) {
        if (a.pprRank !== null && b.pprRank !== null) return a.pprRank - b.pprRank
        return a.pprRank === null ? 1 : -1
      }
      if (a.fallbackRank !== b.fallbackRank) {
        if (a.fallbackRank !== null && b.fallbackRank !== null) return a.fallbackRank - b.fallbackRank
        return a.fallbackRank === null ? 1 : -1
      }
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
    })
    chunks = rankedCandidates.slice(0, chunkLimit).map(c => toEvidenceChunk(c.chunk, c.score))
  }

  // 社区摘要层（二手）：有摘要才带
  const communities: EvidenceCommunity[] = []
  const seenCommunity = new Set<number>()
  for (const e of topEntities) {
    if (e.communityId === null || seenCommunity.has(e.communityId)) continue
    seenCommunity.add(e.communityId)
    const summary = store.allSummaries().find(s => s.communityId === e.communityId)
    if (summary) {
      communities.push({ summary: summary.summary, note: 'LLM 生成摘要，引用需回到 chunks', top: summary.entitiesTop })
    }
    if (communities.length >= 3) break
  }

  return {
    mode: 'local', question,
    entities: evidEntities, relations: evidRelations, chunks, communities,
    meta: {
      mode: 'local', seedHits: seedHitTotal, pprIterations: iterations, llmCalls: 0, coverage: coverageOf(store),
      pprChunkNodes: chunkNodeIds.size, relationsFiltered, relationsDownweighted,
      pprChunkNodesSkipped, chunkFusion,
      ...(asOf === null ? {} : { asOf: asOf.iso }),
    },
  }
}

// ── global ───────────────────────────────────────────────────────────────────

/** 打分器抽象：词法实现零 LLM；LLM 实现走 scoreAll 分批打分（0203 §2.2），
 * 单批失败由实现方自行回落词法分（检索可用性优先）。 */
export interface GlobalScorer {
  score(question: string, summaryText: string): number
  /** 分批 LLM 打分（可选）：一次返回全部摘要的 0-10 分与成本。 */
  scoreAll?(
    question: string,
    summaries: readonly string[],
  ): Promise<{ readonly scores: readonly number[]; readonly llmCalls: number; readonly tokensIn: number; readonly tokensOut: number }>
}

export const lexicalGlobalScorer: GlobalScorer = {
  score(question: string, summaryText: string): number {
    const hay = summaryText.toLowerCase()
    const full = extractTerms(question).reduce((acc, t) => acc + (hay.includes(t) ? 1 : 0), 0)
    // 短 CJK 词（1–2 字）FTS 抽不出，同样参与摘要包含计分，权重减半
    const short = shortCjkTerms(question).reduce((acc, t) => acc + (hay.includes(t) ? 0.5 : 0), 0)
    return full + short
  },
}

export interface GlobalOptions {
  readonly scorer?: GlobalScorer
  readonly topCommunities?: number
  readonly maxTokens?: number
  /** v0.3 P2 动态选层：auto=层级存在且叶层摘要超阈值时「粗选上层→下钻」
   * （缺省）；leaf=仅叶层摘要（旧行为）；all=平铺打分全部摘要（v0.2 行为）。 */
  readonly layer?: 'auto' | 'leaf' | 'all'
  /** auto 动态选层的触发阈值：叶层摘要数超过该值才启用（缺省 30；更小走旧路径）。 */
  readonly dynamicThreshold?: number
  /** 每个入围上层社区额外下钻带入的最佳后代叶社区数（缺省 2）。 */
  readonly drillPerEntry?: number
  /** 入围粗选的上层社区数（缺省 3）。 */
  readonly entryCommunities?: number
  /** 层级构建参数（透传 buildCommunityHierarchy；小库缺省不建层）。 */
  readonly hierarchy?: HierarchyOptions
  /** 上层摘要懒生成器（缺省本地聚合，零 LLM；传入即每社区计一次 LLM 调用）。 */
  readonly upperSummarizer?: (input: UpperSummaryInput) => Promise<string> | string
}

export async function searchGlobal(store: SqliteGraphStore, question: string, opts: GlobalOptions = {}): Promise<EvidencePack> {
  const scorer = opts.scorer ?? lexicalGlobalScorer
  const topN = opts.topCommunities ?? 5
  const maxTokens = opts.maxTokens ?? 6000
  const layer = opts.layer ?? 'auto'
  const dynamicThreshold = opts.dynamicThreshold ?? 30

  const summariesAll = store.allSummaries()
  if (summariesAll.length === 0) throw new GraphRagError('NOT_INDEXED', '尚无社区摘要（先建图并生成摘要）')

  // 叶层摘要 = level 0 社区的摘要（无层级时与全部摘要一致 → 旧路径完全兼容）
  const commById = new Map(store.listCommunities().map(c => [c.id, c] as const))
  const leafSummaries = summariesAll.filter(s => (commById.get(s.communityId)?.level ?? 0) === 0)
  const summariesById = new Map(summariesAll.map(s => [s.communityId, s] as const))
  const useDynamic = layer === 'auto'
    && store.communitiesAtLevel(1).length > 0
    && leafSummaries.length > dynamicThreshold
  const summaries = useDynamic ? leafSummaries : summariesAll

  // ≤8 个社区：全部直进证据包，零 LLM（0203 §2.2 第 1 步）
  let ranked: { s: (typeof summaries)[number]; score: number }[]
  let llmCalls = 0
  let tokensIn = 0
  let tokensOut = 0
  if (summaries.length > 8 && scorer.scoreAll !== undefined) {
    const out = await scorer.scoreAll(question, summaries.map(s => s.summary))
    ranked = summaries.map((s, i) => ({ s, score: out.scores[i] ?? 0 }))
      .sort((a, b) => b.score - a.score || a.s.communityId - b.s.communityId)
    llmCalls = out.llmCalls
    tokensIn = out.tokensIn
    tokensOut = out.tokensOut
  } else {
    ranked = summaries
      .map(s => ({ s, score: scorer.score(question, s.summary) }))
      .sort((a, b) => b.score - a.score || a.s.communityId - b.s.communityId)
  }
  let picked = summaries.length <= 8 ? ranked : ranked.slice(0, topN)

  // ── 动态选层（auto 且层级/摘要超阈值）：粗选上层入围 → 按需下钻叶层 ──
  let hierarchyMeta: {
    enabled: boolean; levels: number; entryCommunities: number; drilled: number; upperSummariesGenerated: number
  } | undefined = undefined
  let entryIds: number[] = []
  if (useDynamic) {
    try {
      const built = buildCommunityHierarchy(store, opts.hierarchy)
      // 上层打分 = 后代叶摘要得分的最大值（聚合，零额外 LLM 调用）
      const leafScore = new Map(ranked.map(r => [r.s.communityId, r.score] as const))
      const entryN = opts.entryCommunities ?? 3
      const entries = store.listCommunities().filter(c => c.level > 0)
        .map(c => ({ c, score: Math.max(0, ...descendantLeaves(store, c.id).map(l => leafScore.get(l.id) ?? 0)) }))
        .sort((a, b) => b.score - a.score || a.c.id - b.c.id)
        .slice(0, entryN)
      // 下钻：每个入围上层补其最佳后代叶社区（不挤掉全局 top，追加在尾部）
      const drillN = opts.drillPerEntry ?? 2
      const pickedIds = new Set(picked.map(p => p.s.communityId))
      const drilled: { s: (typeof summaries)[number]; score: number }[] = []
      for (const e of entries) {
        const extra = descendantLeaves(store, e.c.id)
          .map(l => ({ id: l.id, score: leafScore.get(l.id) ?? 0 }))
          .filter(x => x.score > 0 && !pickedIds.has(x.id))
          .sort((a, b) => b.score - a.score || a.id - b.id)
          .slice(0, drillN)
        for (const x of extra) {
          const s = summariesById.get(x.id)
          if (!s) continue
          pickedIds.add(x.id)
          drilled.push({ s, score: x.score })
        }
      }
      // 上层摘要懒生成（缺省本地聚合，零 LLM）
      const lazy = await ensureUpperSummaries(store, entries.map(e => e.c.id),
        opts.upperSummarizer !== undefined ? { summarize: opts.upperSummarizer } : {})
      hierarchyMeta = {
        enabled: entries.length > 0, levels: built.levels, entryCommunities: entries.length,
        drilled: drilled.length, upperSummariesGenerated: lazy.generated,
      }
      entryIds = entries.map(e => e.c.id)
      picked = [...picked, ...drilled]
    } catch {
      // 层级路径任何异常 → 回落旧的全摘要打分路径（检索可用性优先）
      hierarchyMeta = { enabled: false, levels: 0, entryCommunities: 0, drilled: 0, upperSummariesGenerated: 0 }
    }
  }

  const communities: EvidenceCommunity[] = []
  const entities: EvidenceEntity[] = []
  const chunks: EvidenceChunk[] = []
  for (const { s } of picked) {
    communities.push({ summary: s.summary, note: 'LLM 生成摘要，引用需回到 chunks', top: s.entitiesTop })
    // 代表实体覆盖面：12 个（社区摘要式回答的代表名单，token 预算内）
    for (const e of store.entitiesByCommunity(s.communityId, 12)) {
      entities.push({ name: e.name, type: e.type, description: e.description, community: s.fingerprintAt })
      for (const c of store.chunksForEntities([e.id], 1)) chunks.push(toEvidenceChunk(c))
    }
  }
  // 入围上层社区的摘要（聚合/懒生成，二手信息）进证据包
  if (entryIds.length > 0) {
    const fresh = new Map(store.allSummaries().map(s => [s.communityId, s] as const))
    for (const id of entryIds) {
      const s = fresh.get(id)
      if (!s) continue
      communities.push({ summary: s.summary, note: '上层社区聚合/懒生成摘要（二手），引用需回到 chunks' as EvidenceCommunity['note'], top: s.entitiesTop })
    }
  }
  return {
    mode: 'global', question,
    entities, relations: [], chunks: fitTokenBudget(chunks, maxTokens), communities,
    meta: {
      mode: 'global', seedHits: 0, pprIterations: null, llmCalls, tokensIn, tokensOut, coverage: coverageOf(store),
      ...(hierarchyMeta !== undefined ? { communityHierarchy: hierarchyMeta } : {}),
    },
  }
}

// ── traversal ────────────────────────────────────────────────────────────────

export interface TraverseOptions {
  readonly direction?: 'out' | 'in' | 'both'
  readonly hops?: number
  readonly relationTypes?: readonly string[]
  readonly maxNodes?: number
  /** schema v4 bi-temporal：按此时间点遍历当时有效的边版本（epoch ms / ISO）。 */
  readonly asOf?: AsOfInput
}

export function searchTraversal(store: SqliteGraphStore, seed: string, opts: TraverseOptions = {}): Subgraph {
  const direction = opts.direction ?? 'both'
  // 核心层允许深遍历（评测/外部引擎用）；agent 工具面在参数 schema 收敛到 1..4（0204）
  const hops = Math.min(Math.max(opts.hops ?? 2, 1), 10)
  const maxNodes = Math.min(opts.maxNodes ?? 200, 500)

  const exact = store.getEntity(normName(seed))
  let startId: number
  if (exact) {
    startId = exact.id
  } else {
    const fuzzy = store.findEntitiesByLexical(extractTerms(seed), 5, shortCjkTerms(seed))
    if (fuzzy.length === 0) throw new GraphRagError('NO_SEED', `未找到实体：${seed}`)
    if (fuzzy.length > 1) {
      return {
        seed, resolved: [], direction, hops, nodes: [], edges: [], truncated: false,
        ambiguousSeeds: fuzzy.map(f => f.entity.name),
      }
    }
    startId = (fuzzy[0] as { entity: { id: number } }).entity.id
  }

  const asOf = resolveAsOf(opts.asOf)
  const rows = store.bfs([startId], hops, direction, opts.relationTypes, maxNodes, asOf === null ? undefined : { asOf: asOf.ms })
  const nodes: SubgraphNode[] = rows.nodes.map(e => ({
    id: e.id, name: e.name, type: e.type, degree: e.degree, communityId: e.communityId,
  }))
  const edges: SubgraphEdge[] = rows.edges.map(e => ({
    srcId: e.relation.srcId, dstId: e.relation.dstId,
    s: e.srcName, r: e.relation.type, o: e.dstName, w: e.relation.weight,
    evidence: [refFor(store, e.relation.srcId)],
    ...(asOf === null ? {} : validityOf(e.relation)),
  }))
  return { seed, resolved: [store.getEntityById(startId)?.name ?? seed], direction, hops, nodes, edges, truncated: rows.truncated, ambiguousSeeds: [] }
}

// ── 共用 ─────────────────────────────────────────────────────────────────────

function refFor(store: SqliteGraphStore, entityId: number): { path: string; lines: string } {
  const c = store.evidenceChunkFor(entityId)
  return { path: c?.sourcePath ?? '(无原文)', lines: c ? `${c.startLine}-${c.endLine}` : '-' }
}

function toEvidenceChunk(c: { sourcePath: string; startLine: number; endLine: number; text: string }, score: number | null = null): EvidenceChunk {
  return { path: c.sourcePath, lines: `${c.startLine}-${c.endLine}`, text: c.text, score }
}

/** 按 token 预算截断 chunk 列表（保持顺序）。 */
function fitTokenBudget<T extends { text: string }>(chunks: readonly T[], maxTokens: number): T[] {
  const out: T[] = []
  let used = 0
  for (const c of chunks) {
    const est = estimateTokens(c.text)
    if (used + est > maxTokens) break
    out.push(c)
    used += est
  }
  return out
}

function coverageOf(store: SqliteGraphStore): string {
  const c = store.counts()
  return `${c.sources} files / ${c.entities} entities / ${c.relations} relations`
}

export type { QueryMode }
