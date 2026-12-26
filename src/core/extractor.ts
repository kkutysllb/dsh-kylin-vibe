/** LLM 实体/关系抽取器（docs/02-design/0203 §1.5）。
 *
 * 成本纪律：每 chunk 至多 2 次调用（1 次抽取 + 1 次修复重试）；
 * 两次都解析失败 → 隔离区（PARSE_FAILED），绝不污染主图。
 * LlmCompleter 是宿主无关的抽象：宿主 provider 用 ctx.llm 实现，
 * 测试/评测用脚本化 fixture 实现。
 */

import { z } from 'zod'

import { estimateTokens } from './chunker.ts'
import { knownTypeSets, type SchemaTypeDef, type SchemaView } from './schema.ts'
import { ENTITY_TYPES, RELATION_TYPES, GraphRagError, normName, type EntityType, type ExtractedItem, type RelationType } from './types.ts'

// ── LLM 抽象 ─────────────────────────────────────────────────────────────────

export interface LlmCompleter {
  complete(system: string, user: string, signal?: AbortSignal): Promise<string>
}

// ── Prompt 契约（0203 §1.5）─────────────────────────────────────────────────

export const EXTRACTION_SYSTEM = `你是代码库知识抽取器。从给定文本块中抽取实体与关系。
实体类型（封闭集）：${ENTITY_TYPES.join(', ')}
规则：
- 只抽取文本中有明确依据的项；不确定就不抽（宁缺勿滥）
- 每项给 confidence，取值 0.6 / 0.8 / 1.0
- 关系类型（封闭集）：${RELATION_TYPES.join(', ')}
输出：仅输出一个 JSON 对象，第一个字符必须是 {，最后一个字符必须是 }；不要输出思考过程或解释。关系类型优先选具体类型（defines/uses/calls/imports/depends_on/configures/tests）；relates_to 仅在确实无更具体类型时使用。模式：
{"entities":[{"n":"名称","t":"类型","d":"≤40字描述","c":0.8}],"relations":[{"s":"源名","r":"类型","o":"目标名","d":"≤40字描述","c":0.8}]}`

export function buildExtractionUser(chunkText: string, sourcePath: string): string {
  return `来源：${sourcePath}\n\n${chunkText}`
}

/** P1：自定义类型段（注入 EXTRACTION_SYSTEM 尾部）。无自定义 = 空串，
 * 保证默认提示词逐字节等于 EXTRACTION_SYSTEM（旧行为/旧测试兼容）。 */
export function schemaPromptSection(schema: SchemaView | null | undefined): string {
  if (schema === null || schema === undefined) return ''
  const parts: string[] = []
  const renderSide = (title: string, defs: readonly SchemaTypeDef[]): void => {
    if (defs.length === 0) return
    const lines = defs.map(d => `  - ${d.name}${d.parent !== undefined ? `（父类：${d.parent}）` : ''}${d.description !== undefined ? `：${d.description}` : ''}`)
    parts.push(`${title}:\n${lines.join('\n')}`)
  }
  renderSide('本库扩展实体类型', schema.entityTypes)
  renderSide('本库扩展关系类型', schema.relationTypes)
  if (parts.length === 0) return ''
  return `\n\n本知识库自定义了扩展类型（封闭集之外额外可用；优先选最贴切的类型，拿不准就用内置类型）：\n${parts.join('\n')}`
}

/** 带自定义 schema 的抽取 system：无自定义 = EXTRACTION_SYSTEM 原文。 */
export function buildExtractionSystem(schema: SchemaView | null | undefined): string {
  return EXTRACTION_SYSTEM + schemaPromptSection(schema)
}

// ── 输出解析（纯函数）───────────────────────────────────────────────────────

/** 修复重试 system：要求仅输出纯 JSON（0302 F3）。 */
const REPAIR_SYSTEM = '你的上一次输出不是纯 JSON。仅输出一个 JSON 对象：第一个字符必须是 {' +
  '，最后一个字符必须是 }。不要解释，不要思考过程，不要 markdown 围栏。'

/** 剥离 markdown 围栏与前后杂文（对话式模型常见）。 */
export function stripFences(raw: string): string {
  let s = raw.trim()
  // ```json ... ``` 或 ``` ... ```
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  if (fence?.[1]) s = fence[1].trim()
  // 前置杂文：截取首个 { 到最后一个 }
  const first = s.indexOf('{')
  const last = s.lastIndexOf('}')
  if (first >= 0 && last > first) s = s.slice(first, last + 1)
  return s.trim()
}

/** 字符串感知的括号配平扫描：从最后一个 `{` 向前逐个候选起点，
 * 收集所有配平且 JSON.parse 成功的候选子串，返回其中最长者
 * （即最外层对象——嵌套内层对象也配平，不能提前返回）；
 * 全失败返回 null。覆盖：前置独白含花括号、尾部截断、多个 JSON 块。 */
export function extractJsonObject(raw: string): string | null {
  const lastBrace = raw.lastIndexOf('{')
  if (lastBrace < 0) return null
  let best: string | null = null
  for (let start = lastBrace; start >= 0; start--) {
    if (raw[start] !== '{') continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < raw.length; i++) {
      const ch = raw[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') { inString = true; continue }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          const candidate = raw.slice(start, i + 1)
          try { JSON.parse(candidate) } catch { break }
          if (best === null || candidate.length > best.length) best = candidate
          break
        }
      }
    }
  }
  return best
}

/** 宽容解析：先剥围栏 JSON.parse，失败再走 extractJsonObject 扫描；
 * 都失败抛最后一次错误。 */
export function parseLoose(raw: string): unknown {
  let firstError: string
  try {
    return JSON.parse(stripFences(raw))
  } catch (err) {
    firstError = err instanceof Error ? err.message : String(err)
  }
  const obj = extractJsonObject(raw)
  if (obj !== null) {
    try { return JSON.parse(obj) } catch { /* 理论上不可达（extractJsonObject 已验证） */ }
  }
  throw new Error(firstError)
}

const RawEntity = z.object({
  n: z.string().min(1),
  t: z.string(),
  d: z.string().nullish(),
  c: z.number(),
})
const RawRelation = z.object({
  s: z.string().min(1),
  r: z.string(),
  o: z.string().min(1),
  d: z.string().nullish(),
  c: z.number(),
})
const RawOutput = z.object({
  entities: z.array(RawEntity).default([]),
  relations: z.array(RawRelation).default([]),
})

export interface ParsedExtraction {
  items: ExtractedItem
  /** 因 schema 不合规被丢弃的条目数。 */
  dropped: number
}

/** 解析 + 逐条校验：封闭类型集外/置信度越界的条目丢弃并计数，
 * 合法条目按 minConfidence 过滤（0203 §1.5 步骤 3/4）。 */
export function validateExtraction(rawObj: unknown, minConfidence: number, schema?: SchemaView | null): ParsedExtraction {
  const parsed = RawOutput.safeParse(rawObj)
  if (!parsed.success) return { items: { entities: [], relations: [] }, dropped: 0 }
  const known = knownTypeSets(schema)
  let dropped = 0
  const entities = []
  for (const e of parsed.data.entities) {
    if (!known.entities.has(e.t) || !inConfidence(e.c) || e.c < minConfidence) { dropped++; continue }
    entities.push({ n: e.n, t: e.t as EntityType, d: e.d ?? null, c: e.c })
  }
  const relations = []
  for (const r of parsed.data.relations) {
    if (!known.relations.has(r.r) || !inConfidence(r.c) || r.c < minConfidence) { dropped++; continue }
    relations.push({ s: r.s, r: r.r as RelationType, o: r.o, d: r.d ?? null, c: r.c })
  }
  return { items: { entities, relations }, dropped }
}

function inConfidence(c: number): boolean {
  return Number.isFinite(c) && c > 0 && c <= 1
}

// ── mention span 计算 ────────────────────────────────────────────────────────

/** 实体名在 chunk 文本中的全部出现位置（latin 大小写不敏感）。
 * 同一实体多别名时由调用方按别名集展开。 */
export function computeMentions(text: string, names: readonly string[]): { normName: string; spanStart: number; spanEnd: number }[] {
  const lower = text.toLowerCase()
  const out: { normName: string; spanStart: number; spanEnd: number }[] = []
  for (const name of names) {
    if (name.length === 0) continue
    const needle = name.toLowerCase()
    let from = 0
    for (;;) {
      const at = lower.indexOf(needle, from)
      if (at < 0) break
      out.push({ normName: normName(name), spanStart: at, spanEnd: at + name.length })
      from = at + name.length
    }
  }
  return out.sort((a, b) => a.spanStart - b.spanStart)
}

// ── 图片视觉抽取（多模态，2026-10 用户裁定纳入）─────────────────────────────

export const VISION_SYSTEM = `你是图片知识抽取器。观察图片内容（架构图/流程图/组织结构/表格截图/照片等），抽取实体与关系。
实体类型（封闭集）：${ENTITY_TYPES.join(', ')}
规则：
- 只抽取图片中有明确依据的项；看不清/不确定就不抽（宁缺勿滥）
- 实体名使用图片中出现的原文；表格截图按行列抽取实体并建立关系
- 每项给 confidence，取值 0.6 / 0.8 / 1.0
- 关系类型（封闭集）：${RELATION_TYPES.join(', ')}
输出：仅输出一个 JSON 对象，第一个字符必须是 {，最后一个字符必须是 }；不要输出思考过程或解释。关系类型优先选具体类型（defines/uses/calls/imports/depends_on/configures/tests）；relates_to 仅在确实无更具体类型时使用。模式：
{"entities":[{"n":"名称","t":"类型","d":"≤40字描述","c":0.8}],"relations":[{"s":"源名","r":"类型","o":"目标名","d":"≤40字描述","c":0.8}]}`

/** 宿主无关的视觉补全抽象：save 上传图片得到不透明引用，complete 携图补全。
 * 宿主 provider 用 attachments.saveImages + llm stream image 块实现；
 * 测试注入 fixture。ref 不透明——ingest 层不感知附件服务契约。 */
export interface VisionCompleter {
  save(input: { readonly data: Uint8Array; readonly mime: string; readonly name: string }): Promise<unknown>
  complete(system: string, user: string, ref: unknown, signal?: AbortSignal): Promise<string>
}

/** 图片抽取：同款成本纪律（≤1+retries 次调用，解析失败重试携原图）。 */
export async function extractImage(
  vision: VisionCompleter,
  image: { readonly data: Uint8Array; readonly mime: string; readonly name: string },
  sourcePath: string,
  opts: ExtractChunkOptions = {},
  signal?: AbortSignal,
): Promise<ExtractChunkResult> {
  const minConfidence = opts.minConfidence ?? 0.6
  const retries = opts.repairRetries ?? 1
  // M2 成本口径：inputTokens/outputTokens 在 extractor 内按真实 prompt/输出估算
  let inputTokens = 0
  let outputTokens = 0
  let ref: unknown
  try {
    ref = await vision.save(image)
  } catch (err) {
    return { ok: false, errorCode: 'LLM_ERROR', detail: `图片上传失败：${err instanceof Error ? err.message : String(err)}`, rawOutput: null, llmCalls: 0, inputTokens: 0, outputTokens: 0 }
  }

  let raw: string
  const visionSystem = VISION_SYSTEM + schemaPromptSection(opts.schema)
  const user = `来源：${sourcePath}\n\n请观察这张图片并抽取实体与关系。`
  inputTokens = estimateTokens(visionSystem) + estimateTokens(user)
  try {
    raw = await vision.complete(visionSystem, user, ref, signal)
  } catch (err) {
    return { ok: false, errorCode: 'LLM_ERROR', detail: err instanceof Error ? err.message : String(err), rawOutput: null, llmCalls: 1, inputTokens, outputTokens: 0 }
  }
  let llmCalls = 1
  outputTokens = estimateTokens(raw)

  let lastError = ''
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) return { ok: false, errorCode: 'LLM_ERROR', detail: 'aborted', rawOutput: raw, llmCalls, inputTokens, outputTokens }
    let obj: unknown
    try {
      obj = parseLoose(raw)
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      if (attempt < retries) {
        try {
          const repairUser = `来源：${sourcePath}\n\n请观察这张图片并抽取实体与关系。\n\n（上一次输出解析失败：${lastError.slice(0, 200)}。请重新抽取，只输出 JSON。）`
          raw = await vision.complete(
            REPAIR_SYSTEM,
            repairUser,
            ref, signal,
          )
          llmCalls++
          inputTokens += estimateTokens(REPAIR_SYSTEM) + estimateTokens(repairUser)
          outputTokens += estimateTokens(raw)
          continue
        } catch (err2) {
          return { ok: false, errorCode: 'LLM_ERROR', detail: err2 instanceof Error ? err2.message : String(err2), rawOutput: raw, llmCalls, inputTokens, outputTokens }
        }
      }
      return { ok: false, errorCode: 'PARSE_FAILED', detail: lastError, rawOutput: raw, llmCalls, inputTokens, outputTokens }
    }
    const { items, dropped } = validateExtraction(obj, minConfidence, opts.schema)
    if (items.entities.length === 0 && items.relations.length === 0) {
      if (dropped > 0) return { ok: false, errorCode: 'PARSE_FAILED', detail: `${dropped} 条目未通过校验被全部丢弃`, rawOutput: raw, llmCalls, inputTokens, outputTokens }
      return { ok: false, errorCode: 'EMPTY', detail: '图片中无可抽取的实体或关系', rawOutput: raw, llmCalls, inputTokens, outputTokens }
    }
    return { ok: true, items, dropped, llmCalls, inputTokens, outputTokens }
  }
  return { ok: false, errorCode: 'PARSE_FAILED', detail: lastError, rawOutput: raw, llmCalls, inputTokens, outputTokens }
}

// ── 单 chunk 抽取编排 ───────────────────────────────────────────────────────

export interface ExtractChunkOptions {
  readonly minConfidence?: number
  readonly repairRetries?: number
  /** P1：KB 自定义 schema（提示词注入 + 解析接受集）；缺省 = 纯内置。 */
  readonly schema?: SchemaView | null
}

export type ExtractChunkResult =
  | { readonly ok: true; readonly items: ExtractedItem; readonly dropped: number; readonly llmCalls: number; readonly inputTokens: number; readonly outputTokens: number }
  | { readonly ok: false; readonly errorCode: 'PARSE_FAILED' | 'LLM_ERROR' | 'EMPTY' | 'CONTEXT_WINDOW'; readonly detail: string; readonly rawOutput: string | null; readonly llmCalls: number; readonly inputTokens: number; readonly outputTokens: number }

/** completer 抛错 → 三态失败码（CONTEXT_WINDOW 单列，ingest 据此对半细分）。 */
function toChunkError(err: unknown): { readonly errorCode: 'LLM_ERROR' | 'CONTEXT_WINDOW'; readonly detail: string } {
  if (err instanceof GraphRagError && err.code === 'CONTEXT_WINDOW') {
    return { errorCode: 'CONTEXT_WINDOW', detail: err.message }
  }
  return { errorCode: 'LLM_ERROR', detail: err instanceof Error ? err.message : String(err) }
}

export async function extractChunk(
  llm: LlmCompleter,
  chunkText: string,
  sourcePath: string,
  opts: ExtractChunkOptions = {},
  signal?: AbortSignal,
): Promise<ExtractChunkResult> {
  const minConfidence = opts.minConfidence ?? 0.6
  const retries = opts.repairRetries ?? 1
  const system = buildExtractionSystem(opts.schema)
  const user = buildExtractionUser(chunkText, sourcePath)
  // M2 成本口径：inputTokens = system+user 估算；修复重试逐次累加
  let inputTokens = estimateTokens(system) + estimateTokens(user)
  let outputTokens = 0

  let raw: string
  try {
    raw = await llm.complete(system, user, signal)
  } catch (err) {
    const mapped = toChunkError(err)
    return { ok: false, ...mapped, rawOutput: null, llmCalls: 0, inputTokens, outputTokens: 0 }
  }
  let llmCalls = 1
  outputTokens = estimateTokens(raw)

  let lastError = ''
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) return { ok: false, errorCode: 'LLM_ERROR', detail: 'aborted', rawOutput: raw, llmCalls, inputTokens, outputTokens }
    let obj: unknown
    try {
      obj = parseLoose(raw)
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      if (attempt < retries) {
        // 修复重试：从原文重新抽取，不回喂上次输出（0203 §1.5 步骤 2 / 0302 F3）
        try {
          const repairUser = `${buildExtractionUser(chunkText, sourcePath)}\n\n（上一次输出解析失败：${lastError.slice(0, 200)}。请重新抽取，只输出 JSON。）`
          raw = await llm.complete(REPAIR_SYSTEM, repairUser, signal)
          llmCalls++
          inputTokens += estimateTokens(REPAIR_SYSTEM) + estimateTokens(repairUser)
          outputTokens += estimateTokens(raw)
          continue
        } catch (err2) {
          return { ok: false, errorCode: 'LLM_ERROR', detail: err2 instanceof Error ? err2.message : String(err2), rawOutput: raw, llmCalls, inputTokens, outputTokens }
        }
      }
      return { ok: false, errorCode: 'PARSE_FAILED', detail: lastError, rawOutput: raw, llmCalls, inputTokens, outputTokens }
    }
    const { items, dropped } = validateExtraction(obj, minConfidence, opts.schema)
    if (items.entities.length === 0 && items.relations.length === 0) {
      // 合法 JSON 但全空：可能是"确实没有可抽项"（合法）或格式漂移（可疑）。
      // dropped > 0 说明有条目被丢弃 → SCHEMA_INVALID 语义并入 PARSE_FAILED 记录。
      if (dropped > 0) return { ok: false, errorCode: 'PARSE_FAILED', detail: `${dropped} 条目未通过校验被全部丢弃`, rawOutput: raw, llmCalls, inputTokens, outputTokens }
      return { ok: false, errorCode: 'EMPTY', detail: '无有效实体或关系', rawOutput: raw, llmCalls, inputTokens, outputTokens }
    }
    return { ok: true, items, dropped, llmCalls, inputTokens, outputTokens }
  }
  return { ok: false, errorCode: 'PARSE_FAILED', detail: lastError, rawOutput: raw, llmCalls, inputTokens, outputTokens }
}
