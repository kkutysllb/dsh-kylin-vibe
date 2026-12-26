/** 加权 LPA 社区检测（docs/02-design/0203 §1.7，ADR-4）。
 *
 * 确定性保证：节点按 id 升序迭代，平票取最小标签——同图同结果
 * （0201 验收项）。纯本地计算，零 LLM。
 *
 * 0320 增量社区重算 + 稳定身份：recomputeCommunities 支持 preserveIdentity
 * （按成员重叠把新社区匹配回旧 id），稳定身份键 stable_key=成员规范名排序
 * hash（graphstore 幂等加列）。增量入口见 community-inc.ts。
 */

import { createHash } from 'node:crypto'

import type { SqliteGraphStore } from './graphstore.ts'

export interface LpaEdge {
  readonly src: number
  readonly dst: number
  readonly weight: number
}

export interface LpaCommunity {
  readonly label: number
  readonly members: readonly number[]
  readonly fingerprint: string
}

export interface LpaOptions {
  readonly maxIterations?: number
}

/** 无向加权标签传播。nodes 必须升序去重；返回每个社区的成员与指纹。 */
export function runLpa(nodes: readonly number[], edges: readonly LpaEdge[], opts: LpaOptions = {}): readonly LpaCommunity[] {
  const maxIter = opts.maxIterations ?? 30
  const adjacency = new Map<number, { dst: number; weight: number }[]>()
  for (const e of edges) {
    for (const [a, b] of [[e.src, e.dst], [e.dst, e.src]] as const) {
      let list = adjacency.get(a)
      if (!list) { list = []; adjacency.set(a, list) }
      list.push({ dst: b, weight: e.weight })
    }
  }

  const label = new Map<number, number>()
  for (const n of nodes) label.set(n, n)

  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false
    for (const n of nodes) {
      const votes = new Map<number, number>()
      for (const { dst, weight } of adjacency.get(n) ?? []) {
        const l = label.get(dst)
        if (l === undefined) continue
        votes.set(l, (votes.get(l) ?? 0) + weight)
      }
      if (votes.size === 0) continue
      // 最高票；平票取最小标签（确定性）
      let best = -1
      let bestVotes = -1
      for (const l of [...votes.keys()].sort((a, b) => a - b)) {
        const v = votes.get(l) as number
        if (v > bestVotes) { best = l; bestVotes = v }
      }
      if (best >= 0 && best !== label.get(n)) {
        label.set(n, best)
        changed = true
      }
    }
    if (!changed) break
  }

  const groups = new Map<number, number[]>()
  for (const n of nodes) {
    const l = label.get(n) as number
    let g = groups.get(l)
    if (!g) { g = []; groups.set(l, g) }
    g.push(n)
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([label_, members]) => ({ label: label_, members: [...members].sort((a, b) => a - b), fingerprint: fingerprintOf(members) }))
}

/** 成员集合的排序 hash（社区指纹，摘要缓存失效判断）。 */
export function fingerprintOf(members: readonly number[]): string {
  return createHash('sha256').update([...members].sort((a, b) => a - b).join(',')).digest('hex').slice(0, 16)
}

/** 0320 稳定身份键：成员规范名集合的排序 hash（id 无关，跨重建稳定）。 */
export function fingerprintOfNames(names: readonly string[]): string {
  return createHash('sha256').update([...names].sort((a, b) => a.localeCompare(b)).join(',')).digest('hex').slice(0, 16)
}

export interface RecomputeResult {
  readonly communities: number
  /** 指纹相对旧集合新增（视为需要重算摘要）的社区数。 */
  readonly changed: number
}

export interface RecomputeOptions {
  /** 0320 稳定身份：新社区按成员重叠匹配回旧 id（摘要与下游引用随之稳定）。缺省 false（旧行为：全清全建）。 */
  readonly preserveIdentity?: boolean
  /** 匹配阈值：重叠度 |∩| / max(|新|,|旧|) ≥ 阈值才复用旧 id。缺省 0.5。 */
  readonly matchThreshold?: number
}

/** 匹配候选：旧社区及其成员集（增量与全量 preserve 共用）。 */
export interface OldCommunityMembership {
  readonly id: number
  readonly fingerprint: string
  readonly members: ReadonlySet<number>
}

/** 成员集重叠度：|∩| / max(|a|,|b|)。 */
export function overlapScore(a: ReadonlySet<number>, b: ReadonlySet<number>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  if (large.size === 0) return 0
  let inter = 0
  for (const x of small) if (large.has(x)) inter++
  return inter / large.size
}

/** 把新社区确定性匹配到旧社区：重叠度最高（平票取旧 id 最小），≥ 阈值才复用；
 * 每个旧 id 至多被一个新社区占用。返回 label → 旧 id。 */
export function matchNewToOld(
  newComms: readonly { label: number; members: readonly number[] }[],
  oldCandidates: readonly OldCommunityMembership[],
  threshold = 0.5,
): ReadonlyMap<number, number> {
  const mapping = new Map<number, number>()
  if (oldCandidates.length === 0) return mapping
  const used = new Set<number>()
  // 确定性：新社区按最小成员 id 升序处理
  const ordered = [...newComms].sort((a, b) => Math.min(...a.members) - Math.min(...b.members))
  for (const nc of ordered) {
    const members = new Set(nc.members)
    let bestId = -1
    let bestScore = -1
    for (const oc of [...oldCandidates].sort((a, b) => a.id - b.id)) {
      if (used.has(oc.id)) continue
      const score = overlapScore(members, oc.members)
      if (score > bestScore) { bestScore = score; bestId = oc.id }
    }
    if (bestId >= 0 && bestScore >= threshold) {
      mapping.set(nc.label, bestId)
      used.add(bestId)
    }
  }
  return mapping
}

/** 从 store 载图 → LPA → 写回社区与实体归属。
 * 返回 changed 供摘要重算调度（0203 §1.7 触发条件由 ingest 判断）。
 * 0320：preserveIdentity=true 时按成员重叠把新社区匹配回旧 id（稳定身份），
 * 未匹配旧社区删除（摘要级联清理）、未匹配新社区分配新 id，空社区清理。 */
export function recomputeCommunities(store: SqliteGraphStore, opts: RecomputeOptions = {}): RecomputeResult {
  const entities = store.allEntities()
  const relations = store.allRelations()
  const nodes = entities.map(e => e.id).sort((a, b) => a - b)
  const communities = runLpa(nodes, relations.map(r => ({ src: r.srcId, dst: r.dstId, weight: r.weight })))

  const normNameOf = new Map(entities.map(e => [e.id, e.normName] as const))
  const stableKeyOfMembers = (members: readonly number[]): string =>
    fingerprintOfNames(members.map(m => normNameOf.get(m) ?? String(m)))

  if (opts.preserveIdentity !== true) {
    const oldFingerprints = new Set(store.listCommunities().map(c => c.fingerprint))
    let changed = 0
    store.clearCommunities()
    for (const c of communities) {
      const id = store.putCommunity({ level: 0, label: c.label, fingerprint: c.fingerprint, memberCount: c.members.length, stableKey: stableKeyOfMembers(c.members) })
      for (const m of c.members) store.assignCommunity(m, id)
      if (!oldFingerprints.has(c.fingerprint)) changed++
    }
    return { communities: communities.length, changed }
  }

  // ── 稳定身份路径 ──
  const threshold = opts.matchThreshold ?? 0.5
  const oldMembersMap = new Map<number, Set<number>>()
  for (const pair of store.entityCommunityPairs()) {
    let set = oldMembersMap.get(pair.communityId)
    if (!set) { set = new Set(); oldMembersMap.set(pair.communityId, set) }
    set.add(pair.entityId)
  }
  const oldFingerprints = new Set(store.listCommunities().map(c => c.fingerprint))
  const oldCandidates: OldCommunityMembership[] = [...oldMembersMap.entries()]
    .map(([id, members]) => ({ id, fingerprint: '', members }))
  const mapping = matchNewToOld(communities, oldCandidates, threshold)

  const matchedOldIds = new Set(mapping.values())
  // 删除未被任何新社区匹配的旧社区（残余成员先置空、摘要级联清理）
  store.deleteCommunities([...oldMembersMap.keys()].filter(id => !matchedOldIds.has(id)))

  let changed = 0
  for (const c of communities) {
    const stableKey = stableKeyOfMembers(c.members)
    const oldId = mapping.get(c.label)
    let id: number
    if (oldId !== undefined) {
      id = oldId
      store.updateCommunity(id, { label: c.label, fingerprint: c.fingerprint, memberCount: c.members.length, stableKey })
    } else {
      id = store.putCommunity({ level: 0, label: c.label, fingerprint: c.fingerprint, memberCount: c.members.length, stableKey })
    }
    for (const m of c.members) store.assignCommunity(m, id)
    if (!oldFingerprints.has(c.fingerprint)) changed++
  }
  store.pruneEmptyCommunities()
  return { communities: communities.length, changed }
}
