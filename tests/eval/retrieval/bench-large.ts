/**
 * Large-KB retrieval latency/memory benchmark (scaled from frozen real docs).
 * Real 113-chunk glossary graph is replicated R times with unique entity names per replica.
 * Run: pnpm run bench:large  (or node --expose-gc --import tsx tests/eval/retrieval/bench-large.ts --sizes 1000,5000)
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, arch, platform, release, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

import { chunkText, type ChunkResult } from '../../../src/core/chunker.ts'
import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../../../src/core/graphstore.ts'
import { searchLocal } from '../../../src/core/search.ts'
import { normName } from '../../../src/core/types.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const CORPUS_DIR = join(HERE, 'corpus-real')
const GRAPH_FILE = join(HERE, 'real-graph.json')
const GOLD_FILE = join(HERE, 'real-gold.json')
const QUERY_IDS = ['RD01', 'RD06', 'RP02', 'RP04', 'RM02', 'RM04']

interface GraphEntitySpec { name: string; type: string; aliases: string[] }
interface TypedRelationSpec { src: string; dst: string; type: string; confidence: number; chunk: string; quote: string }
interface GraphFile {
  entities: GraphEntitySpec[]; typedRelations: TypedRelationSpec[]
  cooccurrence: { type: string; confidence: number; maxEntitiesPerChunk: number; maxPairsPerChunk: number; minSharedChunks: number }
}
interface GoldFile { queries: { id: string; bucket: string; answerable: boolean; question: string; gold: string[] }[] }
interface BaseMention { specIndex: number; start: number; end: number }
interface BaseChunk {
  text: string; tokenEst: number
  mentions: BaseMention[]
  coPairs: { a: number; b: number }[]
  typedRels: TypedRelationSpec[]
}
interface Arm { id: 'entity-only' | 'full'; chunkNodes: boolean; tripleWeights: boolean }

const ARMS: readonly Arm[] = [
  { id: 'entity-only', chunkNodes: false, tripleWeights: true },
  { id: 'full', chunkNodes: true, tripleWeights: true },
]
const EDGE_OPTIONS = { topK: 15, chunkLimit: 5, chunkPerEntity: 2, maxTokens: 120_000 } as const

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
const round = (v: number, d: number): number => { const f = 10 ** d; return Math.round(v * f) / f }
const mean = (a: readonly number[]): number => a.length === 0 ? 0 : a.reduce((x, y) => x + y, 0) / a.length
function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!
}
function mb(bytes: number): number { return round(bytes / (1024 * 1024), 2) }
function gc(): void {
  const g = (globalThis as { gc?: () => void }).gc
  if (g !== undefined) { g(); g() }
}

function collectMd(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...collectMd(p))
    else if (p.endsWith('.md')) out.push(p)
  }
  return out
}

function prepBase(): { chunks: BaseChunk[]; graph: GraphFile; baseBuildMs: number } {
  const t0 = performance.now()
  const graph = JSON.parse(readFileSync(GRAPH_FILE, 'utf8')) as GraphFile
  const files = collectMd(CORPUS_DIR)
  const base: (ChunkResult & { relPath: string })[] = []
  for (const abs of files) {
    const rel = relative(CORPUS_DIR, abs).split('\\').join('/')
    for (const c of chunkText(rel, readFileSync(abs, 'utf8'))) base.push({ ...c, relPath: rel })
  }
  const typedByChunk = new Map<string, TypedRelationSpec[]>()
  for (const tr of graph.typedRelations) {
    const key = tr.chunk + '#' + tr.chunk.split('#')[1]
    void key
    const arr = typedByChunk.get(tr.chunk) ?? []
    arr.push(tr); typedByChunk.set(tr.chunk, arr)
  }
  const chunks: BaseChunk[] = base.map(c => {
    const key = c.path + '#' + c.startLine + '-' + c.endLine
    const lower = c.text.toLowerCase()
    const mentions: BaseMention[] = []
    graph.entities.forEach((e, ei) => {
      let best = -1; let len = 0
      for (const alias of e.aliases) {
        const idx = lower.indexOf(alias.toLowerCase())
        if (idx >= 0 && (best < 0 || idx < best)) { best = idx; len = alias.length }
      }
      if (best >= 0) mentions.push({ specIndex: ei, start: best, end: best + len })
    })
    mentions.sort((a, b) => a.start - b.start || a.specIndex - b.specIndex)
    const co = graph.cooccurrence
    const top = [...mentions].sort((a, b) => a.specIndex - b.specIndex).slice(0, co.maxEntitiesPerChunk)
    const coPairs: { a: number; b: number }[] = []
    for (let i = 0; i < top.length && coPairs.length < co.maxPairsPerChunk; i++) {
      for (let j = i + 1; j < top.length && coPairs.length < co.maxPairsPerChunk; j++) coPairs.push({ a: top[i]!.specIndex, b: top[j]!.specIndex })
    }
    return { text: c.text, tokenEst: c.tokenEst, mentions, coPairs, typedRels: typedByChunk.get(key) ?? [] }
  })
  return { chunks, graph, baseBuildMs: performance.now() - t0 }
}

const entityNormFor = (specs: readonly GraphEntitySpec[], r: number): string[] => specs.map(e => normName(e.name + 'R' + r))

function replicaName(specs: readonly GraphEntitySpec[], r: number, idx: number): string {
  return specs[idx]!.name + 'R' + r
}

function buildScaled(base: readonly BaseChunk[], graph: GraphFile, size: number, tmpDir: string): { store: SqliteGraphStore; dbPath: string; replicas: number; buildMs: number; chunkCount: number; sourceCount: number } {
  const dbPath = join(tmpDir, 'large-' + size + '.db')
  const store = new SqliteGraphStore(dbPath)
  const t0 = performance.now()
  const replicas = Math.ceil(size / base.length)
  for (let g = 0; g < size; g++) {
    const b = base[g % base.length]!
    const r = Math.floor(g / base.length)
    const relPath = 'scale/r' + r + '/c' + String(g).padStart(6, '0') + '.md'
    const text = b.text
    const src = store.upsertSource({ path: relPath, absPath: '/scale/' + relPath, contentHash: sha256(relPath + text), sizeBytes: Buffer.byteLength(text), mtimeMs: 1 })
    const ci: ChunkInput = { ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: text.length, text, tokenEst: b.tokenEst }
    store.replaceChunks(src.id, [ci])
    const chunkId = store.getChunks(src.id)[0]!.id
    const norms = entityNormFor(graph.entities, r)
    if (g % base.length === 0) {
      store.applyExtraction({
        sourceId: src.id, chunkId, mentions: [], relations: [],
        entities: graph.entities.map((e, i) => ({ normName: norms[i]!, name: replicaName(graph.entities, r, i), type: e.type as ExtractionDelta['entities'][number]['type'], description: null, confidence: 0.8 })),
      })
    }
    const mentionedSpecs = b.mentions.map(m => m.specIndex)
    const entities = [...new Set(mentionedSpecs)].map(i => ({
      normName: norms[i]!, name: replicaName(graph.entities, r, i),
      type: graph.entities[i]!.type as ExtractionDelta['entities'][number]['type'], description: null, confidence: 0.8,
    }))
    const relations: ExtractionDelta['relations'][number][] = []
    for (const p of b.coPairs) {
      relations.push({ srcNorm: norms[p.a]!, dstNorm: norms[p.b]!, type: 'relates_to', description: null, confidence: graph.cooccurrence.confidence })
    }
    for (const tr of b.typedRels) {
      const si = graph.entities.findIndex(e => e.name === tr.src)
      const di = graph.entities.findIndex(e => e.name === tr.dst)
      assert.ok(si >= 0 && di >= 0)
      relations.push({ srcNorm: norms[si]!, dstNorm: norms[di]!, type: tr.type as ExtractionDelta['relations'][number]['type'], description: null, confidence: tr.confidence })
    }
    const mentions = b.mentions.map(m => ({ normName: norms[m.specIndex]!, spanStart: m.start, spanEnd: m.end }))
    store.applyExtraction({ sourceId: src.id, chunkId, entities, relations, mentions })
  }
  const counts = store.counts()
  return { store, dbPath, replicas, buildMs: round(performance.now() - t0, 1), chunkCount: counts.chunks, sourceCount: counts.sources }
}

function main(): void {
  const args = process.argv.slice(2)
  let sizes = [1000, 5000, 10000, 20000]
  let reps = 3
  let warmup = 1
  let outPath = join(HERE, 'results', 'large-kb-perf.json')
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--sizes') sizes = String(args[++i]).split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0)
    else if (a === '--reps') reps = Number(args[++i])
    else if (a === '--warmup') warmup = Number(args[++i])
    else if (a === '--out') outPath = resolve(String(args[++i]))
  }
  const gold = JSON.parse(readFileSync(GOLD_FILE, 'utf8')) as GoldFile
  const queryById = new Map(gold.queries.map(q => [q.id, q]))
  const queries = QUERY_IDS.map(id => { const q = queryById.get(id); if (q === undefined) throw new Error('missing query ' + id); return q })
  const basePrep = prepBase()
  const baseChunks = basePrep.chunks
  const graph = basePrep.graph
  const tmpRoot = mkdtempSync(join(tmpdir(), 'kb-large-'))
  const results: unknown[] = []
  try {
    for (const size of sizes) {
      gc()
      const before = process.memoryUsage()
      const built = buildScaled(baseChunks, graph, size, tmpRoot)
      gc()
      const after = process.memoryUsage()
      const dbBytes = statSync(built.dbPath).size
      try {
        const counts = built.store.counts()
        const armResults: Record<string, unknown> = {}
        for (const arm of ARMS) {
          // warmup
          for (let w = 0; w < warmup; w++) for (const q of queries) {
            try { searchLocal(built.store, q.question, { ...EDGE_OPTIONS, ppr: { chunkNodes: arm.chunkNodes, tripleWeights: arm.tripleWeights } }) } catch (e) { throw new Error('warmup failed: ' + q.id + ' ' + String(e)) }
          }
          const perQuery: { id: string; ms: number; iterations: number; chunkNodes: number; chunkNodesSkipped: boolean; chunksReturned: number }[] = []
          for (let qi = 0; qi < queries.length; qi++) {
            const q = queries[qi]!
            // rotate arm order by query
            const armNow = ARMS[(qi + ARMS.indexOf(arm)) % ARMS.length]!
            // Only time this arm for this query (rotation of the arm loop order is achieved below via outer query loop? keep simple sequential)
            void armNow
            const t0 = performance.now()
            let last: ReturnType<typeof searchLocal> | undefined
            for (let r = 0; r < reps; r++) last = searchLocal(built.store, q.question, { ...EDGE_OPTIONS, ppr: { chunkNodes: arm.chunkNodes, tripleWeights: arm.tripleWeights } })
            const ms = (performance.now() - t0) / reps
            assert.ok(last !== undefined)
            perQuery.push({ id: q.id, ms: round(ms, 3), iterations: last.meta.pprIterations ?? 0, chunkNodes: last.meta.pprChunkNodes ?? 0, chunkNodesSkipped: last.meta.pprChunkNodesSkipped === true, chunksReturned: last.chunks.length })
          }
          const msValues = perQuery.map(x => x.ms).sort((a, b) => a - b)
          armResults[arm.id] = {
            config: { chunkNodes: arm.chunkNodes, tripleWeights: arm.tripleWeights, chunkFusion: 'rrf', maxChunkNodesDefault: 5000 },
            latencyMs: { mean: round(mean(msValues), 3), p50: round(percentile(msValues, 0.5), 3), p95: round(percentile(msValues, 0.95), 3) },
            perQuery,
          }
        }
        const sizeOut = {
          targetChunks: size, chunks: built.chunkCount, sources: built.sourceCount,
          entities: counts.entities, relations: counts.relations, mentions: counts.mentions,
          replicas: built.replicas, dbBytes, dbMB: mb(dbBytes), buildMs: built.buildMs,
          memory: {
            rssMB: mb(after.rss), heapUsedMB: mb(after.heapUsed), externalMB: mb(after.external), arrayBuffersMB: mb(after.arrayBuffers),
            baselineRssMB: mb(before.rss), deltaRssMB: mb(after.rss - before.rss), deltaHeapUsedMB: mb(after.heapUsed - before.heapUsed),
          },
          arms: armResults,
        }
        results.push(sizeOut)
        console.log('size=' + size, 'chunks=' + built.chunkCount, 'entities=' + counts.entities, 'relations=' + counts.relations, 'mentions=' + counts.mentions, 'db=' + mb(dbBytes) + 'MB', 'build=' + built.buildMs + 'ms', 'rss=' + mb(after.rss) + 'MB')
        for (const arm of ARMS) {
          const ar = armResults[arm.id] as { latencyMs: { mean: number; p50: number; p95: number }; perQuery: { chunkNodes: number; iterations: number }[] }
          console.log('   ' + arm.id.padEnd(12) + ' mean=' + ar.latencyMs.mean + 'ms p50=' + ar.latencyMs.p50 + ' p95=' + ar.latencyMs.p95 + ' chunkNodes=' + ar.perQuery[0]!.chunkNodes + ' iterations=' + ar.perQuery[0]!.iterations)
        }
      } finally {
        built.store.close()
        for (const suffix of ['', '-wal', '-shm']) { try { rmSync(built.dbPath + suffix, { force: true }) } catch { /* ignore */ } }
      }
    }
    const out = {
      benchmark: 'large-kb-retrieval-scaling-v1',
      generatedAt: new Date().toISOString(),
      environment: { node: process.version, platform: platform(), release: release(), arch: arch(), cpu: [...new Set(cpus().map(c => c.model))], cores: cpus().length, exposedGc: (globalThis as { gc?: () => void }).gc !== undefined },
      base: { corpus: 'tests/eval/retrieval/corpus-real', baseChunks: baseChunks.length, baseEntities: graph.entities.length, basePrepMs: round(basePrep.baseBuildMs, 1), graph: 'real-graph.json replicated with per-replica R<n> entity suffix' },
      queries: queries.map(q => ({ id: q.id, bucket: q.bucket, question: q.question })),
      options: { ...EDGE_OPTIONS, warmup, reps },
      arms: ARMS.map(a => ({ id: a.id, chunkNodes: a.chunkNodes, tripleWeights: a.tripleWeights })),
      results,
    }
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n')
    console.log('wrote ' + outPath)
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
}

main()
