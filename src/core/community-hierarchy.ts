/** 多层级社区（v0.3 P2，docs/03-plan/0321）：层级 LPA 粗化 + 懒摘要 +
 * 动态选层支撑（LazyGraphRAG / MS GraphRAG Dynamic Community Selection 思路）。
 *
 * 设计约束：
 * - 小库不建层：level-0 社区数 < minLeafCommunities 时保持单层，行为与 v0.2 完全一致。
 * - 惰性：层级在上层首次被检索需要时构建/重建（纯本地 LPA，零 LLM），
 *   不增加 ingest 成本；上层摘要只在被选中时懒生成（缺省本地聚合降级）。
 * - 确定性：节点按 id 升序、平票取最小标签（复用 runLpa）；组内 label 取最小子 id。
 * - 缓存失效：叶层指纹聚合 hash 记入 meta，叶层重算后自动重建层级；
 *   上层摘要按 fingerprintAt 失效（与叶层摘要同一规则）。
 *
 * 集成边界：本模块不改 recomputeCommunities/ingest 流水线（与并行
 * 「增量重算+稳定身份」切片解耦，各自新增字段由 lead 合并）。
 */

import { fingerprintOf, runLpa, type LpaEdge } from './lpa.ts'
import type { SqliteGraphStore } from './graphstore.ts'
import type { Community } from './types.ts'

export interface HierarchyOptions {
  /** level-0 社区数达到该值才建层（缺省 30；小库保持单层）。 */
  readonly minLeafCommunities?: number
  /** 最大层级数（缺省 3；level 1..maxLevel）。 */
  readonly maxLevel?: number
  /** 粗化后少于该组数则停止（缺省 2）。 */
  readonly minGroups?: number
}

export const DEFAULT_HIERARCHY_OPTIONS: Required<HierarchyOptions> = {
  minLeafCommunities: 30,
  maxLevel: 3,
  minGroups: 2,
}

export interface HierarchyBuildResult {
  /** 是否存在上层结构（false=单层小库）。 */
  readonly built: boolean
  /** 当前最高层级（0=单层）。 */
  readonly levels: number
  readonly upperCommunities: number
  /** 本次是否实际重建（false=缓存命中）。 */
  readonly rebuilt: boolean
}

const HIERARCHY_META_KEY = 'community-hierarchy-leaf-fp'

/** 叶层社区指纹的聚合 hash——层级缓存失效判断（叶层重算即变化）。 */
export function hierarchyValid(store: SqliteGraphStore): boolean {
  const uppers = store.communitiesAtLevel(1)
  if (uppers.length === 0) return false
  return store.meta(HIERARCHY_META_KEY) === leafFingerprintHash(store)
}

function leafFingerprintHash(store: SqliteGraphStore): string {
  const fps = store.communitiesAtLevel(0).map(c => c.fingerprint).sort()
  return fingerprintOf(fps as unknown as readonly number[])
}

function optionsWithDefaults(opts: HierarchyOptions): Required<HierarchyOptions> {
  return { ...DEFAULT_HIERARCHY_OPTIONS, ...opts }
}

/** 构建/刷新多层级社区（幂等）：
 * 层级 LPA——把当前层社区当节点（实体到当前层社区的归属映射），跨社区关系
 * 权重求和为边权，runLpa 粗化出上一层；逐层向上直到组数收敛或达 maxLevel。
 * 返回时叶层数据（entity.community_id、叶层摘要）不被触碰。 */
export function buildCommunityHierarchy(store: SqliteGraphStore, opts: HierarchyOptions = {}): HierarchyBuildResult {
  const cfg = optionsWithDefaults(opts)
  const fpHash = leafFingerprintHash(store)
  const existingUpper = store.listCommunities().filter(c => c.level > 0)
  if (existingUpper.length > 0 && store.meta(HIERARCHY_META_KEY) === fpHash) {
    let max = 0
    for (const c of existingUpper) max = Math.max(max, c.level)
    return { built: true, levels: max, upperCommunities: existingUpper.length, rebuilt: false }
  }

  store.clearUpperCommunities()
  store.setMeta(HIERARCHY_META_KEY, fpHash)

  const leaves = store.communitiesAtLevel(0)
  if (leaves.length < cfg.minLeafCommunities) {
    return { built: false, levels: 0, upperCommunities: 0, rebuilt: false }
  }

  // 实体 → 当前层社区 映射（叶层归属来自 entity.community_id）
  const entityToCurrent = new Map<number, number>()
  for (const e of store.allEntities()) {
    if (e.communityId != null) entityToCurrent.set(e.id, e.communityId)
  }

  const relations = store.allRelations()
  let current = leaves
  let level = 0
  let totalUpper = 0
  while (level < cfg.maxLevel) {
    const currentIds = current.map(c => c.id).sort((a, b) => a - b)
    if (currentIds.length <= cfg.minGroups) break
    // 当前层社区间的跨社区边权聚合
    const edgeMap = new Map<string, number>()
    for (const r of relations) {
      const a = entityToCurrent.get(r.srcId)
      const b = entityToCurrent.get(r.dstId)
      if (a === undefined || b === undefined || a === b) continue
      const key = a < b ? a + ',' + b : b + ',' + a
      edgeMap.set(key, (edgeMap.get(key) ?? 0) + Math.max(1, r.weight))
    }
    const edges: LpaEdge[] = [...edgeMap.entries()].map(([k, weight]) => {
      const parts = k.split(',')
      return { src: Number(parts[0]), dst: Number(parts[1]), weight }
    })
    const groups = runLpa(currentIds, edges)
    if (groups.length < cfg.minGroups || groups.length >= currentIds.length) break // 粗化无收益
    const next: Community[] = []
    for (const g of groups) {
      const childIds = [...g.members].sort((a, b) => a - b)
      const childById = new Map(current.map(c => [c.id, c] as const))
      const memberCount = childIds.reduce((acc, id) => acc + (childById.get(id)?.memberCount ?? 0), 0)
      const id = store.putCommunity({
        level: level + 1,
        label: childIds[0] as number, // 确定性：取最小子 id
        fingerprint: fingerprintOf(childIds),
        memberCount,
      })
      for (const childId of childIds) store.setCommunityParent(childId, id)
      // 上移实体归属映射：子社区实体 → 新父社区
      for (const childId of childIds) {
        for (const [ent, comm] of entityToCurrent) {
          if (comm === childId) entityToCurrent.set(ent, id)
        }
      }
      next.push({ id, level: level + 1, label: childIds[0] as number, fingerprint: fingerprintOf(childIds), memberCount, parentId: null })
    }
    current = next.sort((a, b) => a.id - b.id)
    level += 1
    totalUpper += next.length
  }

  return { built: totalUpper > 0, levels: level, upperCommunities: totalUpper, rebuilt: true }
}

// ── 上层摘要（懒生成）────────────────────────────────────────────────────────

export interface UpperSummaryDeps {
  /** 成员/子摘要 → 摘要文本（可走 LLM；缺省本地聚合，零 LLM）。 */
  readonly summarize?: (input: UpperSummaryInput) => Promise<string> | string
}

export interface UpperSummaryInput {
  readonly level: number
  readonly childCommunities: readonly { id: number; memberCount: number }[]
  /** 子社区摘要（叶层为 ingest 生成；更上层为已生成的上层摘要）。 */
  readonly childSummaries: readonly string[]
  /** 直接成员实体（沿叶层归纳）的代表名单。 */
  readonly topMembers: readonly { name: string; type: string; description: string | null }[]
}

/** 懒生成/复用指定上层社区的摘要（fingerprintAt 失效规则与叶层一致）。
 * 返回实际新生成的条数与 LLM 调用次数（本地聚合为 0）。无 summarizer 时
 * 落本地聚合摘要（二手信息标注仍由检索层加 note）。 */
export async function ensureUpperSummaries(
  store: SqliteGraphStore,
  communityIds: readonly number[],
  deps: UpperSummaryDeps = {},
): Promise<{ generated: number; llmCalls: number }> {
  const summaries = new Map(store.allSummaries().map(s => [s.communityId, s]))
  let generated = 0
  let llmCalls = 0
  for (const id of [...communityIds].sort((a, b) => a - b)) {
    const comm = store.communityById(id)
    if (!comm || comm.level === 0) continue
    const existing = summaries.get(id)
    if (existing && existing.fingerprintAt === comm.fingerprint) continue
    const children = store.childCommunities(id)
    const childSummaries = children
      .map(c => summaries.get(c.id)?.summary ?? null)
      .filter((s): s is string => s !== null)
    // 直接成员实体：沿叶层归纳（实体归属只挂在叶层，向上汇总代表名单）
    const topMembers = collectTopMembers(store, id)
    let text: string
    if (deps.summarize !== undefined) {
      text = await deps.summarize({ level: comm.level, childCommunities: children.map(c => ({ id: c.id, memberCount: c.memberCount })), childSummaries, topMembers })
      llmCalls += 1
    } else {
      text = localAggregateSummary(comm, childSummaries, topMembers)
    }
    store.putSummary({
      communityId: id, summary: text,
      entitiesTop: topMembers.slice(0, 5).map(m => m.name),
      fingerprintAt: comm.fingerprint,
    })
    generated += 1
  }
  return { generated, llmCalls }
}

/** 本地聚合降级摘要（零 LLM）：子摘要首句 + 代表实体名。 */
export function localAggregateSummary(comm: Community, childSummaries: readonly string[], topMembers: readonly { name: string }[]): string {
  const firsts = childSummaries.slice(0, 3).map(s => s.split(/[。；;\\n]/)[0] ?? '').filter(s => s.length > 0)
  const names = topMembers.slice(0, 8).map(m => m.name).join('、')
  const head = firsts.length > 0 ? firsts.join('；') + '。' : ''
  return '（本地聚合）该上层社区聚合 ' + String(comm.memberCount) + ' 个成员，' + head + '主题实体：' + names
}

function collectTopMembers(store: SqliteGraphStore, communityId: number): { name: string; type: string; description: string | null }[] {
  // 上层成员 = 全部后代叶社区的实体；按度取代表（有界）
  const leaves = descendantLeaves(store, communityId)
  const seen = new Set<number>()
  const out: { name: string; type: string; description: string | null; degree: number }[] = []
  for (const leaf of leaves) {
    for (const e of store.entitiesByCommunity(leaf.id, 6)) {
      if (seen.has(e.id)) continue
      seen.add(e.id)
      out.push({ name: e.name, type: e.type, description: e.description, degree: e.degree })
    }
  }
  return out.sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name))
}

/** 某社区的全部后代叶社区（level=0）。 */
export function descendantLeaves(store: SqliteGraphStore, communityId: number): Community[] {
  const out: Community[] = []
  const stack = [communityId]
  while (stack.length > 0) {
    const id = stack.pop() as number
    const children = store.childCommunities(id)
    if (children.length === 0) {
      const self = store.communityById(id)
      if (self && self.level === 0) out.push(self)
      continue
    }
    for (const c of children) stack.push(c.id)
  }
  return out.sort((a, b) => a.id - b.id)
}
