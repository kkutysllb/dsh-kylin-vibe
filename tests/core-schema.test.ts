/** P1 可选类型层级 / KB 级自定义 schema：校验边界、持久化、抽取提示词与解析、
 * 端到端入图/证据读取、provider/RPC 面、默认回归。 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import { buildExtractionSystem, EXTRACTION_SYSTEM, extractChunk, validateExtraction, type LlmCompleter } from '../src/core/extractor.ts'
import { coerceKbSchema, knownTypeSets, SCHEMA_LIMITS, validateKbSchema } from '../src/core/schema.ts'
import { KbRegistry } from '../src/core/kb.ts'
import { GraphRagServiceImpl } from '../src/index.ts'
import type { GraphRagProvider } from '../src/index.ts'
import { clampConfig, LocalGraphRagProvider } from '../src/provider.ts'
import { handleKbRpc } from '../src/rpc.ts'

const VALID = {
  entityTypes: [
    { name: 'service', parent: 'module', description: '可独立部署的服务单元' },
    { name: 'ticket' },
  ],
  relationTypes: [{ name: 'escalates_to', parent: 'depends_on', description: '工单升级路径' }],
}

describe('validateKbSchema：严格校验边界', () => {
  test('合法配置归一化（version/updatedAt/两侧类型）', () => {
    const s = validateKbSchema(VALID)
    assert.equal(s.version, 1)
    assert.equal(typeof s.updatedAt, 'number')
    assert.deepEqual(s.entityTypes.map(d => d.name), ['service', 'ticket'])
    assert.equal(s.entityTypes[0]?.parent, 'module')
    assert.equal(s.relationTypes[0]?.description, '工单升级路径')
  })

  test('非对象/版本不对 → INVALID_SCHEMA', () => {
    for (const bad of [null, 'x', 42, [], { version: 2 }, { version: '1' }]) {
      assert.throws(() => validateKbSchema(bad), (e: unknown) => e instanceof Error && e.message.includes('INVALID_SCHEMA'))
    }
  })

  test('类型名规范：正则/长度/保留字', () => {
    for (const name of ['Service', '1abc', 'has-hyphen', 'has space', 'a']) {
      assert.throws(() => validateKbSchema({ entityTypes: [{ name }] }), /不合法|长度必须/, `应拒绝：${name}`)
    }
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: '__proto__' }] }), /不合法|保留字/)
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'ok_name', parent: 'constructor' }] }), /保留字/)
    const long = 'a'.repeat(SCHEMA_LIMITS.nameMax + 1)
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: long }] }), /长度必须/)
  })

  test('重复/内置冲突/跨侧冲突', () => {
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'ticket' }, { name: 'ticket' }] }), /重复/)
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'module' }] }), /内置实体类型冲突/)
    assert.throws(() => validateKbSchema({ relationTypes: [{ name: 'uses' }] }), /内置关系类型冲突/)
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'ticket' }], relationTypes: [{ name: 'ticket' }] }), /跨侧冲突/)
  })

  test('层级：父类存在 + 无环 + 不自指', () => {
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'service', parent: 'ghost' }] }), /parent「ghost」不存在/)
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'aa', parent: 'aa' }] }), /不能指向自身/)
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'aa', parent: 'bb' }, { name: 'bb', parent: 'aa' }] }), /环/)
    // 父类可以是内置类型（合法）
    assert.doesNotThrow(() => validateKbSchema({ entityTypes: [{ name: 'service', parent: 'concept' }] }))
  })

  test('说明长度 / 单侧数量上限 / description 非字符串', () => {
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'ticket', description: 'x'.repeat(SCHEMA_LIMITS.descMax + 1) }] }), /description 超过/)
    const many = Array.from({ length: SCHEMA_LIMITS.maxTypesPerSide + 1 }, (_, i) => ({ name: `t_${i}` }))
    assert.throws(() => validateKbSchema({ entityTypes: many }), /超过上限/)
    assert.throws(() => validateKbSchema({ entityTypes: [{ name: 'ticket', description: 42 }] }), /description 必须是字符串/)
  })

  test('coerceKbSchema：读路径防御（null/空/非法 → null）', () => {
    assert.equal(coerceKbSchema(undefined), null)
    assert.equal(coerceKbSchema(null), null)
    assert.equal(coerceKbSchema({ entityTypes: [], relationTypes: [] }), null)
    assert.equal(coerceKbSchema({ entityTypes: [{ name: 'BAD NAME' }] }), null)
    assert.ok(coerceKbSchema(VALID) !== null)
  })

  test('knownTypeSets：内置 ∪ 自定义；缺省 = 纯内置', () => {
    const dflt = knownTypeSets(null)
    assert.ok(dflt.entities.has('module') && !dflt.entities.has('service'))
    const withCustom = knownTypeSets(VALID)
    assert.ok(withCustom.entities.has('module') && withCustom.entities.has('service'))
    assert.ok(withCustom.relations.has('uses') && withCustom.relations.has('escalates_to'))
  })
})

describe('KbRegistry：schema 持久化/重载/清除', () => {
  let dir: string
  before(() => { dir = mkdtempSync(join(tmpdir(), 'graphrag-schema-')) })
  after(() => { rmSync(dir, { recursive: true, force: true }) })

  test('setSchema 落库 + 重载可见；非法配置抛 INVALID_SCHEMA；null 清除', () => {
    const r = KbRegistry.load(dir)
    const kb = r.create({ name: 'schema-kb', roots: ['/s'] })
    assert.equal(r.schemaOf(kb.id), null, '默认无配置返回内置（null）')
    const saved = r.setSchema(kb.id, VALID)
    assert.ok(saved.schema !== null && saved.schema !== undefined)
    const r2 = KbRegistry.load(dir)
    const view = r2.schemaOf(kb.id)
    assert.ok(view !== null && view.entityTypes.some(d => d.name === 'service'))
    assert.throws(() => r2.setSchema(kb.id, { entityTypes: [{ name: 'BAD!' }] }), (e: unknown) => e instanceof Error && e.message.includes('INVALID_SCHEMA'))
    const cleared = r2.setSchema(kb.id, null)
    assert.equal(cleared.schema ?? null, null)
    assert.equal(r2.schemaOf(kb.id), null)
  })

  test('update 其它字段不清掉 schema；两侧全空归一化为 null', () => {
    const r = KbRegistry.load(dir)
    const kb = r.byId('schema-kb')!
    r.setSchema(kb.id, VALID)
    const updated = r.update(kb.id, { description: 'desc' })
    assert.ok(updated.schema !== null && updated.schema !== undefined, '改名/改说明保留 schema')
    const empty = r.setSchema(kb.id, { entityTypes: [], relationTypes: [] })
    assert.equal(empty.schema ?? null, null, '两侧全空 = 等价无自定义')
  })
})

describe('extractor：自定义 schema 注入提示词与解析', () => {
  test('无自定义：system 逐字节等于 EXTRACTION_SYSTEM（默认回归）', () => {
    assert.equal(buildExtractionSystem(null), EXTRACTION_SYSTEM)
    assert.equal(buildExtractionSystem(undefined), EXTRACTION_SYSTEM)
  })

  test('有自定义：system 追加类型/父类/说明段', () => {
    const s = buildExtractionSystem(VALID)
    assert.ok(s.startsWith(EXTRACTION_SYSTEM))
    assert.ok(s.includes('service'))
    assert.ok(s.includes('父类：module'))
    assert.ok(s.includes('escalates_to'))
    assert.ok(s.includes('工单升级路径'))
  })

  test('validateExtraction：schema 缺省拒收自定义类型；带 schema 接受内置+自定义', () => {
    const raw = {
      entities: [{ n: '订单服务', t: 'service', d: null, c: 0.8 }, { n: '订单', t: 'concept', d: null, c: 0.8 }],
      relations: [{ s: '订单服务', r: 'escalates_to', o: '订单', d: null, c: 0.8 }],
    }
    const without = validateExtraction(raw, 0.6)
    assert.equal(without.items.entities.length, 1, '无 schema：自定义类型被丢弃，内置保留')
    assert.equal(without.items.relations.length, 0)
    assert.equal(without.dropped, 2)
    const withCustom = validateExtraction(raw, 0.6, VALID)
    assert.equal(withCustom.items.entities.length, 2)
    assert.equal(withCustom.items.relations.length, 1)
    assert.equal(withCustom.dropped, 0)
  })

  test('extractChunk 端到端：fake llm 输出自定义类型——无 schema 隔离，带 schema 成功', async () => {
    const output = JSON.stringify({
      entities: [{ n: '工单中心', t: 'ticket', d: '工单系统', c: 0.8 }],
      relations: [],
    })
    const llm: LlmCompleter = { complete: async () => output }
    const bad = await extractChunk(llm, '工单中心处理售后', 'a.md')
    assert.equal(bad.ok, false, '缺 schema：类型不被接受 → 全部丢弃')
    const good = await extractChunk(llm, '工单中心处理售后', 'a.md', { schema: VALID })
    assert.equal(good.ok, true)
    if (good.ok) assert.equal(good.items.entities[0]?.t, 'ticket')
  })
})

describe('provider + 检索/证据：自定义类型入图与读取', () => {
  let dir: string
  let provider: LocalGraphRagProvider
  before(() => { dir = mkdtempSync(join(tmpdir(), 'graphrag-schema-e2e-')) })
  after(() => { provider?.dispose(); rmSync(dir, { recursive: true, force: true }) })

  function corpus(): string {
    const root = join(dir, `corpus-${Math.random().toString(36).slice(2, 8)}`)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'doc.md'), '工单中心负责售后流程；订单服务依赖工单中心。\n')
    return root
  }

  test('setKbSchema 后索引：自定义类型实体入图，检索证据包携带该类型', async () => {
    const llm: LlmCompleter = {
      complete: async system => {
        if (system.includes('社区主题摘要')) return JSON.stringify({ summary: '售后工单社区', top: ['工单中心'] })
        return JSON.stringify({
          entities: [
            { n: '工单中心', t: 'ticket', d: '工单系统', c: 1 },
            { n: '订单服务', t: 'service', d: '订单域服务', c: 1 },
          ],
          relations: [{ s: '订单服务', r: 'escalates_to', o: '工单中心', d: null, c: 1 }],
        })
      },
    }
    provider = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir: join(dir, 'state') }), { ctx: null, llm })
    const kb = provider.createKb({ name: 'schema-e2e', roots: [corpus()] })
    assert.deepEqual(provider.getKbSchema(kb.id).schema, null)
    provider.setKbSchema(kb.id, VALID)
    assert.ok(provider.getKbSchema(kb.id).schema !== null)
    const report = await provider.index({ id: kb.id }, {}, new AbortController().signal)
    assert.equal(report.quarantined, 0, '自定义类型不应导致隔离')
    const g = provider.graphAll({ id: kb.id })
    const ticket = g.nodes.find(n => n.name === '工单中心')
    assert.ok(ticket !== undefined && ticket.type === 'ticket', '自定义实体类型入图')
    const pack = await provider.query({ id: kb.id }, { question: '工单中心', mode: 'local' })
    assert.ok(pack.entities.some(e => e.name === '工单中心' && e.type === 'ticket'), '证据包实体携带自定义类型')
    assert.ok(pack.relations.some(r => r.r === 'escalates_to'), '证据包关系携带自定义类型')
  })
})

describe('RPC：getKbSchema / setKbSchema / snapshot 带 schema', () => {
  let dir: string
  before(() => { dir = mkdtempSync(join(tmpdir(), 'graphrag-schema-rpc-')) })
  after(() => { rmSync(dir, { recursive: true, force: true }) })

  test('set 非法 → INVALID_SCHEMA 信封；set 合法后 get 返回；snapshot 携带 schema', async () => {
    const p = new LocalGraphRagProvider(clampConfig({ roots: [], dataDir: join(dir, 'state') }), { ctx: null, llm: null })
    const service = new GraphRagServiceImpl()
    service.register(p as unknown as GraphRagProvider)
    const resolve = (): GraphRagProvider => service.resolve() as GraphRagProvider
    const signal = new AbortController().signal
    const kb = resolve().createKb({ name: 'rpc-schema', roots: ['/rpc'] })

    const badSet = await handleKbRpc(resolve, 'setKbSchema', { id: kb.id, schema: { entityTypes: [{ name: 'BAD NAME' }] } }, signal) as { ok: false; error: { code: string } }
    assert.equal(badSet.ok, false)
    assert.equal(badSet.error.code, 'INVALID_SCHEMA')

    const notObject = await handleKbRpc(resolve, 'setKbSchema', { id: kb.id, schema: 'x' }, signal) as { ok: false; error: { code: string } }
    assert.equal(notObject.error.code, 'INVALID_SCHEMA')

    const set = await handleKbRpc(resolve, 'setKbSchema', { id: kb.id, schema: VALID }, signal) as { ok: true }
    assert.equal(set.ok, true)
    const get = await handleKbRpc(resolve, 'getKbSchema', { id: kb.id }, signal) as { ok: true; value: { schema: { entityTypes: { name: string }[] } | null } }
    assert.ok(get.ok && get.value.schema !== null && get.value.schema.entityTypes.some(d => d.name === 'service'))

    const snap = await handleKbRpc(resolve, 'snapshot', {}, signal) as { ok: true; value: { kbs: { id: string; schema: unknown }[] } }
    const row = snap.value.kbs.find(k => k.id === kb.id)
    assert.ok(row !== undefined && row.schema !== null, 'snapshot 携带 schema 字段')

    const cleared = await handleKbRpc(resolve, 'setKbSchema', { id: kb.id, schema: null }, signal) as { ok: true }
    assert.equal(cleared.ok, true)
    const after = await handleKbRpc(resolve, 'getKbSchema', { id: kb.id }, signal) as { ok: true; value: { schema: unknown } }
    assert.deepEqual(after.value.schema, null)
  })
})
