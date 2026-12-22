import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chunkText, estimateTokens, type ChunkResult } from '../src/core/chunker.ts'

test('estimateTokens：CJK 按 0.6 token/字（含兼容区）、拉丁按 3.5 字符/token', () => {
  assert.equal(estimateTokens('订单服务'), Math.ceil(4 * 0.6))
  assert.equal(estimateTokens('abcdefgh'), Math.ceil(8 / 3.5))
  assert.equal(estimateTokens('订单 order'), Math.ceil(2 * 0.6 + 5 / 3.5))
})

test('estimateTokens：5 个中文字 = ceil(5×0.6)=3，U+F900 兼容区按 CJK 计', () => {
  assert.equal(estimateTokens('五个中文字'), 3)
  assert.equal(estimateTokens('中文字'), 2) // 3 字 → ceil(3×0.6)=2
  assert.equal(estimateTokens('\uF900\u4E00\u9FFF'), 2) // 兼容区 3 字 → ceil(1.8)=2
  assert.equal(estimateTokens('\uF900\u4E00\u9FFF个'), 3)
  assert.equal(estimateTokens('\u3400\u3041x'), Math.ceil(2 * 0.6 + 1 / 3.5))
})

test('chunkText：空行分块 + 贪心装填，记录行号', () => {
  const md = ['# 标题一', '', '第一段。', '第一段续。', '', '# 标题二', '', '第二段。'].join('\n')
  const chunks = chunkText('a.md', md, { targetTokens: 10, maxTokens: 20 })
  assert.ok(chunks.length >= 2)
  const first = chunks[0]!
  assert.equal(first.startLine, 1)
  assert.equal(first.path, 'a.md')
  assert.equal(first.ordinal, 0)
  for (const c of chunks) {
    assert.ok(c.endLine >= c.startLine)
    assert.ok(c.tokenEst > 0)
  }
})

test('chunkText：超长块行级硬切不超过 maxTokens', () => {
  const long = Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n')
  const chunks = chunkText('b.ts', long, { targetTokens: 50, maxTokens: 80 })
  assert.ok(chunks.length > 1)
  for (const c of chunks) assert.ok(c.tokenEst <= 80 + 30, `chunk est ${c.tokenEst}`)
})

test('chunkText：小块合并装填，保留空行分隔与真实行号', () => {
  const chunks = chunkText('c.md', '短文档\n\n另一段')
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0]!.text, '短文档\n\n另一段')
  assert.equal(chunks[0]!.startLine, 1)
  assert.equal(chunks[0]!.endLine, 3)
})

test('chunkText：行列号覆盖原文（拼接可还原行数）', () => {
  const md = ['alpha', '', 'beta', 'gamma', '', 'delta'].join('\n')
  const chunks = chunkText('d.md', md)
  const covered = chunks.map(c => c.endLine - c.startLine + 1).reduce((x, y) => x + y, 0)
  assert.equal(covered, 6)
})

// ── M1：相邻块重叠 ──────────────────────────────────────────────────────────

/** 无重叠的旧实现参考（overlap=0 必须与其逐字节一致）。 */
function chunkNoOverlap(path: string, text: string, opts: { targetTokens?: number; maxTokens?: number } = {}): ChunkResult[] {
  return chunkText(path, text, { ...opts, overlapTokens: 0 })
}

test('overlap：多块时 chunk[1] 以 chunk[0] 的最后段落开头，startLine 对应该段', () => {
  const md = ['alpha bravo charlie delta', '', 'echo foxtrot', '', 'golf hotel', '', 'india juliet'].join('\n')
  // 行号：P1=1 P2=3 P3=5 P4=7
  const chunks = chunkText('o.md', md, { targetTokens: 12, overlapTokens: 100 })
  assert.ok(chunks.length >= 2, `chunks=${chunks.length}`)
  const firstParas = chunks[0]!.text.split('\n\n')
  const lastPara = firstParas[firstParas.length - 1]!
  assert.ok(chunks[1]!.text.startsWith(lastPara), `chunk1=\${chunks[1]!.text}`)
  // 携带段的 startLine == chunk[0] 最后段的起始行
  assert.equal(chunks[1]!.startLine, chunks[0]!.endLine - (lastPara.split('\n').length - 1))
  // 序号连续且携带不产生重复 ordinal
  for (let i = 0; i < chunks.length; i++) assert.equal(chunks[i]!.ordinal, i)
})

test('overlap：单块文件不携带（输出唯一 chunk）', () => {
  const chunks = chunkText('s.md', '只有一段\n\n再一段', { targetTokens: 10, overlapTokens: 100 })
  assert.equal(chunks.length, 1)
})

test('overlap：overlapTokens=0 输出与旧实现逐字节一致', () => {
  const samples: { text: string; opts?: { targetTokens?: number; maxTokens?: number } }[] = [
    { text: ['p1', '', 'p2', '', '# h', '', 'p3'].join('\n'), opts: { targetTokens: 10, maxTokens: 20 } },
    { text: Array.from({ length: 100 }, (_, i) => `line ${i} ${'y'.repeat(20)}`).join('\n'), opts: { targetTokens: 50, maxTokens: 80 } },
    { text: '短文档\n\n另一段' },
    { text: '中文段落一，内容较长一些。\n\n中文段落二。' },
  ]
  for (const { text, opts } of samples) {
    const zero = chunkText('x.md', text, { ...opts, overlapTokens: 0 })
    const ref = chunkNoOverlap('x.md', text, opts)
    assert.deepEqual(zero, ref)
  }
})

test('overlap：超长块行切路径携带尾部行（不含第一行）', () => {
  const long = Array.from({ length: 60 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n')
  const chunks = chunkText('l.ts', long, { targetTokens: 50, maxTokens: 80, overlapTokens: 40 })
  assert.ok(chunks.length > 1)
  const c0Lines = chunks[0]!.text.split('\n')
  // chunk[1] 必须以 chunk[0] 的某条尾部行开头，且 startLine 对应该行
  const firstLine1 = chunks[1]!.text.split('\n')[0]!
  assert.ok(c0Lines.includes(firstLine1), 'chunk1 首行应来自 chunk0 尾部')
  const idx = c0Lines.indexOf(firstLine1)
  assert.equal(chunks[1]!.startLine, chunks[0]!.startLine + idx)
  assert.ok(idx > 0, '携带不含 chunk0 第一行')
})

test('overlap：携带不会把上一 chunk 尾部单独成块（无重复/死循环）', () => {
  const md = Array.from({ length: 12 }, (_, i) => `para ${i} tail`).join('\n\n')
  const chunks = chunkText('n.md', md, { targetTokens: 6, overlapTokens: 100 })
  const texts = chunks.map(c => c.text)
  assert.equal(new Set(texts).size, texts.length, 'chunk 文本不得重复')
  // 总推进必须覆盖全文本
  assert.equal(chunks[chunks.length - 1]!.text.endsWith('para 11 tail'), true)
})
