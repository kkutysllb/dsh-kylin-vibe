/** v0.2 自动预检 30 题四臂 A/B 评测执行器（真实 DSH headless + DeepSeek）。
 *
 * 用法示例：
 *   DEEPSEEK_API_KEY=... npx tsx tests/eval/proactive/run-eval.ts --pilot
 *   DEEPSEEK_API_KEY=... npx tsx tests/eval/proactive/run-eval.ts
 * 选项：--arms base,card,hint,evidence；--only A01,B01,N01；--limit N；--out <dir>；--patch <yml>（额外 DSH profile patch，如切 deepseek-v4-pro）
 *
 * 四臂：
 *   base     = v0.1.11 旧面（旧公告含 KB 名单；无 auto / Skill / 自动预检）
 *   card     = v0.2 触发卡 + 工具描述 + runtime Skill + mode=auto，proactive off
 *   cardns   = 消融：同 card 但在 profile 中 excludedSkills=[graphrag-playbook]（不暴露 Skill）
 *   hint     = card + 自动预检 hint
 *   evidence = card + 自动预检 evidence
 *   hintns / evidencens = 消融：无 Skill 版本的 hint / evidence（2×2 因子：Skill × Push）
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const e = process.env
const NODE = e['DSH_NODE_EXECUTABLE']
const INSTALL = e['DSH_INSTALL_DIR']
const API_KEY = e['DEEPSEEK_API_KEY']
if (NODE === undefined || NODE === '' || INSTALL === undefined || INSTALL === '') {
  throw new Error('需要 DSH_NODE_EXECUTABLE 与 DSH_INSTALL_DIR（在 DSH 生态 shell 中运行，或显式导出）')
}
if (!API_KEY) throw new Error('需要 DEEPSEEK_API_KEY')
const NODE_PATH: string = NODE
const INSTALL_PATH: string = INSTALL

interface Task { id: string; bucket: 'relation' | 'global' | 'negative'; prompt: string; facts: string[][]; minFacts: number; negative?: boolean; kind?: string }
interface TasksFile { kbName: string; kbRoot: string; workspace: string; tasks: Task[] }
interface RunArm {
  id: ArmId; label: string; home: string; baseline?: boolean; mode: 'off' | 'hint' | 'evidence'
}
type ArmId = 'base' | 'card' | 'cardns' | 'hint' | 'evidence' | 'hintns' | 'evidencens'

const TASKS_FILE = JSON.parse(readFileSync(join(HERE, 'tasks.json'), 'utf8')) as TasksFile
const WORKSPACE = resolve(HERE, TASKS_FILE.workspace)
const GRAPH_TOOLS = ['graphrag_query', 'graphrag_graph', 'graphrag_status', 'graphrag_index', 'graphrag_forget', 'graphrag_remember']
const EVIDENCE_TOOLS = ['graphrag_query', 'graphrag_graph']
const ARMS: Record<ArmId, RunArm> = {
  base: { id: 'base', label: 'v0.1.11 旧公告（baseline）', home: join(REPO, '.research/eval-home-base'), baseline: true, mode: 'off' },
  card: { id: 'card', label: 'v0.2 触发卡+Skill+auto（off）', home: join(REPO, '.research/eval-home-card'), mode: 'off' },
  cardns: { id: 'cardns', label: 'v0.2 触发卡+auto（无Skill消融）', home: join(REPO, '.research/eval-home-cardns'), mode: 'off' },
  hint: { id: 'hint', label: 'v0.2 + 自动预检 hint', home: join(REPO, '.research/eval-home-hint'), mode: 'hint' },
  evidence: { id: 'evidence', label: 'v0.2 + 自动预检 evidence', home: join(REPO, '.research/eval-home-evidence'), mode: 'evidence' },
  hintns: { id: 'hintns', label: 'v0.2 无Skill + 自动预检 hint', home: join(REPO, '.research/eval-home-hintns'), mode: 'hint' },
  evidencens: { id: 'evidencens', label: 'v0.2 无Skill + 自动预检 evidence', home: join(REPO, '.research/eval-home-evidencens'), mode: 'evidence' },
}

function parseArgs(): { arms: ArmId[]; only?: string[]; limit?: number; out: string; pilot: boolean; patch?: string } {
  const argv = process.argv.slice(2)
  let arms: ArmId[] = ['base', 'card', 'cardns', 'hint', 'evidence']
  let only: string[] | undefined
  let limit: number | undefined
  let pilot = false
  let out = ''
  let patch: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--arms') arms = String(argv[++i]).split(',').map(s => s.trim()).filter(Boolean) as ArmId[]
    else if (a === '--only') only = String(argv[++i]).split(',').map(s => s.trim()).filter(Boolean)
    else if (a === '--limit') limit = Number(argv[++i])
    else if (a === '--out') out = String(argv[++i])
    else if (a === '--patch') patch = resolve(String(argv[++i]))
    else if (a === '--pilot') { pilot = true; only = ['A01', 'B01', 'N01'] }
  }
  for (const a of arms) if (!(a in ARMS)) throw new Error('unknown arm ' + a)
  if (patch !== undefined && !existsSync(patch)) throw new Error('patch file not found: ' + patch)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return { arms, only: only ?? (limit !== undefined ? TASKS_FILE.tasks.slice(0, limit).map(t => t.id) : undefined), limit, out: resolve(out || join(HERE, 'results', (pilot ? 'pilot-' : '') + stamp)), pilot, patch }
}

interface ProactiveFile {
  settings: { mode: string; disabledKbIds: string[] }
  last: { at: number; kbId: string; kbName: string; mode: string; results: number; entities?: number; relations?: number; staleFiles?: number; intent?: string; intentLabel?: string; question?: string } | null
  totals: { attempts: number; withResults: number; hints: number; evidence: number }
}

function resetProactive(arm: RunArm): void {
  if (arm.baseline === true) return
  const dir = join(arm.home, 'graphrag')
  mkdirSync(dir, { recursive: true })
  const file: ProactiveFile = {
    settings: { mode: arm.mode, disabledKbIds: [] }, last: null,
    totals: { attempts: 0, withResults: 0, hints: 0, evidence: 0 },
  }
  writeFileSync(join(dir, 'proactive.json'), JSON.stringify({ version: 1, ...file }, null, 2))
}

function readProactive(arm: RunArm): ProactiveFile | null {
  if (arm.baseline === true) return null
  try {
    const raw = JSON.parse(readFileSync(join(arm.home, 'graphrag', 'proactive.json'), 'utf8')) as Partial<ProactiveFile>
    return {
      settings: raw.settings ?? { mode: arm.mode, disabledKbIds: [] }, last: raw.last ?? null,
      totals: raw.totals ?? { attempts: 0, withResults: 0, hints: 0, evidence: 0 },
    }
  } catch { return null }
}

interface SpawnResult { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; ms: number; timedOut: boolean }

function runHeadless(arm: RunArm, prompt: string, timeoutMs: number, patch?: string): Promise<SpawnResult> {
  return new Promise((resolveResult) => {
    const t0 = Date.now()
    const args = [join(INSTALL_PATH, 'lib/bin.js'), '--profile', 'headless', ...(patch !== undefined ? ['--patch', patch] : []), '--json', '--permission-mode', 'read-only', '--approval-policy', 'never', '--', prompt]
    const child = spawn(NODE_PATH, args, {
      cwd: WORKSPACE,
      env: { ...process.env, DSH_HOME: arm.home, DEEPSEEK_API_KEY: API_KEY, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch { /* ignore */ } }, timeoutMs)
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolveResult({ code, signal, stdout, stderr, ms: Date.now() - t0, timedOut })
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveResult({ code: null, signal: null, stdout, stderr: stderr + '\nSPAWN_ERROR: ' + String(error), ms: Date.now() - t0, timedOut })
    })
  })
}

function collectObjects(value: unknown, visit: (obj: Record<string, unknown>) => void, seen: WeakSet<object> = new WeakSet()): void {
  if (Array.isArray(value)) { for (const x of value) collectObjects(x, visit, seen); return }
  if (value === null || typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  const obj = value as Record<string, unknown>
  visit(obj)
  for (const v of Object.values(obj)) collectObjects(v, visit, seen)
}

interface RunRecord {
  arm: ArmId; taskId: string; bucket: string; negative: boolean
  ok: boolean; exitCode: number | null; timedOut: boolean; ms: number; modelMs?: number
  finalText: string; factsHit: number; factsTotal: number; correct: boolean; cited: boolean; citationMatches: string[]
  toolNames: string[]; graphTools: string[]; evidenceTools: string[]; graphToolCalled: boolean; evidenceToolCalled: boolean
  autoAttempted: boolean; autoInjected: boolean; autoResults: number; autoMode: string | null; autoIntent: string | null; autoKb: string | null
  inputTokens: number; outputTokens: number; cachedTokens: number; totalUsageTokens: number; steps: number
  helpfulUse: boolean; disturbed: boolean
  proactiveBefore?: ProactiveFile | null; proactiveAfter?: ProactiveFile | null
  eventTypes: Record<string, number>; nonJsonLines: number; stderrTail: string
}

function scoreTask(task: Task, text: string): { factsHit: number; correct: boolean; cited: boolean; citationMatches: string[] } {
  const hay = text.toLowerCase()
  const factsHit = task.facts.filter(group => group.some(alias => hay.includes(alias.toLowerCase()))).length
  const correct = factsHit >= task.minFacts
  const matches = [...text.matchAll(/(?:[A-Za-z0-9_./-]+\.(?:md|markdown|ts|tsx|js|jsx|json|ya?ml|txt|py))(?:\s*[:：]\s*\d+(?:\s*-\s*\d+)?)?/gi)].map(m => m[0])
  return { factsHit, correct, cited: matches.length > 0, citationMatches: [...new Set(matches)].slice(0, 8) }
}

function parseRun(task: Task, arm: RunArm, res: SpawnResult, rawLogPath: string): RunRecord {
  const lines = res.stdout.split(/\r?\n/).filter(l => l.trim() !== '')
  let nonJson = 0
  const events: Record<string, unknown>[] = []
  for (const line of lines) {
    try { const ev = JSON.parse(line) as unknown; if (ev !== null && typeof ev === 'object') events.push(ev as Record<string, unknown>) } catch { nonJson++ }
  }
  const eventTypes: Record<string, number> = {}
  const toolNames = new Set<string>()
  let finalText = ''
  let lastText = ''
  let inputTokens = 0
  let outputTokens = 0
  let cachedTokens = 0
  let steps = 0
  let finalSeen = false
  for (const ev of events) {
    const typ = typeof ev.type === 'string' ? ev.type : 'unknown'
    eventTypes[typ] = (eventTypes[typ] ?? 0) + 1
    if (ev.type === 'final' && typeof ev.text === 'string') { finalText = ev.text; finalSeen = true }
    if (ev.type === 'text' && typeof ev.text === 'string') lastText += ev.text
    if (ev.type === 'status' && ev.phase === 'step_end') {
      steps++
      const u = ev.usage as Record<string, unknown> | undefined
      if (u !== undefined && typeof u === 'object') {
        if (typeof u.inputTokens === 'number') inputTokens += u.inputTokens
        if (typeof u.outputTokens === 'number') outputTokens += u.outputTokens
        if (typeof u.cacheReadTokens === 'number') cachedTokens += u.cacheReadTokens
      }
    }
    collectObjects(ev, (obj) => {
      for (const k of ['name', 'toolName', 'tool_name']) if (typeof obj[k] === 'string' && obj[k] !== '') toolNames.add(obj[k] as string)
      const fn = obj.function as Record<string, unknown> | undefined
      if (fn !== undefined && typeof fn.name === 'string') toolNames.add(fn.name)
      const tool = obj.tool as Record<string, unknown> | undefined
      if (tool !== undefined && typeof tool.name === 'string') toolNames.add(tool.name)
      if (typeof obj.tool === 'string' && obj.tool !== '') toolNames.add(obj.tool)
    })
  }
  if (!finalSeen) finalText = lastText
  const graphTools = [...toolNames].filter(n => GRAPH_TOOLS.includes(n))
  const evidenceTools = [...toolNames].filter(n => EVIDENCE_TOOLS.includes(n))
  const auto = readProactive(arm)
  const autoAttempted = auto !== null && auto.totals.attempts > 0
  const autoInjected = autoAttempted && (auto?.last?.results ?? 0) > 0
  const autoResults = auto?.last?.results ?? 0
  const scored = scoreTask(task, finalText)
  const exitOk = res.code === 0 && !res.timedOut && finalSeen
  const helpfulUse = !task.negative && scored.correct && (evidenceTools.length > 0 || autoInjected)
  const disturbed = !!task.negative && (graphTools.length > 0 || autoInjected)
  mkdirSync(dirname(rawLogPath.replace(/\/raw\//, '/raw/')), { recursive: true })
  const stderrLines = res.stderr.split(/\r?\n/).filter(l => l.trim() !== '')
  return {
    arm: arm.id, taskId: task.id, bucket: task.bucket, negative: !!task.negative,
    ok: exitOk, exitCode: res.code, timedOut: res.timedOut, ms: res.ms,
    finalText, factsHit: scored.factsHit, factsTotal: task.facts.length, correct: scored.correct,
    cited: scored.cited, citationMatches: scored.citationMatches,
    toolNames: [...toolNames].sort(), graphTools, evidenceTools, graphToolCalled: graphTools.length > 0, evidenceToolCalled: evidenceTools.length > 0,
    autoAttempted, autoInjected, autoResults, autoMode: auto?.last?.mode ?? null, autoIntent: auto?.last?.intentLabel ?? null, autoKb: auto?.last?.kbName ?? null,
    inputTokens, outputTokens, cachedTokens, totalUsageTokens: inputTokens + outputTokens + cachedTokens, steps,
    helpfulUse, disturbed, proactiveAfter: auto,
    eventTypes, nonJsonLines: nonJson, stderrTail: stderrLines.slice(-4).join(' | ').slice(0, 400),
  }
}

function pct(n: number, d: number): number { return d === 0 ? 0 : Math.round((n / d) * 1000) / 10 }
function mean(xs: number[]): number { return xs.length === 0 ? 0 : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length * 10) / 10 }
function pctl(xs: number[], p: number): number { if (xs.length === 0) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0 }

function summarize(runs: RunRecord[]) {
  const byArm: Record<string, unknown> = {}
  for (const arm of Object.keys(ARMS) as ArmId[]) {
    const armRuns = runs.filter(r => r.arm === arm)
    if (armRuns.length === 0) continue
    const pos = armRuns.filter(r => !r.negative)
    const neg = armRuns.filter(r => r.negative)
    const agg = (xs: RunRecord[]) => ({
      n: xs.length,
      okRate: pct(xs.filter(x => x.ok).length, xs.length),
      correctRate: pct(xs.filter(x => x.correct).length, xs.length),
      graphToolRate: pct(xs.filter(x => x.graphToolCalled).length, xs.length),
      evidenceToolRate: pct(xs.filter(x => x.evidenceToolCalled).length, xs.length),
      autoAttemptRate: pct(xs.filter(x => x.autoAttempted).length, xs.length),
      autoInjectRate: pct(xs.filter(x => x.autoInjected).length, xs.length),
      helpfulUseRate: pct(xs.filter(x => x.helpfulUse).length, xs.length),
      disturbedRate: pct(xs.filter(x => x.disturbed).length, xs.length),
      citedRate: pct(xs.filter(x => x.cited).length, xs.length),
      avgInputTokens: mean(xs.map(x => x.inputTokens)),
      avgOutputTokens: mean(xs.map(x => x.outputTokens)),
      avgCachedTokens: mean(xs.map(x => x.cachedTokens)),
      avgMs: mean(xs.map(x => x.ms)), p50Ms: pctl(xs.map(x => x.ms), 50), p95Ms: pctl(xs.map(x => x.ms), 95),
      totalMs: xs.reduce((a, b) => a + b.ms, 0),
    })
    byArm[arm] = {
      label: ARMS[arm].label,
      all: agg(armRuns),
      relation: agg(armRuns.filter(r => r.bucket === 'relation')),
      global: agg(armRuns.filter(r => r.bucket === 'global')),
      negative: agg(neg),
      positive: agg(pos),
    }
  }
  return byArm
}

function buildReport(runs: RunRecord[], summary: Record<string, any>, meta: { startedAt: string; outDir: string; arms: ArmId[]; tasks: string[] }): string {
  const lines: string[] = []
  lines.push('# v0.2 自动预检 30 题 A/B 实测报告', '')
  lines.push('- 时间：' + meta.startedAt + '；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never', '- 输出目录：' + meta.outDir)
  lines.push('- 任务：' + meta.tasks.length + '（relation 10 / global 10 / negative 10）；arm：' + meta.arms.join(', '), '')
  lines.push('## 总表（positive = relation+global 20 题；negative = 10 题）', '')
  lines.push('| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const arm of meta.arms) {
    const s = summary[arm]; if (!s) continue
    const p = s.positive; const n = s.negative
    lines.push('| ' + arm + ' (' + s.label + ') | ' + p.correctRate + '% | ' + p.evidenceToolRate + '% | ' + p.autoInjectRate + '% | ' + p.helpfulUseRate + '% | ' + n.correctRate + '% | ' + n.disturbedRate + '% | ' + p.avgInputTokens + ' / ' + p.avgOutputTokens + ' / ' + p.avgCachedTokens + ' | ' + p.avgMs + ' (p50 ' + p.p50Ms + ', p95 ' + p.p95Ms + ') |')
  }
  lines.push('', '## 分桶明细', '')
  lines.push('| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |')
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const arm of meta.arms) {
    const s = summary[arm]; if (!s) continue
    for (const b of ['relation', 'global', 'negative']) {
      const x = s[b]
      lines.push('| ' + arm + ' | ' + b + ' | ' + x.n + ' | ' + x.okRate + '% | ' + x.correctRate + '% | ' + x.graphToolRate + '% | ' + x.evidenceToolRate + '% | ' + x.autoInjectRate + '% | ' + x.helpfulUseRate + '% | ' + x.disturbedRate + '% | ' + x.citedRate + '% | ' + x.avgInputTokens + ' / ' + x.avgOutputTokens + ' / ' + x.avgCachedTokens + ' | ' + x.avgMs + ' |')
    }
  }
  lines.push('', '## 逐题结果', '')
  lines.push('| task | bucket | ' + meta.arms.map(a => a + ' 正确/调用/预检/条数/ms').join(' | ') + ' |')
  lines.push('|---|---|' + meta.arms.map(() => '---').join('|') + '|')
  for (const task of TASKS_FILE.tasks.filter(t => meta.tasks.includes(t.id))) {
    const cells = meta.arms.map(arm => {
      const r = runs.find(x => x.arm === arm && x.taskId === task.id)
      if (r === undefined) return '—'
      const flags = [r.correct ? '✓' : '✗', r.graphTools.join('+') || '-', r.autoInjected ? 'inj' : (r.autoAttempted ? 'att0' : '-'), String(r.autoResults), r.ms + 'ms', r.ok ? '' : 'ERR']
      return flags.filter(Boolean).join(' / ')
    })
    lines.push('| ' + task.id + ' | ' + task.bucket + ' | ' + cells.join(' | ') + ' |')
  }
  lines.push('', '> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。', '')
  return lines.join('\n')
}

async function main(): Promise<void> {
  const args = parseArgs()
  if (!existsSync(WORKSPACE)) throw new Error('workspace missing: ' + WORKSPACE + '（先建语料）')
  for (const arm of args.arms) if (!existsSync(ARMS[arm].home)) throw new Error('arm home missing: ' + ARMS[arm].home + '（先准备隔离 home 并拷入 graphrag 数据）')
  mkdirSync(args.out, { recursive: true })
  const selected = TASKS_FILE.tasks.filter(t => args.only === undefined || args.only.includes(t.id))
  if (selected.length === 0) throw new Error('no tasks selected')
  const startedAt = new Date().toISOString()
  let allRuns: RunRecord[] = []
  const save = (): void => { writeFileSync(join(args.out, 'runs.json'), JSON.stringify(allRuns, null, 2)) }
  // 每 arm 一条串行队列；arm 间并发（home 各自隔离）
  await Promise.all(args.arms.map(async (armId) => {
    const arm = ARMS[armId]
    for (const task of selected) {
      resetProactive(arm)
      const res = await runHeadless(arm, task.prompt, 180_000, args.patch)
      const rawPath = join(args.out, 'raw', armId, task.id + '.jsonl')
      mkdirSync(dirname(rawPath), { recursive: true })
      writeFileSync(rawPath, res.stdout + '\n---STDERR---\n' + res.stderr)
      const rec = parseRun(task, arm, res, rawPath)
      allRuns.push(rec); allRuns.sort((a, b) => (a.arm + a.taskId).localeCompare(b.arm + b.taskId))
      save()
      console.log(JSON.stringify({ arm: armId, task: task.id, ms: rec.ms, ok: rec.ok, correct: rec.correct, graph: rec.graphTools, auto: rec.autoInjected ? rec.autoResults : 0, toks: [rec.inputTokens, rec.outputTokens, rec.cachedTokens], exit: rec.exitCode, final: rec.finalText.slice(0, 80).replace(/\s+/g, ' ') }))
    }
  }))
  allRuns = allRuns.filter(r => args.arms.includes(r.arm) && selected.some(t => t.id === r.taskId))
  save()
  const summary = summarize(allRuns)
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ meta: { startedAt, finishedAt: new Date().toISOString(), outDir: args.out, arms: args.arms, tasks: selected.map(t => t.id), patch: args.patch ?? null }, summary }, null, 2))
  const report = buildReport(allRuns, summary, { startedAt, outDir: args.out, arms: args.arms, tasks: selected.map(t => t.id) })
  writeFileSync(join(args.out, 'report.md'), report)
  // 控制台摘要
  for (const arm of args.arms) {
    const s = (summary as any)[arm]; if (!s) continue
    console.log('SUMMARY', arm, JSON.stringify({ pos: { n: s.positive.n, correct: s.positive.correctRate, graph: s.positive.graphToolRate, evidence: s.positive.evidenceToolRate, auto: s.positive.autoInjectRate, helpful: s.positive.helpfulUseRate, cited: s.positive.citedRate, avgIn: s.positive.avgInputTokens, avgOut: s.positive.avgOutputTokens, avgMs: s.positive.avgMs }, neg: { n: s.negative.n, correct: s.negative.correctRate, graph: s.negative.graphToolRate, auto: s.negative.autoInjectRate, disturbed: s.negative.disturbedRate } }))
  }
  console.log('DONE', args.out)
}

void main().catch(err => { console.error(err); process.exit(1) })
