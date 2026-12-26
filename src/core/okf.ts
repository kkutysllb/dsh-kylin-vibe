/** P2·OKF / Markdown 可携带导出（只读快照，单向；不写回图谱）。
 *
 * 产出：每实体/社区一页 Markdown + YAML frontmatter（JSON 值即合法 YAML flow），
 * relations.md 事实表与 index.md 总览。来源给出 path+lines；关系带置信度/权重；
 * 实体别名来自 entity_alias。bi-temporal 尚未实现：validity.from/to/asOf 一律显式
 * null 并标 untracked，绝不伪造有效期。community 摘要标明 LLM 二手信息。
 */
import { posix } from 'node:path'

import type { SqliteGraphStore } from './graphstore.ts'
import type { ChunkRef, Community, CommunitySummary, Entity, Relation } from './types.ts'

export interface OkfFile { readonly path: string; readonly content: string }
export interface OkfBundle {
  readonly format: 'okf-markdown-v1'
  readonly kbName: string
  readonly generatedAt: number
  readonly files: readonly OkfFile[]
  readonly stats: { readonly entities: number; readonly relations: number; readonly communities: number; readonly files: number; readonly bytes: number }
  readonly warnings: readonly string[]
}

const OKF_VERSION = '0.3'
const VALIDITY = { from: null, to: null, asOf: null, status: 'untracked (bi-temporal not implemented; do not treat as valid-time fact)' }

function safeStem(name: string): string {
  const s = name.normalize('NFKC').replace(/[^\p{L}\p{N}.]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  return s === '' ? 'item' : s
}

function mdText(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').replace(/\[/g, '\\[').replace(/\]/g, '\\]')
}

function frontmatter(fields: ReadonlyArray<readonly [string, unknown]>): string {
  const lines = fields.map(([k, v]) => k + ': ' + JSON.stringify(v === undefined ? null : v))
  return ['---', ...lines, '---', ''].join('\n')
}

function link(from: string, target: string, label: string): string {
  return '[' + mdText(label) + '](' + posix.relative(posix.dirname(from), target) + ')'
}

function refOf(c: { readonly path: string; readonly startLine: number; readonly endLine: number }): { readonly path: string; readonly lines: string } {
  return { path: c.path, lines: c.startLine + '-' + c.endLine }
}

function sourceRefs(chunks: readonly ChunkRef[], cap = 20): ReadonlyArray<{ readonly path: string; readonly lines: string }> {
  const seen = new Set<string>()
  const out: Array<{ readonly path: string; readonly lines: string }> = []
  for (const c of chunks) {
    const ref = { path: c.sourcePath, lines: c.startLine + '-' + c.endLine }
    const key = ref.path + '\u0000' + ref.lines
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
    if (out.length >= cap) break
  }
  return out
}

function quoteChunk(c: ChunkRef): string {
  const text = c.text.length > 500 ? c.text.slice(0, 500) + '…' : c.text
  return text.split(/\r?\n/).map(l => '> ' + l).join('\n')
}

function writeEntity(e: Entity, ctx: {
  readonly store: SqliteGraphStore
  readonly kbName: string
  readonly iso: string
  readonly aliases: readonly string[]
  readonly relations: readonly Relation[]
  readonly byId: ReadonlyMap<number, Entity>
  readonly entityPath: (entity: Entity) => string
}): OkfFile {
  const path = ctx.entityPath(e)
  const chunks = ctx.store.chunksForEntities([e.id], 20)
  const sources = sourceRefs(chunks)
  const fm = frontmatter([
    ['okf_version', OKF_VERSION],
    ['type', 'entity'],
    ['kb', ctx.kbName],
    ['id', 'entity-' + e.id],
    ['name', e.name],
    ['entity_type', e.type],
    ['aliases', ctx.aliases],
    ['degree', e.degree],
    ['community', e.communityId === null ? null : 'community-' + e.communityId],
    ['confidence', null],
    ['validity', VALIDITY],
    ['sources', sources],
    ['generated_at', ctx.iso],
  ])
  const lines: string[] = [fm + '# ' + e.name, '',
    '> OKF/Markdown 只读导出快照（' + ctx.iso + '）；描述与社区摘要可能为 LLM 二手信息，引用请回原文 path+lines 核验。', '']
  lines.push('## 概况', '')
  lines.push('- 实体类型：' + e.type)
  lines.push('- 规范化名：' + e.normName)
  lines.push('- 别名：' + (ctx.aliases.length > 0 ? ctx.aliases.join('、') : '（无）'))
  lines.push('- 社区：' + (e.communityId === null ? '（未归社区）' : link(path, 'communities/community-' + e.communityId + '.md', 'Community ' + e.communityId)))
  lines.push('- 度数（有效/全部关系计数）：' + e.degree)
  lines.push('- 独立置信度：无（实体不单独打分；关系置信度见下）')
  lines.push('- 有效期：untracked（bi-temporal 未实现，from/to/asOf 均为 null；不伪造时间事实）')
  if (e.description !== null && e.description.trim() !== '') lines.push('', '## 描述（二手）', '', e.description)
  lines.push('', '## 关系（当前）', '')
  if (ctx.relations.length === 0) lines.push('- （无关系；可在 graphrag_status detail="gaps" 查看孤儿实体）')
  else {
    for (const r of ctx.relations) {
      const peerId = r.srcId === e.id ? r.dstId : r.srcId
      const peer = ctx.byId.get(peerId)
      const arrow = r.srcId === e.id ? '→' : '←'
      const ev = ctx.store.relationEvidence(r.id).slice(0, 3).map(x => x.path + ':' + x.startLine + '-' + x.endLine)
      const flags = (r.confidence < 0 ? ' · EXCLUDED（人工排除）' : '') + (ev.length > 0 ? ' · 证据 ' + ev.join('，') : '')
      lines.push('- ' + arrow + ' ' + (peer ? link(path, ctx.entityPath(peer), peer.name) : '#' + peerId) + ' · ' + r.type + ' · confidence ' + r.confidence.toFixed(2) + ' · weight ' + r.weight + flags)
    }
  }
  lines.push('', '## 原文证据（来源 path:lines）', '')
  if (sources.length === 0) lines.push('- （无入库来源证据）')
  else {
    for (const ref of sources) lines.push('- ' + ref.path + ':' + ref.lines)
    const shown = chunks.slice(0, 3)
    for (const c of shown) lines.push('', '### ' + c.sourcePath + ':' + c.startLine + '-' + c.endLine, '', quoteChunk(c))
  }
  return { path, content: lines.join('\n') + '\n' }
}

function writeCommunity(c: Community, ctx: {
  readonly store: SqliteGraphStore
  readonly kbName: string
  readonly iso: string
  readonly summary: CommunitySummary | undefined
  readonly members: readonly Entity[]
  readonly entityPath: (entity: Entity) => string
}): OkfFile {
  const path = 'communities/community-' + c.id + '.md'
  const sources = sourceRefs(ctx.store.chunksForEntities(ctx.members.slice(0, 30).map(m => m.id), 2), 20)
  const fm = frontmatter([
    ['okf_version', OKF_VERSION],
    ['type', 'community'],
    ['kb', ctx.kbName],
    ['id', 'community-' + c.id],
    ['name', 'Community ' + c.id],
    ['level', c.level],
    ['label', c.label],
    ['fingerprint', c.fingerprint],
    ['member_count', c.memberCount],
    ['aliases', []],
    ['confidence', null],
    ['content_trust', 'summary is LLM-generated secondary information'],
    ['validity', VALIDITY],
    ['sources', sources],
    ['generated_at', ctx.iso],
  ])
  const lines: string[] = [fm + '# Community ' + c.id, '',
    '> 社区摘要为 LLM 生成的二手信息，不是可直接引用的原文；成员/关系/来源见下，结论请回原文 path+lines 核验。', '']
  lines.push('## 摘要（LLM 二手）', '')
  lines.push(ctx.summary ? ctx.summary.summary : '（尚未生成社区摘要）')
  if (ctx.summary) lines.push('', '摘要生成时间：' + new Date(ctx.summary.generatedAt).toISOString() + '；成员指纹：' + ctx.summary.fingerprintAt)
  lines.push('', '## 成员实体（' + ctx.members.length + '）', '')
  if (ctx.members.length === 0) lines.push('- （无成员）')
  else for (const m of ctx.members) lines.push('- ' + link(path, ctx.entityPath(m), m.name) + ' · ' + m.type + ' · degree ' + m.degree)
  lines.push('', '## 来源（成员 mention chunk 的 path:lines）', '')
  if (sources.length === 0) lines.push('- （无来源证据）')
  else for (const ref of sources) lines.push('- ' + ref.path + ':' + ref.lines)
  return { path, content: lines.join('\n') + '\n' }
}

export function buildOkfBundle(store: SqliteGraphStore, kbName: string, generatedAt: number = Date.now()): OkfBundle {
  const iso = new Date(generatedAt).toISOString()
  const entities = [...store.allEntities()].sort((a, b) => b.degree - a.degree || a.id - b.id)
  const byId = new Map(entities.map(e => [e.id, e]))
  const relations = [...store.allRelations()].sort((a, b) => a.id - b.id)
  const communities = [...store.listCommunities()].sort((a, b) => a.id - b.id)
  const summaries = new Map(store.allSummaries().map(s => [s.communityId, s]))
  const entityPath = (e: Entity): string => 'entities/' + e.id + '-' + safeStem(e.name) + '.md'
  const relationsByEntity = new Map<number, Relation[]>()
  for (const r of relations) {
    const add = (id: number): void => { const list = relationsByEntity.get(id) ?? []; list.push(r); relationsByEntity.set(id, list) }
    add(r.srcId)
    if (r.dstId !== r.srcId) add(r.dstId)
  }
  const warnings: string[] = []
  if (entities.length === 0) warnings.push('图谱为空：只生成 index.md 与 relations.md')
  const files: OkfFile[] = []
  for (const e of entities) {
    files.push(writeEntity(e, {
      store, kbName, iso, aliases: store.aliasesOf(e.id),
      relations: relationsByEntity.get(e.id) ?? [], byId, entityPath,
    }))
  }
  for (const c of communities) {
    const members = entities.filter(e => e.communityId === c.id).sort((a, b) => b.degree - a.degree || a.id - b.id)
    files.push(writeCommunity(c, { store, kbName, iso, summary: summaries.get(c.id), members, entityPath }))
  }
  // relations.md 事实表
  const relFm = frontmatter([
    ['okf_version', OKF_VERSION],
    ['type', 'relation-index'],
    ['kb', kbName],
    ['count', relations.length],
    ['validity', VALIDITY],
    ['generated_at', iso],
  ])
  const relLines: string[] = [relFm + '# 关系事实表（' + kbName + '）', '',
    '> 关系置信度来自抽取聚合（人工确认=1、人工排除<0）；证据列为 relation_evidence 的 path:lines。只读快照，不自动同步。', '',
    '| id | 源实体 | 类型 | 目标实体 | weight | confidence | excluded | 证据（path:lines） |',
    '|---:|---|---|---|---:|---:|---|---|']
  for (const r of relations) {
    const src = byId.get(r.srcId); const dst = byId.get(r.dstId)
    const srcMd = src ? link('relations.md', entityPath(src), src.name) : '#' + r.srcId
    const dstMd = dst ? link('relations.md', entityPath(dst), dst.name) : '#' + r.dstId
    const ev = store.relationEvidence(r.id).slice(0, 4).map(x => mdText(x.path + ':' + x.startLine + '-' + x.endLine)).join('，')
    relLines.push('| ' + r.id + ' | ' + srcMd + ' | ' + mdText(r.type) + ' | ' + dstMd + ' | ' + r.weight + ' | ' + r.confidence.toFixed(2) + ' | ' + (r.confidence < 0 ? 'yes' : 'no') + ' | ' + (ev || '—') + ' |')
  }
  files.push({ path: 'relations.md', content: relLines.join('\n') + '\n' })
  // index.md
  const idxFm = frontmatter([
    ['okf_version', OKF_VERSION],
    ['type', 'index'],
    ['kb', kbName],
    ['entities', entities.length],
    ['relations', relations.length],
    ['communities', communities.length],
    ['generated_at', iso],
    ['validity', VALIDITY],
  ])
  const idx: string[] = [idxFm + '# ' + kbName + ' · OKF/Markdown 导出', '',
    '> 只读单向导出快照（' + iso + '），不随图谱自动同步、不写回数据库。OKF 风格：纯 Markdown + YAML frontmatter、一概念一文件。',
    '> 来源以 path+lines 记录；relation 置信度见页内/事实表；**validity（from/to/asOf）均为 null**——bi-temporal 尚未实现，本导出不伪造有效期。实体无独立置信度（null）；community 摘要为 LLM 二手信息。', '',
    '## 概览', '', '- 实体：' + entities.length, '- 关系：' + relations.length, '- 社区：' + communities.length, '', '## 事实表', '', '- [' + '关系事实表' + '](relations.md)', '', '## 实体（' + entities.length + '）', '']
  if (entities.length === 0) idx.push('- （空）')
  else for (const e of entities) idx.push('- ' + link('index.md', entityPath(e), e.name) + ' · ' + e.type + ' · degree ' + e.degree + ' · 社区 ' + (e.communityId === null ? '未归' : 'Community ' + e.communityId))
  idx.push('', '## 社区（' + communities.length + '）', '')
  if (communities.length === 0) idx.push('- （空）')
  else for (const c of communities) idx.push('- ' + link('index.md', 'communities/community-' + c.id + '.md', 'Community ' + c.id) + ' · 成员 ' + c.memberCount + (summaries.has(c.id) ? '' : ' · 无摘要'))
  if (warnings.length > 0) idx.push('', '## 警告', '', ...warnings.map(w => '- ' + w))
  files.unshift({ path: 'index.md', content: idx.join('\n') + '\n' })
  const bytes = files.reduce((n, f) => n + Buffer.byteLength(f.content, 'utf8'), 0)
  return {
    format: 'okf-markdown-v1', kbName, generatedAt, files,
    stats: { entities: entities.length, relations: relations.length, communities: communities.length, files: files.length, bytes },
    warnings,
  }
}
