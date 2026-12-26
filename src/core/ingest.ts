/** Ingest 管线编排（docs/02-design/0203 §1，阶段 A→G）。
 *
 * 阶段：授权校验(A) → 扫描变更(B) → 分块(C) → 抽取(D) → 归并(E)
 *       → 社区(F, 变更超阈值才重算) → 摘要(G, 指纹漂移才重算)
 * checkpoint：source.state 状态机 + extraction_batch；AbortSignal 贯穿，
 * 中断后重跑从非终态断点续跑（0203 §1.1）。
 */

import { readFileSync } from 'node:fs'

import { chunkText, estimateTokens, type ChunkOptions } from './chunker.ts'
import { extractCodeDeterministic, isCodeFile } from './code-extract.ts'
import { DOC_EXTRACT_EXTS, extOf, extractDocText, IMAGE_EXTS, imageMimeOf, LEGACY_EXTS } from './extract-doc.ts'
import { computeMentions, extractChunk, extractImage, type LlmCompleter, type VisionCompleter } from './extractor.ts'
import { normName, type ExtractedItem } from './types.ts'
import type { ExtractionDelta, SqliteGraphStore } from './graphstore.ts'
import { recomputeCommunities } from './lpa.ts'
import { recomputeCommunitiesIncremental } from './community-inc.ts'
import { diffAgainstIndex, scanRoots } from './scanner.ts'
import type { IndexReport } from './types.ts'

// ── 依赖与配置 ───────────────────────────────────────────────────────────────

/** 社区摘要器：生产走 LLM（宿主 provider 注入），评测/测试注入确定性实现。 */
export interface CommunitySummarizer {
  (input: {
    readonly members: readonly { readonly name: string; readonly type: string; readonly description: string | null }[]
    readonly topEdges: readonly { readonly s: string; readonly r: string; readonly o: string }[]
  }): Promise<string>
}

export interface IngestConfig {
  /** 授权索引根（realpath 前缀授权，ADR-9）。 */
  readonly authorizedRoots: readonly string[]
  /** 本次索引的子路径；缺省 = authorizedRoots 全部。 */
  readonly roots?: readonly string[]
  readonly excludes?: readonly string[]
  readonly chunk?: ChunkOptions
  readonly extract?: { readonly minConfidence?: number; readonly repairRetries?: number }
  readonly community?: { readonly recomputeThreshold?: number; /** 0320：社区增量重算（缺省 true）。false 时保留旧的全量 LPA 语义。 */ readonly incremental?: boolean }
  /** v0.2 代码文件抽取策略：hybrid（默认）= 确定性结构边 + LLM；deterministic = 只跑确定性（零 LLM）；llm = 旧行为。 */
  readonly codeExtract?: CodeExtractMode
  /** P1：KB 自定义 schema（注入抽取提示词 + 扩大解析接受集；缺省 = 纯内置）。 */
  readonly schema?: import('./schema.ts').SchemaView | null
}

export type CodeExtractMode = 'llm' | 'hybrid' | 'deterministic'

export interface IngestDeps {
  readonly llm: LlmCompleter
  readonly summarize: CommunitySummarizer
  /** 多模态视觉链路（可选）：缺席时图片文件标记 failed/vision-unavailable。 */
  readonly vision?: VisionCompleter
}

export type IngestPhase = 'scanning' | 'extracting' | 'communities' | 'summarizing'

export interface IngestProgress {
  readonly phase: IngestPhase
  readonly filesDone: number
  readonly filesTotal: number
  readonly currentFile?: string
  readonly quarantined: number
}

/** 图片视觉抽取结果 → 合成正文（实体/关系清单；mention 与证据语义与文本一致）。 */
function renderImageText(items: ExtractedItem): string {
  const lines: string[] = []
  for (const e of items.entities) lines.push(`${e.n}（${e.t}）${e.d !== null ? `：${e.d}` : ''}`)
  for (const r of items.relations) lines.push(`${r.s} —${r.r}→ ${r.o}${r.d !== null ? `：${r.d}` : ''}`)
  return lines.join('\n')
}

/** 二进制启发：NUL 字节视为二进制跳过（skipped 计数）。 */
function isBinary(buf: Buffer): boolean {
  return buf.includes(0)
}

/** 上下文超限时的对半细分（0203 §1.5）：中点就近的换行处切两半，
 * 第二半携带字符偏移（mention span 要还原为整块内坐标）。 */
function halveChunk(text: string): readonly { readonly text: string; readonly offset: number }[] {
  if (text.length < 2) return [{ text, offset: 0 }]
  const mid = Math.floor(text.length / 2)
  const before = text.lastIndexOf('\n', mid)
  const after = text.indexOf('\n', mid)
  const cut = before >= 0 && (after < 0 || mid - before <= after - mid)
    ? before + 1
    : after >= 0 ? after + 1 : mid
  if (cut <= 0 || cut >= text.length) return [{ text, offset: 0 }]
  return [
    { text: text.slice(0, cut), offset: 0 },
    { text: text.slice(cut), offset: cut },
  ]
}

// ── 主流程 ───────────────────────────────────────────────────────────────────

export async function runIngest(
  store: SqliteGraphStore,
  cfg: IngestConfig,
  deps: IngestDeps,
  signal?: AbortSignal,
  onProgress?: (p: IngestProgress) => void,
): Promise<IndexReport> {
  // 恢复扫描：残留 running 批次收敛 + 非终态 source 回 pending（0203 §1.1）
  store.recoverInterruptedBatches()
  for (const s of store.listSources()) {
    // 'note' = 记忆笔记受控来源（终态）：恢复扫描绝不把已合入笔记打回 pending
    if (s.state !== 'merged' && s.state !== 'deleted' && s.state !== 'disabled' && s.state !== 'note') store.setSourceState(s.id, 'pending')
  }

  // ── 阶段 A+B：授权 + 扫描 + diff ──
  const roots = cfg.roots ?? cfg.authorizedRoots
  const scan = scanRoots(roots, cfg.authorizedRoots, cfg.excludes)
  const diff = diffAgainstIndex(scan.files, store.listSources())
  const scannedPathSet = new Set(scan.files.map(f => f.path))

  const before = store.counts()
  const batchId = store.startBatch(diff.added.length + diff.changed.length)
  const cost = { llmCalls: 0, tokensIn: 0, tokensOut: 0 }
  let quarantined = 0
  let skipped = 0
  let aborted = false
  let summariesFailed = 0
  let deterministicFiles = 0

  // F2 根因修：startBatch 之后整体 try/catch——致命异常先 finishBatch('failed') 再 rethrow，
  // 不再留下永久 running 的僵尸批次（0302 §3#2）。区块内部缩进保持原状以减小 diff。
  try {

  // ── 阶段 B 尾：删除集级联（走 store.forget file 语义）；累计被删关系数供 edgeDelta 用
  let removedEdges = 0
  for (const path of diff.removed) {
    const rep = store.forget({ kind: 'file', path })
    removedEdges += rep.deleted.relations
  }

  // ── 阶段 C+D+E：逐文件 分块→抽取→归并（文件间可中断）──
  // 断点续跑：非终态且仍存在的已入库文件并入脏集（0203 §1.1）
  const scannedPaths = new Set(scan.files.map(f => f.path))
  const dirtyPaths = new Set([...diff.added, ...diff.changed].map(f => f.path))
  const resume = store.listSources()
    .filter(s => ['pending', 'chunked', 'extracting', 'extracted', 'failed'].includes(s.state) && s.state !== 'disabled' && scannedPaths.has(s.path) && !dirtyPaths.has(s.path))
    .map(s => ({ path: s.path, absPath: s.absPath, contentHash: s.contentHash, sizeBytes: s.sizeBytes, mtimeMs: s.mtimeMs }))
  const dirty = [...diff.added, ...diff.changed, ...resume]
  onProgress?.({ phase: 'scanning', filesDone: 0, filesTotal: dirty.length, quarantined: 0 })
  let done = 0

  /** 共享管线 C+D+E：分块 → 逐 chunk 抽取 → 归并（文本/抽取文档共用）。
   * `precomputed`（图片路径）：视觉模型已产出 SPO，跳过文本二次抽取，
   * 仅分块+按 mention 精确归并（实体随名落 chunk、关系只挂首个命中 chunk）。
   * 返回文件级结果；abort 由调用方统一收尾（source 回 pending）。 */
  const runPipeline = async (
    srcId: number,
    f: { readonly path: string; readonly mtimeMs?: number },
    text: string,
    opts: { readonly visionPrecomputed?: ExtractedItem; readonly deterministicItems?: ExtractedItem; readonly deterministicOnly?: boolean } = {},
  ): Promise<{
    aborted: boolean; fileFailed: boolean; fileQuarantined: boolean
    llmCalls: number; tokensIn: number; tokensOut: number; quarantined: number
  }> => {
    // schema v4 bi-temporal：关系观测时间取来源文件 mtime（同一事实的有效时间基准）
    const observedAt = typeof f.mtimeMs === 'number' && Number.isFinite(f.mtimeMs) && f.mtimeMs >= 0 ? Math.trunc(f.mtimeMs) : Date.now()
    const chunks = chunkText(f.path, text, cfg.chunk)
    store.replaceChunks(srcId, chunks.map(c => ({
      ordinal: c.ordinal, startLine: c.startLine, endLine: c.endLine,
      startCol: c.startCol, endCol: c.endCol, text: c.text, tokenEst: c.tokenEst,
    })))
    store.setSourceState(srcId, 'extracting')
    let fileFailed = false
    let fileQuarantined = false
    let q = 0
    let llmCalls = 0
    let tokensIn = 0
    let tokensOut = 0

    if (opts.visionPrecomputed !== undefined) {
      const all = opts.visionPrecomputed
      const pendingRels = [...all.relations]
      for (const chunkRow of store.getChunks(srcId)) {
        const names = all.entities.filter(e => chunkRow.text.includes(e.n)).map(e => e.n)
        const hitRels = pendingRels.filter(r => chunkRow.text.includes(r.s) || chunkRow.text.includes(r.o))
        for (const r of hitRels) pendingRels.splice(pendingRels.indexOf(r), 1)
        if (names.length === 0 && hitRels.length === 0) continue
        const delta: ExtractionDelta = {
          sourceId: srcId, chunkId: chunkRow.id,
          entities: all.entities.filter(e => names.includes(e.n)).map(e => ({ normName: normName(e.n), name: e.n, type: e.t, description: e.d, confidence: e.c })),
          relations: hitRels.map(r => ({ srcNorm: normName(r.s), dstNorm: normName(r.o), type: r.r, description: r.d, confidence: r.c })),
          mentions: computeMentions(chunkRow.text, names),
          observedAt,
        }
        store.applyExtraction(delta)
      }
      tokensIn = estimateTokens(text)
      return { aborted: false, fileFailed, fileQuarantined, llmCalls, tokensIn, tokensOut, quarantined: q }
    }

    // v0.2 确定性代码抽取（零 LLM）：每实体/关系按名称出现位置挂证据 chunk；
    // 实体至少落一个 chunk，关系端点必随关系一起入 delta（applyExtraction 要求
    // 端点实体在 delta.entities 或已在库中）。多 chunk 内重复出现只补 mention。
    if (opts.deterministicItems !== undefined) {
      const items = opts.deterministicItems
      const chunkRows = store.getChunks(srcId)
      const firstChunk = chunkRows[0]
      if (firstChunk !== undefined && (items.entities.length > 0 || items.relations.length > 0)) {
        const byName = new Map(items.entities.map(e => [e.n, e]))
        const relKey = (r: { s: string; r: string; o: string }): string => `${r.s}\u0000${r.r}\u0000${r.o}`
        const rels = [...new Map(items.relations.map(r => [relKey(r), r])).values()]
        const relAssignment = new Map<string, number>()
        for (const r of rels) {
          const hit = chunkRows.find(c => c.text.includes(r.s)) ?? chunkRows.find(c => c.text.includes(r.o))
          relAssignment.set(relKey(r), (hit ?? firstChunk).id)
        }
        for (const chunkRow of chunkRows) {
          const chunkRels = rels.filter(r => relAssignment.get(relKey(r)) === chunkRow.id)
          const relationNames = new Set(chunkRels.flatMap(r => [r.s, r.o]))
          const appear = items.entities.filter(e => chunkRow.text.includes(e.n))
          const forced = items.entities.filter(e => relationNames.has(e.n))
          const ents = [...new Map([...appear, ...forced].map(e => [e.n, e])).values()]
          if (ents.length === 0 && chunkRels.length === 0) continue
          const names = ents.map(e => e.n)
          store.applyExtraction({
            sourceId: srcId, chunkId: chunkRow.id,
            entities: ents.map(e => ({ normName: normName(e.n), name: e.n, type: e.t, description: e.d, confidence: e.c })),
            relations: chunkRels.map(r => ({ srcNorm: normName(r.s), dstNorm: normName(r.o), type: r.r, description: r.d, confidence: r.c })),
            mentions: computeMentions(chunkRow.text, names),
            observedAt,
          })
        }
        // 兜底：极端情况下（如实体名不在任何 chunk 文本里且无关系）仍确保实体落库。
        const created = new Set<string>()
        for (const c of chunkRows) for (const e of items.entities) if (c.text.includes(e.n)) created.add(e.n)
        for (const r of rels) created.add(r.s), created.add(r.o)
        const missing = items.entities.filter(e => !created.has(e.n) && byName.has(e.n))
        if (missing.length > 0) {
          store.applyExtraction({
            sourceId: srcId, chunkId: firstChunk.id,
            entities: missing.map(e => ({ normName: normName(e.n), name: e.n, type: e.t, description: e.d, confidence: e.c })),
            relations: [], mentions: [],
            observedAt,
          })
        }
      }
      if (opts.deterministicOnly === true) {
        return { aborted: false, fileFailed, fileQuarantined, llmCalls: 0, tokensIn: 0, tokensOut: 0, quarantined: q }
      }
    }

    for (const chunkRow of store.getChunks(srcId)) {
      if (signal?.aborted) return { aborted: true, fileFailed, fileQuarantined, llmCalls, tokensIn, tokensOut, quarantined: q }
      const res = await extractChunk(deps.llm, chunkRow.text, f.path, { ...cfg.extract, schema: cfg.schema }, signal)
      llmCalls += res.llmCalls
      // M2 成本口径：直接采用 extractor 报告的输入/输出 token（成功也如实记账）
      tokensIn += res.inputTokens
      tokensOut += res.outputTokens
      if (!res.ok && signal?.aborted) return { aborted: true, fileFailed, fileQuarantined, llmCalls, tokensIn, tokensOut, quarantined: q }
      if (res.ok) {
        // E：归并（mention span 由实体名定位）
        const names = res.items.entities.map(e => e.n)
        const delta: ExtractionDelta = {
          sourceId: srcId, chunkId: chunkRow.id,
          entities: res.items.entities.map(e => ({ normName: normName(e.n), name: e.n, type: e.t, description: e.d, confidence: e.c })),
          relations: res.items.relations.map(r => ({ srcNorm: normName(r.s), dstNorm: normName(r.o), type: r.r, description: r.d, confidence: r.c })),
          mentions: computeMentions(chunkRow.text, names),
          observedAt,
        }
        store.applyExtraction(delta)
      } else if (res.errorCode === 'EMPTY') {
        // 合法无内容：跳过不落隔离区
      } else if (res.errorCode === 'CONTEXT_WINDOW') {
        // 上下文超限：块对半细分一次重试（0203 §1.5 调用纪律）；
        // 半块再失败按原语义隔离/记失败，文件继续
        for (const half of halveChunk(chunkRow.text)) {
          if (signal?.aborted) return { aborted: true, fileFailed, fileQuarantined, llmCalls, tokensIn, tokensOut, quarantined: q }
          const sub = await extractChunk(deps.llm, half.text, f.path, { ...cfg.extract, schema: cfg.schema }, signal)
          llmCalls += sub.llmCalls
          tokensIn += sub.inputTokens
          tokensOut += sub.outputTokens
          if (sub.ok) {
            const names = sub.items.entities.map(e => e.n)
            store.applyExtraction({
              sourceId: srcId, chunkId: chunkRow.id,
              entities: sub.items.entities.map(e => ({ normName: normName(e.n), name: e.n, type: e.t, description: e.d, confidence: e.c })),
              relations: sub.items.relations.map(r => ({ srcNorm: normName(r.s), dstNorm: normName(r.o), type: r.r, description: r.d, confidence: r.c })),
              mentions: computeMentions(half.text, names).map(m => ({ normName: m.normName, spanStart: m.spanStart + half.offset, spanEnd: m.spanEnd + half.offset })),
              observedAt,
            })
          } else if (sub.errorCode !== 'EMPTY') {
            q++
            fileQuarantined = fileQuarantined || sub.errorCode === 'PARSE_FAILED'
            fileFailed = fileFailed || sub.errorCode !== 'PARSE_FAILED'
            store.quarantinePut(chunkRow.id, half.text, sub.rawOutput, sub.errorCode === 'CONTEXT_WINDOW' ? 'LLM_ERROR' : sub.errorCode, `细分重试仍失败：${sub.detail}`)
          }
        }
      } else {
        q++
        fileQuarantined = fileQuarantined || res.errorCode === 'PARSE_FAILED'
        fileFailed = fileFailed || res.errorCode === 'LLM_ERROR'
        store.quarantinePut(chunkRow.id, chunkRow.text, res.rawOutput, res.errorCode, res.detail)
      }
    }
    return { aborted: false, fileFailed, fileQuarantined, llmCalls, tokensIn, tokensOut, quarantined: q }
  }

  /** 管线结果 → source 终态 + 成本/隔离入账。 */
  const finishPipeline = (srcId: number, r: Awaited<ReturnType<typeof runPipeline>>): void => {
    cost.llmCalls += r.llmCalls
    cost.tokensIn += r.tokensIn
    cost.tokensOut += r.tokensOut
    quarantined += r.quarantined
    if (r.fileFailed) store.setSourceState(srcId, 'failed', 'LLM_ERROR')
    else if (r.fileQuarantined) store.setSourceState(srcId, 'quarantined')
    else store.setSourceState(srcId, 'merged')
  }

  for (const f of dirty) {
    if (signal?.aborted) { aborted = true; break }
    onProgress?.({ phase: 'extracting', filesDone: done, filesTotal: dirty.length, currentFile: f.path, quarantined })

    const ext = extOf(f.path)
    let src: ReturnType<typeof store.upsertSource> | null = null
    // F2：per-file try/catch——单个文件意外异常（extractDocText/readFileSync 等）
    // 标记该文件 failed 并继续下一个，不再中断整轮（0302 §3#2）。
    try {
    src = store.upsertSource({ path: f.path, absPath: f.absPath, contentHash: f.contentHash, sizeBytes: f.sizeBytes, mtimeMs: f.mtimeMs })

    // ── 扩展名路由（优先于 NUL 启发）：图片 / 可抽取文档 / 旧格式 ──
    if (IMAGE_EXTS.has(ext)) {
      const vision = deps.vision
      const mime = imageMimeOf(ext)
      if (vision === undefined || mime === null) {
        store.setSourceState(src.id, 'failed', 'vision-unavailable（当前宿主/模型不支持图片理解，可切换多模态模型后重新索引）')
        skipped++
        done++
        continue
      }
      const imageRes = await extractImage(
        vision,
        { data: new Uint8Array(readFileSync(f.absPath)), mime, name: f.path.split('/').pop() ?? f.path },
        f.path, { ...cfg.extract, schema: cfg.schema }, signal,
      )
      cost.llmCalls += imageRes.llmCalls
      cost.tokensIn += imageRes.inputTokens
      cost.tokensOut += imageRes.outputTokens
      if (!imageRes.ok) {
        if (imageRes.errorCode !== 'EMPTY') {
          // M2：图片失败也进隔离区（chunkId=null），retryQuarantined 可捞回重试
          store.quarantinePut(null, `${f.path} (${f.sizeBytes}B)`, imageRes.rawOutput,
            imageRes.errorCode === 'PARSE_FAILED' ? 'PARSE_FAILED' : 'LLM_ERROR', `vision：${imageRes.detail}`)
          store.setSourceState(src.id, 'quarantined', `vision-${imageRes.errorCode}：${imageRes.detail}`)
          quarantined++
        } else {
          // EMPTY：合法无内容，直落 failed 跳过
          store.setSourceState(src.id, 'failed', `vision-${imageRes.errorCode}：${imageRes.detail}`)
        }
        done++
        continue
      }
      // 视觉抽取结果作为预计算 SPO 直接入图（合成正文仅作 chunk/证据载体，不二次抽取）
      const imageText = renderImageText(imageRes.items)
      const r = await runPipeline(src.id, f, imageText, { visionPrecomputed: imageRes.items })
      if (r.aborted) { aborted = true; store.setSourceState(src.id, 'pending'); done++; break }
      finishPipeline(src.id, r)
      done++
      continue
    }
    if (DOC_EXTRACT_EXTS.has(ext) || LEGACY_EXTS.has(ext)) {
      const doc = await extractDocText(f.absPath, f.sizeBytes)
      if (doc.kind !== 'text') {
        // unsupported（旧格式）与 failed（损坏/扫描件/超限）都直落 source 状态
        store.setSourceState(src.id, 'failed', doc.reason)
        skipped++
        done++
        continue
      }
      const r = await runPipeline(src.id, f, doc.text)
      if (r.aborted) { aborted = true; store.setSourceState(src.id, 'pending'); done++; break }
      finishPipeline(src.id, r)
      done++
      continue
    }

    const buf = readFileSync(f.absPath)
    if (isBinary(buf)) {
      skipped++
      store.setSourceState(src.id, 'failed', 'skipped-binary')
      done++
      continue
    }
    const codeMode: CodeExtractMode = cfg.codeExtract ?? 'hybrid'
    if (isCodeFile(f.path) && codeMode !== 'llm') {
      const codeText = buf.toString('utf8')
      let det: ExtractedItem | null = null
      try { det = extractCodeDeterministic(f.path, codeText, scannedPathSet) } catch { det = null }
      if (det !== null && (det.entities.length > 0 || det.relations.length > 0)) {
        const r = await runPipeline(src.id, f, codeText, { deterministicItems: det, deterministicOnly: codeMode === 'deterministic' })
        if (r.aborted) { aborted = true; store.setSourceState(src.id, 'pending'); done++; break }
        deterministicFiles++
        finishPipeline(src.id, r)
        done++
        continue
      }
    }
    const r = await runPipeline(src.id, f, buf.toString('utf8'))
    if (r.aborted) { aborted = true; store.setSourceState(src.id, 'pending'); done++; break }
    finishPipeline(src.id, r)
    done++
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (src !== null) store.setSourceState(src.id, 'failed', `unexpected: ${msg.slice(0, 200)}`)
      done++
      continue
    }
  }

  const afterFiles = store.counts()

  // ── 阶段 F：社区重算（边变更超阈值；abort 时不做）──
  let communitiesRebuilt = 0
  let summariesRecomputed = 0
  const threshold = cfg.community?.recomputeThreshold ?? 0.05
  const incremental = cfg.community?.incremental !== false
  // 0320：ingest 之外的图改动（forget/合并/人工更正）置位 → 全量+稳定身份兜底
  const dirtyAllFlag = store.meta('community_dirty_all') === '1'
  // edgeDelta 推导：删除侧变化量 = before − (before − removed) = removed；
  // 新增侧 = after − (before − removed)；总变化 = 新增 + 删除 = after − before + 2×removedEdges
  const edgeDelta = afterFiles.relations - before.relations + 2 * removedEdges
  // 0320：增量模式下有脏实体即触发（成本低）；全量模式保持旧阈值门
  const dirtyEntityIds = incremental && !dirtyAllFlag
    ? store.entityIdsOfSourcePaths([...dirtyPaths, ...diff.removed])
    : []
  const shouldRecompute = !aborted && afterFiles.relations > 0 && (
    incremental
      ? (edgeDelta > 0 || dirtyEntityIds.length > 0 || dirtyAllFlag)
      : edgeDelta / Math.max(afterFiles.relations, 1) >= threshold
  )
  let communitiesMode: 'skipped' | 'incremental' | 'full' | 'full-preserved' = 'skipped'
  let communitiesReused = 0
  if (shouldRecompute) {
    onProgress?.({ phase: 'communities', filesDone: dirty.length, filesTotal: dirty.length, quarantined })
    if (dirtyAllFlag) {
      store.setMeta('community_dirty_all', '0')
    }
    if (incremental) {
      const res = recomputeCommunitiesIncremental(store, {
        dirtyEntityIds,
        force: dirtyAllFlag ? 'full' : 'auto',
      })
      communitiesRebuilt = res.communities
      communitiesMode = res.mode
      communitiesReused = res.reusedIds
    } else {
      const res = recomputeCommunities(store)
      communitiesRebuilt = res.communities
      communitiesMode = 'full'
    }

    // ── 阶段 G：指纹漂移的社区重算摘要 ──
    onProgress?.({ phase: 'summarizing', filesDone: dirty.length, filesTotal: dirty.length, quarantined })
    // M2：allSummaries() 物化为 Map，循环内查表——O(n²)→O(n)
    const summariesByCommunity = new Map(store.allSummaries().map(s => [s.communityId, s]))
    for (const c of store.listCommunities()) {
      try {
        const summary = summariesByCommunity.get(c.id)
        if (summary && summary.fingerprintAt === c.fingerprint) continue
        const members = store.entitiesByCommunity(c.id, 8)
        const topEdges = store.relationsAmong(new Set(members.map(m => m.id)), 8)
          .map(e => ({ s: e.srcName, r: e.relation.type, o: e.dstName }))
        const text = await deps.summarize({ members: members.map(m => ({ name: m.name, type: m.type, description: m.description })), topEdges })
        cost.tokensIn += estimateTokens(JSON.stringify(members))
        cost.tokensOut += estimateTokens(text)
        cost.llmCalls += 1
        store.putSummary({ communityId: c.id, summary: text, entitiesTop: members.slice(0, 5).map(m => m.name), fingerprintAt: c.fingerprint })
        summariesRecomputed++
      } catch {
        // F2：单社区摘要失败计数并继续，不中断整轮
        summariesFailed++
        continue
      }
    }
  }

  store.finishBatch(batchId, aborted ? 'aborted' : 'done', cost)
  const final = store.counts()
  return {
    files: { new: diff.added.length, changed: diff.changed.length, deleted: diff.removed.length, skipped },
    graphDelta: {
      entitiesAdded: final.entities - before.entities,
      relationsAdded: final.relations - before.relations,
      communitiesRebuilt,
      summariesRecomputed,
      communitiesMode,
      communitiesReused,
    },
    cost,
    quarantined,
    aborted,
    summariesFailed,
    deterministicFiles,
  }
  } catch (err) {
    store.finishBatch(batchId, 'failed', cost)
    throw err
  }
}
