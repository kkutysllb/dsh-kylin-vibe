/** KB 级自定义 schema（0105 P1「可选类型层级」）。
 *
 * 设计口径：
 * - 默认仍用封闭 ENTITY_TYPES / RELATION_TYPES（旧行为/旧测试完全兼容）；
 * - 每个 KB 可选配置扩展类型（entityTypes / relationTypes，可带 parent 层级
 *   与 description），只用于抽取提示词注入与解析接受集，不做强制本体推理；
 * - 持久化在 KB 注册表条目（kbs.json，version 仍为 1，兼容旧实现按可选字段
 *   读取/忽略），不触碰全局 SQLite SCHEMA_VERSION；
 * - 严格校验：类型名规范 / 长度 / 保留与重复与冲突 / 原型污染键 / 大小上限 /
 *   层级父类存在且无环；非法配置抛 GraphRagError('INVALID_SCHEMA')。
 */

import { ENTITY_TYPES, GraphRagError, RELATION_TYPES } from './types.ts'

/** 自定义类型定义（实体与关系共用形态）。 */
export interface SchemaTypeDef {
  /** 小写蛇形（[a-z][a-z0-9_]{1,63}）。 */
  readonly name: string
  /** 可选父类（层级归类用）：必须存在于同一侧集合（内置或自定义），不推理。 */
  readonly parent?: string
  /** 可选说明（≤200 字符）：注入抽取提示词，帮模型选对类型。 */
  readonly description?: string
}

/** KB 自定义 schema（持久化形态；version 与 kbs.json 独立演进）。 */
export interface KbSchema {
  readonly version: 1
  /** 最近一次保存时间（epoch ms，服务端写入）。 */
  readonly updatedAt: number
  readonly entityTypes: readonly SchemaTypeDef[]
  readonly relationTypes: readonly SchemaTypeDef[]
}

/** 抽取/解析链消费的视图：自定义类型定义集（可为空 = 纯内置行为）。 */
export interface SchemaView {
  readonly entityTypes: readonly SchemaTypeDef[]
  readonly relationTypes: readonly SchemaTypeDef[]
}

// ── 限制常量 ────────────────────────────────────────────────────────────────

export const SCHEMA_LIMITS = {
  /** 单侧类型数上限。 */
  maxTypesPerSide: 64,
  /** 类型名长度（含首字符共 2..64）。 */
  nameMin: 2,
  nameMax: 64,
  /** 单条说明最大长度。 */
  descMax: 200,
  /** 序列化后整体大小上限（字节）。 */
  maxTotalBytes: 64 * 1024,
} as const

const NAME_RE = /^[a-z][a-z0-9_]*$/
/** 原型污染与保留键：名称/父类一律拒绝（正则本已挡下下划线开头，这里做显式兜底）。 */
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype'])

function invalid(message: string): never {
  throw new GraphRagError('INVALID_SCHEMA', message)
}

function parseTypeDefs(raw: unknown, side: 'entityTypes' | 'relationTypes'): SchemaTypeDef[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) invalid(`${side} 必须是数组`)
  if (raw.length > SCHEMA_LIMITS.maxTypesPerSide) {
    invalid(`${side} 超过上限 ${SCHEMA_LIMITS.maxTypesPerSide} 项`)
  }
  const out: SchemaTypeDef[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      invalid(`${side} 每项必须是对象`)
    }
    const rec = item as Record<string, unknown>
    const name = rec['name']
    if (typeof name !== 'string') invalid(`${side} 缺少 name（字符串）`)
    if (name.length < SCHEMA_LIMITS.nameMin || name.length > SCHEMA_LIMITS.nameMax) {
      invalid(`${side} 类型名「${name.slice(0, 64)}」长度必须 ${SCHEMA_LIMITS.nameMin}-${SCHEMA_LIMITS.nameMax}`)
    }
    if (!NAME_RE.test(name)) {
      invalid(`${side} 类型名「${name.slice(0, 64)}」不合法：必须小写字母开头，仅含小写字母/数字/下划线（蛇形）`)
    }
    if (FORBIDDEN_NAMES.has(name)) {
      invalid(`${side} 类型名「${name}」是保留字`)
    }
    const def: { -readonly [K in keyof SchemaTypeDef]: SchemaTypeDef[K] } = { name }
    const parent = rec['parent']
    if (parent !== undefined && parent !== null) {
      if (typeof parent !== 'string') invalid(`${side}「${name}」的 parent 必须是字符串`)
      if (parent === name) invalid(`${side}「${name}」的 parent 不能指向自身`)
      if (FORBIDDEN_NAMES.has(parent)) {
        invalid(`${side}「${name}」的 parent「${parent}」是保留字`)
      }
      def.parent = parent
    }
    const description = rec['description']
    if (description !== undefined && description !== null) {
      if (typeof description !== 'string') invalid(`${side}「${name}」的 description 必须是字符串`)
      if (description.length > SCHEMA_LIMITS.descMax) {
        invalid(`${side}「${name}」的 description 超过 ${SCHEMA_LIMITS.descMax} 字符`)
      }
      const trimmed = description.trim()
      if (trimmed !== '') def.description = trimmed
    }
    out.push(def)
  }
  return out
}

/** 名称冲突检查：同侧重名、跨侧重名、与内置集冲突均拒绝（跨侧重名会在
 * 提示词与渲染上造成歧义，禁掉最省心）。 */
function checkConflicts(entities: readonly SchemaTypeDef[], relations: readonly SchemaTypeDef[]): void {
  const seenEntity = new Set<string>()
  for (const def of entities) {
    if (seenEntity.has(def.name)) invalid(`entityTypes 存在重复类型名：${def.name}`)
    if ((ENTITY_TYPES as readonly string[]).includes(def.name)) invalid(`entityTypes「${def.name}」与内置实体类型冲突`)
    seenEntity.add(def.name)
  }
  const seenRelation = new Set<string>()
  for (const def of relations) {
    if (seenRelation.has(def.name)) invalid(`relationTypes 存在重复类型名：${def.name}`)
    if ((RELATION_TYPES as readonly string[]).includes(def.name)) invalid(`relationTypes「${def.name}」与内置关系类型冲突`)
    if (seenEntity.has(def.name)) invalid(`类型名「${def.name}」同时出现在 entityTypes 与 relationTypes（跨侧冲突）`)
    seenRelation.add(def.name)
  }
}

/** 层级校验：父类必须存在（同侧内置或自定义），且无环（自定义环；
 * 内置类型无 parent 恒为根，不会成环）。 */
function checkHierarchy(defs: readonly SchemaTypeDef[], side: string, builtin: readonly string[]): void {
  const known = new Set<string>([...builtin, ...defs.map(d => d.name)])
  for (const def of defs) {
    if (def.parent !== undefined && !known.has(def.parent)) {
      invalid(`${side}「${def.name}」的 parent「${def.parent}」不存在`)
    }
  }
  for (const def of defs) {
    // 只有可能成环的路径：custom -> custom -> …
    const visiting = new Set<string>()
    let cur: string | undefined = def.name
    while (cur !== undefined) {
      if (visiting.has(cur)) {
        invalid(`${side} 类型层级存在环：${[...visiting, cur].join(' -> ')}`)
      }
      visiting.add(cur)
      const next = defs.find(d => d.name === cur)?.parent
      if (next === undefined) break
      if ((builtin as readonly string[]).includes(next)) break // 内置类型是根
      cur = next
    }
  }
}

/** 严格校验并归一化 KB schema。输入是任意 JSON（RPC/文件读入均未受信）。
 * 返回带 updatedAt 的规范形态；两侧均空视为合法（等价于无自定义，
 * 由调用方决定是否落库）。 */
export function validateKbSchema(input: unknown): KbSchema {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    invalid('schema 必须是对象：{ version, entityTypes?, relationTypes? }')
  }
  const rec = input as Record<string, unknown>
  const version = rec['version']
  if (version !== undefined && version !== 1) invalid(`schema.version 仅支持 1（收到 ${JSON.stringify(version) ?? String(version)}）`)
  const entityTypes = parseTypeDefs(rec['entityTypes'], 'entityTypes')
  const relationTypes = parseTypeDefs(rec['relationTypes'], 'relationTypes')
  checkConflicts(entityTypes, relationTypes)
  checkHierarchy(entityTypes, 'entityTypes', ENTITY_TYPES as readonly string[])
  checkHierarchy(relationTypes, 'relationTypes', RELATION_TYPES as readonly string[])
  const normalized: KbSchema = { version: 1, updatedAt: Date.now(), entityTypes, relationTypes }
  const bytes = Buffer.byteLength(JSON.stringify(normalized), 'utf8')
  if (bytes > SCHEMA_LIMITS.maxTotalBytes) {
    invalid(`schema 序列化后 ${bytes} 字节，超过上限 ${SCHEMA_LIMITS.maxTotalBytes}`)
  }
  return normalized
}

/** 读取已落库 schema 的防御性校验：外部进程/旧版本写入的条目若不再合法，
 * 返回 null（回落内置），不抛错——读路径永不因配置漂移而崩。 */
export function coerceKbSchema(raw: unknown): KbSchema | null {
  if (raw === undefined || raw === null) return null
  try {
    const parsed = validateKbSchema(raw)
    return parsed.entityTypes.length === 0 && parsed.relationTypes.length === 0 ? null : parsed
  } catch {
    return null
  }
}

// ── 抽取/解析链视图 ─────────────────────────────────────────────────────────

/** 内置类型也以统一形态暴露（渲染/提示词同一套代码路径）。 */
const BUILTIN_ENTITY_DEFS: readonly SchemaTypeDef[] = (ENTITY_TYPES as readonly string[]).map(name => ({ name }))
const BUILTIN_RELATION_DEFS: readonly SchemaTypeDef[] = (RELATION_TYPES as readonly string[]).map(name => ({ name }))

/** 有效类型全集：内置 + 自定义（KB 无配置 = 纯内置）。 */
export function effectiveSchema(view: SchemaView | null | undefined): {
  readonly entityTypes: readonly SchemaTypeDef[]
  readonly relationTypes: readonly SchemaTypeDef[]
} {
  const v = view ?? { entityTypes: [], relationTypes: [] }
  return {
    entityTypes: [...BUILTIN_ENTITY_DEFS, ...v.entityTypes],
    relationTypes: [...BUILTIN_RELATION_DEFS, ...v.relationTypes],
  }
}

/** 解析接受集（内置 ∪ 自定义）。 */
export function knownTypeSets(view: SchemaView | null | undefined): { readonly entities: ReadonlySet<string>; readonly relations: ReadonlySet<string> } {
  const eff = effectiveSchema(view)
  return {
    entities: new Set(eff.entityTypes.map(d => d.name)),
    relations: new Set(eff.relationTypes.map(d => d.name)),
  }
}