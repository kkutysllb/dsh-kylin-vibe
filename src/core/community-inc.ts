/** 0320 P1：受影响社区的增量重算 + 稳定社区身份（docs/01-tech/0105 §P1）。
 *
 * 核心思路：LPA 在互不连通的连通分量上是独立的（投票不跨分量传播），
 * 因此只对「包含脏实体的连通分量」重跑 LPA，得到的分区与全量 LPA
 * 完全一致——未受影响分量不参与本轮计算，其 community id / fingerprint /
 * 摘要原样保留（零 LLM 摘要成本）。
 *
 * 稳定身份：分量内重算出的新社区按成员重叠（|∩| / max）匹配回旧 id，
 * ≥ 阈值复用旧 id（community_summary 外键不断、fingerprint 漂移仍驱动
 * 摘要重算）；无匹配分配新 id；无主的旧社区删除并级联清理摘要。
 * 受影响节点占比超上限时退化为全量 LPA + 稳定身份匹配（full-preserved）。
 *
 * 纯本地计算，零 LLM；全部写操作幂等（同一 dirty 集重复调用结果一致）。
 */

import { recomputeCommunities, runLpa, matchNewToOld, fingerprintOfNames, type LpaEdge, type OldCommunityMembership } from './lpa.ts'
import type { SqliteGraphStore } from './graphstore.ts'

export interface IncrementalRecomputeOptions {
  /** 本批脏实体 id（由 ingest 从脏源文件的 mention/关系证据端点推导）。 */
  readonly dirtyEntityIds: readonly number[]
  /** 稳定身份匹配阈值（重叠度 ≥ 阈值复用旧 id）。缺省 0.5。 */
  readonly matchThreshold?: number
  /** 受影响节点占全图比例超过该值时退化为全量+稳定身份。缺省 0.6。 */
  readonly maxAffectedRatio?: number
  /** 'auto'（缺省）按 dirty 规模路由；'full' 强制全量+稳定身份兜底。 */
  readonly force?: 'auto' | 'full'
}

export type IncrementalMode = 'skipped' | 'incremental' | 'full-preserved'

export interface IncrementalRecomputeResult {
  readonly mode: IncrementalMode
  /** 重算（写回）的社区总数。 */
  readonly communities: number
  /** 指纹相对旧集合新增（需要重算摘要）的社区数。 */
  readonly changed: number
  /** 通过稳定身份匹配复用旧 id 的社区数。 */
  readonly reusedIds: number
  /** 新分配 id 的社区数。 */
  readonly createdIds: number
  /** 被删除的无主旧社区数（摘要级联清理）。 */
  readonly removedIds: number
  /** 有效脏实体数。 */
  readonly dirtyEntities: number
  /** 受影响连通分量覆盖的节点数。 */
  readonly affectedEntities: number
}

/** 从无向邻接表出发，BFS 求包含任一种子节点的连通分量（确定性：邻接按 id 升序遍历）。 */
function affectedComponent(seeds: readonly number[], adjacency: ReadonlyMap<number, { dst: number }[]>): Set<number> {
  const affected = new Set<number>()
  const queue: number[] = []
  for (const s of [...seeds].sort((a, b) => a - b)) {
    if (adjacency.has(s) && !affected.has(s)) { affected.add(s); queue.push(s) }
    else if (!adjacency.has(s)) affected.add(s) // 孤立节点：自成分量
  }
  while (queue.length > 0) {
    const n = queue.pop() as number
    const neighbors = adjacency.get(n) ?? []
    for (const { dst } of neighbors) {
      if (!affected.has(dst)) { affected.add(dst); queue.push(dst) }
    }
  }
  return affected
}

/** 受影响社区的增量重算入口（ingest 阶段 F 接线；也可单独调用）。
 * 未受影响社区（不在同一连通分量）的 id / fingerprint / stable_key / 摘要
 * 一律不动；摘要是否重算仍由 ingest 阶段 G 按 fingerprint 漂移判定。 */
export function recomputeCommunitiesIncremental(store: SqliteGraphStore, opts: IncrementalRecomputeOptions): IncrementalRecomputeResult {
  const threshold = opts.matchThreshold ?? 0.5
  const maxRatio = opts.maxAffectedRatio ?? 0.6
  const full = (): IncrementalRecomputeResult => {
    const res = recomputeCommunities(store, { preserveIdentity: true, matchThreshold: threshold })
    return { mode: 'full-preserved', communities: res.communities, changed: res.changed, reusedIds: 0, createdIds: 0, removedIds: 0, dirtyEntities: 0, affectedEntities: 0 }
  }
  if (opts.force === 'full') return full()

  const entities = store.allEntities()
  const entityIds = new Set(entities.map(e => e.id))
  const dirty = [...new Set(opts.dirtyEntityIds)].filter(id => entityIds.has(id) && Number.isFinite(id))
  if (dirty.length === 0) {
    const pruned = store.pruneEmptyCommunities()
    return { mode: 'skipped', communities: 0, changed: 0, reusedIds: 0, createdIds: 0, removedIds: pruned, dirtyEntities: 0, affectedEntities: 0 }
  }

  const relations = store.allRelations()
  const adjacency = new Map<number, { dst: number; weight: number }[]>()
  for (const r of relations) {
    for (const [a, b] of [[r.srcId, r.dstId], [r.dstId, r.srcId]] as const) {
      let list = adjacency.get(a)
      if (!list) { list = []; adjacency.set(a, list) }
      list.push({ dst: b, weight: r.weight })
    }
  }

  const affected = affectedComponent(dirty, adjacency)
  const ratio = entities.length === 0 ? 0 : affected.size / entities.length
  if (ratio > maxRatio) return full()

  // 分量内诱导边（两端都在 affected 内）；LPA 分量独立 ⇒ 与全量结果一致
  const induced: LpaEdge[] = relations
    .filter(r => affected.has(r.srcId) && affected.has(r.dstId))
    .map(r => ({ src: r.srcId, dst: r.dstId, weight: r.weight }))
  const nodes = [...affected].sort((a, b) => a - b)
  const newComms = runLpa(nodes, induced)

  // 匹配候选：仅与 affected 有成员重叠的旧社区（防止抢走未受影响分量的 id）
  const oldMembersMap = new Map<number, Set<number>>()
  for (const pair of store.entityCommunityPairs()) {
    let set = oldMembersMap.get(pair.communityId)
    if (!set) { set = new Set(); oldMembersMap.set(pair.communityId, set) }
    set.add(pair.entityId)
  }
  const oldCandidates: OldCommunityMembership[] = []
  for (const [id, members] of oldMembersMap) {
    let overlaps = false
    for (const m of members) if (affected.has(m)) { overlaps = true; break }
    if (overlaps) oldCandidates.push({ id, fingerprint: '', members })
  }
  const oldAll = store.listCommunities()
  const oldFingerprintById = new Map(oldAll.map(c => [c.id, c.fingerprint] as const))
  const mapping = matchNewToOld(newComms, oldCandidates, threshold)

  const matchedOldIds = new Set(mapping.values())
  const removedIds = oldCandidates.filter(oc => !matchedOldIds.has(oc.id)).map(oc => oc.id)
  store.deleteCommunities(removedIds)

  const normNameOf = new Map(entities.map(e => [e.id, e.normName] as const))
  const stableKeyOfMembers = (members: readonly number[]): string =>
    fingerprintOfNames(members.map(m => normNameOf.get(m) ?? String(m)))

  let changed = 0
  let reusedIds = 0
  let createdIds = 0
  for (const c of newComms) {
    const stableKey = stableKeyOfMembers(c.members)
    const oldId = mapping.get(c.label)
    let id: number
    if (oldId !== undefined) {
      id = oldId
      store.updateCommunity(id, { label: c.label, fingerprint: c.fingerprint, memberCount: c.members.length, stableKey })
      reusedIds++
    } else {
      id = store.putCommunity({ level: 0, label: c.label, fingerprint: c.fingerprint, memberCount: c.members.length, stableKey })
      createdIds++
    }
    for (const m of c.members) store.assignCommunity(m, id)
    const prevFp = oldFingerprintById.get(id)
    if (prevFp === undefined || prevFp !== c.fingerprint) changed++
  }
  store.pruneEmptyCommunities()

  return {
    mode: 'incremental',
    communities: newComms.length,
    changed,
    reusedIds,
    createdIds,
    removedIds: removedIds.length,
    dirtyEntities: dirty.length,
    affectedEntities: affected.size,
  }
}
