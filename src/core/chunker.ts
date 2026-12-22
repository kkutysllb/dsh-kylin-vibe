/** 分块器（docs/02-design/0203 §1.4 的最小实现）。
 *
 * 边界优先级：空行段 > 语义单元回落 > 硬截断；记录 (startLine, endLine,
 * startCol, endCol) 供证据引用（0202 chunk 表）。token 估算：CJK 按
 * DeepSeek 口径 1 字 ≈ 0.6 token、其余按 3.5 字符/token。
 * 相邻块重叠（M1，GraphRAG/LightRAG 默认 100 token）：贪心装填路径携带
 * 上一 chunk 的「尾部块」后缀（不含首块，累计 est ≤ overlapTokens）作为
 * 下一 chunk 开头；超长块行级硬切路径同理携带尾部行（不含首行）。
 * overlapTokens: 0 = 关闭，输出与无重叠实现逐字节一致。
 */

export interface ChunkOptions {
  readonly targetTokens?: number
  readonly maxTokens?: number
  /** 相邻块重叠 token 数（默认 100，0 = 关闭）。 */
  readonly overlapTokens?: number
}

export interface ChunkResult {
  readonly path: string
  readonly ordinal: number
  readonly startLine: number
  readonly endLine: number
  readonly startCol: number
  readonly endCol: number
  readonly text: string
  readonly tokenEst: number
}

export function estimateTokens(text: string): number {
  let cjk = 0
  let rest = 0
  for (const ch of text) {
    if (/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff]/.test(ch)) cjk++
    else if (!/\s/.test(ch)) rest++
  }
  return Math.ceil(cjk * 0.6 + rest / 3.5)
}

interface BlockRec {
  readonly start: number
  readonly text: string
  readonly est: number
  readonly endLine: number
  readonly endCol: number
}

interface LineRec {
  readonly n: number
  readonly text: string
  readonly est: number
}

/** 空行分块：返回行组，组内保留原始行号。 */
function blocksOf(lines: readonly string[]): { start: number; lines: string[] }[] {
  const blocks: { start: number; lines: string[] }[] = []
  let cur: { start: number; lines: string[] } | null = null
  const flush = (): void => {
    if (cur !== null && cur.lines.length > 0) blocks.push(cur)
    cur = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    if (line.trim() === '') {
      flush()
      continue
    }
    // 标题行开启新块（标题与后文同块）
    if (cur !== null && /^#{1,6}\s/.test(line) && !/^#{1,6}\s/.test(cur.lines[0] ?? '')) {
      flush()
    }
    if (cur === null) cur = { start: i + 1, lines: [] }
    cur.lines.push(line)
  }
  flush()
  return blocks
}

export function chunkText(path: string, text: string, opts: ChunkOptions = {}): ChunkResult[] {
  const target = opts.targetTokens ?? 1000
  const max = opts.maxTokens ?? 1400
  const overlap = opts.overlapTokens ?? 100
  const blocks = blocksOf(text.split('\n'))
  const results: ChunkResult[] = []

  const emit = (startLine: number, endLine: number, endCol: number, body: string): void => {
    if (body === '') return
    results.push({
      path,
      ordinal: results.length,
      startLine,
      endLine,
      startCol: 0,
      endCol,
      text: body,
      tokenEst: estimateTokens(body),
    })
  }

  /** 携带后缀：从尾部向前收集累计 est ≤ overlap 的项（不含首项）。 */
  function carrySuffix<T extends { est: number }>(items: readonly T[]): T[] {
    const carry: T[] = []
    if (overlap <= 0 || items.length <= 1) return carry
    let est = 0
    for (let i = items.length - 1; i >= 1; i--) {
      const item = items[i] as T
      if (est + item.est > overlap) break
      carry.unshift(item)
      est += item.est
    }
    return carry
  }

  // 贪心装填：块文本以空行分隔拼接，行号用块的真实起止行追踪
  let pending: BlockRec[] = []
  /** pending 是上一 chunk 携带的后缀时为 true：不允许单独成块（避免重复 chunk）。 */
  let carried = false
  const flush = (): void => {
    if (pending.length === 0 || carried) {
      pending = []
      carried = false
      return
    }
    const first = pending[0] as BlockRec
    const last = pending[pending.length - 1] as BlockRec
    emit(first.start, last.endLine, last.endCol, pending.map(b => b.text).join('\n\n'))
    const carry = carrySuffix(pending)
    pending = carry
    carried = carry.length > 0
  }

  for (const block of blocks) {
    const blockText = block.lines.join('\n')
    const blockEst = estimateTokens(blockText)
    const blockEnd = block.start + block.lines.length - 1
    const blockEndCol = (block.lines[block.lines.length - 1] ?? '').length
    const blk: BlockRec = { start: block.start, text: blockText, est: blockEst, endLine: blockEnd, endCol: blockEndCol }

    // 超长块：行级硬切（携带累计 ≤ overlap 的尾部行，不含第一行）
    if (blockEst > max) {
      flush()
      const lineRecs: LineRec[] = block.lines.map((l, i) => ({ n: block.start + i, text: l, est: estimateTokens(l) }))
      let acc: LineRec[] = []
      let accEst = 0
      let accCarried = false
      const flushLines = (): void => {
        if (acc.length === 0 || accCarried) {
          acc = []
          accEst = 0
          accCarried = false
          return
        }
        const firstLine = acc[0] as LineRec
        const lastLine = acc[acc.length - 1] as LineRec
        emit(firstLine.n, lastLine.n, lastLine.text.length, acc.map(x => x.text).join('\n'))
        const carry = carrySuffix(acc)
        acc = carry
        accEst = carry.reduce((s, x) => s + x.est, 0)
        accCarried = carry.length > 0
      }
      for (const rec of lineRecs) {
        if (accEst + rec.est > max && acc.length > 0 && !accCarried) flushLines()
        acc.push(rec)
        accEst += rec.est
        accCarried = false
      }
      flushLines()
      continue
    }

    if (pending.length > 0 && !carried) {
      const pendingEst = pending.reduce((s, b) => s + b.est, 0)
      if (pendingEst + blockEst > target) flush()
    }
    pending.push(blk)
    carried = false
  }
  flush()
  return results
}
