/**
 * Real-doc chunk-level gold benchmark for local retrieval (P1 audit follow-up).
 * Protocol: tests/eval/retrieval/PROTOCOL-REAL.md (locked before final arm run).
 * Corpus: frozen snapshot tests/eval/retrieval/corpus-real (real repo docs).
 * Run: pnpm run bench:real
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { cpus, arch, platform, release } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

import { chunkText, type ChunkResult } from '../../../src/core/chunker.ts'
import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../../../src/core/graphstore.ts'
import { searchLocal, type LocalOptions } from '../../../src/core/search.ts'
import { GraphRagError, normName } from '../../../src/core/types.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const CORPUS_DIR = join(HERE, 'corpus-real')
const GRAPH_FILE = join(HERE, 'real-graph.json')
const GOLD_FILE = join(HERE, 'real-gold.json')

interface GoldEvidence { key: string; quote: string }
interface GoldQuery {
  id: string; bucket: 'direct' | 'paraphrase' | 'multi_chunk' | 'negative'; answerable: boolean
  question: string; gold: string[]; evidence: GoldEvidence[]; rationale: string
}
interface GoldFile { version: number; name: string; frozenAt: string; corpus: string; annotation: string; queries: GoldQuery[] }
interface GraphEntitySpec { name: string; type: string; aliases: string[] }
interface TypedRelationSpec { src: string; dst: string; type: string; confidence: number; chunk: string; quote: string }
interface GraphFile {
  version: number; description: string; entities: GraphEntitySpec[]; typedRelations: TypedRelationSpec[]
  cooccurrence: { type: string; confidence: number; maxEntitiesPerChunk: number; maxPairsPerChunk: number; minSharedChunks: number }
}
interface Arm { id: 'legacy' | 'chunk-only' | 'triple-only' | 'full-append' | 'full'; chunkNodes: boolean; tripleWeights: boolean; fusion: 'rrf' | 'append' }
interface StoredChunk {
  key: string; relPath: string; sourceId: number; chunkId: number; chunk: ChunkResult
}
interface EntityMention { specIndex: number; start: number; end: number }

const BUCKETS = ['direct', 'paraphrase', 'multi_chunk'] as const
const ARMS: readonly Arm[] = [
  { id: 'legacy', chunkNodes: false, tripleWeights: false, fusion: 'append' },
  { id: 'chunk-only', chunkNodes: true, tripleWeights: false, fusion: 'append' },
  { id: 'triple-only', chunkNodes: false, tripleWeights: true, fusion: 'append' },
  { id: 'full-append', chunkNodes: true, tripleWeights: true, fusion: 'append' },
  { id: 'full', chunkNodes: true, tripleWeights: true, fusion: 'rrf' },
]
const CONTRASTS: readonly { name: string; a: Arm['id']; b: Arm['id'] }[] = [
  { name: 'full - legacy', a: 'full', b: 'legacy' },
  { name: 'full - full-append', a: 'full', b: 'full-append' },
  { name: 'full-append - legacy', a: 'full-append', b: 'legacy' },
  { name: 'chunk-only - legacy', a: 'chunk-only', b: 'legacy' },
  { name: 'triple-only - legacy', a: 'triple-only', b: 'legacy' },
  { name: 'full - chunk-only', a: 'full', b: 'chunk-only' },
  { name: 'full - triple-only', a: 'full', b: 'triple-only' },
]
const BASE_OPTIONS: LocalOptions = { topK: 15, chunkLimit: 5, chunkPerEntity: 2, maxTokens: 120_000 }
const BOOTSTRAP_SEED = 20261226
const BOOTSTRAP_RESAMPLES = 2000
const LATENCY_WARMUP = 2
const LATENCY_REPS = 20

const sha256 = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex')
const round = (v: number, digits: number): number => { const f = 10 ** digits; return Math.round(v * f) / f }
const mean = (a: readonly number[]): number => a.length === 0 ? 0 : a.reduce((x, y) => x + y, 0) / a.length
function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!
}
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function bootstrapCI(diffs: readonly number[], seed: number): [number, number] {
  const rand = mulberry32(seed)
  const n = diffs.length
  const samples: number[] = []
  for (let b = 0; b < BOOTSTRAP_RESAMPLES; b++) {
    let sum = 0
    for (let i = 0; i < n; i++) sum += diffs[Math.floor(rand() * n)]!
    samples.push(sum / n)
  }
  samples.sort((a, b) => a - b)
  return [round(samples[Math.floor(0.025 * BOOTSTRAP_RESAMPLES)]!, 6), round(samples[Math.max(0, Math.ceil(0.975 * BOOTSTRAP_RESAMPLES) - 1)]!, 6)]
}

function collectFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...collectFiles(p))
    else if (p.endsWith('.md')) out.push(p)
  }
  return out
}

interface BuiltBenchmark {
  store: SqliteGraphStore
  queries: GoldQuery[]
  manifest: { path: string; bytes: number; sha256: string }[]
  manifestSha: string
  corpusFixtureSha: string
  graphStats: Record<string, unknown>
  buildMs: number
}

export function buildBenchmark(): BuiltBenchmark {
  const t0 = performance.now()
  const graphRaw = readFileSync(GRAPH_FILE, 'utf8')
  const goldRaw = readFileSync(GOLD_FILE, 'utf8')
  const graph = JSON.parse(graphRaw) as GraphFile
  const gold = JSON.parse(goldRaw) as GoldFile
  const absFiles = collectFiles(CORPUS_DIR)
  const manifest = absFiles.map(abs => {
    const rel = relative(CORPUS_DIR, abs).split('\\').join('/')
    const buf = readFileSync(abs)
    return { path: rel, bytes: buf.length, sha256: sha256(buf) }
  }).sort((a, b) => a.path.localeCompare(b.path))
  const manifestSha = sha256(JSON.stringify(manifest))
  const corpusFixtureSha = sha256(JSON.stringify({ manifest, graph: sha256(graphRaw), gold: sha256(goldRaw) }))

  const store = new SqliteGraphStore(':memory:')
  const chunks: StoredChunk[] = []
  for (const abs of absFiles) {
    const rel = relative(CORPUS_DIR, abs).split('\\').join('/')
    const text = readFileSync(abs, 'utf8')
    const chunkResults = chunkText(rel, text)
    const src = store.upsertSource({
      path: rel, absPath: '/real-corpus/' + rel, contentHash: sha256(text),
      sizeBytes: Buffer.byteLength(text), mtimeMs: 1,
    })
    store.replaceChunks(src.id, chunkResults.map<ChunkInput>(c => ({
      ordinal: c.ordinal, startLine: c.startLine, endLine: c.endLine, startCol: c.startCol, endCol: c.endCol,
      text: c.text, tokenEst: c.tokenEst,
    })))
    const stored = store.getChunks(src.id)
    assert.equal(stored.length, chunkResults.length)
    for (let i = 0; i < chunkResults.length; i++) {
      const c = chunkResults[i]!
      chunks.push({ key: c.path + '#' + c.startLine + '-' + c.endLine, relPath: rel, sourceId: src.id, chunkId: stored[i]!.id, chunk: c })
    }
  }
  const chunkByKey = new Map(chunks.map(c => [c.key, c]))

  // Validate gold labels against frozen chunk keys and exact evidence quotes.
  const bucketCounts: Record<string, number> = {}
  for (const q of gold.queries) {
    bucketCounts[q.bucket] = (bucketCounts[q.bucket] ?? 0) + 1
    assert.equal(q.answerable, q.bucket !== 'negative', q.id + ' answerable/bucket mismatch')
    if (q.answerable) {
      assert.ok(q.gold.length > 0, q.id + ' positive without gold')
      assert.equal(new Set(q.gold).size, q.gold.length, q.id + ' duplicate gold')
      assert.ok(q.evidence.length > 0, q.id + ' positive without evidence')
    } else {
      assert.equal(q.gold.length, 0, q.id + ' negative has gold')
      assert.equal(q.evidence.length, 0, q.id + ' negative has evidence')
    }
    for (const k of q.gold) assert.ok(chunkByKey.has(k), q.id + ' missing gold key ' + k)
    for (const ev of q.evidence) {
      assert.ok(q.gold.includes(ev.key), q.id + ' evidence key not in gold')
      const c = chunkByKey.get(ev.key)
      assert.ok(c !== undefined && c.chunk.text.includes(ev.quote), q.id + ' evidence quote missing in ' + ev.key)
    }
  }
  assert.equal(gold.queries.length, 30)

  // Deterministic glossary graph: mentions from literal aliases, then aliases added to entity FTS.
  const mentionsByChunk = new Map<string, EntityMention[]>()
  const entityMentionChunks: number[] = graph.entities.map(() => 0)
  for (const c of chunks) {
    const lower = c.chunk.text.toLowerCase()
    const found: EntityMention[] = []
    graph.entities.forEach((e, ei) => {
      let best = -1; let len = 0
      for (const alias of e.aliases) {
        const idx = lower.indexOf(alias.toLowerCase())
        if (idx >= 0 && (best < 0 || idx < best)) { best = idx; len = alias.length }
      }
      if (best >= 0) { found.push({ specIndex: ei, start: best, end: best + len }); entityMentionChunks[ei] = (entityMentionChunks[ei] ?? 0) + 1 }
    })
    found.sort((a, b) => a.start - b.start || a.specIndex - b.specIndex)
    mentionsByChunk.set(c.key, found)
    const mentionedEntities = found.map(m => graph.entities[m.specIndex]!)
    store.applyExtraction({
      sourceId: c.sourceId, chunkId: c.chunkId,
      entities: mentionedEntities.map(e => ({ normName: normName(e.name), name: e.name, type: e.type as ExtractionDelta['entities'][number]['type'], description: null, confidence: 0.8 })),
      relations: [],
      mentions: found.map(m => ({ normName: normName(graph.entities[m.specIndex]!.name), spanStart: m.start, spanEnd: m.end })),
    })
  }
  graph.entities.forEach((e, i) => {
    assert.ok((entityMentionChunks[i] ?? 0) > 0, 'entity never mentioned: ' + e.name)
    const ent = store.getEntity(normName(e.name))
    if (ent === null) throw new Error('entity not created: ' + e.name)
    for (const alias of e.aliases) store.addAlias(ent.id, alias)
  })

  // Co-occurrence relates_to edges (weight = number of shared chunks, evidence = those chunks).
  const coPairs = new Map<string, { src: string; dst: string; chunks: StoredChunk[] }>()
  const co = graph.cooccurrence
  for (const c of chunks) {
    const found = [...(mentionsByChunk.get(c.key) ?? [])].sort((a, b) => a.specIndex - b.specIndex).slice(0, co.maxEntitiesPerChunk)
    let pairs = 0
    for (let i = 0; i < found.length && pairs < co.maxPairsPerChunk; i++) {
      for (let j = i + 1; j < found.length && pairs < co.maxPairsPerChunk; j++) {
        const a = graph.entities[found[i]!.specIndex]!; const b = graph.entities[found[j]!.specIndex]!
        const key = normName(a.name) + '\u0000' + normName(b.name)
        let rec = coPairs.get(key)
        if (rec === undefined) { rec = { src: normName(a.name), dst: normName(b.name), chunks: [] }; coPairs.set(key, rec) }
        rec.chunks.push(c)
        pairs++
      }
    }
  }
  let coPairsApplied = 0; let coEdgesApplied = 0
  for (const key of [...coPairs.keys()].sort()) {
    const rec = coPairs.get(key)!
    if (rec.chunks.length < co.minSharedChunks) continue
    coPairsApplied++
    for (const c of rec.chunks) {
      store.applyExtraction({
        sourceId: c.sourceId, chunkId: c.chunkId, entities: [], mentions: [],
        relations: [{ srcNorm: rec.src, dstNorm: rec.dst, type: co.type as ExtractionDelta['relations'][number]['type'], description: null, confidence: co.confidence }],
      })
      coEdgesApplied++
    }
  }

  // Curated typed relations with exact evidence quote validation.
  const typedApplied: number[] = []
  for (const r of graph.typedRelations) {
    assert.ok(store.getEntity(normName(r.src)) !== undefined, 'typed relation missing src: ' + r.src)
    assert.ok(store.getEntity(normName(r.dst)) !== undefined, 'typed relation missing dst: ' + r.dst)
    const c = chunkByKey.get(r.chunk)
    assert.ok(c !== undefined, 'typed relation missing chunk: ' + r.chunk)
    assert.ok(c.chunk.text.includes(r.quote), 'typed relation quote missing: ' + r.src + '->' + r.dst)
    store.applyExtraction({
      sourceId: c.sourceId, chunkId: c.chunkId, entities: [], mentions: [],
      relations: [{ srcNorm: normName(r.src), dstNorm: normName(r.dst), type: r.type as ExtractionDelta['relations'][number]['type'], description: null, confidence: r.confidence }],
    })
    typedApplied.push(1)
  }
  const counts = store.counts()
  const allRels = store.allRelations()
  const relationTypes: Record<string, number> = {}
  for (const r of allRels) relationTypes[r.type] = (relationTypes[r.type] ?? 0) + 1
  const graphStats = {
    chunks: chunks.length, entities: counts.entities, relations: counts.relations, mentions: counts.mentions,
    relationTypes, typedRelationsApplied: typedApplied.length, cooccurrencePairsApplied: coPairsApplied,
    cooccurrenceEdgesApplied: coEdgesApplied, entityMentionChunks,
    bucketCounts, buildMs: round(performance.now() - t0, 2),
  }
  return { store, queries: gold.queries, manifest, manifestSha, corpusFixtureSha, graphStats, buildMs: round(performance.now() - t0, 2) }
}

interface QueryRun {
  answerable: boolean
  bucket: string
  abstained: boolean
  firstRank: number | null
  goldRanks: number[]
  hitAt1: boolean
  hitAt3: boolean
  hitAt5: boolean
  recallAt5: number
  ndcgAt5: number
  mrrAt10: number
  chunksReturned: number
  pprIterations: number
  pprChunkNodes: number
  relationsFiltered: number
  relationsDownweighted: number
}

function runOne(store: SqliteGraphStore, q: GoldQuery, arm: Arm): QueryRun {
  const base: QueryRun = {
    answerable: q.answerable, bucket: q.bucket, abstained: false, firstRank: null, goldRanks: [],
    hitAt1: false, hitAt3: false, hitAt5: false, recallAt5: 0, ndcgAt5: 0, mrrAt10: 0,
    chunksReturned: 0, pprIterations: 0, pprChunkNodes: 0, relationsFiltered: 0, relationsDownweighted: 0,
  }
  let pack
  try {
    pack = searchLocal(store, q.question, { ...BASE_OPTIONS, chunkFusion: arm.fusion, ppr: { chunkNodes: arm.chunkNodes, tripleWeights: arm.tripleWeights } })
  } catch (e) {
    if (e instanceof GraphRagError && e.code === 'NO_SEED') return { ...base, abstained: true }
    throw e
  }
  const keys = pack.chunks.map(c => c.path + '#' + c.lines)
  const meta = {
    chunksReturned: pack.chunks.length,
    pprIterations: pack.meta.pprIterations ?? 0,
    pprChunkNodes: pack.meta.pprChunkNodes ?? 0,
    relationsFiltered: pack.meta.relationsFiltered ?? 0,
    relationsDownweighted: pack.meta.relationsDownweighted ?? 0,
  }
  if (!q.answerable) return { ...base, ...meta }
  const ranks: number[] = []
  let hitsTop5 = 0
  for (const g of q.gold) {
    const idx = keys.indexOf(g)
    if (idx >= 0) { const r = idx + 1; ranks.push(r); if (r <= 5) hitsTop5++ }
  }
  ranks.sort((a, b) => a - b)
  const first = ranks.length > 0 ? ranks[0]! : null
  const goldSet = new Set(q.gold)
  let dcg = 0
  for (let i = 0; i < Math.min(5, keys.length); i++) if (goldSet.has(keys[i]!)) dcg += 1 / Math.log2(i + 2)
  let idcg = 0
  for (let r = 1; r <= Math.min(5, q.gold.length); r++) idcg += 1 / Math.log2(r + 1)
  return {
    ...base, ...meta, goldRanks: ranks, firstRank: first,
    mrrAt10: first !== null && first <= 10 ? 1 / first : 0,
    hitAt1: first === 1,
    hitAt3: first !== null && first <= 3,
    hitAt5: first !== null && first <= 5,
    recallAt5: hitsTop5 / q.gold.length,
    ndcgAt5: idcg > 0 ? dcg / idcg : 0,
  }
}

interface LatencyStats { mean: number; p50: number; p95: number }

function summarizeAnswerable(rows: readonly QueryRun[], latencyMap: ReadonlyMap<string, number>, qids: readonly string[]): Record<string, unknown> {
  const lats = qids.map(id => latencyMap.get(id)!).sort((a, b) => a - b)
  return {
    n: rows.length,
    mrrAt10: round(mean(rows.map(r => r.mrrAt10)), 6),
    recallAt5: round(mean(rows.map(r => r.recallAt5)), 6),
    hitAt1: round(rows.filter(r => r.hitAt1).length / rows.length, 6),
    hitAt3: round(rows.filter(r => r.hitAt3).length / rows.length, 6),
    hitAt5: round(rows.filter(r => r.hitAt5).length / rows.length, 6),
    ndcgAt5: round(mean(rows.map(r => r.ndcgAt5)), 6),
    abstained: rows.filter(r => r.abstained).length,
    meanChunksReturned: round(mean(rows.map(r => r.chunksReturned)), 3),
    meanPprIterations: round(mean(rows.map(r => r.pprIterations)), 3),
    meanPprChunkNodes: round(mean(rows.map(r => r.pprChunkNodes)), 3),
    meanRelationsFiltered: round(mean(rows.map(r => r.relationsFiltered)), 3),
    meanRelationsDownweighted: round(mean(rows.map(r => r.relationsDownweighted)), 3),
    latencyMs: { mean: round(mean(lats), 4), p50: round(percentile(lats, 0.5), 4), p95: round(percentile(lats, 0.95), 4) },
  }
}

function main(): void {
  const b = buildBenchmark()
  const { store, queries, manifest, manifestSha, corpusFixtureSha, graphStats } = b
  try {
    const results: Record<string, Map<string, QueryRun>> = {}
    for (const arm of ARMS) {
      const m = new Map<string, QueryRun>()
      for (const q of queries) m.set(q.id, runOne(store, q, arm))
      results[arm.id] = m
    }
    for (let w = 0; w < LATENCY_WARMUP; w++) for (const arm of ARMS) for (const q of queries) runOne(store, q, arm)
    const latency: Record<string, Map<string, number>> = {}
    for (const arm of ARMS) latency[arm.id] = new Map()
    for (let qi = 0; qi < queries.length; qi++) {
      const q = queries[qi]!
      for (let o = 0; o < ARMS.length; o++) {
        const arm = ARMS[(qi + o) % ARMS.length]!
        const t0 = performance.now()
        for (let r = 0; r < LATENCY_REPS; r++) runOne(store, q, arm)
        latency[arm.id]!.set(q.id, (performance.now() - t0) / LATENCY_REPS)
      }
    }

    const positiveIds = queries.filter(q => q.answerable).map(q => q.id)
    const negativeIds = queries.filter(q => !q.answerable).map(q => q.id)
    const armsOut: Record<string, unknown> = {}
    for (const arm of ARMS) {
      const m = results[arm.id]!
      const rows = queries.filter(q => q.answerable).map(q => m.get(q.id)!)
      const byBucket: Record<string, unknown> = {}
      for (const bucket of BUCKETS) {
        const qs = queries.filter(q => q.answerable && q.bucket === bucket)
        byBucket[bucket] = summarizeAnswerable(qs.map(q => m.get(q.id)!), latency[arm.id]!, qs.map(q => q.id))
      }
      const neg = queries.filter(q => !q.answerable).map(q => m.get(q.id)!)
      const allLats = queries.map(q => latency[arm.id]!.get(q.id)!).sort((a, b) => a - b)
      armsOut[arm.id] = {
        config: { chunkNodes: arm.chunkNodes, tripleWeights: arm.tripleWeights, chunkFusion: arm.fusion },
        answerable: summarizeAnswerable(rows, latency[arm.id]!, positiveIds),
        byBucket,
        negative: {
          n: neg.length,
          abstained: neg.filter(r => r.abstained).length,
          abstainRate: round(neg.filter(r => r.abstained).length / neg.length, 6),
          returnedCandidates: neg.length - neg.filter(r => r.abstained).length,
          meanReturnedChunks: round(mean(neg.map(r => r.chunksReturned)), 3),
        },
        allQueriesLatencyMs: { mean: round(mean(allLats), 4), p50: round(percentile(allLats, 0.5), 4), p95: round(percentile(allLats, 0.95), 4) },
      }
    }

    const contrastsOut: Record<string, unknown> = {}
    for (const c of CONTRASTS) {
      const ra = results[c.a]!; const rb = results[c.b]!
      const pos = queries.filter(q => q.answerable)
      const mrrDiffs = pos.map(q => ra.get(q.id)!.mrrAt10 - rb.get(q.id)!.mrrAt10)
      const recallDiffs = pos.map(q => ra.get(q.id)!.recallAt5 - rb.get(q.id)!.recallAt5)
      const byBucket: Record<string, number> = {}
      for (const bucket of BUCKETS) {
        const qs = pos.filter(q => q.bucket === bucket)
        byBucket[bucket] = round(mean(qs.map(q => ra.get(q.id)!.mrrAt10 - rb.get(q.id)!.mrrAt10)), 6)
      }
      contrastsOut[c.name] = {
        a: c.a, b: c.b,
        mrrAt10Diff: round(mean(mrrDiffs), 6),
        mrrAt10CI95: bootstrapCI(mrrDiffs, BOOTSTRAP_SEED),
        recallAt5Diff: round(mean(recallDiffs), 6),
        recallAt5CI95: bootstrapCI(recallDiffs, BOOTSTRAP_SEED),
        perQueryMrr: { wins: mrrDiffs.filter(d => d > 0).length, ties: mrrDiffs.filter(d => d === 0).length, losses: mrrDiffs.filter(d => d < 0).length },
        byBucketMrrAt10Diff: byBucket,
      }
    }

    const out = {
      benchmark: 'real-corpus-chunk-gold-v1',
      generatedAt: new Date().toISOString(),
      environment: { node: process.version, platform: platform(), release: release(), arch: arch(), cpu: [...new Set(cpus().map(c => c.model))], cores: cpus().length },
      protocol: { path: 'tests/eval/retrieval/PROTOCOL-REAL.md', primaryMetrics: ['MRR@10', 'Recall@5'], bootstrapResamples: BOOTSTRAP_RESAMPLES, bootstrapSeed: BOOTSTRAP_SEED, latency: { warmup: LATENCY_WARMUP, reps: LATENCY_REPS } },
      corpus: {
        kind: 'frozen-real-repo-docs', dir: 'tests/eval/retrieval/corpus-real', files: manifest.length, bytes: manifest.reduce((a, f) => a + f.bytes, 0),
        chunks: graphStats.chunks, manifestSha, fixtureSha: corpusFixtureSha, manifest,
      },
      graph: { kind: 'deterministic-curated-glossary+cooccurrence+typed (not LLM-extracted)', file: 'tests/eval/retrieval/real-graph.json', sha256: sha256(readFileSync(GRAPH_FILE, 'utf8')), ...graphStats },
      gold: { file: 'tests/eval/retrieval/real-gold.json', sha256: sha256(readFileSync(GOLD_FILE, 'utf8')), total: queries.length, answerable: positiveIds.length, negative: negativeIds.length, buckets: { direct: 10, paraphrase: 8, multi_chunk: 6 } },
      options: { ...BASE_OPTIONS, arms: ARMS.map(a => ({ id: a.id, chunkNodes: a.chunkNodes, tripleWeights: a.tripleWeights, chunkFusion: a.fusion })) },
      arms: armsOut,
      contrasts: contrastsOut,
      queries: queries.map(q => ({
        id: q.id, bucket: q.bucket, answerable: q.answerable, question: q.question, gold: q.gold,
        results: Object.fromEntries(ARMS.map(arm => [arm.id, results[arm.id]!.get(q.id)!])),
      })),
    }
    const outArgIdx = process.argv.indexOf('--out')
    const outPath = outArgIdx >= 0 && process.argv[outArgIdx + 1] ? resolve(process.argv[outArgIdx + 1]!) : join(HERE, 'results', 'real-corpus-gold.json')
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n')

    console.log('real-doc chunk-gold benchmark (n=30: 24 answerable + 6 negative; 113 chunks)')
    console.log('manifestSha=' + manifestSha + ' fixtureSha=' + corpusFixtureSha)
    console.log('graph=' + JSON.stringify({ ...graphStats, entityMentionChunks: undefined }))
    console.log('arm           MRR@10  Recall@5  Hit@1  Hit@3  Hit@5  NDCG@5  abstNeg  latMean  latP50  latP95  chunkNodes  filtered  downwt')
    for (const arm of ARMS) {
      const a = armsOut[arm.id] as { answerable: Record<string, number | { mean: number; p50: number; p95: number }>; negative: { abstained: number } }
      const s = a.answerable
      const lat = s.latencyMs as { mean: number; p50: number; p95: number }
      console.log([
        arm.id.padEnd(13), String(s.mrrAt10), String(s.recallAt5), String(s.hitAt1), String(s.hitAt3), String(s.hitAt5), String(s.ndcgAt5),
        a.negative.abstained + '/6', String(lat.mean), String(lat.p50), String(lat.p95), String(s.meanPprChunkNodes), String(s.meanRelationsFiltered), String(s.meanRelationsDownweighted),
      ].join('  '))
    }
    console.log('by bucket (MRR@10 / Recall@5 / Hit@5):')
    for (const bucket of BUCKETS) {
      console.log('  ' + bucket.padEnd(12) + ARMS.map(arm => {
        const x = (armsOut[arm.id] as { byBucket: Record<string, Record<string, number>> }).byBucket[bucket]!
        return arm.id + '=' + x.mrrAt10 + '/' + x.recallAt5 + '/' + x.hitAt5
      }).join('  '))
    }
    console.log('contrasts:')
    for (const c of CONTRASTS) {
      const x = contrastsOut[c.name] as { mrrAt10Diff: number; recallAt5Diff: number; perQueryMrr: { wins: number; ties: number; losses: number } }
      console.log('  ' + c.name.padEnd(22) + ' dMRR=' + x.mrrAt10Diff + ' dRecall5=' + x.recallAt5Diff + ' W/T/L=' + x.perQueryMrr.wins + '/' + x.perQueryMrr.ties + '/' + x.perQueryMrr.losses)
    }
    console.log('wrote ' + outPath)
  } finally {
    store.close()
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
