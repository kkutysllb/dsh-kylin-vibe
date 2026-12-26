import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { fingerprintOf, recomputeCommunities, runLpa, type LpaEdge } from '../src/core/lpa.ts'
import { runPpr, type PprEdge } from '../src/core/ppr.ts'
import { searchGlobal, searchLocal, searchTraversal, tripleWeightForPpr } from '../src/core/search.ts'
import { GraphRagError } from '../src/core/types.ts'
import { SqliteGraphStore, type ChunkInput, type ExtractionDelta } from '../src/core/graphstore.ts'
import { computeMentions } from '../src/core/extractor.ts'

const chain = (pairs: readonly (readonly [number, number])[]): LpaEdge[] =>
  pairs.map(([a, b]) => ({ src: a, dst: b, weight: 1 }))

// ── LPA ──────────────────────────────────────────────────────────────────────

describe('runLpa', () => {

  test('双簇图被正确划分，且结果确定', () => {
    const edges: LpaEdge[] = [
      ...chain([[1, 2], [2, 3], [1, 3], [4, 5], [5, 6], [4, 6]]),
      { src: 3, dst: 4, weight: 0.1 }, // 弱桥
    ]
    const nodes = [1, 2, 3, 4, 5, 6]
    const r1 = runLpa(nodes, edges)
    const r2 = runLpa(nodes, edges)
    assert.deepEqual(r1, r2)
    assert.equal(r1.length, 2)
    const sizes = r1.map(c => c.members.length).sort((a, b) => a - b)
    assert.deepEqual(sizes, [3, 3])
  })

  test('权重影响归属：强边吸入，弱边不吸', () => {
    // 孤立点 7 通过强边接入簇 A
    const edges: LpaEdge[] = [...chain([[1, 2], [2, 3], [1, 3]]), { src: 7, dst: 1, weight: 5 }]
    const r = runLpa([1, 2, 3, 7], edges)
    const clusterOf7 = r.find(c => c.members.includes(7))
    assert.ok(clusterOf7?.members.includes(1))
  })

  test('空图与孤立点', () => {
    assert.deepEqual(runLpa([], []), [])
    const r = runLpa([9], [])
    assert.equal(r.length, 1)
    assert.deepEqual(r[0]!.members, [9])
  })

  test('指纹对成员集合敏感', () => {
    assert.notEqual(fingerprintOf([1, 2, 3]), fingerprintOf([1, 2, 4]))
    assert.equal(fingerprintOf([3, 2, 1]), fingerprintOf([1, 2, 3])) // 排序后一致
  })
})

describe('v0.3 检索融合与规模保护', () => {
  test('maxChunkNodes 超限自动跳过 chunk 节点；默认 RRF 与 append 可切换', () => {
    const s = new SqliteGraphStore(':memory:')
    try {
      const mk = (path: string, text: string, names: string[]) => {
        const src = s.upsertSource({ path, absPath: '/ws/' + path, contentHash: path, sizeBytes: text.length, mtimeMs: 1 })
        s.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: text.length, text, tokenEst: 8 }])
        const cid = s.getChunks(src.id)[0]!.id
        s.applyExtraction({
          sourceId: src.id, chunkId: cid,
          entities: names.map(n => ({ normName: n.toLowerCase(), name: n, type: 'module' as const, description: null, confidence: 0.8 })),
          relations: names.length >= 2 ? [{ srcNorm: names[1]!.toLowerCase(), dstNorm: names[0]!.toLowerCase(), type: 'uses', description: null, confidence: 0.8 }] : [],
          mentions: computeMentions(text, names),
        })
      }
      mk('a.md', 'AlphaGate 是入口网关', ['AlphaGate'])
      mk('b.md', 'BetaCore 调用 AlphaGate', ['BetaCore', 'AlphaGate'])
      const def = searchLocal(s, 'AlphaGate', { chunkLimit: 3 })
      assert.equal(def.meta.chunkFusion, 'rrf')
      assert.equal(def.meta.pprChunkNodesSkipped, false)
      assert.ok((def.meta.pprChunkNodes ?? 0) >= 1)
      const app = searchLocal(s, 'AlphaGate', { chunkLimit: 3, chunkFusion: 'append' })
      assert.equal(app.meta.chunkFusion, 'append')
      const skipped = searchLocal(s, 'AlphaGate', { chunkLimit: 3, ppr: { maxChunkNodes: 1 } })
      assert.equal(skipped.meta.pprChunkNodesSkipped, true)
      assert.equal(skipped.meta.pprChunkNodes, 0)
      const noChunk = searchLocal(s, 'AlphaGate', { chunkLimit: 3, ppr: { chunkNodes: false } })
      assert.equal(noChunk.meta.pprChunkNodesSkipped, false)
      assert.equal(noChunk.meta.pprChunkNodes, 0)
      assert.equal(skipped.meta.pprIterations, noChunk.meta.pprIterations)
    } finally { s.close() }
  })
})

// ── PPR ──────────────────────────────────────────────────────────────────────

describe('runPpr', () => {

  test('hub 得分高于叶子', () => {
    // 链 1-2-3-4-5，种子 1
    const edges: PprEdge[] = chain([[1, 2], [2, 3], [3, 4], [4, 5]])
    const { scores } = runPpr([1, 2, 3, 4, 5], edges, new Map([[1, 1]]))
    assert.ok((scores.get(2) ?? 0) > (scores.get(5) ?? 0))
    assert.ok((scores.get(3) ?? 0) > (scores.get(5) ?? 0))
  })

  test('多种子：靠近两个种子的节点居前', () => {
    // 两个种子 1、6；节点 3 居中
    const edges: PprEdge[] = chain([[1, 2], [2, 3], [3, 4], [4, 5], [5, 6]])
    const { scores } = runPpr([1, 2, 3, 4, 5, 6], edges, new Map([[1, 1], [6, 1]]))
    assert.ok((scores.get(3) ?? 0) > (scores.get(1) ?? 0) * 0.9)
  })

  test('无种子返回空；收敛迭代不超过上限', () => {
    assert.deepEqual(runPpr([1], [], new Map()).scores.size, 0)
    const edges: PprEdge[] = chain([[1, 2], [2, 3]])
    const { iterations } = runPpr([1, 2, 3], edges, new Map([[1, 1]]), { iterations: 5 })
    assert.ok(iterations <= 6)
  })
})

// ── 三模式检索（真实 store）────────────────────────────────────────────────

let dir: string
let store: SqliteGraphStore

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphrag-search-'))
  store = new SqliteGraphStore(join(dir, 's.db'))
  // 语料：订单→库存→通知 链 + 搜索→库存 + 支付→风控（显式实体表，避免正则贪婪）
  const docs: readonly (readonly [string, string, readonly string[]])[] = [
    ['order.md', '订单服务使用库存服务：下单时扣减库存', ['订单服务', '库存服务']],
    ['inventory.md', '库存服务使用通知服务：库存变更事件通知', ['库存服务', '通知服务']],
    ['search.md', '搜索服务使用库存服务：过滤无货商品', ['搜索服务', '库存服务']],
    ['pay.md', '支付服务使用风控服务：收单前评估', ['支付服务', '风控服务']],
  ]
  for (const [path, text, uniq] of docs) {
    const src = store.upsertSource({ path, absPath: `/ws/${path}`, contentHash: `h${path}`, sizeBytes: 1, mtimeMs: 1 })
    store.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: 20, text, tokenEst: 20 } as ChunkInput])
    const chunkId = store.getChunks(src.id)[0]!.id
    const delta: ExtractionDelta = {
      sourceId: src.id, chunkId,
      entities: uniq.map(n2 => ({ normName: n2, name: n2, type: 'module' as const, description: null, confidence: 0.8 })),
      relations: uniq.length === 2
        ? [{ srcNorm: uniq[0] as string, dstNorm: uniq[1] as string, type: 'uses' as const, description: null, confidence: 0.8 }]
        : [],
      mentions: computeMentions(text, [...uniq]),
    }
    store.applyExtraction(delta)
  }
  recomputeCommunities(store)
  // 摘要：为每个社区放一份确定性摘要
  for (const c of store.listCommunities()) {
    const names = store.entitiesByCommunity(c.id, 10).map(e => e.name)
    store.putSummary({ communityId: c.id, summary: `该社区围绕${names.join('、')}协作`, entitiesTop: names, fingerprintAt: c.fingerprint })
  }
})

after(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('searchLocal', () => {

  test('词法种子 → PPR 扩散 → 证据包含原文 chunk 与关系', () => {
    const pack = searchLocal(store, '订单服务和库存服务如何协作')
    assert.equal(pack.mode, 'local')
    assert.ok(pack.entities.some(e => e.name === '订单服务'))
    assert.ok(pack.relations.some(r => r.s === '订单服务' && r.o === '库存服务'))
    assert.ok(pack.chunks.length >= 1)
    assert.match(pack.chunks[0]!.path, /order\.md|inventory\.md/)
    assert.equal(pack.meta.llmCalls, 0)
    assert.ok(pack.meta.pprIterations! >= 1)
  })

  test('无种子命中抛 NO_SEED', () => {
    assert.throws(() => searchLocal(store, '完全不相关词汇xyzzy'), (e: unknown) => e instanceof GraphRagError && e.code === 'NO_SEED')
  })
})

describe('searchGlobal', () => {

  test('社区摘要排序 + 代表实体 + chunk 引用', async () => {
    const pack = await searchGlobal(store, '订单库存通知的协作体系')
    assert.equal(pack.mode, 'global')
    assert.ok(pack.communities.length >= 1)
    assert.ok(pack.communities.some(c => c.note.includes('LLM 生成摘要')))
    assert.ok(pack.entities.length >= 1)
  })

  test('无摘要时 NOT_INDEXED', async () => {
    const fresh = new SqliteGraphStore(':memory:')
    await assert.rejects(searchGlobal(fresh, 'x'), (e: unknown) => e instanceof GraphRagError && e.code === 'NOT_INDEXED')
    fresh.close()
  })
})

describe('searchTraversal', () => {

  test('正向遍历：订单服务 → 库存服务 → 通知服务', () => {
    const sub = searchTraversal(store, '订单服务', { direction: 'out', hops: 3 })
    assert.deepEqual(sub.ambiguousSeeds, [])
    assert.ok(sub.nodes.length >= 2)
    assert.ok(sub.edges.some(e => e.s === '订单服务' && e.o === '库存服务'))
    assert.ok(sub.edges.some(e => e.s === '库存服务' && e.o === '通知服务'))
    assert.ok(sub.edges.every(e => e.evidence[0]!.path !== '(无原文)'))
  })

  test('反向遍历（in）：谁依赖库存服务', () => {
    const sub = searchTraversal(store, '库存服务', { direction: 'in', hops: 1 })
    const names = sub.edges.map(e => e.s)
    assert.ok(names.includes('订单服务'))
    assert.ok(names.includes('搜索服务'))
    assert.ok(!names.includes('库存服务'))
  })

  test('模糊 seed 多命中 → ambiguousSeeds', () => {
    const sub = searchTraversal(store, '库存服务通知服务', { direction: 'both', hops: 1 })
    assert.ok(sub.ambiguousSeeds.length > 1)
    assert.equal(sub.nodes.length, 0)
  })

  test('不存在的 seed → NO_SEED', () => {
    assert.throws(() => searchTraversal(store, '不存在实体xyz'), (e: unknown) => e instanceof GraphRagError && e.code === 'NO_SEED')
  })
})

describe('searchGlobal × LLM 打分器（0203 §2.2 map，>8 社区才触发）', () => {
  test('scoreAll 分批分数决定排序，成本进 QueryMeta', async () => {
    const s = new SqliteGraphStore(':memory:')
    try {
      // 9 个社区各带 1 实体与摘要，第 7 个与问题最相关
      for (let i = 1; i <= 9; i++) {
        const src = s.upsertSource({ path: `g${i}.md`, absPath: `/ws/g${i}.md`, contentHash: `h${i}`, sizeBytes: 1, mtimeMs: 1 })
        s.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 2, startCol: 0, endCol: 5, text: `社区${i}的正文`, tokenEst: 5 }])
        const ch = s.getChunks(src.id)[0]!
        s.applyExtraction({ sourceId: src.id, chunkId: ch.id,
          entities: [{ normName: `实体${i}`, name: `实体${i}`, type: 'concept', description: null, confidence: 1 }],
          relations: [], mentions: [] })
        const ent = s.getEntity(`实体${i}`)!
        const cid = s.putCommunity({ level: 0, label: i, fingerprint: `fp-${i}`, memberCount: 1 })
        s.assignCommunity(ent.id, cid)
        s.putSummary({ communityId: cid, summary: `社区${i}：关于主题甲的内容`, entitiesTop: [`实体${i}`], fingerprintAt: `fp-${i}` })
      }
      let llmCalls = 0
      const pack = await searchGlobal(s, '主题甲', {
        scorer: {
          score: () => 0,
          scoreAll: async (_q, summaries) => {
            llmCalls++
            return { scores: summaries.map(x => (x.includes('社区7') ? 10 : 0)), llmCalls: 1, tokensIn: 100, tokensOut: 20 }
          },
        },
      })
      assert.equal(llmCalls, 1)
      assert.equal(pack.communities[0]!.summary.includes('社区7'), true) // LLM 分最高的社区排第一
      assert.equal(pack.meta.llmCalls, 1)
      assert.equal(pack.meta.tokensIn, 100)
      assert.equal(pack.meta.tokensOut, 20)
    } finally { s.close() }
  })

  test('≤8 社区不触发 LLM 打分（零成本直进）', async () => {
    const s = new SqliteGraphStore(':memory:')
    try {
      for (let i = 1; i <= 8; i++) {
        const src = s.upsertSource({ path: `s${i}.md`, absPath: `/ws/s${i}.md`, contentHash: `h${i}`, sizeBytes: 1, mtimeMs: 1 })
        s.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 2, startCol: 0, endCol: 5, text: `正文${i}`, tokenEst: 5 }])
        const ch = s.getChunks(src.id)[0]!
        s.applyExtraction({ sourceId: src.id, chunkId: ch.id,
          entities: [{ normName: `实体${i}`, name: `实体${i}`, type: 'concept', description: null, confidence: 1 }],
          relations: [], mentions: [] })
        const ent = s.getEntity(`实体${i}`)!
        const cid = s.putCommunity({ level: 0, label: i, fingerprint: `fp${i}`, memberCount: 1 })
        s.assignCommunity(ent.id, cid)
        s.putSummary({ communityId: cid, summary: `摘要${i}`, entitiesTop: [`实体${i}`], fingerprintAt: `fp${i}` })
      }
      let llmCalls = 0
      const pack = await searchGlobal(s, '摘要', {
        scorer: { score: () => 0, scoreAll: async () => { llmCalls++; return { scores: [], llmCalls: 1, tokensIn: 0, tokensOut: 0 } } },
      })
      assert.equal(llmCalls, 0)
      assert.equal(pack.communities.length, 8)
      assert.equal(pack.meta.llmCalls, 0)
    } finally { s.close() }
  })
})

describe('local 种子秩加权 + 凸组合呈现（种子权重精化回归）', () => {
  test('问题点名实体排噪声枚举实体之前；PPR 桥接实体进前三', () => {
    const s = new SqliteGraphStore(':memory:')
    try {
      // 图：阿尔法—贝塔桥—伽马靶（两跳）；噪声甲仅与伽马靶单端强连（w 大）
      const mk = (path: string, text: string, ents: string[], rels: [string, string][]) => {
        const src = s.upsertSource({ path, absPath: `/ws/${path}`, contentHash: `h-${path}`, sizeBytes: 10, mtimeMs: 1 })
        s.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 2, startCol: 0, endCol: 9, text, tokenEst: 9 }])
        const ch = s.getChunks(src.id)[0]!
        s.applyExtraction({
          sourceId: src.id, chunkId: ch.id,
          entities: ents.map(n => ({ normName: n, name: n, type: 'concept' as const, description: null, confidence: 1 })),
          relations: rels.map(([a, b]) => ({ srcNorm: a, dstNorm: b, type: 'uses' as const, description: null, confidence: 1 })),
          mentions: [],
        })
      }
      // 枚举页（rank 1 命中，提及全部实体——噪声源）；两跳证据页提及桥
      mk('enum.md', '总览：阿尔法 伽马靶 噪声甲 噪声乙 都在此出现', ['阿尔法', '伽马靶', '噪声甲', '噪声乙'], [])
      mk('hop1.md', '阿尔法经由贝塔桥', ['阿尔法', '贝塔桥'], [['阿尔法', '贝塔桥']])
      mk('hop2.md', '贝塔桥抵达伽马靶', ['贝塔桥', '伽马靶'], [['贝塔桥', '伽马靶']])
      mk('noise.md', '伽马靶与噪声甲高频协作', ['伽马靶', '噪声甲'], [['伽马靶', '噪声甲'], ['伽马靶', '噪声甲']])
      const pack = searchLocal(s, '阿尔法与伽马靶之间通过什么环节关联')
      const names = pack.entities.map(e => e.name)
      const rank = (n: string): number => names.indexOf(n) + 1
      // 问题点名实体（FTS 直击种子）必须排在枚举页噪声实体之前
      assert.ok(rank('阿尔法') <= 2, `阿尔法位次 ${rank('阿尔法')}`)
      assert.ok(rank('伽马靶') <= 2, `伽马靶位次 ${rank('伽马靶')}`)
      assert.ok(rank('噪声甲') > rank('阿尔法') || rank('噪声乙') > rank('阿尔法'))
      // PPR 桥接实体（连两端）进前三，压过单端噪声
      assert.ok(rank('贝塔桥') <= 3, `贝塔桥位次 ${rank('贝塔桥')}`)
    } finally { s.close() }
  })
})

describe('P1 chunk 节点入 PPR + 三元组过滤', () => {

  test('chunk 节点：别名只命中实体时，经 co-mention chunk 把质量传给共现实体并补回该 chunk', () => {
    const s = new SqliteGraphStore(':memory:')
    try {
      const src = s.upsertSource({ path: 'co.md', absPath: '/ws/co.md', contentHash: 'hco', sizeBytes: 30, mtimeMs: 1 })
      const text = 'AlphaMark 与 BetaCo 在同一段出现'
      s.replaceChunks(src.id, [{ ordinal: 0, startLine: 10, endLine: 12, startCol: 0, endCol: text.length, text, tokenEst: 12 }])
      const cid = s.getChunks(src.id)[0]!.id
      const names = ['AlphaMark', 'ZetaOne', 'ZetaTwo', 'ZetaThree', 'BetaCo']
      // 让 BetaCo 的实体 id 晚于无关零分实体，便于用 topK=2 区分是否经 chunk 获得质量
      s.applyExtraction({
        sourceId: src.id, chunkId: cid,
        entities: names.map(n => ({ normName: n.toLowerCase(), name: n, type: 'module' as const, description: null, confidence: 1 })),
        relations: [], mentions: computeMentions(text, ['AlphaMark', 'BetaCo']),
      })
      const alpha = s.getEntity('alphamark')!
      assert.equal(s.addAlias(alpha.id, 'LegacyAlias').changed, true)
      assert.ok(s.findEntitiesByLexical(['LegacyAlias'], 5).some(h => h.entity.id === alpha.id))

      const withChunk = searchLocal(s, 'LegacyAlias', { topK: 2, chunkPerEntity: 0 })
      assert.equal(withChunk.meta.pprChunkNodes, 1, 'co.md 的 chunk 节点已入 PPR')
      assert.ok(withChunk.entities.some(e => e.name === 'BetaCo'), '共现实体经 chunk 节点获得传播质量（压过零分干扰实体）')
      assert.ok(withChunk.chunks.some(c => c.path === 'co.md'), 'PPR chunk 分数把该 chunk 补回证据层')

      const noChunk = searchLocal(s, 'LegacyAlias', { topK: 2, chunkPerEntity: 0, ppr: { chunkNodes: false } })
      assert.equal(noChunk.meta.pprChunkNodes, 0)
      assert.ok(!noChunk.entities.some(e => e.name === 'BetaCo'), '关闭 chunk 节点后无实体关系可传播，BetaCo 不在 topK=2')
      assert.equal(noChunk.chunks.length, 0)
    } finally { s.close() }
  })

  test('三元组过滤：排除边被过滤、relates_to 降权、低 confidence 降权；排序与 meta 计数一致', () => {
    const s = new SqliteGraphStore(':memory:')
    try {
      const src = s.upsertSource({ path: 'triple.md', absPath: '/ws/triple.md', contentHash: 'htri', sizeBytes: 10, mtimeMs: 1 })
      s.replaceChunks(src.id, [{ ordinal: 0, startLine: 1, endLine: 1, startCol: 0, endCol: 6, text: '关系过滤测试语料', tokenEst: 6 }])
      const cid = s.getChunks(src.id)[0]!.id
      const names = ['AlphaTarget', 'BetaGeneric', 'GammaSpecific', 'DeltaExcluded', 'EpsilonLow']
      s.applyExtraction({
        sourceId: src.id, chunkId: cid,
        entities: names.map(n => ({ normName: n.toLowerCase(), name: n, type: 'module' as const, description: null, confidence: 1 })),
        relations: [
          { srcNorm: 'alphatarget', dstNorm: 'betageneric', type: 'relates_to', description: null, confidence: 1 },
          { srcNorm: 'alphatarget', dstNorm: 'gammaspecific', type: 'uses', description: null, confidence: 1 },
          { srcNorm: 'alphatarget', dstNorm: 'deltaexcluded', type: 'uses', description: null, confidence: 0.8 },
          { srcNorm: 'alphatarget', dstNorm: 'epsilonlow', type: 'uses', description: null, confidence: 0.1 },
        ],
        mentions: [],
      })
      const excluded = s.allRelations().find(r => r.type === 'uses' && r.dstId === s.getEntity('deltaexcluded')!.id)!
      s.excludeRelation(excluded.id)
      const pack = searchLocal(s, 'AlphaTarget', { topK: 10 })
      const namesOut = pack.entities.map(e => e.name)
      const rank = (n: string): number => namesOut.indexOf(n) + 1
      assert.ok(rank('AlphaTarget') === 1, `种子实体应第一（实际 ${rank('AlphaTarget')}）`)
      assert.ok(rank('GammaSpecific') < rank('BetaGeneric'), `具体 uses 应高于泛化 relates_to：Gamma=${rank('GammaSpecific')} Beta=${rank('BetaGeneric')}`)
      assert.ok(rank('BetaGeneric') < rank('EpsilonLow'), `泛化边权重 0.25 应高于 0.1 置信度边：Beta=${rank('BetaGeneric')} Epsilon=${rank('EpsilonLow')}`)
      assert.ok(rank('DeltaExcluded') > rank('EpsilonLow') || !namesOut.includes('DeltaExcluded'), '已排除边不向 DeltaExcluded 传质量')
      assert.equal(pack.meta.relationsFiltered, 1)
      assert.equal(pack.meta.relationsDownweighted, 1)
      assert.equal(pack.meta.pprChunkNodes, 0)
      // 消融开关：关闭三元组权重后恢复旧行为（排除边也传播、无计数）
      const rawPack = searchLocal(s, 'AlphaTarget', { topK: 10, ppr: { tripleWeights: false } })
      const rawNames = rawPack.entities.map(e => e.name)
      assert.ok(rawNames.indexOf('DeltaExcluded') < rawNames.indexOf('EpsilonLow'), 'raw PPR 中排除边仍向 DeltaExcluded 传质量（仅测试消融）')
      assert.equal(rawPack.meta.relationsFiltered, 0)
      assert.equal(rawPack.meta.relationsDownweighted, 0)
      // 纯函数边界
      assert.deepEqual(tripleWeightForPpr({ type: 'relates_to', weight: 2, confidence: 0.5 }), { weight: 0.25, filtered: false, downweighted: true })
      assert.deepEqual(tripleWeightForPpr({ type: 'uses', weight: 1, confidence: -1 }), { weight: 0, filtered: true, downweighted: false })
      assert.equal(tripleWeightForPpr({ type: 'uses', weight: 1, confidence: 0.4 }).weight, 0.4)
    } finally { s.close() }
  })
})
