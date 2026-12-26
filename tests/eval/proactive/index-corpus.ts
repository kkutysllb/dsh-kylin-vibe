/** 主动评测语料索引脚本（真实 DeepSeek API，非离线 oracle）。
 *
 * 用法：DEEPSEEK_API_KEY=... npx tsx tests/eval/proactive/index-corpus.ts <dataDir>
 * 输出：stdout 摘要 + <dataDir>/../eval-index-report.json（若可写）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { clampConfig, LocalGraphRagProvider } from '../../../src/provider.ts'
import type { LlmCompleter } from '../../../src/core/extractor.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const TASKS = JSON.parse(readFileSync(join(HERE, 'tasks.json'), 'utf8')) as { kbName: string; kbRoot: string }
const KB_ROOT = resolve(HERE, TASKS.kbRoot)
const DATA_DIR = resolve(process.argv[2] ?? join(HERE, '../../../.research/eval-home-v02/graphrag'))

function apiKey(): string {
  const key = process.env.DEEPSEEK_API_KEY
  if (key === undefined || key === '') throw new Error('DEEPSEEK_API_KEY is required')
  return key
}

let totalPrompt = 0
let totalCompletion = 0
let calls = 0

async function callDeepSeek(system: string, user: string, signal?: AbortSignal): Promise<string> {
  const key = apiKey()
  let lastError = ''
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model: 'deepseek-flash',
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature: 0,
          max_tokens: 4096,
          stream: false,
          thinking: { type: 'disabled' },
        }),
        signal,
      })
      if (!res.ok) {
        lastError = 'HTTP ' + res.status + ' ' + (await res.text()).slice(0, 300)
        if (res.status === 429 || res.status >= 500) { await new Promise(r => setTimeout(r, 1000 * (attempt + 1))); continue }
        throw new Error(lastError)
      }
      const data = await res.json() as {
        choices?: { message?: { content?: string } }[]
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      calls++
      totalPrompt += data.usage?.prompt_tokens ?? 0
      totalCompletion += data.usage?.completion_tokens ?? 0
      const text = data.choices?.[0]?.message?.content
      if (typeof text !== 'string') { lastError = 'empty content'; continue }
      return text
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      if (attempt === 3) break
      await new Promise(r => setTimeout(r, 800 * (attempt + 1)))
    }
  }
  throw new Error('DeepSeek call failed: ' + lastError)
}

const llm: LlmCompleter = { complete: (system, user, signal) => callDeepSeek(system, user, signal) }

async function main(): Promise<void> {
  mkdirSync(DATA_DIR, { recursive: true })
  const provider = new LocalGraphRagProvider(clampConfig({
    roots: [], dataDir: DATA_DIR, codeExtract: 'hybrid',
    retry: { rateLimitRetries: 3, baseDelayMs: 1500 },
  }), { ctx: null, llm })
  try {
    const existing = provider.listKbs().find(k => k.name === TASKS.kbName)
    if (existing !== undefined) {
      console.log('existing KB found; deleting for clean rebuild:', existing.id)
      provider.deleteKb(existing.id)
    }
    const kb = provider.createKb({
      name: TASKS.kbName,
      roots: [KB_ROOT],
      description: '星港订单中台评测语料（概述/模块文档/TS 代码/日常项目工作区）',
    })
    console.log('created KB', kb.id, 'root', KB_ROOT)
    const t0 = Date.now()
    const heartbeat = setInterval(() => {
      const p = provider.progress(kb.id)
      if (p !== null) console.log('progress', JSON.stringify({ phase: p.phase, filesDone: p.filesDone, filesTotal: p.filesTotal, quarantined: p.quarantined }))
    }, 8000)
    let report
    try {
      report = await provider.index({ id: kb.id }, {}, new AbortController().signal)
    } finally {
      clearInterval(heartbeat)
    }
    const ms = Date.now() - t0
    const status = await provider.status({ id: kb.id })
    const graph = provider.graphAll({ id: kb.id })
    const summary = {
      dataDir: DATA_DIR,
      kbId: kb.id,
      ms,
      apiCalls: calls,
      promptTokens: totalPrompt,
      completionTokens: totalCompletion,
      report,
      status: {
        files: status.files, graph: status.graph, staleness: status.staleness,
        cost: status.cost, indexer: status.indexer,
      },
      graphNodes: graph.nodes.length,
      graphEdges: graph.edges.length,
      nodeTypes: Object.fromEntries([...new Set(graph.nodes.map(n => n.type))].map(t => [t, graph.nodes.filter(n => n.type === t).length])),
      edgeTypes: Object.fromEntries([...new Set(graph.edges.map(e => e.type))].map(t => [t, graph.edges.filter(e => e.type === t).length])),
      sampleNodes: graph.nodes.slice(0, 30).map(n => ({ name: n.name, type: n.type })),
    }
    writeFileSync(join(DATA_DIR, '..', 'eval-index-report.json'), JSON.stringify(summary, null, 2))
    console.log(JSON.stringify({ ms, apiCalls: calls, promptTokens: totalPrompt, completionTokens: totalCompletion, report: { files: report.files, cost: report.cost, deterministicFiles: report.deterministicFiles, quarantined: report.quarantined, graphDelta: report.graphDelta }, status: summary.status, nodeTypes: summary.nodeTypes, edgeTypes: summary.edgeTypes }, null, 2))
  } finally {
    provider.dispose()
  }
}

void main().catch(err => { console.error(err); process.exit(1) })
