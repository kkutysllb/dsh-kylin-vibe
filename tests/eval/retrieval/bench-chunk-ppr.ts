/**
 * Retrieval ablation benchmark for P1 chunk-node PPR + triple filtering.
 * Protocol: tests/eval/retrieval/PROTOCOL.md (locked before final run).
 * Deterministic in-memory fixture; zero LLM calls. Run: pnpm run bench:retrieval
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, arch, platform, release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

import { computeMentions } from '../../../src/core/extractor.ts'
import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../../../src/core/graphstore.ts'
import { searchLocal, type LocalOptions } from '../../../src/core/search.ts'
import { GraphRagError } from '../../../src/core/types.ts'

type Family = 'alias-co-mention' | 'generic-relates-to' | 'excluded-edge' | 'multi-hop-co-mention'
type RelationSpec = Omit<ExtractionDelta['relations'][number], 'description'> & { readonly description?: string | null }

interface Doc {
  readonly path: string
  readonly text: string
  readonly sourceId: number
  readonly chunkId: number
}

interface QueryCase {
  readonly id: string
  readonly family: Family
  readonly question: string
  readonly gold: string
}

interface Arm {
  readonly id: 'legacy' | 'chunk-only' | 'triple-only' | 'full-append' | 'full'
  readonly label: string
  readonly chunkNodes: boolean
  readonly tripleWeights: boolean
  readonly fusion: 'rrf' | 'append'
}

const FAMILIES: readonly Family[] = ['alias-co-mention', 'generic-relates-to', 'excluded-edge', 'multi-hop-co-mention']
const PER_FAMILY = 10
const BASE_OPTIONS: LocalOptions = { topK: 15, chunkLimit: 5, chunkPerEntity: 2, maxTokens: 120_000 }
const ARMS: readonly Arm[] = [
  { id: 'legacy', label: 'legacy (实体图 PPR；无 chunk 节点 / 无三元组权重；append)', chunkNodes: false, tripleWeights: false, fusion: 'append' },
  { id: 'chunk-only', label: 'chunk-only (chunk 节点开 / 三元组权重关；append)', chunkNodes: true, tripleWeights: false, fusion: 'append' },
  { id: 'triple-only', label: 'triple-only (chunk 节点关 / 三元组权重开；append)', chunkNodes: false, tripleWeights: true, fusion: 'append' },
  { id: 'full-append', label: 'full-append (chunk 节点开 / 三元组权重开；旧 append 融合)', chunkNodes: true, tripleWeights: true, fusion: 'append' },
  { id: 'full', label: 'full (chunk 节点开 / 三元组权重开；RRF 融合；当前默认)', chunkNodes: true, tripleWeights: true, fusion: 'rrf' },
]
const CONTRASTS: readonly { name: string; a: Arm['id']; b: Arm['id'] }[] = [
  { name: 'full - legacy', a: 'full', b: 'legacy' },
  { name: 'chunk-only - legacy', a: 'chunk-only', b: 'legacy' },
  { name: 'triple-only - legacy', a: 'triple-only', b: 'legacy' },
  { name: 'full - chunk-only', a: 'full', b: 'chunk-only' },
  { name: 'full - triple-only', a: 'full', b: 'triple-only' },
  { name: 'full - full-append', a: 'full', b: 'full-append' },
  { name: 'full-append - legacy', a: 'full-append', b: 'legacy' },
]
const BOOTSTRAP_SEED = 20261226
const BOOTSTRAP_RESAMPLES = 2000
const LATENCY_WARMUP = 2
const LATENCY_REPS = 20

const norm = (s: string): string => s.toLowerCase()
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
const round = (v: number, digits: number): number => {
  const f = 10 ** digits
  return Math.round(v * f) / f
}

function makeDoc(store: SqliteGraphStore, docs: Doc[], path: string, text: string): Doc {
  assert.equal(docs.some(d => d.path === path), false, 'duplicate fixture path ' + path)
  const src = store.upsertSource({
    path, absPath: '/bench/' + path, contentHash: sha256(text).slice(0, 16),
    sizeBytes: Buffer.byteLength(text), mtimeMs: 1,
  })
  const chunk: ChunkInput = {
    ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: text.length, text,
    tokenEst: Math.max(1, Math.ceil(text.length / 2)),
  }
  store.replaceChunks(src.id, [chunk])
  const chunkId = store.getChunks(src.id)[0]!.id
  const doc: Doc = { path, text, sourceId: src.id, chunkId }
  docs.push(doc)
  return doc
}

function extract(
  store: SqliteGraphStore, doc: Doc,
  entities: readonly string[], relations: readonly RelationSpec[] = [], mentionNames: readonly string[] = [],
): void {
  store.applyExtraction({
    sourceId: doc.sourceId,
    chunkId: doc.chunkId,
    entities: entities.map(name => ({ normName: norm(name), name, type: 'module' as const, description: null, confidence: 0.8 })),
    relations: relations.map(r => ({ srcNorm: norm(r.srcNorm), dstNorm: norm(r.dstNorm), type: r.type, description: r.description ?? null, confidence: r.confidence })),
    mentions: mentionNames.length === 0 ? [] : computeMentions(doc.text, mentionNames),
  })
}

function buildFixture(): { store: SqliteGraphStore; docs: Doc[]; queries: QueryCase[]; fixtureHash: string; buildMs: number; counts: Record<string, number> } {
  const started = performance.now()
  const store = new SqliteGraphStore(':memory:')
  const docs: Doc[] = []
  const queries: QueryCase[] = []

  for (let n = 1; n <= PER_FAMILY; n++) {
    const pad = String(n).padStart(2, '0')

    // ── F1 alias-co-mention：别名只命中实体种子；gold 共现种子+伙伴 ──
    {
      const seed = 'AliasSeed' + pad
      const partner = 'AliasPartner' + pad
      const alias = 'hiddenalias' + pad.toLowerCase()
      for (let k = 1; k <= 2; k++) {
        const d = makeDoc(store, docs, 'f1-noise-' + pad + '-' + k + '.md', seed + ' 的背景记录与噪声说明编号 ' + k + '。')
        extract(store, d, [seed], [], [seed])
      }
      const goldPath = 'f1-gold-' + pad + '.md'
      const g = makeDoc(store, docs, goldPath, seed + ' 与 ' + partner + ' 联合方案：共同成立交付检查点。')
      extract(store, g, [seed, partner], [], [seed, partner])
      const seedId = store.getEntity(norm(seed))!.id
      assert.equal(store.addAlias(seedId, alias).changed, true)
      queries.push({ id: 'alias-' + pad, family: 'alias-co-mention', question: alias, gold: goldPath })
    }

    // ── F2 generic-relates-to：3 个泛化邻居各权重 3；1 个具体 uses 核心 ──
    {
      const seed = 'NoiseSeed' + pad
      const core = 'NoiseCore' + pad
      const generics = ['A', 'B', 'C'].map(x => 'NoiseGeneric' + x + pad)
      for (let gi = 0; gi < generics.length; gi++) {
        const gen = generics[gi]!
        const first = makeDoc(store, docs, 'f2-noise-' + gi + '-' + pad + '-1.md', gen + ' 的泛化备注记录编号 1。')
        extract(store, first, gi === 0 ? [seed, gen] : [gen], [], [gen])
        // 追加两条同向 relates_to 证据（weight -> 3，conf 保持 0.9）
        for (let rep = 0; rep < 2; rep++) {
          extract(store, first, [], [{ srcNorm: norm(seed), dstNorm: norm(gen), type: 'relates_to', confidence: 0.9 }], [])
        }
        const second = makeDoc(store, docs, 'f2-noise-' + gi + '-' + pad + '-2.md', gen + ' 的泛化备注记录编号 2。')
        extract(store, second, [gen], [], [gen])
      }
      const goldPath = 'f2-gold-' + pad + '.md'
      const gold = makeDoc(store, docs, goldPath, core + ' 的关键处理实现记录。')
      extract(store, gold, [core], [{ srcNorm: norm(seed), dstNorm: norm(core), type: 'uses', confidence: 0.8 }], [core])
      queries.push({ id: 'generic-' + pad, family: 'generic-relates-to', question: seed, gold: goldPath })
    }

    // ── F3 excluded-edge：3 个被排除的高权重错误邻居；1 个有效正确邻居 ──
    {
      const seed = 'ExcludeSeed' + pad
      const right = 'ExcludeRight' + pad
      const wrongs = ['A', 'B', 'C'].map(x => 'ExcludeWrong' + x + pad)
      for (let wi = 0; wi < wrongs.length; wi++) {
        const wrong = wrongs[wi]!
        const first = makeDoc(store, docs, 'f3-noise-' + wi + '-' + pad + '-1.md', wrong + ' 的早期错误关联记录编号 1。')
        extract(store, first, wi === 0 ? [seed, wrong] : [wrong], [], [wrong])
        for (let rep = 0; rep < 2; rep++) {
          extract(store, first, [], [{ srcNorm: norm(seed), dstNorm: norm(wrong), type: 'uses', confidence: 0.8 }], [])
        }
        const second = makeDoc(store, docs, 'f3-noise-' + wi + '-' + pad + '-2.md', wrong + ' 的早期错误关联记录编号 2。')
        extract(store, second, [wrong], [], [wrong])
      }
      const rightGoldPath = 'f3-gold-' + pad + '.md'
      const gold = makeDoc(store, docs, rightGoldPath, right + ' 的受控处理实现记录。')
      extract(store, gold, [right], [{ srcNorm: norm(seed), dstNorm: norm(right), type: 'uses', confidence: 0.8 }], [right])
      const seedId = store.getEntity(norm(seed))!.id
      for (const wrong of wrongs) {
        const wrongId = store.getEntity(norm(wrong))!.id
        const rel = store.allRelations().find(r => r.srcId === seedId && r.dstId === wrongId && r.type === 'uses')
        assert.ok(rel !== undefined, 'excluded relation must exist')
        store.excludeRelation(rel.id)
      }
      queries.push({ id: 'excluded-' + pad, family: 'excluded-edge', question: seed, gold: rightGoldPath })
    }

    // ── F4 multi-hop-co-mention：种子→bridge→leaf；3 条 aux 分支噪声；gold 共现 bridge+leaf ──
    {
      const seed = 'HopSeed' + pad
      const bridge = 'HopBridge' + pad
      const leaf = 'HopLeaf' + pad
      const auxes = ['A', 'B', 'C'].map(x => 'HopAux' + x + pad)
      const all = [seed, bridge, leaf, ...auxes]
      const bridgeDocs: Doc[] = []
      for (let k = 1; k <= 2; k++) {
        const d = makeDoc(store, docs, 'f4-bridge-' + pad + '-' + k + '.md', bridge + ' 的桥接普通记录编号 ' + k + '。')
        if (k === 1) {
          extract(store, d, all, [
            { srcNorm: norm(seed), dstNorm: norm(bridge), type: 'uses', confidence: 0.8 },
            { srcNorm: norm(bridge), dstNorm: norm(leaf), type: 'calls', confidence: 0.2 },
            ...auxes.map(aux => ({ srcNorm: norm(seed), dstNorm: norm(aux), type: 'uses' as const, confidence: 0.8 })),
          ], [bridge])
        } else {
          extract(store, d, [bridge], [], [bridge])
        }
        bridgeDocs.push(d)
      }
      for (let ai = 0; ai < auxes.length; ai++) {
        const aux = auxes[ai]!
        for (let k = 1; k <= 2; k++) {
          const d = makeDoc(store, docs, 'f4-aux-' + ai + '-' + pad + '-' + k + '.md', aux + ' 的支路普通记录编号 ' + k + '。')
          extract(store, d, [aux], [], [aux])
        }
      }
      const goldPath = 'f4-gold-' + pad + '.md'
      const gold = makeDoc(store, docs, goldPath, bridge + ' 与 ' + leaf + ' 联合验证记录：形成跨跳证据。')
      extract(store, gold, [bridge, leaf], [], [bridge, leaf])
      queries.push({ id: 'multihop-' + pad, family: 'multi-hop-co-mention', question: seed, gold: goldPath })
    }
  }

  assert.equal(queries.length, FAMILIES.length * PER_FAMILY)
  for (const q of queries) assert.ok(docs.some(d => d.path === q.gold), 'gold path missing: ' + q.gold)
  const fixtureHash = sha256(JSON.stringify({ docs: docs.map(d => ({ path: d.path, text: d.text })), queries }))
  const c = store.counts()
  const counts = { sources: c.sources, chunks: c.chunks, entities: c.entities, relations: c.relations, mentions: c.mentions }
  return { store, docs, queries, fixtureHash, buildMs: round(performance.now() - started, 2), counts }
}

interface RunDetail {
  rank: number | null
  failed: boolean
  chunksReturned: number
  pprIterations: number
  pprChunkNodes: number
  relationsFiltered: number
  relationsDownweighted: number
}

function runOne(store: SqliteGraphStore, q: QueryCase, arm: Arm): RunDetail {
  try {
    const pack = searchLocal(store, q.question, {
      ...BASE_OPTIONS,
      chunkFusion: arm.fusion,
      ppr: { chunkNodes: arm.chunkNodes, tripleWeights: arm.tripleWeights },
    })
    const idx = pack.chunks.findIndex(c => c.path === q.gold)
    return {
      rank: idx >= 0 ? idx + 1 : null,
      failed: false,
      chunksReturned: pack.chunks.length,
      pprIterations: pack.meta.pprIterations ?? 0,
      pprChunkNodes: pack.meta.pprChunkNodes ?? 0,
      relationsFiltered: pack.meta.relationsFiltered ?? 0,
      relationsDownweighted: pack.meta.relationsDownweighted ?? 0,
    }
  } catch (e) {
    if (e instanceof GraphRagError && e.code === 'NO_SEED') {
      return { rank: null, failed: true, chunksReturned: 0, pprIterations: 0, pprChunkNodes: 0, relationsFiltered: 0, relationsDownweighted: 0 }
    }
    throw e
  }
}

const mrrAt10 = (r: number | null): number => r !== null && r >= 1 && r <= 10 ? 1 / r : 0
const hitAt = (r: number | null, k: number): number => r !== null && r <= k ? 1 : 0
const ndcgAt5 = (r: number | null): number => r !== null && r <= 5 ? 1 / Math.log2(r + 1) : 0

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[idx]!
}

interface Summary {
  n: number
  mrrAt10: number
  hitAt1: number
  hitAt3: number
  hitAt5: number
  ndcgAt5: number
  noSeed: number
  meanChunksReturned: number
  meanPprIterations: number
  meanPprChunkNodes: number
  meanRelationsFiltered: number
  meanRelationsDownweighted: number
  latencyMs: { mean: number; p50: number; p95: number }
}

function summarize(queries: readonly QueryCase[], runs: ReadonlyMap<string, RunDetail>, latencyByQuery: ReadonlyMap<string, number>): Summary {
  const rows = queries.map(q => runs.get(q.id)!)
  const lats = queries.map(q => latencyByQuery.get(q.id)!).sort((a, b) => a - b)
  return {
    n: queries.length,
    mrrAt10: round(mean(rows.map(r => mrrAt10(r.rank))), 6),
    hitAt1: round(mean(rows.map(r => hitAt(r.rank, 1))), 6),
    hitAt3: round(mean(rows.map(r => hitAt(r.rank, 3))), 6),
    hitAt5: round(mean(rows.map(r => hitAt(r.rank, 5))), 6),
    ndcgAt5: round(mean(rows.map(r => ndcgAt5(r.rank))), 6),
    noSeed: rows.filter(r => r.failed).length,
    meanChunksReturned: round(mean(rows.map(r => r.chunksReturned)), 3),
    meanPprIterations: round(mean(rows.map(r => r.pprIterations)), 3),
    meanPprChunkNodes: round(mean(rows.map(r => r.pprChunkNodes)), 3),
    meanRelationsFiltered: round(mean(rows.map(r => r.relationsFiltered)), 3),
    meanRelationsDownweighted: round(mean(rows.map(r => r.relationsDownweighted)), 3),
    latencyMs: {
      mean: round(mean(lats), 4),
      p50: round(percentile(lats, 0.5), 4),
      p95: round(percentile(lats, 0.95), 4),
    },
  }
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
  const means: number[] = []
  for (let b = 0; b < BOOTSTRAP_RESAMPLES; b++) {
    let sum = 0
    for (let i = 0; i < n; i++) sum += diffs[Math.floor(rand() * n)]!
    means.push(sum / n)
  }
  means.sort((a, b) => a - b)
  const lo = Math.floor(0.025 * BOOTSTRAP_RESAMPLES)
  const hi = Math.min(BOOTSTRAP_RESAMPLES - 1, Math.ceil(0.975 * BOOTSTRAP_RESAMPLES) - 1)
  return [round(means[lo]!, 6), round(means[hi]!, 6)]
}

function main(): void {
  const fixture = buildFixture()
  const { store, docs, queries, fixtureHash, counts } = fixture
  try {
    const results: Record<string, Map<string, RunDetail>> = {}
    for (const arm of ARMS) {
      const m = new Map<string, RunDetail>()
      for (const q of queries) m.set(q.id, runOne(store, q, arm))
      results[arm.id] = m
    }

    // Warm all arms/queries before timing to stabilize JIT.
    for (let w = 0; w < LATENCY_WARMUP; w++) {
      for (const arm of ARMS) for (const q of queries) runOne(store, q, arm)
    }
    const latencyByArm: Record<string, Map<string, number>> = {}
    for (const arm of ARMS) latencyByArm[arm.id] = new Map()
    // Rotate arm order by query to reduce order/JIT bias.
    for (let qi = 0; qi < queries.length; qi++) {
      const q = queries[qi]!
      for (let o = 0; o < ARMS.length; o++) {
        const arm = ARMS[(qi + o) % ARMS.length]!
        const t0 = performance.now()
        for (let r = 0; r < LATENCY_REPS; r++) runOne(store, q, arm)
        const elapsed = performance.now() - t0
        latencyByArm[arm.id]!.set(q.id, elapsed / LATENCY_REPS)
      }
    }

    const armsOut: Record<string, {
      label: string; config: { chunkNodes: boolean; tripleWeights: boolean };
      overall: Summary; byFamily: Record<string, Summary>
    }> = {}
    for (const arm of ARMS) {
      const runs = results[arm.id]!
      const lat = latencyByArm[arm.id]!
      const byFamily: Record<string, Summary> = {}
      for (const fam of FAMILIES) byFamily[fam] = summarize(queries.filter(q => q.family === fam), runs, lat)
      armsOut[arm.id] = {
        label: arm.label,
        config: { chunkNodes: arm.chunkNodes, tripleWeights: arm.tripleWeights },
        overall: summarize(queries, runs, lat),
        byFamily,
      }
    }

    const contrastsOut: Record<string, unknown> = {}
    for (const c of CONTRASTS) {
      const ra = results[c.a]!
      const rb = results[c.b]!
      const mrrDiffs = queries.map(q => mrrAt10(ra.get(q.id)!.rank) - mrrAt10(rb.get(q.id)!.rank))
      const hit5Diffs = queries.map(q => hitAt(ra.get(q.id)!.rank, 5) - hitAt(rb.get(q.id)!.rank, 5))
      const perFamily: Record<string, number> = {}
      for (const fam of FAMILIES) {
        const fq = queries.filter(q => q.family === fam)
        perFamily[fam] = round(mean(fq.map(q => mrrAt10(ra.get(q.id)!.rank) - mrrAt10(rb.get(q.id)!.rank))), 6)
      }
      contrastsOut[c.name] = {
        a: c.a, b: c.b,
        mrrAt10Diff: round(mean(mrrDiffs), 6),
        mrrAt10CI95: bootstrapCI(mrrDiffs, BOOTSTRAP_SEED),
        hitAt5Diff: round(mean(hit5Diffs), 6),
        hitAt5CI95: bootstrapCI(hit5Diffs, BOOTSTRAP_SEED),
        perQuery: {
          wins: mrrDiffs.filter(d => d > 0).length,
          ties: mrrDiffs.filter(d => d === 0).length,
          losses: mrrDiffs.filter(d => d < 0).length,
        },
        byFamilyMrrAt10Diff: perFamily,
      }
    }

    const queryOut = queries.map(q => ({
      id: q.id, family: q.family, question: q.question, gold: q.gold,
      results: Object.fromEntries(ARMS.map(arm => [arm.id, results[arm.id]!.get(q.id)!])),
    }))

    const out = {
      benchmark: 'chunk-node-ppr-and-triple-filter-v1',
      generatedAt: new Date().toISOString(),
      environment: {
        node: process.version, platform: platform(), release: release(), arch: arch(),
        cpu: [...new Set(cpus().map(c => c.model))], cores: cpus().length,
      },
      protocol: {
        path: 'tests/eval/retrieval/PROTOCOL.md',
        primaryMetric: 'MRR@10',
        perFamily: PER_FAMILY,
        bootstrapResamples: BOOTSTRAP_RESAMPLES,
        bootstrapSeed: BOOTSTRAP_SEED,
        latency: { warmup: LATENCY_WARMUP, reps: LATENCY_REPS },
      },
      fixture: {
        kind: 'synthetic-controlled-deterministic', queries: queries.length, families: FAMILIES,
        sourceDocs: docs.length, ...counts, buildMs: fixture.buildMs, sha256: fixtureHash,
      },
      options: { ...BASE_OPTIONS, arms: ARMS.map(a => ({ id: a.id, chunkNodes: a.chunkNodes, tripleWeights: a.tripleWeights, chunkFusion: a.fusion })) },
      arms: armsOut,
      contrasts: contrastsOut,
      queries: queryOut,
    }

    const scriptDir = dirname(fileURLToPath(import.meta.url))
    const defaultOut = join(scriptDir, 'results', 'chunk-ppr-bench.json')
    const outArgIdx = process.argv.indexOf('--out')
    const outPath = outArgIdx >= 0 && process.argv[outArgIdx + 1] ? resolve(process.argv[outArgIdx + 1]!) : defaultOut
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n')

    console.log('chunk-node PPR + triple-filter retrieval benchmark (synthetic controlled, n=' + queries.length + ')')
    console.log('fixture: ' + JSON.stringify(out.fixture))
    console.log('arm            MRR@10  Hit@1  Hit@3  Hit@5  NDCG@5  chunks  chunkNodes  filtered  downwt  latMean  latP50  latP95')
    for (const arm of ARMS) {
      const s = armsOut[arm.id]!.overall
      console.log([
        arm.id.padEnd(14), s.mrrAt10.toFixed(4), s.hitAt1.toFixed(3), s.hitAt3.toFixed(3), s.hitAt5.toFixed(3),
        s.ndcgAt5.toFixed(4), s.meanChunksReturned.toFixed(2), s.meanPprChunkNodes.toFixed(2),
        s.meanRelationsFiltered.toFixed(2), s.meanRelationsDownweighted.toFixed(2),
        s.latencyMs.mean.toFixed(4), s.latencyMs.p50.toFixed(4), s.latencyMs.p95.toFixed(4),
      ].join('  '))
    }
    console.log('by family (MRR@10 / Hit@5):')
    for (const fam of FAMILIES) {
      console.log('  ' + fam.padEnd(22) + ARMS.map(arm => {
        const s = armsOut[arm.id]!.byFamily[fam]!
        return arm.id + '=' + s.mrrAt10.toFixed(3) + '/' + s.hitAt5.toFixed(3)
      }).join('  '))
    }
    console.log('contrasts (paired, bootstrap 95% CI over fixed queries):')
    for (const c of CONTRASTS) {
      const x = contrastsOut[c.name] as { mrrAt10Diff: number; mrrAt10CI95: [number, number]; hitAt5Diff: number; hitAt5CI95: [number, number]; perQuery: { wins: number; ties: number; losses: number } }
      console.log('  ' + c.name.padEnd(22) + ' dMRR=' + x.mrrAt10Diff.toFixed(4) + ' CI=' + JSON.stringify(x.mrrAt10CI95) + ' dHit5=' + x.hitAt5Diff.toFixed(3) + ' CI=' + JSON.stringify(x.hitAt5CI95) + ' W/T/L=' + x.perQuery.wins + '/' + x.perQuery.ties + '/' + x.perQuery.losses)
    }
    console.log('wrote ' + outPath)
  } finally {
    store.close()
  }
}

main()
