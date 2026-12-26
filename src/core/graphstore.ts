/** GraphStore：node:sqlite 实现（docs/02-design/0202 §3/§4）。
 *
 * 与设计文档的偏差（记录于 0301）：
 * - 接口为同步而非 Promise——node:sqlite 本身同步，核心库保持简单；
 *   宿主 provider 层负责调度（分段 setImmediate / worker）。
 * - `diffDirty` 拆到 scanner（ingest 管线阶段 B），store 只管数据库。
 * - 新增 `relation_evidence` 表：relation 与 chunk 的证据关联，支撑
 *   forget(file) 的 weight 递减与"零证据关系清除"语义。
 * - 社区重算（recomputeCommunities）依赖 lpa.ts，随 M1-W4 落地。
 * - v0.3 schema 2（P1）：新增 `source_derived(source_id, kind, obj_id)` 显式来源→
 *   实体/关系衍生索引（旧库自动由 mention/relation_evidence 回填），供 forget
 *   dry-run 影响面与后续 recovery anchors；社区由实体的 community_id 动态导出。
 * - v0.3 schema 3（P1）：新增 `entity_merge_audit`（手动合并可撤销快照 + 自动
 *   norm-name 归并留痕）与 `alias_audit`；meta.merge_rule_version 记录归并规则版本。
 * - v0.3 schema 4（P1 bi-temporal）：relation 重建为带 valid_from/valid_to/
 *   superseded_by/recorded_at 的版本化边表（去掉 (src,dst,type) UNIQUE，改由
 *   「同三元组至多一个 current 版本」的写入语义保证）；旧库迁移按关系证据
 *   chunk 的最早来源 mtime 回填 valid_from，全部默认当前可见（valid_to=NULL）。
 */

import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync } from 'node:fs'

import type {
  AliasAuditEntry, AliasMutationResult, ChunkRef, Community, CommunitySummary, Entity, EntityType, ForgetOptions, ForgetReport,
  IdentityEntity, IdentityOverview, KnowledgeGaps, MergeAuditEntry, MergeEntitiesResult,
  ForgetTarget, QuarantineEntry, QuarantineErrorCode, Relation, RelationType, SourceDerivedSummary, SourceRow, SourceState, SplitAutoMergeResult, UndoMergeResult,
} from './types.ts'
import { GraphRagError, MERGE_RULE_VERSION, normName } from './types.ts'
import { escapeLike } from './lexical.ts'
import { estimateTokens } from './chunker.ts'

// ── 输入形状 ─────────────────────────────────────────────────────────────────

export interface SourceInput {
  readonly path: string
  readonly absPath: string
  readonly contentHash: string
  readonly sizeBytes: number
  readonly mtimeMs: number
}

export interface ChunkInput {
  readonly ordinal: number
  readonly startLine: number
  readonly endLine: number
  readonly startCol: number
  readonly endCol: number
  readonly text: string
  readonly tokenEst: number
}

export interface EntityUpsert {
  readonly normName: string
  readonly name: string
  readonly type: EntityType
  readonly description: string | null
  readonly confidence: number
}

export interface RelationUpsert {
  readonly srcNorm: string
  readonly dstNorm: string
  readonly type: RelationType
  readonly description: string | null
  readonly confidence: number
}

/** 单 chunk 抽取结果落库（0203 §1.5 解析产物 + mention span）。 */
export interface ExtractionDelta {
  readonly sourceId: number
  readonly chunkId: number
  readonly entities: readonly EntityUpsert[]
  readonly relations: readonly RelationUpsert[]
  readonly mentions: readonly { readonly normName: string; readonly spanStart: number; readonly spanEnd: number }[]
  /** 关系观测时间（epoch ms；schema v4 bi-temporal）：缺省 Date.now()。
   * 索引管线传来源文件 mtimeMs——同一事实以来源时间为有效时间基准。 */
  readonly observedAt?: number
}

/** 关系可见性选项（schema v4）：asOf（epoch ms）按 [valid_from, valid_to) 判断；
 * 缺省只看当前有效（valid_to IS NULL 且未被取代）。 */
export interface RelationReadOptions {
  readonly asOf?: number
  /** true 时连同已取代/已关闭的历史版本一起返回（审计/导出用；与 asOf 互斥）。 */
  readonly includeHistorical?: boolean
}

export interface EntityHit {
  readonly entity: Entity
  readonly score: number
}

export interface EdgeRow {
  readonly relation: Relation
  readonly srcName: string
  readonly dstName: string
  readonly srcType: string
  readonly dstType: string
}

export interface SubgraphRows {
  readonly nodes: Entity[]
  readonly edges: EdgeRow[]
  readonly truncated: boolean
}

export interface CommunityDelta {
  readonly communities: readonly Community[]
  readonly changed: number
}

export interface CommunitySummaryInput {
  readonly communityId: number
  readonly summary: string
  readonly entitiesTop: readonly string[]
  readonly fingerprintAt: string
}

// ── DDL（schema_version 1）──────────────────────────────────────────────────

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS source (
  id           INTEGER PRIMARY KEY,
  path         TEXT NOT NULL UNIQUE,
  abs_path     TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  mtime_ms     INTEGER NOT NULL,
  state        TEXT NOT NULL DEFAULT 'pending',
  error        TEXT
);

CREATE TABLE IF NOT EXISTS chunk (
  id         INTEGER PRIMARY KEY,
  source_id  INTEGER NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  ordinal    INTEGER NOT NULL,
  start_line INTEGER NOT NULL,
  end_line   INTEGER NOT NULL,
  start_col  INTEGER NOT NULL,
  end_col    INTEGER NOT NULL,
  text       TEXT NOT NULL,
  token_est  INTEGER NOT NULL,
  UNIQUE(source_id, ordinal)
);

CREATE TABLE IF NOT EXISTS entity (
  id           INTEGER PRIMARY KEY,
  norm_name    TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,
  description  TEXT,
  community_id INTEGER REFERENCES community(id) ON DELETE SET NULL,
  degree       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS entity_alias (
  entity_id INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  alias     TEXT NOT NULL,
  PRIMARY KEY (entity_id, alias)
);

CREATE TABLE IF NOT EXISTS relation (
  id          INTEGER PRIMARY KEY,
  src_id      INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  dst_id      INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  confidence  REAL NOT NULL DEFAULT 0.5,
  UNIQUE(src_id, dst_id, type)
);
CREATE INDEX IF NOT EXISTS idx_relation_src ON relation(src_id);
CREATE INDEX IF NOT EXISTS idx_relation_dst ON relation(dst_id);

CREATE TABLE IF NOT EXISTS mention (
  id         INTEGER PRIMARY KEY,
  chunk_id   INTEGER NOT NULL REFERENCES chunk(id) ON DELETE CASCADE,
  entity_id  INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  span_start INTEGER NOT NULL,
  span_end   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mention_entity ON mention(entity_id);
CREATE INDEX IF NOT EXISTS idx_mention_chunk ON mention(chunk_id);

CREATE TABLE IF NOT EXISTS community (
  id           INTEGER PRIMARY KEY,
  level        INTEGER NOT NULL DEFAULT 0,
  label        INTEGER NOT NULL,
  fingerprint  TEXT NOT NULL,
  member_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS community_summary (
  community_id  INTEGER PRIMARY KEY REFERENCES community(id) ON DELETE CASCADE,
  summary       TEXT NOT NULL,
  entities_top  TEXT NOT NULL,
  generated_at  INTEGER NOT NULL,
  fingerprint_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS extraction_batch (
  id          INTEGER PRIMARY KEY,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL DEFAULT 'running',
  llm_calls   INTEGER NOT NULL DEFAULT 0,
  tokens_in   INTEGER NOT NULL DEFAULT 0,
  tokens_out  INTEGER NOT NULL DEFAULT 0,
  files_total INTEGER NOT NULL DEFAULT 0,
  files_done  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS quarantine (
  id           INTEGER PRIMARY KEY,
  chunk_id     INTEGER REFERENCES chunk(id) ON DELETE SET NULL,
  raw_input    TEXT NOT NULL,
  raw_output   TEXT,
  error_code   TEXT NOT NULL,
  error_detail TEXT,
  created_at   INTEGER NOT NULL,
  resolved     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS relation_evidence (
  relation_id INTEGER NOT NULL REFERENCES relation(id) ON DELETE CASCADE,
  chunk_id    INTEGER NOT NULL REFERENCES chunk(id) ON DELETE CASCADE,
  PRIMARY KEY (relation_id, chunk_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(text, path UNINDEXED, tokenize='trigram');
CREATE VIRTUAL TABLE IF NOT EXISTS entity_fts USING fts5(name, tokenize='trigram');
`

export const SCHEMA_VERSION = 4

/** v0.3 schema 2：显式来源→衍生对象反查表（P1·来源 lineage / recovery anchors 基础）。 */
const SCHEMA_V2 = `
CREATE TABLE IF NOT EXISTS source_derived (
  source_id INTEGER NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL,
  obj_id    INTEGER NOT NULL,
  PRIMARY KEY (source_id, kind, obj_id)
);
CREATE INDEX IF NOT EXISTS idx_source_derived_obj ON source_derived(kind, obj_id);
`

/** v0.3 schema 3：归并审计（手动合并带 before 快照；自动 norm-name 仅留痕）+ 别名变更审计。 */
const SCHEMA_V3 = `
CREATE TABLE IF NOT EXISTS entity_merge_audit (
  id               INTEGER PRIMARY KEY,
  source_entity_id INTEGER,
  target_entity_id INTEGER NOT NULL,
  source_name      TEXT NOT NULL,
  target_name      TEXT NOT NULL,
  rule             TEXT NOT NULL,
  score            REAL NOT NULL,
  at               INTEGER NOT NULL,
  undone_at        INTEGER,
  split_at         INTEGER,
  snapshot_json    TEXT
);
CREATE INDEX IF NOT EXISTS idx_merge_audit_at ON entity_merge_audit(at DESC);
CREATE TABLE IF NOT EXISTS alias_audit (
  id        INTEGER PRIMARY KEY,
  entity_id INTEGER NOT NULL,
  alias     TEXT NOT NULL,
  action    TEXT NOT NULL,
  actor     TEXT NOT NULL DEFAULT 'user',
  at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alias_audit_at ON alias_audit(at DESC);
`

/** v0.3 schema 4（P2·受控写入）：记忆笔记待复核队列。pending 绝不进检索/图谱；
 * 审批合入时才落 source(state='note') + chunk + FTS（受控来源，不参与抽取/归并）。 */
const SCHEMA_V4 = `
CREATE TABLE IF NOT EXISTS memory_note (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  note          TEXT NOT NULL,
  tags_json     TEXT NOT NULL DEFAULT '[]',
  evidence      TEXT,
  source_ref    TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',
  created_at    INTEGER NOT NULL,
  reviewed_at   INTEGER,
  review_actor  TEXT,
  review_reason TEXT,
  source_id     INTEGER REFERENCES source(id) ON DELETE SET NULL,
  chunk_id      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_memory_note_status ON memory_note(status, created_at DESC);
`

/** 记忆笔记合入后的受控来源路径前缀：虚拟路径（磁盘上不存在），scanner diff
 * 与索引恢复均按此前缀识别并跳过，保证增量索引永不回收笔记来源。 */
export const MEMORY_NOTE_PATH_PREFIX = 'memory-note://'

export interface MemoryNoteInput {
  readonly id: string
  readonly title: string
  readonly note: string
  readonly tags: readonly string[]
  readonly evidence: string | null
  readonly sourceRef: string | null
  readonly createdAt: number
}

export interface MemoryNoteRow {
  readonly id: string
  readonly title: string
  readonly note: string
  readonly tags: readonly string[]
  readonly evidence: string | null
  readonly sourceRef: string | null
  readonly status: 'pending' | 'approved' | 'rejected'
  readonly createdAt: number
  readonly reviewedAt: number | null
  readonly reviewActor: string | null
  readonly reviewReason: string | null
  readonly sourceId: number | null
  readonly chunkId: number | null
}

interface MemoryNoteRowRaw {
  id: string; title: string; note: string; tags_json: string
  evidence: string | null; source_ref: string | null; status: string
  created_at: number | bigint; reviewed_at: number | bigint | null
  review_actor: string | null; review_reason: string | null
  source_id: number | bigint | null; chunk_id: number | bigint | null
}

function mapMemoryNote(r: MemoryNoteRowRaw): MemoryNoteRow {
  let tags: readonly string[] = []
  try { const parsed: unknown = JSON.parse(r.tags_json); if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string') } catch { /* 损坏即空 */ }
  return {
    id: r.id, title: r.title, note: r.note, tags,
    evidence: r.evidence, sourceRef: r.source_ref,
    status: r.status as MemoryNoteRow['status'],
    createdAt: Number(r.created_at), reviewedAt: r.reviewed_at === null ? null : Number(r.reviewed_at),
    reviewActor: r.review_actor, reviewReason: r.review_reason,
    sourceId: r.source_id === null ? null : Number(r.source_id),
    chunkId: r.chunk_id === null ? null : Number(r.chunk_id),
  }
}

/** 记忆笔记正文的 sha256（合入 source 的 content_hash 用；确定性与审计）。 */
function noteContentHash(note: string): string {
  return createHash('sha256').update(note, 'utf8').digest('hex')
}

/** v0.3 schema 4：关系表重建为版本化边（P1 bi-temporal）。
 * 去掉 (src_id,dst_id,type) UNIQUE——同三元组允许历史版本并存（写入语义保证至多一个
 * current：valid_to IS NULL 且 superseded_by IS NULL）；新增 valid_from/valid_to
 * （epoch ms，左闭右开 [from, to)，to=NULL=仍生效）、superseded_by（取代者 relation id）
 * 与 recorded_at（系统记录时间）。 */
const RELATION_TABLE_V4 = `
CREATE TABLE relation_v4 (
  id           INTEGER PRIMARY KEY,
  src_id      INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  dst_id      INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  confidence  REAL NOT NULL DEFAULT 0.5,
  valid_from    INTEGER,
  valid_to      INTEGER,
  superseded_by INTEGER,
  recorded_at   INTEGER
);
`

// ── 实现 ─────────────────────────────────────────────────────────────────────

interface EntityRowRaw {
  id: number | bigint; norm_name: string; name: string; type: string
  description: string | null; community_id: number | bigint | null; degree: number | bigint
}
interface RelationRowRaw {
  id: number | bigint; src_id: number | bigint; dst_id: number | bigint; type: string
  weight: number | bigint; description: string | null; confidence: number
  valid_from: number | bigint | null; valid_to: number | bigint | null
  superseded_by: number | bigint | null; recorded_at: number | bigint | null
}
interface SourceRowRaw {
  id: number | bigint; path: string; abs_path: string; content_hash: string
  size_bytes: number | bigint; mtime_ms: number | bigint; state: string; error: string | null
}

interface MergeSnapshot {
  readonly entities: readonly { id: number; normName: string; name: string; type: string; description: string | null; communityId: number | null; degree: number }[]
  readonly aliases: readonly { entityId: number; alias: string }[]
  readonly mentions: readonly { id: number; chunkId: number; entityId: number; spanStart: number; spanEnd: number }[]
  readonly relations: readonly { id: number; srcId: number; dstId: number; type: string; weight: number; description: string | null; confidence: number; validFrom: number | null; validTo: number | null; supersededBy: number | null; recordedAt: number | null }[]
  readonly relationEvidence: readonly { relationId: number; chunkId: number }[]
  readonly sourceDerived: readonly { sourceId: number; kind: string; objId: number }[]
}

const n = (v: number | bigint | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v)

export class SqliteGraphStore {
  private readonly db: DatabaseSync
  private closed = false

  constructor(location: string) {
    this.db = new DatabaseSync(location)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA busy_timeout = 5000')
    // 库文件含语料原文与图谱，收紧到属主读写（0202 §7）；不支持的平台静默跳过
    try { chmodSync(location, 0o600) } catch { /* 平台不支持 chmod */ }
    this.migrate()
  }

  close(): void {
    if (!this.closed) { this.db.close(); this.closed = true }
  }

  // ── 迁移 ───────────────────────────────────────────────────────────────────

  private migrate(): void {
    this.db.exec(SCHEMA_V1)
    this.db.exec('INSERT OR IGNORE INTO meta (key, value) VALUES (\'schema_version\', \'1\')')
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version') as { value: string }
    const version = Number(row.value)
    if (version > SCHEMA_VERSION) {
      throw new Error(`SCHEMA_FUTURE: 库版本 ${version} 高于本实现（${SCHEMA_VERSION}），拒绝打开`)
    }
    this.db.exec(SCHEMA_V2)
    this.db.exec(SCHEMA_V3)
    // 0319：v3 旧库幂等补列 split_at（schema 版本不递增，保持 v3 库互开兼容）
    const auditCols = this.db.prepare('PRAGMA table_info(entity_merge_audit)').all() as Array<{ name: string }>
    if (!auditCols.some(c => c.name === 'split_at')) {
      this.db.exec('ALTER TABLE entity_merge_audit ADD COLUMN split_at INTEGER')
    }
    this.db.exec(SCHEMA_V4)
    // 0320 增量社区重算：community.stable_key 幂等加列（不升 SCHEMA_VERSION，
    // 与 bitemporal 的 v4 升级互不阻塞；旧库直接打开即迁移，见 docs/03-plan/0320）。
    const commCols = this.db.prepare('PRAGMA table_info(community)').all() as Array<{ name: string }>
    if (!commCols.some(c => c.name === 'stable_key')) this.db.exec('ALTER TABLE community ADD COLUMN stable_key TEXT')
    this.upgradeRelationTableV4()
    this.ensureCommunityParentId()
    this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('merge_rule_version', MERGE_RULE_VERSION)
    if (version < SCHEMA_VERSION) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        if (version < 2) this.backfillSourceDerivedTx()
        if (version < 4) this.backfillRelationValidTimeTx()
        this.db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(String(SCHEMA_VERSION), 'schema_version')
        this.db.exec('COMMIT')
      } catch (error) {
        try { this.db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    }
  }

  /** v1→v4 表重建（幂等）：relation 缺 valid_from 列时重建为版本化边表。
   * 需要 PRAGMA foreign_keys=OFF——否则 DROP TABLE relation 会级联清空
   * relation_evidence（证据随重建一起保留）。重建后立即恢复外键。 */
  private upgradeRelationTableV4(): void {
    const cols = (this.db.prepare('PRAGMA table_info(relation)').all() as Array<{ name: string }>).map(c => c.name)
    if (cols.includes('valid_from')) return
    this.db.exec('PRAGMA foreign_keys = OFF')
    try {
      this.db.exec(RELATION_TABLE_V4)
      this.db.exec(`
        INSERT INTO relation_v4 (id, src_id, dst_id, type, weight, description, confidence, valid_from, valid_to, superseded_by, recorded_at)
          SELECT id, src_id, dst_id, type, weight, description, confidence, NULL, NULL, NULL, NULL FROM relation;
        DROP TABLE relation;
        ALTER TABLE relation_v4 RENAME TO relation;
        CREATE INDEX IF NOT EXISTS idx_relation_src ON relation(src_id);
        CREATE INDEX IF NOT EXISTS idx_relation_dst ON relation(dst_id);
        CREATE INDEX IF NOT EXISTS idx_relation_valid_from ON relation(valid_from);
        CREATE INDEX IF NOT EXISTS idx_relation_valid_to ON relation(valid_to);
      `)
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON')
    }
  }

  /** v3→v4 回填：valid_from 取该关系证据 chunk 的最早来源 mtime（确定性抽取/
   * LLM 抽取都以文件修改时间近似观测时间）；无证据的关系回落当前墙钟。
   * recorded_at = 迁移时的墙钟；valid_to/superseded_by 保持 NULL（全部当前可见）。
   * 只在 schema_version < 4 的事务内执行一次，幂等。 */
  private backfillRelationValidTimeTx(): void {
    const now = Date.now()
    this.db.exec(`
      UPDATE relation SET valid_from = COALESCE((
        SELECT MIN(s.mtime_ms) FROM relation_evidence e
          JOIN chunk c ON c.id = e.chunk_id
          JOIN source s ON s.id = c.source_id
        WHERE e.relation_id = relation.id), ${now}),
        recorded_at = ${now}
      WHERE valid_from IS NULL;
    `)
  }

  /** v0.3 P2 多层级社区：community.parent_id 幂等追加列。
   * 不在此处 bump SCHEMA_VERSION（并行「增量重算/稳定身份」切片也各自加列，
   * 由 lead 合并时统一折进 v4 迁移；本列为纯增量、重复打开安全）。 */
  private ensureCommunityParentId(): void {
    const cols = this.db.prepare('PRAGMA table_info(community)').all() as Array<{ name: string }>
    if (!cols.some(c => c.name === 'parent_id')) {
      this.db.exec('ALTER TABLE community ADD COLUMN parent_id INTEGER REFERENCES community(id) ON DELETE SET NULL')
    }
  }

  /** v1→v2 回填：由现有 mention（来源→实体）与 relation_evidence（来源→关系；
   * 并覆盖关系两端实体，包含无 mention 的确定性抽取实体）恢复 lineage。幂等。 */
  private backfillSourceDerivedTx(): void {
    this.db.exec(`
      INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id)
        SELECT DISTINCT c.source_id, 'entity', m.entity_id
        FROM mention m JOIN chunk c ON c.id = m.chunk_id;
      INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id)
        SELECT DISTINCT c.source_id, 'entity', r.src_id
        FROM relation_evidence re JOIN chunk c ON c.id = re.chunk_id JOIN relation r ON r.id = re.relation_id;
      INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id)
        SELECT DISTINCT c.source_id, 'entity', r.dst_id
        FROM relation_evidence re JOIN chunk c ON c.id = re.chunk_id JOIN relation r ON r.id = re.relation_id;
      INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id)
        SELECT DISTINCT c.source_id, 'relation', re.relation_id
        FROM relation_evidence re JOIN chunk c ON c.id = re.chunk_id;
    `)
  }

  meta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value ?? null
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  // ── source / chunk 生命周期 ───────────────────────────────────────────────

  upsertSource(s: SourceInput): SourceRow {
    const existing = this.db.prepare('SELECT * FROM source WHERE path = ?').get(s.path) as SourceRowRaw | undefined
    if (existing) {
      this.db.prepare('UPDATE source SET abs_path=?, content_hash=?, size_bytes=?, mtime_ms=?, state=?, error=NULL WHERE id=?')
        .run(s.absPath, s.contentHash, BigInt(s.sizeBytes), BigInt(s.mtimeMs), 'pending', existing.id)
      return this.getSource(s.path) as SourceRow
    }
    const res = this.db.prepare(
      'INSERT INTO source (path, abs_path, content_hash, size_bytes, mtime_ms, state) VALUES (?, ?, ?, ?, ?, \'pending\')',
    ).run(s.path, s.absPath, s.contentHash, BigInt(s.sizeBytes), BigInt(s.mtimeMs))
    return { ...s, id: Number(res.lastInsertRowid), state: 'pending', error: null }
  }

  getSource(path: string): SourceRow | null {
    const r = this.db.prepare('SELECT * FROM source WHERE path = ?').get(path) as SourceRowRaw | undefined
    return r ? this.mapSource(r) : null
  }

  listSources(): readonly SourceRow[] {
    return (this.db.prepare('SELECT * FROM source ORDER BY path').all() as unknown as SourceRowRaw[]).map(r => this.mapSource(r))
  }

  private mapSource(r: SourceRowRaw): SourceRow {
    return {
      id: Number(r.id), path: r.path, absPath: r.abs_path, contentHash: r.content_hash,
      sizeBytes: Number(r.size_bytes), mtimeMs: Number(r.mtime_ms),
      state: r.state as SourceState, error: r.error,
    }
  }

  setSourceState(id: number, state: SourceState, error: string | null = null): void {
    this.db.prepare('UPDATE source SET state=?, error=? WHERE id=?').run(state, error, BigInt(id))
  }

  /** 单来源贡献统计（文档管理表）：chunk 数、涉及实体数（mention 去重）、
   * 关系贡献数（证据 chunk 落在本来源的去重关系）。 */
  sourceStats(id: number): { chunks: number; entities: number; relations: number } {
    const chunks = Number((this.db.prepare('SELECT COUNT(*) AS c FROM chunk WHERE source_id = ?').get(BigInt(id)) as { c: number | bigint }).c)
    const entities = Number((this.db.prepare(
      'SELECT COUNT(DISTINCT entity_id) AS c FROM mention WHERE chunk_id IN (SELECT id FROM chunk WHERE source_id = ?)',
    ).get(BigInt(id)) as { c: number | bigint }).c)
    const relations = Number((this.db.prepare(
      `SELECT COUNT(DISTINCT re.relation_id) AS c FROM relation_evidence re
       JOIN chunk c ON c.id = re.chunk_id WHERE c.source_id = ?`,
    ).get(BigInt(id)) as { c: number | bigint }).c)
    return { chunks, entities, relations }
  }

  /** 单文件重索引语义：把该来源置回 pending（下次索引仅续跑它，其余皆终态）。 */
  resetSourceToPending(id: number): void {
    this.setSourceState(id, 'pending')
  }

  replaceChunks(sourceId: number, chunks: readonly ChunkInput[]): void {
    this.tx(() => {
      // 证据/mention 将重建：旧衍生 lineage 随之作废（新抽取重新写入）
      this.db.prepare('DELETE FROM source_derived WHERE source_id = ?').run(BigInt(sourceId))
      this.invalidateOpenMergeSnapshotsTx()
      // FTS 清理必须在 chunk 删除之前（子查询依赖 chunk 表）
      this.db.prepare('DELETE FROM chunk_fts WHERE rowid IN (SELECT id FROM chunk WHERE source_id = ?)').run(BigInt(sourceId))
      this.db.prepare('DELETE FROM chunk WHERE source_id = ?').run(BigInt(sourceId))
      const ins = this.db.prepare(
        'INSERT INTO chunk (source_id, ordinal, start_line, end_line, start_col, end_col, text, token_est) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      const ftsIns = this.db.prepare('INSERT INTO chunk_fts (rowid, text, path) VALUES (?, ?, ?)')
      const path = (this.db.prepare('SELECT path FROM source WHERE id = ?').get(BigInt(sourceId)) as { path: string }).path
      for (const c of chunks) {
        const res = ins.run(BigInt(sourceId), BigInt(c.ordinal), BigInt(c.startLine), BigInt(c.endLine),
          BigInt(c.startCol), BigInt(c.endCol), c.text, BigInt(c.tokenEst))
        ftsIns.run(res.lastInsertRowid, c.text, path)
      }
    })
  }

  getChunks(sourceId: number): readonly ChunkRef[] {
    const rows = this.db.prepare('SELECT c.*, s.path FROM chunk c JOIN source s ON s.id = c.source_id WHERE c.source_id = ? ORDER BY c.ordinal')
      .all(BigInt(sourceId)) as Array<{ id: number | bigint; source_id: number | bigint; path: string } & Record<string, unknown>>
    return rows.map(r => ({
      id: Number(r.id), sourceId: Number(r.source_id), sourcePath: r.path as string,
      ordinal: Number(r.ordinal as number | bigint), startLine: Number(r.start_line as number | bigint),
      endLine: Number(r.end_line as number | bigint), startCol: Number(r.start_col as number | bigint),
      endCol: Number(r.end_col as number | bigint), text: r.text as string,
    }))
  }

  searchChunks(terms: readonly string[], k: number): readonly { chunk: ChunkRef; score: number }[] {
    if (terms.length === 0) return []
    const match = terms.map(t => `"${t.replaceAll('"', '""')}"`).join(' OR ')
    const hits = this.db.prepare(
      `SELECT f.rowid AS cid, bm25(chunk_fts) AS score FROM chunk_fts f
       WHERE chunk_fts MATCH ?
         AND f.rowid NOT IN (SELECT c2.id FROM chunk c2 JOIN source s2 ON s2.id = c2.source_id WHERE s2.state = 'disabled')
       ORDER BY score LIMIT ?`,
    ).all(match, BigInt(k)) as Array<{ cid: number | bigint; score: number }>
    return hits.map(h => {
      const chunk = this.getChunkById(Number(h.cid))
      return chunk ? { chunk, score: h.score } : null
    }).filter((x): x is { chunk: ChunkRef; score: number } => x !== null)
  }

  getChunkById(id: number): ChunkRef | null {
    const r = this.db.prepare('SELECT c.*, s.path FROM chunk c JOIN source s ON s.id = c.source_id WHERE c.id = ?')
      .get(BigInt(id)) as Record<string, unknown> | undefined
    if (!r) return null
    return {
      id: Number(r.id as number | bigint), sourceId: Number(r.source_id as number | bigint), sourcePath: r.path as string,
      ordinal: Number(r.ordinal as number | bigint), startLine: Number(r.start_line as number | bigint),
      endLine: Number(r.end_line as number | bigint), startCol: Number(r.start_col as number | bigint),
      endCol: Number(r.end_col as number | bigint), text: r.text as string,
    }
  }

  // ── 图写入：applyExtraction（单事务）──────────────────────────────────────

  /** 实体 upsert + 关系聚合 + mention + 证据关联，一个事务。
   * 崩溃/异常整体回滚（0202 §4 事务边界约定）。 */
  applyExtraction(delta: ExtractionDelta): void {
    const observedAt = delta.observedAt ?? Date.now()
    this.tx(() => {
      this.invalidateOpenMergeSnapshotsTx()
      const idByNorm = new Map<string, number>()
      for (const e of delta.entities) {
        const id = this.upsertEntityTx(e)
        idByNorm.set(e.normName, id)
        this.recordDerivedTx(delta.sourceId, 'entity', id)
      }
      for (const rel of delta.relations) {
        const src = idByNorm.get(rel.srcNorm) ?? this.getEntityId(rel.srcNorm)
        const dst = idByNorm.get(rel.dstNorm) ?? this.getEntityId(rel.dstNorm)
        if (src === undefined || dst === undefined) continue // 端点未抽取到，跳过
        const relId = this.upsertRelationTx(src, dst, rel, delta.chunkId, observedAt)
        this.recordDerivedTx(delta.sourceId, 'relation', relId)
        this.bumpDegreeTx(src, 1)
        this.bumpDegreeTx(dst, 1)
      }
      for (const m of delta.mentions) {
        const id = idByNorm.get(m.normName) ?? this.getEntityId(m.normName)
        if (id === undefined) continue
        this.db.prepare('INSERT INTO mention (chunk_id, entity_id, span_start, span_end) VALUES (?, ?, ?, ?)')
          .run(BigInt(delta.chunkId), BigInt(id), BigInt(m.spanStart), BigInt(m.spanEnd))
        this.recordDerivedTx(delta.sourceId, 'entity', id)
      }
      this.setSourceState(delta.sourceId, 'extracted')
    })
  }

  /** 显式来源→衍生对象写入（幂等；obj_kind 为 entity/relation）。 */
  private recordDerivedTx(sourceId: number, kind: 'entity' | 'relation', objId: number): void {
    this.db.prepare('INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id) VALUES (?, ?, ?)')
      .run(BigInt(sourceId), kind, BigInt(objId))
  }

  /** 清理指向已不存在实体/关系的 dangling lineage（仅 inspect 级轻查，不猜类型）。 */
  private pruneSourceDerivedTx(): void {
    this.db.exec(`DELETE FROM source_derived WHERE
      (kind = 'entity' AND obj_id NOT IN (SELECT id FROM entity)) OR
      (kind = 'relation' AND obj_id NOT IN (SELECT id FROM relation))`)
  }

  private upsertEntityTx(e: EntityUpsert): number {
    const existing = this.db.prepare('SELECT id, name FROM entity WHERE norm_name = ?').get(e.normName) as { id: number | bigint; name: string } | undefined
    if (existing) {
      const id = Number(existing.id)
      // 描述归并（0203 §1.6 简化）：先到先得，空缺补位
      if (e.description !== null) {
        this.db.prepare('UPDATE entity SET description = COALESCE(description, ?) WHERE id = ?').run(e.description, BigInt(id))
      }
      if (e.name !== e.normName) {
        const res = this.db.prepare('INSERT OR IGNORE INTO entity_alias (entity_id, alias) VALUES (?, ?)').run(BigInt(id), e.name)
        // 新别名落地 → FTS 行重建为 名字+全部别名（0202 §3：别名参与词法召回）
        if (Number(res.changes) > 0) {
          this.rebuildEntityFtsTx(id)
          const now = Date.now()
          this.logAliasAuditTx(id, e.name, 'add', 'auto', now)
          // 抽取时按 normName 精确折叠出的新展示名：记一条自动归并留痕 + 轻量审计细节（0319 起可据此拆分；
          // 不影响 manual-merge 快照的失效语义，拆分本身不依赖该快照——按 mention span 重建）
          this.insertMergeAuditTx({ sourceId: null, targetId: id, sourceName: e.name, targetName: existing.name, rule: 'norm-name', score: 1, at: now, snapshot: { kind: 'norm-merge', alias: e.name, targetId: Number(existing.id) } })
        }
      }
      return id
    }
    const res = this.db.prepare('INSERT INTO entity (norm_name, name, type, description) VALUES (?, ?, ?, ?)')
      .run(e.normName, e.name, e.type, e.description)
    const id = Number(res.lastInsertRowid)
    this.db.prepare('INSERT INTO entity_fts (rowid, name) VALUES (?, ?)').run(res.lastInsertRowid, e.name)
    if (e.name !== e.normName) {
      const a = this.db.prepare('INSERT OR IGNORE INTO entity_alias (entity_id, alias) VALUES (?, ?)').run(BigInt(id), e.name)
      if (Number(a.changes) > 0) this.logAliasAuditTx(id, e.name, 'add', 'auto', Date.now())
    }
    return id
  }

  /** 实体 FTS 行 = 展示名 + 全部别名（0202 设计说明：别名合并进 FTS）。 */
  private rebuildEntityFtsTx(id: number): void {
    const rows = this.db.prepare('SELECT alias FROM entity_alias WHERE entity_id = ?').all(BigInt(id)) as Array<{ alias: string }>
    const display = (this.db.prepare('SELECT name FROM entity WHERE id = ?').get(BigInt(id)) as { name: string }).name
    const text = [display, ...rows.map(r => r.alias)].join(' ')
    this.db.prepare('DELETE FROM entity_fts WHERE rowid = ?').run(BigInt(id))
    this.db.prepare('INSERT INTO entity_fts (rowid, name) VALUES (?, ?)').run(BigInt(id), text)
  }

  private getEntityId(normName: string): number | undefined {
    const r = this.db.prepare('SELECT id FROM entity WHERE norm_name = ?').get(normName) as { id: number | bigint } | undefined
    return r === undefined ? undefined : Number(r.id)
  }

  /**
   * 关系 upsert（schema v4 bi-temporal 版本化语义）：
   * - 无 current 版本：插入新版本（valid_from=observedAt，valid_to=NULL）。
   * - 有 current 且 observedAt >= current.valid_from（同/新时间）：更新 current——
   *   weight+1、置信度加权均值、描述补位；**不**改 valid_from/valid_to（重复同时间
   *   幂等：不产生新版本、不取代；weight 聚合沿用 v3 行为，兼容旧测试/重索引）。
   * - observedAt < current.valid_from（更旧证据）：关闭 current（valid_to=observedAt、
   *   superseded_by=新版本 id），插入新版本（valid_from=observedAt，聚合从 1/conf 重开）。
   *   旧版本聚合值冻结。区间左闭右开：asOf=observedAt 时看到新版本。
   * 权重/置信度聚合始终落在生效（current）版本上。
   */
  private upsertRelationTx(src: number, dst: number, rel: RelationUpsert, chunkId: number, observedAt: number): number {
    const current = this.db.prepare(
      'SELECT id, weight, confidence, valid_from FROM relation WHERE src_id=? AND dst_id=? AND type=? AND valid_to IS NULL AND superseded_by IS NULL ORDER BY valid_from DESC, id DESC LIMIT 1')
      .get(BigInt(src), BigInt(dst), rel.type) as
      { id: number | bigint; weight: number | bigint; confidence: number; valid_from: number | bigint | null } | undefined
    let relId: number
    if (current) {
      const curId = Number(current.id)
      const from = current.valid_from === null ? observedAt : Number(current.valid_from)
      if (observedAt >= from) {
        // 同/新证据：聚合进 current（重复同时间幂等，不产生新版本）
        relId = curId
        const w = Number(current.weight)
        const c = Number(current.confidence)
        const newConf = (c * w + rel.confidence) / (w + 1) // 加权均值（0203 §1.6）
        this.db.prepare('UPDATE relation SET weight = weight + 1, confidence = ?, description = COALESCE(description, ?) WHERE id = ?')
          .run(newConf, rel.description, BigInt(curId))
      } else {
        // 更旧的证据：关闭 current 并插入历史版本
        const res = this.db.prepare(
          'INSERT INTO relation (src_id, dst_id, type, weight, description, confidence, valid_from, valid_to, superseded_by, recorded_at) VALUES (?, ?, ?, 1, ?, ?, ?, NULL, NULL, ?)')
          .run(BigInt(src), BigInt(dst), rel.type, rel.description, rel.confidence, BigInt(observedAt), BigInt(Date.now()))
        relId = Number(res.lastInsertRowid)
        this.db.prepare('UPDATE relation SET valid_to = ?, superseded_by = ? WHERE id = ?')
          .run(BigInt(observedAt), BigInt(relId), BigInt(curId))
      }
    } else {
      const res = this.db.prepare(
        'INSERT INTO relation (src_id, dst_id, type, weight, description, confidence, valid_from, valid_to, superseded_by, recorded_at) VALUES (?, ?, ?, 1, ?, ?, ?, NULL, NULL, ?)')
        .run(BigInt(src), BigInt(dst), rel.type, rel.description, rel.confidence, BigInt(observedAt), BigInt(Date.now()))
      relId = Number(res.lastInsertRowid)
    }
    this.db.prepare('INSERT OR IGNORE INTO relation_evidence (relation_id, chunk_id) VALUES (?, ?)').run(BigInt(relId), BigInt(chunkId))
    return relId
  }

  private bumpDegreeTx(id: number, delta: number): void {
    this.db.prepare('UPDATE entity SET degree = degree + ? WHERE id = ?').run(BigInt(delta), BigInt(id))
  }

  // ── 图读取 ─────────────────────────────────────────────────────────────────

  private mapEntity(r: EntityRowRaw): Entity {
    return {
      id: Number(r.id), normName: r.norm_name, name: r.name, type: r.type as EntityType,
      description: r.description, communityId: n(r.community_id), degree: Number(r.degree),
    }
  }

  private mapRelation(r: RelationRowRaw): Relation {
    return {
      id: Number(r.id), srcId: Number(r.src_id), dstId: Number(r.dst_id), type: r.type as RelationType,
      weight: Number(r.weight), description: r.description, confidence: Number(r.confidence),
      validFrom: n(r.valid_from), validTo: n(r.valid_to), supersededBy: n(r.superseded_by),
    }
  }

  /** schema v4 可见性 SQL：返回 WHERE 片段与参数。
   * - current（缺省）：valid_to IS NULL 且未被取代；
   * - asOf=T：valid_from <= T 且 (valid_to IS NULL OR valid_to > T)（左闭右开）；
   * - includeHistorical：不加任何时间条件。 */
  private relationVisibility(opts: RelationReadOptions | undefined): { sql: string; params: Array<string | bigint> } {
    if (opts?.includeHistorical === true) return { sql: '', params: [] }
    if (opts?.asOf !== undefined) {
      if (!Number.isFinite(opts.asOf) || opts.asOf < 0) throw new Error('INVALID_ASOF: asOf 必须为非负 epoch ms')
      return { sql: 'r.valid_from IS NOT NULL AND r.valid_from <= ? AND (r.valid_to IS NULL OR r.valid_to > ?)', params: [BigInt(Math.trunc(opts.asOf)), BigInt(Math.trunc(opts.asOf))] }
    }
    return { sql: 'r.valid_to IS NULL AND r.superseded_by IS NULL', params: [] }
  }

  getEntity(normName: string): Entity | null {
    const r = this.db.prepare('SELECT * FROM entity WHERE norm_name = ?').get(normName) as EntityRowRaw | undefined
    return r ? this.mapEntity(r) : null
  }

  /** 短 CJK 词（shorts，1–2 字）FTS trigram 索引不出，走 LIKE 兜底，
   * 命中按 degree 排序并排在 FTS 命中之后（0302 F5）。 */
  findEntitiesByLexical(terms: readonly string[], limit: number, shorts: readonly string[] = []): readonly EntityHit[] {
    if (terms.length === 0 && shorts.length === 0) return []
    const out: EntityHit[] = []
    const seen = new Set<number>()
    if (terms.length > 0) {
      const match = terms.map(t => `"${t.replaceAll('"', '""')}"`).join(' OR ')
      const rows = this.db.prepare(
        `SELECT e.*, bm25(entity_fts) AS score FROM entity_fts f JOIN entity e ON e.id = f.rowid
         WHERE entity_fts MATCH ? ORDER BY score LIMIT ?`,
      ).all(match, BigInt(limit)) as unknown as Array<EntityRowRaw & { score: number }>
      for (const r of rows) {
        seen.add(Number(r.id))
        out.push({ entity: this.mapEntity(r), score: r.score })
      }
    }
    if (shorts.length > 0) {
      const likes = shorts.map(() => `e.name LIKE ? ESCAPE '\\'`).join(' OR ')
      const params = shorts.map(s => `%${escapeLike(s)}%`)
      const rows = this.db.prepare(
        `SELECT e.* FROM entity e WHERE ${likes} ORDER BY e.degree DESC LIMIT ?`,
      ).all(...params, BigInt(limit)) as unknown as EntityRowRaw[]
      for (const r of rows) {
        const id = Number(r.id)
        if (seen.has(id) || out.length >= limit) continue
        seen.add(id)
        out.push({ entity: this.mapEntity(r), score: 0 })
      }
    }
    return out
  }

  neighbors(id: number, dir: 'out' | 'in' | 'both', types?: readonly string[], readOpts?: RelationReadOptions): readonly EdgeRow[] {
    // confidence < 0 = 审查排除（0207 §4.2）：遍历/证据组装一律过滤；
    // schema v4：缺省只看当前有效版本（valid_to IS NULL 且未被取代），asOf 按区间判断
    const conds: string[] = ['r.confidence >= 0']
    const params: (string | bigint)[] = []
    if (dir === 'out') conds.push('r.src_id = ?')
    else if (dir === 'in') conds.push('r.dst_id = ?')
    else conds.push('(r.src_id = ? OR r.dst_id = ?)')
    params.push(BigInt(id))
    if (dir === 'both') params.push(BigInt(id))
    if (types && types.length > 0) {
      conds.push(`r.type IN (${types.map(() => '?').join(',')})`)
      params.push(...types)
    }
    const vis = this.relationVisibility(readOpts)
    if (vis.sql !== '') { conds.push(vis.sql); params.push(...vis.params) }
    const rows = this.db.prepare(
      `SELECT r.*, se.name AS src_name, de.name AS dst_name, se.type AS src_type, de.type AS dst_type FROM relation r
       JOIN entity se ON se.id = r.src_id JOIN entity de ON de.id = r.dst_id
       WHERE ${conds.join(' AND ')} ORDER BY r.weight DESC`,
    ).all(...params) as unknown as Array<RelationRowRaw & { src_name: string; dst_name: string; src_type: string; dst_type: string }>
    return rows.map(r => ({ relation: this.mapRelation(r), srcName: r.src_name, dstName: r.dst_name, srcType: r.src_type, dstType: r.dst_type }))
  }

  /** BFS 遍历：节点预算硬上限 + 截断标记（0203 §2.3）。 */
  bfs(startIds: readonly number[], hops: number, dir: 'out' | 'in' | 'both',
    types: readonly string[] | undefined, budget: number, readOpts?: RelationReadOptions): SubgraphRows {
    const visited = new Set<number>(startIds)
    let frontier = [...startIds]
    const edges: EdgeRow[] = []
    let truncated = false
    for (let h = 0; h < hops; h++) {
      const next: number[] = []
      for (const node of frontier) {
        for (const edge of this.neighbors(node, dir, types, readOpts)) {
          const other = edge.relation.srcId === node ? edge.relation.dstId : edge.relation.srcId
          edges.push(edge)
          if (!visited.has(other)) {
            if (visited.size >= budget) { truncated = true; continue }
            visited.add(other)
            next.push(other)
          }
        }
      }
      if (next.length === 0) break
      frontier = next
    }
    const nodes = [...visited].map(id => this.getEntityById(id)).filter((e): e is Entity => e !== null)
    return { nodes, edges: dedupeEdges(edges), truncated }
  }

  getEntityById(id: number): Entity | null {
    const r = this.db.prepare('SELECT * FROM entity WHERE id = ?').get(BigInt(id)) as EntityRowRaw | undefined
    return r ? this.mapEntity(r) : null
  }

  /** 单条关系（审查判定时读置信度分桶用）。 */
  relationById(id: number): Relation | null {
    const r = this.db.prepare('SELECT * FROM relation WHERE id = ?').get(BigInt(id)) as RelationRowRaw | undefined
    return r ? this.mapRelation(r) : null
  }

  chunksForEntities(ids: readonly number[], limitPerEntity: number): readonly ChunkRef[] {
    const out: ChunkRef[] = []
    const seen = new Set<number>()
    for (const id of ids) {
      const rows = this.db.prepare(
        `SELECT c.* FROM mention m JOIN chunk c ON c.id = m.chunk_id
         WHERE m.entity_id = ? AND c.source_id NOT IN (SELECT id FROM source WHERE state = 'disabled') LIMIT ?`,
      ).all(BigInt(id), BigInt(limitPerEntity)) as Array<Record<string, unknown>>
      for (const r of rows) {
        const cid = Number(r.id as number | bigint)
        if (seen.has(cid)) continue
        seen.add(cid)
        const chunk = this.getChunkById(cid)
        if (chunk) out.push(chunk)
      }
    }
    return out
  }

  allEntities(): readonly Entity[] {
    return (this.db.prepare('SELECT * FROM entity').all() as unknown as EntityRowRaw[]).map(r => this.mapEntity(r))
  }

  /** 实体别名（0202 §3：展示名变体/别名表；OKF 导出与审查用）。 */
  aliasesOf(entityId: number): readonly string[] {
    return (this.db.prepare('SELECT alias FROM entity_alias WHERE entity_id = ? ORDER BY alias').all(BigInt(entityId)) as Array<{ alias: string }>)
      .map(r => r.alias)
  }

  // ── 身份管理：别名、手动合并/撤销与审计（v0.3 P1）────────────────────────

  private logAliasAuditTx(entityId: number, alias: string, action: 'add' | 'remove', actor: 'auto' | 'user', at: number): void {
    this.db.prepare('INSERT INTO alias_audit (entity_id, alias, action, actor, at) VALUES (?, ?, ?, ?, ?)')
      .run(BigInt(entityId), alias, action, actor, BigInt(at))
  }

  private insertMergeAuditTx(e: {
    readonly sourceId: number | null; readonly targetId: number; readonly sourceName: string; readonly targetName: string
    readonly rule: 'manual-merge' | 'norm-name' | 'norm-split'; readonly score: number; readonly at: number; readonly snapshot: unknown | null
  }): number {
    const res = this.db.prepare(`INSERT INTO entity_merge_audit
      (source_entity_id, target_entity_id, source_name, target_name, rule, score, at, snapshot_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      e.sourceId === null ? null : BigInt(e.sourceId), BigInt(e.targetId), e.sourceName, e.targetName, e.rule, e.score, BigInt(e.at),
      e.snapshot === null ? null : JSON.stringify(e.snapshot),
    )
    return Number(res.lastInsertRowid)
  }

  /** 只清手动合并的快照（任何后续图变更/别名编辑/抽取/forget 都会使旧 undo 失效，历史行保留）；
   * 0319 起自动 norm-name 归并行的 snapshot_json 是轻量审计细节（被拆分依据），不受失效影响。 */
  private invalidateOpenMergeSnapshotsTx(): void {
    this.db.exec("UPDATE entity_merge_audit SET snapshot_json = NULL WHERE rule = 'manual-merge' AND undone_at IS NULL AND snapshot_json IS NOT NULL")
  }

  listMergeAudit(limit = 50): readonly MergeAuditEntry[] {
    const lim = Math.max(1, Math.min(200, Math.trunc(limit)))
    const rows = this.db.prepare(`SELECT id, source_entity_id, target_entity_id, source_name, target_name, rule, score, at, undone_at, split_at,
        CASE WHEN snapshot_json IS NOT NULL THEN 1 ELSE 0 END AS has_snapshot
      FROM entity_merge_audit ORDER BY id DESC LIMIT ?`).all(BigInt(lim)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: Number(r.id as number | bigint), sourceId: n(r.source_entity_id as number | bigint | null),
      targetId: Number(r.target_entity_id as number | bigint), sourceName: r.source_name as string, targetName: r.target_name as string,
      rule: r.rule as 'manual-merge' | 'norm-name' | 'norm-split', score: Number(r.score), at: Number(r.at as number | bigint),
      undoneAt: n(r.undone_at as number | bigint | null),
      canUndo: r.rule === 'manual-merge' && Number(r.has_snapshot) === 1 && r.undone_at === null,
      splitAt: n(r.split_at as number | bigint | null),
      canSplit: r.rule === 'norm-name' && r.split_at === null,
    }))
  }

  listAliasAudit(limit = 50): readonly AliasAuditEntry[] {
    const lim = Math.max(1, Math.min(200, Math.trunc(limit)))
    const rows = this.db.prepare('SELECT id, entity_id, alias, action, actor, at FROM alias_audit ORDER BY id DESC LIMIT ?').all(BigInt(lim)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: Number(r.id as number | bigint), entityId: Number(r.entity_id as number | bigint), alias: r.alias as string,
      action: r.action as 'add' | 'remove', actor: r.actor as 'auto' | 'user', at: Number(r.at as number | bigint),
    }))
  }

  private identityEntityOf(e: Entity): IdentityEntity {
    return { id: e.id, name: e.name, type: e.type, degree: e.degree, communityId: e.communityId, aliases: this.aliasesOf(e.id) }
  }

  identityEntity(entityId: number): IdentityEntity | null {
    const e = this.getEntityById(entityId)
    return e ? this.identityEntityOf(e) : null
  }

  /** 面板身份管理总览：按名/别名/规范化名过滤（空=全部）；含最近合并与别名审计。 */
  identityOverview(kbName: string, query = '', limit = 30): IdentityOverview {
    const lim = Math.max(1, Math.min(100, Math.trunc(limit)))
    const q = query.trim().toLowerCase()
    let rows: Array<{ id: number | bigint }>
    if (q === '') {
      rows = this.db.prepare('SELECT id FROM entity ORDER BY degree DESC, id ASC LIMIT ?').all(BigInt(lim)) as Array<{ id: number | bigint }>
    } else {
      const pat = `%${escapeLike(q)}%`
      rows = this.db.prepare(`SELECT e.id FROM entity e
        WHERE e.name LIKE ? ESCAPE '\\' OR e.norm_name LIKE ? ESCAPE '\\'
           OR EXISTS (SELECT 1 FROM entity_alias a WHERE a.entity_id = e.id AND a.alias LIKE ? ESCAPE '\\')
        ORDER BY e.degree DESC, e.id ASC LIMIT ?`).all(pat, pat, pat, BigInt(lim)) as Array<{ id: number | bigint }>
    }
    const entities: IdentityEntity[] = []
    for (const r of rows) {
      const e = this.getEntityById(Number(r.id))
      if (e) entities.push(this.identityEntityOf(e))
    }
    return {
      kbName, ruleVersion: this.meta('merge_rule_version') ?? MERGE_RULE_VERSION,
      entities, merges: this.listMergeAudit(30), aliasAudit: this.listAliasAudit(20),
    }
  }

  /** 手动添加别名（用户/面板，actor=user）：去首尾空白/折叠内部空白；刷新实体 FTS（种子别名扩展）。 */
  addAlias(entityId: number, rawAlias: string, actor: 'user' | 'auto' = 'user'): AliasMutationResult {
    const ent = this.getEntityById(entityId)
    if (!ent) throw new Error('ENTITY_NOT_FOUND: 实体不存在')
    const alias = rawAlias.trim().replace(/\s+/g, ' ')
    if (alias === '' || alias.length > 120 || /[\u0000-\u001f\u007f]/.test(rawAlias)) throw new Error('INVALID_ALIAS: 别名必须为 1–120 字符且不含控制字符')
    if (alias === ent.name) return { entity: this.identityEntityOf(ent), changed: false }
    const existing = this.aliasesOf(entityId)
    if (existing.includes(alias)) return { entity: this.identityEntityOf(ent), changed: false }
    if (existing.length >= 50) throw new Error('INVALID_ALIAS: 单实体别名上限 50')
    return this.tx(() => {
      this.invalidateOpenMergeSnapshotsTx()
      const res = this.db.prepare('INSERT OR IGNORE INTO entity_alias (entity_id, alias) VALUES (?, ?)').run(BigInt(entityId), alias)
      const changed = Number(res.changes) > 0
      if (changed) {
        this.logAliasAuditTx(entityId, alias, 'add', actor, Date.now())
        this.rebuildEntityFtsTx(entityId)
      }
      return { entity: this.identityEntity(entityId) as IdentityEntity, changed }
    })
  }

  private recomputeDegreesTx(): void {
    this.db.exec('UPDATE entity SET degree = (SELECT COUNT(*) FROM relation r WHERE r.src_id = entity.id OR r.dst_id = entity.id)')
  }

  private captureMergeSnapshotTx(sourceId: number, targetId: number): MergeSnapshot {
    const rawEntities = this.db.prepare('SELECT id, norm_name, name, type, description, community_id, degree FROM entity WHERE id IN (?, ?) ORDER BY id')
      .all(BigInt(sourceId), BigInt(targetId)) as Array<Record<string, unknown>>
    const rawAliases = this.db.prepare('SELECT entity_id, alias FROM entity_alias WHERE entity_id IN (?, ?) ORDER BY entity_id, alias')
      .all(BigInt(sourceId), BigInt(targetId)) as Array<Record<string, unknown>>
    const rawMentions = this.db.prepare('SELECT id, chunk_id, entity_id, span_start, span_end FROM mention WHERE entity_id IN (?, ?) ORDER BY id')
      .all(BigInt(sourceId), BigInt(targetId)) as Array<Record<string, unknown>>
    const rawRelations = this.db.prepare('SELECT id, src_id, dst_id, type, weight, description, confidence, valid_from, valid_to, superseded_by, recorded_at FROM relation WHERE src_id IN (?, ?) OR dst_id IN (?, ?) ORDER BY id')
      .all(BigInt(sourceId), BigInt(targetId), BigInt(sourceId), BigInt(targetId)) as Array<Record<string, unknown>>
    const relIds = rawRelations.map(r => Number(r.id as number | bigint))
    const rawEvidence = relIds.length === 0 ? [] : this.db.prepare(`SELECT relation_id, chunk_id FROM relation_evidence WHERE relation_id IN (${relIds.map(() => '?').join(',')}) ORDER BY relation_id, chunk_id`)
      .all(...relIds.map(id => BigInt(id))) as Array<Record<string, unknown>>
    const rawDerived = this.db.prepare(`SELECT source_id, kind, obj_id FROM source_derived
      WHERE (kind = 'entity' AND obj_id IN (?, ?))
         OR (kind = 'relation' AND obj_id IN (SELECT id FROM relation WHERE src_id IN (?, ?) OR dst_id IN (?, ?)))`)
      .all(BigInt(sourceId), BigInt(targetId), BigInt(sourceId), BigInt(targetId), BigInt(sourceId), BigInt(targetId)) as Array<Record<string, unknown>>
    return {
      entities: rawEntities.map(r => ({
        id: Number(r.id as number | bigint), normName: r.norm_name as string, name: r.name as string, type: r.type as string,
        description: (r.description as string | null), communityId: n(r.community_id as number | bigint | null), degree: Number(r.degree as number | bigint),
      })),
      aliases: rawAliases.map(r => ({ entityId: Number(r.entity_id as number | bigint), alias: r.alias as string })),
      mentions: rawMentions.map(r => ({ id: Number(r.id as number | bigint), chunkId: Number(r.chunk_id as number | bigint), entityId: Number(r.entity_id as number | bigint), spanStart: Number(r.span_start as number | bigint), spanEnd: Number(r.span_end as number | bigint) })),
      relations: rawRelations.map(r => ({ id: Number(r.id as number | bigint), srcId: Number(r.src_id as number | bigint), dstId: Number(r.dst_id as number | bigint), type: r.type as string, weight: Number(r.weight as number | bigint), description: (r.description as string | null), confidence: Number(r.confidence), validFrom: n(r.valid_from as number | bigint | null), validTo: n(r.valid_to as number | bigint | null), supersededBy: n(r.superseded_by as number | bigint | null), recordedAt: n(r.recorded_at as number | bigint | null) })),
      relationEvidence: rawEvidence.map(r => ({ relationId: Number(r.relation_id as number | bigint), chunkId: Number(r.chunk_id as number | bigint) })),
      sourceDerived: rawDerived.map(r => ({ sourceId: Number(r.source_id as number | bigint), kind: r.kind as string, objId: Number(r.obj_id as number | bigint) })),
    }
  }

  /** 手动合并实体（审计+快照，可立即撤销）：迁移 mentions/aliases/relations/lineage 到 target。
   * 关系碰撞按 weight/加权 confidence 合并；自环丢弃；任何后续图变更会使旧快照失效。 */
  mergeEntities(sourceId: number, targetId: number): MergeEntitiesResult {
    if (!Number.isFinite(sourceId) || !Number.isFinite(targetId)) throw new Error('INVALID_MERGE: 实体 id 非法')
    if (sourceId === targetId) throw new Error('INVALID_MERGE: 源实体与目标实体不能相同')
    return this.tx(() => {
      this.invalidateOpenMergeSnapshotsTx()
      const src = this.getEntityById(sourceId)
      const tgt = this.getEntityById(targetId)
      if (!src || !tgt) throw new Error('ENTITY_NOT_FOUND: 要合并的实体不存在')
      this.markCommunitiesDirty() // 0320：合并改动图结构，置位兜底重算
      const at = Date.now()
      const snapshot = this.captureMergeSnapshotTx(sourceId, targetId)
      this.db.prepare('UPDATE mention SET entity_id = ? WHERE entity_id = ?').run(BigInt(targetId), BigInt(sourceId))
      for (const alias of [...this.aliasesOf(sourceId), src.name]) {
        if (alias !== tgt.name) this.db.prepare('INSERT OR IGNORE INTO entity_alias (entity_id, alias) VALUES (?, ?)').run(BigInt(targetId), alias)
      }
      const relRows = this.db.prepare('SELECT id, src_id, dst_id, type, weight, description, confidence FROM relation WHERE src_id IN (?, ?) OR dst_id IN (?, ?)')
        .all(BigInt(sourceId), BigInt(targetId), BigInt(sourceId), BigInt(targetId)) as Array<Record<string, unknown>>
      for (const row of relRows) {
        const srcId = Number(row.src_id as number | bigint); const dstId = Number(row.dst_id as number | bigint)
        if (srcId !== sourceId && dstId !== sourceId) continue
        const relId = Number(row.id as number | bigint); const type = row.type as string
        const weight = Number(row.weight as number | bigint); const confidence = Number(row.confidence)
        const description = (row.description as string | null)
        const ns = srcId === sourceId ? targetId : srcId
        const nd = dstId === sourceId ? targetId : dstId
        if (ns === nd) {
          this.db.prepare('DELETE FROM relation WHERE id = ?').run(BigInt(relId))
          this.db.prepare("DELETE FROM source_derived WHERE kind = 'relation' AND obj_id = ?").run(BigInt(relId))
          continue
        }
        // schema v4：优先并入该三元组的 current 版本（历史版本不接收聚合）
        const dup = this.db.prepare('SELECT id, weight, confidence, description FROM relation WHERE src_id = ? AND dst_id = ? AND type = ? AND id <> ? AND valid_to IS NULL AND superseded_by IS NULL')
          .get(BigInt(ns), BigInt(nd), type, BigInt(relId)) as { id: number | bigint; weight: number | bigint; confidence: number; description: string | null } | undefined
        if (dup) {
          const dupId = Number(dup.id); const w1 = Number(dup.weight); const c1 = Number(dup.confidence)
          const total = w1 + weight
          const mixed = c1 < 0 || confidence < 0 ? -1 : (c1 * w1 + confidence * weight) / total
          this.db.prepare('UPDATE relation SET weight = ?, confidence = ?, description = ? WHERE id = ?').run(BigInt(total), mixed, dup.description ?? description, BigInt(dupId))
          this.db.prepare('INSERT OR IGNORE INTO relation_evidence (relation_id, chunk_id) SELECT ?, chunk_id FROM relation_evidence WHERE relation_id = ?').run(BigInt(dupId), BigInt(relId))
          this.db.prepare("INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id) SELECT source_id, 'relation', ? FROM source_derived WHERE kind = 'relation' AND obj_id = ?").run(BigInt(dupId), BigInt(relId))
          this.db.prepare("DELETE FROM source_derived WHERE kind = 'relation' AND obj_id = ?").run(BigInt(relId))
          this.db.prepare('DELETE FROM relation WHERE id = ?').run(BigInt(relId))
        } else {
          this.db.prepare('UPDATE relation SET src_id = ?, dst_id = ? WHERE id = ?').run(BigInt(ns), BigInt(nd), BigInt(relId))
        }
      }
      this.db.prepare("INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id) SELECT source_id, 'entity', ? FROM source_derived WHERE kind = 'entity' AND obj_id = ?").run(BigInt(targetId), BigInt(sourceId))
      this.db.prepare("DELETE FROM source_derived WHERE kind = 'entity' AND obj_id = ?").run(BigInt(sourceId))
      this.db.prepare('UPDATE entity SET description = COALESCE(description, ?), community_id = COALESCE(community_id, ?) WHERE id = ?')
        .run(src.description, src.communityId === null ? null : BigInt(src.communityId), BigInt(targetId))
      this.db.prepare('DELETE FROM entity_fts WHERE rowid = ?').run(BigInt(sourceId))
      this.db.prepare('DELETE FROM entity WHERE id = ?').run(BigInt(sourceId))
      this.pruneSourceDerivedTx()
      this.recomputeDegreesTx()
      this.rebuildEntityFtsTx(targetId)
      const auditId = this.insertMergeAuditTx({ sourceId, targetId, sourceName: src.name, targetName: tgt.name, rule: 'manual-merge', score: 1, at, snapshot })
      const audit = this.listMergeAudit(200).find(a => a.id === auditId)
      if (audit === undefined) throw new Error('INVALID_MERGE: 审计写入失败')
      return { audit, target: this.identityEntity(targetId) as IdentityEntity }
    })
  }

  /** 撤销最近一次手动合并（恢复合并前实体/别名/mention/关系/证据/lineage，不恢复审计历史本身）。 */
  undoMerge(auditId: number): UndoMergeResult {
    return this.tx(() => {
      const row = this.db.prepare('SELECT id, rule, snapshot_json, undone_at FROM entity_merge_audit WHERE id = ?').get(BigInt(auditId)) as
        { id: number | bigint; rule: string; snapshot_json: string | null; undone_at: number | bigint | null } | undefined
      if (!row) throw new Error('MERGE_NOT_FOUND: 合并审计记录不存在')
      if (row.undone_at !== null && row.undone_at !== undefined) throw new Error('MERGE_ALREADY_UNDONE: 该合并已撤销')
      if (row.rule !== 'manual-merge' || typeof row.snapshot_json !== 'string' || row.snapshot_json === '') {
        throw new Error('MERGE_NOT_UNDOABLE: 仅最近一次手动合并可撤销（自动 norm-name 归并请用拆分 splitAutoMerge；后续变更会使快照失效）')
      }
      let snap: MergeSnapshot
      try { snap = JSON.parse(row.snapshot_json) as MergeSnapshot } catch { throw new Error('MERGE_NOT_UNDOABLE: 快照损坏') }
      if (!Array.isArray(snap.entities) || snap.entities.length === 0 || !Array.isArray(snap.aliases) || !Array.isArray(snap.mentions)
        || !Array.isArray(snap.relations) || !Array.isArray(snap.relationEvidence) || !Array.isArray(snap.sourceDerived)) {
        throw new Error('MERGE_NOT_UNDOABLE: 快照损坏')
      }
      const ids = snap.entities.map(e => e.id)
      if (ids.some(id => !Number.isInteger(id))) throw new Error('MERGE_NOT_UNDOABLE: 快照损坏')
      const ph = ids.map(() => '?').join(',')
      const bip = ids.map(id => BigInt(id))
      this.db.prepare(`DELETE FROM entity_fts WHERE rowid IN (${ph})`).run(...bip)
      this.db.prepare(`DELETE FROM relation WHERE src_id IN (${ph}) OR dst_id IN (${ph})`).run(...bip, ...bip)
      this.db.prepare(`DELETE FROM mention WHERE entity_id IN (${ph})`).run(...bip)
      this.db.prepare(`DELETE FROM entity_alias WHERE entity_id IN (${ph})`).run(...bip)
      this.db.prepare(`DELETE FROM source_derived WHERE (kind = 'entity' AND obj_id IN (${ph})) OR (kind = 'relation' AND obj_id NOT IN (SELECT id FROM relation))`).run(...bip)
      this.db.prepare(`DELETE FROM entity WHERE id IN (${ph})`).run(...bip)
      for (const e of snap.entities) {
        this.db.prepare('INSERT INTO entity (id, norm_name, name, type, description, community_id, degree) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(BigInt(e.id), e.normName, e.name, e.type, e.description, e.communityId === null ? null : BigInt(e.communityId), BigInt(e.degree))
      }
      for (const a of snap.aliases) this.db.prepare('INSERT OR IGNORE INTO entity_alias (entity_id, alias) VALUES (?, ?)').run(BigInt(a.entityId), a.alias)
      for (const m of snap.mentions) {
        this.db.prepare('INSERT INTO mention (id, chunk_id, entity_id, span_start, span_end) VALUES (?, ?, ?, ?, ?)')
          .run(BigInt(m.id), BigInt(m.chunkId), BigInt(m.entityId), BigInt(m.spanStart), BigInt(m.spanEnd))
      }
      for (const r of snap.relations) {
        this.db.prepare('INSERT INTO relation (id, src_id, dst_id, type, weight, description, confidence, valid_from, valid_to, superseded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(BigInt(r.id), BigInt(r.srcId), BigInt(r.dstId), r.type, BigInt(r.weight), r.description, r.confidence,
            r.validFrom === null ? null : BigInt(r.validFrom), r.validTo === null ? null : BigInt(r.validTo),
            r.supersededBy === null ? null : BigInt(r.supersededBy), r.recordedAt === null ? null : BigInt(r.recordedAt))
      }
      for (const ev of snap.relationEvidence) {
        this.db.prepare('INSERT OR IGNORE INTO relation_evidence (relation_id, chunk_id) VALUES (?, ?)').run(BigInt(ev.relationId), BigInt(ev.chunkId))
      }
      for (const d of snap.sourceDerived) {
        this.db.prepare('INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id) VALUES (?, ?, ?)').run(BigInt(d.sourceId), d.kind, BigInt(d.objId))
      }
      for (const e of snap.entities) this.rebuildEntityFtsTx(e.id)
      this.recomputeDegreesTx()
      this.pruneSourceDerivedTx()
      this.markCommunitiesDirty() // 0320：撤销合并改动图结构，置位兜底重算
      this.db.prepare('UPDATE entity_merge_audit SET undone_at = ? WHERE id = ?').run(BigInt(Date.now()), BigInt(auditId))
      const audit = this.listMergeAudit(200).find(a => a.id === auditId) as MergeAuditEntry
      const restored: IdentityEntity[] = []
      for (const id of ids) {
        const e = this.entityById(id)
        if (e) restored.push(this.identityEntityOf(e))
      }
      return { audit, restored }
    })
  }

  /** 拆分自动 norm-name 归并（0319）：把被自动并入目标的展示名恢复为独立实体。
   *
   * 策略（保守、不伪造）：
   * - mentions：按 mention span 在 chunk 原文中精确匹配该展示名（normName 归一化比较），
   *   命中的 mention 迁移到新实体，其余保留在目标；
   * - 别名：从目标移除该展示名（写 alias_audit remove/user），新实体展示名即该名称；
   * - lineage：按迁移 mention 所在 chunk 的 source 重建新实体的 source_derived；
   * - 关系/证据：无法可靠归属（合并时已丢失端点信息），保守保留在目标实体，不伪造迁移；
   * - FTS/degree：两实体均重建/重算；
   * - 快照：旧库无 before 快照也能拆（依赖 mentions/原文重建）；新库自动归并行附轻量审计
   *   细节快照（信息性，拆分不依赖）。拆分本身写一条 rule='norm-split' 审计（含迁移清单快照）。
   */
  splitAutoMerge(auditId: number): SplitAutoMergeResult {
    if (!Number.isSafeInteger(auditId) || auditId <= 0) throw new Error('INVALID_SPLIT: 审计 id 非法')
    return this.tx(() => {
      const row = this.db.prepare('SELECT id, rule, target_entity_id, source_name, split_at FROM entity_merge_audit WHERE id = ?').get(BigInt(auditId)) as
        { id: number | bigint; rule: string; target_entity_id: number | bigint; source_name: string; split_at: number | bigint | null } | undefined
      if (!row) throw new Error('SPLIT_NOT_FOUND: 归并审计记录不存在')
      if (row.rule !== 'norm-name') throw new Error('SPLIT_NOT_AUTO_MERGE: 仅自动 norm-name 归并可拆分（手动合并请用撤销）')
      if (row.split_at !== null && row.split_at !== undefined) throw new Error('SPLIT_ALREADY_DONE: 该自动归并已拆分')
      const targetId = Number(row.target_entity_id)
      const target = this.getEntityById(targetId)
      if (!target) throw new Error('ENTITY_NOT_FOUND: 目标实体不存在')
      const alias = String(row.source_name).trim().replace(/\s+/g, ' ')
      const norm = normName(alias)
      if (norm === '') throw new Error('INVALID_SPLIT: 归并展示名规范化后为空')
      // 保守校验：该名称必须仍是目标的别名（被手动移除/改名后无法可靠归属，拒绝拆分）
      if (!this.aliasesOf(targetId).includes(alias)) {
        throw new Error('SPLIT_SOURCE_MISSING: 该展示名已不是目标实体的别名（可能被手动移除），保守拒绝拆分')
      }
      // 新实体规范名：与目标规范名不同则直接复用；相同（自动归并的常态）用拆分作用域规范名，
      // 规避 norm_name UNIQUE——作用域规范名只用于表内唯一性，检索走 FTS/别名。
      let newNorm = norm
      if (newNorm === target.normName || this.getEntityId(newNorm) !== undefined) {
        newNorm = `${norm}::split#${auditId}`
      }
      if (this.getEntityId(newNorm) !== undefined) throw new Error('SPLIT_NAME_CONFLICT: 拆分规范名冲突（可能重复拆分）')
      // mentions：span 原文归一化后等于该展示名的才迁移，其余保留在目标
      const mentionRows = this.db.prepare(
        'SELECT m.id, m.chunk_id, m.span_start, m.span_end, c.source_id, c.text FROM mention m JOIN chunk c ON c.id = m.chunk_id WHERE m.entity_id = ? ORDER BY m.id',
      ).all(BigInt(targetId)) as Array<Record<string, unknown>>
      const now = Date.now()
      const res = this.db.prepare('INSERT INTO entity (norm_name, name, type, description, community_id, degree) VALUES (?, ?, ?, ?, NULL, 0)')
        .run(newNorm, alias, target.type, null)
      const newId = Number(res.lastInsertRowid)
      const movedMentions: { id: number; chunkId: number }[] = []
      for (const r of mentionRows) {
        const spanStart = Number(r.span_start as number | bigint)
        const spanEnd = Number(r.span_end as number | bigint)
        const spanText = String(r.text).slice(spanStart, spanEnd)
        if (normName(spanText) !== norm) continue
        this.db.prepare('UPDATE mention SET entity_id = ? WHERE id = ?').run(BigInt(newId), BigInt(r.id as number | bigint))
        movedMentions.push({ id: Number(r.id as number | bigint), chunkId: Number(r.chunk_id as number | bigint) })
      }
      // 别名迁移：目标移除（审计 user/remove），新实体展示名即该名称
      this.db.prepare('DELETE FROM entity_alias WHERE entity_id = ? AND alias = ?').run(BigInt(targetId), alias)
      this.logAliasAuditTx(targetId, alias, 'remove', 'user', now)
      // lineage：迁移 mention 所在 chunk 的来源 → 新实体
      this.db.prepare("INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id) SELECT DISTINCT c.source_id, 'entity', ? FROM mention m JOIN chunk c ON c.id = m.chunk_id WHERE m.entity_id = ?")
        .run(BigInt(newId), BigInt(newId))
      this.db.prepare('INSERT INTO entity_fts (rowid, name) VALUES (?, ?)').run(BigInt(newId), alias)
      this.rebuildEntityFtsTx(targetId)
      this.recomputeDegreesTx()
      const snapshot = { kind: 'norm-split', alias, targetId, newEntityId: newId, newEntityNorm: newNorm, movedMentions }
      const auditRowId = this.insertMergeAuditTx({
        sourceId: newId, targetId, sourceName: alias, targetName: target.name,
        rule: 'norm-split', score: 1, at: now, snapshot,
      })
      this.db.prepare('UPDATE entity_merge_audit SET split_at = ? WHERE id = ?').run(BigInt(now), BigInt(auditId))
      const audit = this.listMergeAudit(200).find(a => a.id === auditRowId) as MergeAuditEntry
      return { audit, target: this.identityEntityOf(target), restored: this.identityEntityOf(this.getEntityById(newId) as Entity), movedMentions: movedMentions.length }
    })
  }

  private entityById(id: number): Entity | null {
    const e = this.getEntityById(id)
    return e
  }

  /** 移除别名（不含展示名本身；展示名仍保留在 FTS）。 */
  removeAlias(entityId: number, rawAlias: string, actor: 'user' | 'auto' = 'user'): AliasMutationResult {
    const ent = this.getEntityById(entityId)
    if (!ent) throw new Error('ENTITY_NOT_FOUND: 实体不存在')
    const alias = rawAlias.trim().replace(/\s+/g, ' ')
    if (alias === '') throw new Error('INVALID_ALIAS: 别名为空')
    return this.tx(() => {
      this.invalidateOpenMergeSnapshotsTx()
      const res = this.db.prepare('DELETE FROM entity_alias WHERE entity_id = ? AND alias = ?').run(BigInt(entityId), alias)
      const changed = Number(res.changes) > 0
      if (changed) {
        this.logAliasAuditTx(entityId, alias, 'remove', actor, Date.now())
        this.rebuildEntityFtsTx(entityId)
      }
      return { entity: this.identityEntity(entityId) as IdentityEntity, changed }
    })
  }

  entitiesByCommunity(communityId: number, limit = 50): readonly Entity[] {
    return (this.db.prepare('SELECT * FROM entity WHERE community_id = ? ORDER BY degree DESC LIMIT ?')
      .all(BigInt(communityId), BigInt(limit)) as unknown as EntityRowRaw[]).map(r => this.mapEntity(r))
  }

  communityOf(communityId: number): Community | null {
    const r = this.db.prepare('SELECT * FROM community WHERE id = ?').get(BigInt(communityId)) as Record<string, unknown> | undefined
    if (!r) return null
    return {
      id: Number(r.id as number | bigint), level: Number(r.level as number | bigint),
      label: Number(r.label as number | bigint), fingerprint: r.fingerprint as string,
      memberCount: Number(r.member_count as number | bigint),
      stableKey: (r.stable_key as string | null | undefined) ?? null,
    }
  }

  /** 实体搜索（浏览页前缀/子串检索，FTS 命中 + LIKE 兜底）。 */
  searchEntityCards(terms: readonly string[], limit: number, shorts: readonly string[] = []): readonly EntityRowRaw[] {
    let byFts: EntityRowRaw[] = []
    if (terms.length > 0) {
      const match = terms.map(t => `"${t.replaceAll('"', '""')}"`).join(' OR ')
      byFts = this.db.prepare(
        `SELECT e.* FROM entity_fts f JOIN entity e ON e.id = f.rowid WHERE entity_fts MATCH ? ORDER BY e.degree DESC LIMIT ?`,
      ).all(match, BigInt(limit)) as unknown as EntityRowRaw[]
    }
    if (byFts.length > 0) return byFts
    const tokens = terms.length > 0 ? terms : shorts
    if (tokens.length === 0) return byFts
    const likes = tokens.map(() => 'norm_name LIKE ?').join(' OR ')
    const params = tokens.map(t => `%${escapeLike(t.toLowerCase())}%`)
    return this.db.prepare(
      `SELECT * FROM entity WHERE ${likes} ESCAPE '\\' ORDER BY degree DESC LIMIT ?`,
    ).all(...params, BigInt(limit)) as unknown as EntityRowRaw[]
  }

  /** 浏览页抽样审查：按置信度升序抽 N 条关系（低置信优先，确定性）。
   * confidence < 0（审查排除）与已判条目不进入抽样。 */
  sampleRelations(limit: number, excludeIds: readonly number[]): readonly { relation: Relation; srcName: string; dstName: string }[] {
    const excl = excludeIds.length > 0 ? `AND id NOT IN (${excludeIds.map(() => '?').join(',')})` : ''
    const params: (number | bigint)[] = [...excludeIds.map(BigInt), BigInt(limit)]
    const rows = this.db.prepare(
      `SELECT * FROM relation WHERE confidence >= 0 AND confidence < 1.0 ${excl} ORDER BY confidence ASC, id ASC LIMIT ?`,
    ).all(...params) as unknown as RelationRowRaw[]
    const need = limit - rows.length
    let rest = rows
    if (need > 0) {
      const full = this.db.prepare(
        `SELECT * FROM relation WHERE confidence >= 1.0 ${excl} ORDER BY id ASC LIMIT ?`,
      ).all(...params) as unknown as RelationRowRaw[]
      rest = [...rows, ...full]
    }
    return rest.map(r => {
      const rel = this.mapRelation(r)
      const src = this.getEntityById(rel.srcId)
      const dst = this.getEntityById(rel.dstId)
      return { relation: rel, srcName: src?.name ?? '?', dstName: dst?.name ?? '?' }
    })
  }

  /** 关系的 mention 原文（审查页右栏）。 */
  relationEvidence(relationId: number): readonly { path: string; startLine: number; endLine: number; text: string; spanStart: number | null; spanEnd: number | null }[] {
    // 注意扇出：同 chunk 内 src/dst 端点各有多条 mention 时 JOIN 会翻倍，
    // 按 chunk 去重（保留最早 mention span），一条证据 = 一个 chunk。
    const rows = this.db.prepare(
      `SELECT re.chunk_id AS chunkId, s.path, c.start_line, c.end_line, c.text, m.span_start AS spanStart, m.span_end AS spanEnd
       FROM relation_evidence re
       JOIN chunk c ON c.id = re.chunk_id
       JOIN source s ON s.id = c.source_id
       LEFT JOIN mention m ON m.chunk_id = re.chunk_id AND (m.entity_id = (SELECT src_id FROM relation WHERE id = ?) OR m.entity_id = (SELECT dst_id FROM relation WHERE id = ?))
       WHERE re.relation_id = ?
         AND c.source_id NOT IN (SELECT id FROM source WHERE state = 'disabled')
       LIMIT 12`,
    ).all(BigInt(relationId), BigInt(relationId), BigInt(relationId)) as Array<Record<string, unknown>>
    const byChunk = new Map<number, { path: string; startLine: number; endLine: number; text: string; spanStart: number | null; spanEnd: number | null }>()
    for (const r of rows) {
      const chunkId = Number(r.chunkId as number | bigint)
      if (byChunk.has(chunkId)) continue
      byChunk.set(chunkId, {
        path: r.path as string,
        startLine: Number(r.start_line as number | bigint),
        endLine: Number(r.end_line as number | bigint),
        text: r.text as string,
        spanStart: r.spanStart === null || r.spanStart === undefined ? null : Number(r.spanStart as number | bigint),
        spanEnd: r.spanEnd === null || r.spanEnd === undefined ? null : Number(r.spanEnd as number | bigint),
      })
    }
    return [...byChunk.values()]
  }

  /** 给定实体集内部的边（local 证据组装用）。 */
  relationsAmong(entityIds: ReadonlySet<number>, limit = 40, readOpts?: RelationReadOptions): readonly EdgeRow[] {
    if (entityIds.size === 0) return []
    const ph = [...entityIds].map(() => '?').join(',')
    const params = [...entityIds].map(BigInt)
    const vis = this.relationVisibility(readOpts)
    const visSql = vis.sql === '' ? '' : ` AND ${vis.sql}`
    const rows = this.db.prepare(
      `SELECT r.*, se.name AS src_name, de.name AS dst_name, se.type AS src_type, de.type AS dst_type FROM relation r
       JOIN entity se ON se.id = r.src_id JOIN entity de ON de.id = r.dst_id
       WHERE r.confidence >= 0${visSql} AND r.src_id IN (${ph}) AND r.dst_id IN (${ph}) ORDER BY r.weight DESC LIMIT ?`,
    ).all(...vis.params, ...params, ...params, BigInt(limit)) as unknown as Array<RelationRowRaw & { src_name: string; dst_name: string; src_type: string; dst_type: string }>
    return rows.map(r => ({ relation: this.mapRelation(r), srcName: r.src_name, dstName: r.dst_name, srcType: r.src_type, dstType: r.dst_type }))
  }

  /** chunk 内被提及的实体 id（chunk FTS 反查种子的桥，0203 §2.1）。 */
  entitiesInChunk(chunkId: number): readonly number[] {
    const rows = this.db.prepare('SELECT entity_id FROM mention WHERE chunk_id = ?').all(BigInt(chunkId)) as unknown as Array<{ entity_id: number | bigint }>
    return rows.map(r => Number(r.entity_id))
  }

  /** P1 deeper-passage integration：实体↔chunk 提及边（PPR chunk 节点；排除 disabled/deleted 来源）。 */
  mentionPairs(limit = 200_000): readonly { readonly entityId: number; readonly chunkId: number }[] {
    const rows = this.db.prepare(`SELECT DISTINCT m.entity_id, m.chunk_id FROM mention m
      JOIN chunk c ON c.id = m.chunk_id JOIN source s ON s.id = c.source_id
      WHERE s.state NOT IN ('disabled', 'deleted') ORDER BY m.chunk_id, m.entity_id LIMIT ?`).all(BigInt(Math.max(1, Math.trunc(limit)))) as Array<{ entity_id: number | bigint; chunk_id: number | bigint }>
    return rows.map(r => ({ entityId: Number(r.entity_id), chunkId: Number(r.chunk_id) }))
  }

  /** 实体某条关系的一条原文证据（mention chunk 引用）。 */
  evidenceChunkFor(entityId: number): ChunkRef | null {
    const chunk = this.chunksForEntities([entityId], 1)
    return chunk[0] ?? null
  }

  /** 全量关系（缺省仅当前有效版本；includeHistorical 含历史版本，asOf 按区间）。 */
  allRelations(readOpts?: RelationReadOptions): readonly Relation[] {
    const vis = this.relationVisibility(readOpts)
    const sql = vis.sql === '' ? 'SELECT * FROM relation ORDER BY id' : `SELECT * FROM relation r WHERE ${vis.sql} ORDER BY r.id`
    return (this.db.prepare(sql).all(...vis.params) as unknown as RelationRowRaw[]).map(r => this.mapRelation(r))
  }

  // ── 社区（读/写；重算随 lpa.ts 于 W4 提供）───────────────────────────────

  putCommunity(c: Omit<Community, 'id'> & { readonly stableKey?: string | null; readonly parentId?: number | null }): number {
    const res = this.db.prepare('INSERT INTO community (level, label, fingerprint, member_count, stable_key, parent_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(BigInt(c.level), BigInt(c.label), c.fingerprint, BigInt(c.memberCount), c.stableKey ?? null, c.parentId == null ? null : BigInt(c.parentId))
    return Number(res.lastInsertRowid)
  }

  /** 0320 增量重算：原位更新社区元数据（id 复用时保持 community_summary 外键不断）。 */
  updateCommunity(id: number, patch: { readonly label: number; readonly fingerprint: string; readonly memberCount: number; readonly stableKey?: string | null }): void {
    this.db.prepare('UPDATE community SET label = ?, fingerprint = ?, member_count = ?, stable_key = ? WHERE id = ?')
      .run(BigInt(patch.label), patch.fingerprint, BigInt(patch.memberCount), patch.stableKey ?? null, BigInt(id))
  }

  /** 0320：删除指定社区（残余成员 community_id 置空，摘要显式清理）。空入参安全。 */
  deleteCommunities(ids: readonly number[]): void {
    if (ids.length === 0) return
    const ph = ids.map(() => '?').join(',')
    const bip = ids.map(id => BigInt(id))
    this.tx(() => {
      this.db.prepare(`UPDATE entity SET community_id = NULL WHERE community_id IN (${ph})`).run(...bip)
      this.db.prepare(`DELETE FROM community_summary WHERE community_id IN (${ph})`).run(...bip)
      this.db.prepare(`DELETE FROM community WHERE id IN (${ph})`).run(...bip)
    })
  }

  /** 0320：清理无成员的空社区（含其摘要）。返回删除数。 */
  pruneEmptyCommunities(): number {
    const rows = this.db.prepare(
      'SELECT c.id FROM community c WHERE NOT EXISTS (SELECT 1 FROM entity e WHERE e.community_id = c.id)',
    ).all() as unknown as Array<{ id: number | bigint }>
    const ids = rows.map(r => Number(r.id))
    this.deleteCommunities(ids)
    return ids.length
  }

  /** 0320：全量 实体→社区 归属（增量匹配的旧成员集来源）。 */
  entityCommunityPairs(): readonly { readonly entityId: number; readonly communityId: number }[] {
    const rows = this.db.prepare('SELECT id, community_id FROM entity WHERE community_id IS NOT NULL')
      .all() as unknown as Array<{ id: number | bigint; community_id: number | bigint }>
    return rows.map(r => ({ entityId: Number(r.id), communityId: Number(r.community_id) }))
  }

  /** 0320：本批脏源文件（新增/变更/续跑）涉及的实体 id——mention 命中 + 关系证据端点。 */
  entityIdsOfSourcePaths(paths: readonly string[]): number[] {
    const clean = paths.filter(p => typeof p === 'string' && p !== '')
    if (clean.length === 0) return []
    const ph = clean.map(() => '?').join(',')
    const rows = this.db.prepare(
      `SELECT DISTINCT entity_id AS id FROM mention WHERE chunk_id IN (SELECT id FROM chunk WHERE source_id IN (SELECT id FROM source WHERE path IN (${ph})))
       UNION
       SELECT r.src_id AS id FROM relation r WHERE r.id IN (
         SELECT e.relation_id FROM relation_evidence e JOIN chunk c ON c.id = e.chunk_id WHERE c.source_id IN (SELECT id FROM source WHERE path IN (${ph})))
       UNION
       SELECT r.dst_id AS id FROM relation r WHERE r.id IN (
         SELECT e.relation_id FROM relation_evidence e JOIN chunk c ON c.id = e.chunk_id WHERE c.source_id IN (SELECT id FROM source WHERE path IN (${ph})))`,
    ).all(...clean) as unknown as Array<{ id: number | bigint }>
    return rows.map(r => Number(r.id))
  }

  /** 0320：图结构被 ingest 之外的操作（forget/合并/人工更正）改动后置位；
   * 下一次 ingest 读到即走全量+稳定身份重算兜底，用后清零。 */
  markCommunitiesDirty(): void {
    this.setMeta('community_dirty_all', '1')
  }

  clearCommunities(): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM community_summary').run()
      this.db.prepare('UPDATE entity SET community_id = NULL').run()
      this.db.prepare('DELETE FROM community').run()
    })
  }

  assignCommunity(entityId: number, communityId: number): void {
    this.db.prepare('UPDATE entity SET community_id = ? WHERE id = ?').run(BigInt(communityId), BigInt(entityId))
  }

  listCommunities(): readonly Community[] {
    const rows = this.db.prepare('SELECT * FROM community ORDER BY id').all() as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: Number(r.id as number | bigint), level: Number(r.level as number | bigint),
      label: Number(r.label as number | bigint), fingerprint: r.fingerprint as string,
      memberCount: Number(r.member_count as number | bigint),
      stableKey: (r.stable_key as string | null | undefined) ?? null,
      parentId: r.parent_id == null ? null : Number(r.parent_id as number | bigint),
    }))
  }

  communityById(id: number): Community | null {
    const r = this.db.prepare('SELECT * FROM community WHERE id = ?').get(BigInt(id)) as Record<string, unknown> | undefined
    if (!r) return null
    return {
      id: Number(r.id as number | bigint), level: Number(r.level as number | bigint),
      label: Number(r.label as number | bigint), fingerprint: r.fingerprint as string,
      memberCount: Number(r.member_count as number | bigint),
      parentId: r.parent_id == null ? null : Number(r.parent_id as number | bigint),
    }
  }

  /** 某层级的社区（0=叶层/单层；v0.3 P2）。 */
  communitiesAtLevel(level: number): readonly Community[] {
    const rows = this.db.prepare('SELECT * FROM community WHERE level = ? ORDER BY id').all(BigInt(level)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: Number(r.id as number | bigint), level: Number(r.level as number | bigint),
      label: Number(r.label as number | bigint), fingerprint: r.fingerprint as string,
      memberCount: Number(r.member_count as number | bigint),
      parentId: r.parent_id == null ? null : Number(r.parent_id as number | bigint),
    }))
  }

  childCommunities(parentId: number): readonly Community[] {
    const rows = this.db.prepare('SELECT * FROM community WHERE parent_id = ? ORDER BY id').all(BigInt(parentId)) as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: Number(r.id as number | bigint), level: Number(r.level as number | bigint),
      label: Number(r.label as number | bigint), fingerprint: r.fingerprint as string,
      memberCount: Number(r.member_count as number | bigint),
      parentId: r.parent_id == null ? null : Number(r.parent_id as number | bigint),
    }))
  }

  setCommunityParent(childId: number, parentId: number): void {
    this.db.prepare('UPDATE community SET parent_id = ? WHERE id = ?').run(BigInt(parentId), BigInt(childId))
  }

  /** 仅清上层社区（level>0）：叶层/实体归属/叶层摘要不受影响；上层摘要级联删除。 */
  clearUpperCommunities(): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM community WHERE level > 0').run()
    })
  }

  putSummary(s: CommunitySummaryInput): void {
    this.db.prepare(
      `INSERT INTO community_summary (community_id, summary, entities_top, generated_at, fingerprint_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(community_id) DO UPDATE SET summary=excluded.summary, entities_top=excluded.entities_top,
         generated_at=excluded.generated_at, fingerprint_at=excluded.fingerprint_at`,
    ).run(BigInt(s.communityId), s.summary, JSON.stringify(s.entitiesTop), BigInt(Date.now()), s.fingerprintAt)
  }

  allSummaries(): readonly CommunitySummary[] {
    const rows = this.db.prepare('SELECT * FROM community_summary').all() as Array<Record<string, unknown>>
    return rows.map(r => ({
      communityId: Number(r.community_id as number | bigint), summary: r.summary as string,
      entitiesTop: JSON.parse(r.entities_top as string) as string[],
      generatedAt: Number(r.generated_at as number | bigint), fingerprintAt: r.fingerprint_at as string,
    }))
  }

  // ── 隔离区 ─────────────────────────────────────────────────────────────────

  quarantinePut(chunkId: number | null, rawInput: string, rawOutput: string | null,
    errorCode: QuarantineErrorCode, errorDetail: string | null): void {
    this.db.prepare(
      'INSERT INTO quarantine (chunk_id, raw_input, raw_output, error_code, error_detail, created_at, resolved) VALUES (?, ?, ?, ?, ?, ?, 0)',
    ).run(chunkId === null ? null : BigInt(chunkId), rawInput, rawOutput, errorCode, errorDetail, BigInt(Date.now()))
  }

  quarantineList(includeResolved = false): readonly QuarantineEntry[] {
    const rows = (includeResolved
      ? this.db.prepare('SELECT * FROM quarantine ORDER BY id')
      : this.db.prepare('SELECT * FROM quarantine WHERE resolved = 0 ORDER BY id')).all() as Array<Record<string, unknown>>
    return rows.map(r => ({
      id: Number(r.id as number | bigint), chunkId: n(r.chunk_id as number | bigint | null),
      rawInput: r.raw_input as string, rawOutput: r.raw_output as string | null,
      errorCode: r.error_code as QuarantineErrorCode, errorDetail: r.error_detail as string | null,
      createdAt: Number(r.created_at as number | bigint), resolved: Number(r.resolved as number | bigint) === 1,
    }))
  }

  quarantineResolve(id: number): void {
    this.db.prepare('UPDATE quarantine SET resolved = 1 WHERE id = ?').run(BigInt(id))
  }

  // ── checkpoint（extraction_batch）─────────────────────────────────────────

  startBatch(filesTotal: number): number {
    const res = this.db.prepare('INSERT INTO extraction_batch (started_at, status, files_total) VALUES (?, \'running\', ?)')
      .run(BigInt(Date.now()), BigInt(filesTotal))
    return Number(res.lastInsertRowid)
  }

  finishBatch(id: number, status: 'done' | 'aborted' | 'failed', cost: { llmCalls: number; tokensIn: number; tokensOut: number }): void {
    this.db.prepare('UPDATE extraction_batch SET finished_at=?, status=?, llm_calls=?, tokens_in=?, tokens_out=? WHERE id=?')
      .run(BigInt(Date.now()), status, BigInt(cost.llmCalls), BigInt(cost.tokensIn), BigInt(cost.tokensOut), BigInt(id))
  }

  /** 恢复扫描：残留 running 批次标记 aborted（0203 §1.1）。
   * olderThanMs > 0 时只收敛 started_at 早于 now-olderThanMs 的批次（F2 兜底；默认 0 保持既有语义）。 */
  recoverInterruptedBatches(olderThanMs = 0): number {
    const res = this.db.prepare("UPDATE extraction_batch SET status='aborted', finished_at=? WHERE status='running' AND started_at <= ?")
      .run(BigInt(Date.now()), BigInt(Date.now() - olderThanMs))
    return Number(res.changes)
  }

  listBatches(): readonly { id: number; status: string; llmCalls: number }[] {
    const rows = this.db.prepare('SELECT id, status, llm_calls FROM extraction_batch ORDER BY id').all() as Array<Record<string, unknown>>
    return rows.map(r => ({ id: Number(r.id as number | bigint), status: r.status as string, llmCalls: Number(r.llm_calls as number | bigint) }))
  }

  /** v0.2：累计 LLM 成本（含已中止批次已消耗的调用/token），供 graphrag_status 涨透明度。 */
  cumulativeCost(): {
    readonly llmCalls: number; readonly tokensIn: number; readonly tokensOut: number
    readonly batches: number; readonly failedBatches: number; readonly abortedBatches: number
    readonly lastBatchAt: number | null
  } {
    const row = this.db.prepare(
      `SELECT COUNT(*) AS batches,
              COALESCE(SUM(llm_calls), 0) AS calls,
              COALESCE(SUM(tokens_in), 0) AS tin,
              COALESCE(SUM(tokens_out), 0) AS tout,
              COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
              COALESCE(SUM(CASE WHEN status = 'aborted' THEN 1 ELSE 0 END), 0) AS aborted,
              COALESCE(MAX(finished_at), MAX(started_at)) AS last_at
       FROM extraction_batch`,
    ).get() as Record<string, unknown> | undefined
    const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
    const last = row?.['last_at']
    return {
      llmCalls: num(row?.['calls']), tokensIn: num(row?.['tin']), tokensOut: num(row?.['tout']),
      batches: num(row?.['batches']), failedBatches: num(row?.['failed']), abortedBatches: num(row?.['aborted']),
      lastBatchAt: last === null || last === undefined ? null : num(last),
    }
  }

  // ── 治理：forget ──────────────────────────────────────────────────────────

  /** 来源→衍生对象反查（P1 recovery anchors / dry-run 影响面）。未知来源返回 null。 */
  sourceDerived(sourceId: number, limit = 50): SourceDerivedSummary | null {
    const src = this.db.prepare('SELECT id, path FROM source WHERE id = ?').get(BigInt(sourceId)) as { id: number | bigint; path: string } | undefined
    if (!src) return null
    const lim = Math.max(1, Math.min(200, Math.trunc(limit)))
    const countRows = this.db.prepare('SELECT kind, COUNT(*) AS c FROM source_derived WHERE source_id = ? GROUP BY kind').all(BigInt(sourceId)) as Array<{ kind: string; c: number | bigint }>
    const counts = new Map(countRows.map(r => [r.kind, Number(r.c)]))
    const entityRows = this.db.prepare(`SELECT e.id, e.name, e.type FROM source_derived sd
      JOIN entity e ON e.id = sd.obj_id WHERE sd.source_id = ? AND sd.kind = 'entity' ORDER BY e.id LIMIT ?`)
      .all(BigInt(sourceId), BigInt(lim + 1)) as Array<{ id: number | bigint; name: string; type: string }>
    const relationRows = this.db.prepare(`SELECT r.id, r.type, s.name AS src_name, d.name AS dst_name FROM source_derived sd
      JOIN relation r ON r.id = sd.obj_id JOIN entity s ON s.id = r.src_id JOIN entity d ON d.id = r.dst_id
      WHERE sd.source_id = ? AND sd.kind = 'relation' ORDER BY r.id LIMIT ?`)
      .all(BigInt(sourceId), BigInt(lim + 1)) as Array<{ id: number | bigint; type: string; src_name: string; dst_name: string }>
    const communityRows = this.db.prepare(`SELECT DISTINCT e.community_id AS cid FROM source_derived sd
      JOIN entity e ON e.id = sd.obj_id WHERE sd.source_id = ? AND sd.kind = 'entity' AND e.community_id IS NOT NULL ORDER BY cid`)
      .all(BigInt(sourceId)) as Array<{ cid: number | bigint }>
    const entitiesTotal = counts.get('entity') ?? 0
    const relationsTotal = counts.get('relation') ?? 0
    const communitiesTotal = communityRows.length
    return {
      sourceId: Number(src.id), path: src.path,
      counts: { entities: entitiesTotal, relations: relationsTotal, communities: communitiesTotal },
      entities: entityRows.slice(0, lim).map(r => ({ id: Number(r.id), name: r.name, type: r.type as EntityType })),
      relations: relationRows.slice(0, lim).map(r => ({ id: Number(r.id), src: r.src_name, dst: r.dst_name, type: r.type as RelationType })),
      communityIds: communityRows.slice(0, lim).map(r => Number(r.cid)),
      truncated: entitiesTotal > lim || relationsTotal > lim || communitiesTotal > lim,
    }
  }

  /** 所有来源的衍生 lineage 计数（诊断/测试/知识管理）。 */
  derivedLineageCounts(): { readonly entities: number; readonly relations: number; readonly dangling: number } {
    const one = (sql: string): number => Number((this.db.prepare(sql).get() as { c: number | bigint }).c)
    return {
      entities: one("SELECT COUNT(*) AS c FROM source_derived WHERE kind = 'entity'"),
      relations: one("SELECT COUNT(*) AS c FROM source_derived WHERE kind = 'relation'"),
      dangling: one(`SELECT COUNT(*) AS c FROM source_derived sd WHERE
        (sd.kind = 'entity' AND NOT EXISTS (SELECT 1 FROM entity e WHERE e.id = sd.obj_id)) OR
        (sd.kind = 'relation' AND NOT EXISTS (SELECT 1 FROM relation r WHERE r.id = sd.obj_id))`),
    }
  }

  /** 销毁/清理入口。opts.dryRun=true 时在事务内执行同一逻辑后回滚：零副作用、无需审批。 */
  forget(target: ForgetTarget, opts: ForgetOptions = {}): ForgetReport {
    if (opts.dryRun !== true) return this.tx(() => this.forgetTx(target, opts))
    let result: ForgetReport | null = null
    this.db.exec('BEGIN IMMEDIATE')
    try {
      result = this.forgetTx(target, opts)
      this.db.exec('ROLLBACK')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* ignore */ }
      throw error
    }
    return result
  }

  private finishForget(base: ForgetReport, opts: ForgetOptions, sourceImpact?: SourceDerivedSummary): ForgetReport {
    if (opts.dryRun !== true) return base
    return sourceImpact === undefined ? { ...base, dryRun: true } : { ...base, dryRun: true, sourceImpact }
  }

  private forgetTx(target: ForgetTarget, opts: ForgetOptions): ForgetReport {
      this.invalidateOpenMergeSnapshotsTx()
      // 0320：graph 结构在 ingest 之外被改动 → 置位，下次 ingest 走全量+稳定身份兜底重算
      this.markCommunitiesDirty()
      if (target.kind === 'graph') {
        const before = this.counts()
        this.db.exec(`DELETE FROM source_derived; DELETE FROM mention; DELETE FROM relation_evidence; DELETE FROM relation; DELETE FROM entity_alias;
          DELETE FROM entity; DELETE FROM community_summary; DELETE FROM community; DELETE FROM quarantine;
          DELETE FROM chunk_fts; DELETE FROM entity_fts;
          DELETE FROM chunk; DELETE FROM source;`)
        return this.finishForget({
          deleted: {
            chunks: before.chunks, mentions: before.mentions, relations: before.relations,
            entities: before.entities, summaries: before.summaries,
          },
          communitiesRebuilt: before.communities,
        }, opts)
      }
      if (target.kind === 'file') {
        const src = this.getSource(target.path)
        if (!src) return this.finishForget({ deleted: { chunks: 0, mentions: 0, relations: 0, entities: 0, summaries: 0 }, communitiesRebuilt: 0 }, opts)
        const impact = opts.dryRun === true ? (this.sourceDerived(src.id, opts.limit ?? 50) ?? undefined) : undefined
        const chunkIds = (this.db.prepare('SELECT id FROM chunk WHERE source_id = ?').all(BigInt(src.id)) as Array<{ id: number | bigint }>).map(r => Number(r.id))
        const mentions = Number((this.db.prepare('SELECT COUNT(*) AS c FROM mention WHERE chunk_id IN (SELECT id FROM chunk WHERE source_id = ?)')
          .get(BigInt(src.id)) as { c: number | bigint }).c)
        // 证据全部来自本 source 的关系数（跨文件证据的关系不计，删除后仍存活）
        const relations = Number((this.db.prepare(
          'SELECT COUNT(DISTINCT r.id) AS c FROM relation r WHERE EXISTS (' +
          'SELECT 1 FROM relation_evidence e JOIN chunk c ON c.id = e.chunk_id WHERE e.relation_id = r.id AND c.source_id = ?) ' +
          'AND NOT EXISTS (' +
          'SELECT 1 FROM relation_evidence e JOIN chunk c ON c.id = e.chunk_id WHERE e.relation_id = r.id AND c.source_id <> ?)',
        ).get(BigInt(src.id), BigInt(src.id)) as { c: number | bigint }).c)
        // 证据清扫 → 零证据关系删除（weight 语义等价递减）；FTS 先于 chunk 清理（rowid 复用防冲突）
        this.db.prepare('DELETE FROM chunk_fts WHERE rowid IN (SELECT id FROM chunk WHERE source_id = ?)').run(BigInt(src.id))
        this.db.prepare('DELETE FROM relation_evidence WHERE chunk_id IN (SELECT id FROM chunk WHERE source_id = ?)').run(BigInt(src.id))
        this.db.prepare('DELETE FROM relation WHERE id NOT IN (SELECT DISTINCT relation_id FROM relation_evidence)').run()
        this.db.prepare('DELETE FROM source_derived WHERE source_id = ?').run(BigInt(src.id))
        this.db.prepare('DELETE FROM source WHERE id = ?').run(BigInt(src.id)) // ON DELETE CASCADE: chunk + mention
        const entities = this.cleanupOrphanEntities()
        this.pruneSourceDerivedTx()
        return this.finishForget({ deleted: { chunks: chunkIds.length, mentions, relations, entities, summaries: 0 }, communitiesRebuilt: 0 }, opts, impact)
      }
      // entity
      const ent = this.getEntity(normOf(target.name))
      if (!ent) return this.finishForget({ deleted: { chunks: 0, mentions: 0, relations: 0, entities: 0, summaries: 0 }, communitiesRebuilt: 0 }, opts)
      const relations = Number((this.db.prepare('SELECT COUNT(*) AS c FROM relation WHERE src_id=? OR dst_id=?')
        .get(BigInt(ent.id), BigInt(ent.id)) as { c: number | bigint }).c)
      const mentions = Number((this.db.prepare('SELECT COUNT(*) AS c FROM mention WHERE entity_id = ?')
        .get(BigInt(ent.id)) as { c: number | bigint }).c)
      this.db.prepare("DELETE FROM source_derived WHERE kind = 'entity' AND obj_id = ?").run(BigInt(ent.id))
      this.db.prepare("DELETE FROM source_derived WHERE kind = 'relation' AND obj_id IN (SELECT id FROM relation WHERE src_id = ? OR dst_id = ?)")
        .run(BigInt(ent.id), BigInt(ent.id))
      this.db.prepare('DELETE FROM entity_fts WHERE rowid = ?').run(BigInt(ent.id))
      this.db.prepare('DELETE FROM entity WHERE id = ?').run(BigInt(ent.id)) // CASCADE: relation/alias/mention
      this.pruneSourceDerivedTx()
      return this.finishForget({ deleted: { chunks: 0, mentions, relations, entities: 1, summaries: 0 }, communitiesRebuilt: 0 }, opts)
  }

  /** 审查排除：标记关系（检索组装时过滤），可逆。 */
  excludeRelation(id: number): void {
    this.tx(() => {
      this.invalidateOpenMergeSnapshotsTx()
      this.db.prepare('UPDATE relation SET confidence = -1 WHERE id = ?').run(BigInt(id))
    })
  }

  /** 人工更正：改关系端点/类型（实体按名 upsert，缺失即建 concept 实体），
   * 置信度置 1（人工确认，同时清除排除态），并全量重算度数。
   * 返回是否有字段实际变化。 */
  updateRelationEnds(id: number, next: { readonly srcName?: string; readonly type?: string; readonly dstName?: string }): { readonly changed: boolean } {
    const row = this.db.prepare('SELECT src_id, dst_id, type FROM relation WHERE id = ?')
      .get(BigInt(id)) as { src_id: number | bigint; dst_id: number | bigint; type: string } | undefined
    if (row === undefined) return { changed: false }
    const srcName = next.srcName
    const dstName = next.dstName
    const relType = next.type
    if ((srcName === undefined || srcName.trim() === '') && (dstName === undefined || dstName.trim() === '') && (relType === undefined || relType.trim() === '')) {
      return { changed: false }
    }
    this.invalidateOpenMergeSnapshotsTx()
    const resolveEnd = (name: string): number => {
      const norm = normName(name)
      const existing = this.getEntityId(norm)
      if (existing !== undefined) return existing
      return this.upsertEntityTx({ normName: norm, name, type: 'concept', description: null, confidence: 1 })
    }
    const srcId = srcName !== undefined && srcName.trim() !== '' ? resolveEnd(srcName.trim()) : Number(row.src_id)
    const dstId = dstName !== undefined && dstName.trim() !== '' ? resolveEnd(dstName.trim()) : Number(row.dst_id)
    const newType = relType !== undefined && relType.trim() !== '' ? relType.trim() : row.type
    const changed = srcId !== Number(row.src_id) || dstId !== Number(row.dst_id) || newType !== row.type
    if (!changed) return { changed: false }
    this.db.prepare('UPDATE relation SET src_id = ?, dst_id = ?, type = ?, confidence = 1 WHERE id = ?')
      .run(BigInt(srcId), BigInt(dstId), newType, BigInt(id))
    this.markCommunitiesDirty() // 0320：人工更正改动图结构，置位兜底重算
    // schema v4：relation 已无 (src,dst,type) UNIQUE——人工更正若与既有 current 版本
    // 撞三元组，聚合进该 current（加权均值），删除被更正行并迁移证据/lineage。
    const dup = this.db.prepare('SELECT id, weight, confidence, description FROM relation WHERE src_id = ? AND dst_id = ? AND type = ? AND id <> ? AND valid_to IS NULL AND superseded_by IS NULL')
      .get(BigInt(srcId), BigInt(dstId), newType, BigInt(id)) as { id: number | bigint; weight: number | bigint; confidence: number; description: string | null } | undefined
    if (dup) {
      const dupId = Number(dup.id)
      const w1 = Number(dup.weight); const c1 = Number(dup.confidence)
      const total = w1 + 1
      const mixed = c1 < 0 ? -1 : (c1 * w1 + 1) / total
      this.db.prepare('UPDATE relation SET weight = ?, confidence = ?, description = COALESCE(description, (SELECT description FROM relation WHERE id = ?)) WHERE id = ?')
        .run(BigInt(total), mixed, BigInt(id), BigInt(dupId))
      this.db.prepare('INSERT OR IGNORE INTO relation_evidence (relation_id, chunk_id) SELECT ?, chunk_id FROM relation_evidence WHERE relation_id = ?').run(BigInt(dupId), BigInt(id))
      this.db.prepare("INSERT OR IGNORE INTO source_derived (source_id, kind, obj_id) SELECT source_id, 'relation', ? FROM source_derived WHERE kind = 'relation' AND obj_id = ?").run(BigInt(dupId), BigInt(id))
      this.db.prepare("DELETE FROM source_derived WHERE kind = 'relation' AND obj_id = ?").run(BigInt(id))
      this.db.prepare('DELETE FROM relation WHERE id = ?').run(BigInt(id))
    }
    // 更正可能引入/迁移端点：全量重算度数（cleanupOrphanEntities 同式）。
    this.db.exec(`UPDATE entity SET degree = (SELECT COUNT(*) FROM relation r WHERE r.src_id = entity.id OR r.dst_id = entity.id)`)
    return { changed: true }
  }

  excludedRelationCount(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS c FROM relation WHERE confidence < 0').get() as { c: number | bigint }).c)
  }

  /** 孤儿清理：无 mention 且度为 0 的实体（0203 §1.6）。返回删除数。
   * 先重算度数再删（关系可能已被证据清扫移除）；entity_fts 同步清理。 */
  cleanupOrphanEntities(): number {
    this.db.exec(`UPDATE entity SET degree = (SELECT COUNT(*) FROM relation r WHERE r.src_id = entity.id OR r.dst_id = entity.id)`)
    const rows = this.db.prepare('SELECT id FROM entity WHERE degree <= 0 AND id NOT IN (SELECT DISTINCT entity_id FROM mention)')
      .all() as unknown as Array<{ id: number | bigint }>
    const ids = rows.map(r => Number(r.id))
    if (ids.length > 0) {
      const ph = ids.map(() => '?').join(',')
      this.db.prepare(`DELETE FROM entity_fts WHERE rowid IN (${ph})`).run(...ids.map(BigInt))
      this.db.prepare(`DELETE FROM entity WHERE id IN (${ph})`).run(...ids.map(BigInt))
      this.pruneSourceDerivedTx()
    }
    return ids.length
  }

  counts(): { sources: number; chunks: number; entities: number; relations: number; mentions: number; communities: number; summaries: number } {
    const c = (t: string): number => Number((this.db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number | bigint }).c)
    return {
      sources: c('source'), chunks: c('chunk'), entities: c('entity'), relations: c('relation'),
      mentions: c('mention'), communities: c('community'), summaries: c('community_summary'),
    }
  }

  // ── 知识缺口（P2·只读启发式；建议非结论、绝不改图谱）─────────────────────

  knowledgeGaps(kbName: string, limit = 10): KnowledgeGaps {
    const lim = Math.max(1, Math.min(50, Math.trunc(limit)))
    const countSql = (sql: string, ...params: Array<string | bigint>): number =>
      Number((this.db.prepare(sql).get(...params) as { c: number | bigint }).c)

    // 1) 孤儿实体：当前（未被排除）找不到任何关系
    const orphanWhere = `NOT EXISTS (SELECT 1 FROM relation r WHERE r.confidence >= 0 AND (r.src_id = e.id OR r.dst_id = e.id))`
    const orphanTotal = countSql(`SELECT COUNT(*) AS c FROM entity e WHERE ${orphanWhere}`)
    const orphanRows = this.db.prepare(`SELECT e.name, e.type FROM entity e WHERE ${orphanWhere} ORDER BY e.id LIMIT ?`)
      .all(BigInt(lim)) as Array<{ name: string; type: string }>

    // 2) 孤立/薄弱社区：成员数 ≤1，或无成员与社区外存在有效关系
    const isoWhere = `(c.member_count <= 1 OR NOT EXISTS (
      SELECT 1 FROM entity e
      JOIN relation r ON (r.src_id = e.id OR r.dst_id = e.id) AND r.confidence >= 0
      JOIN entity e2 ON e2.id = CASE WHEN r.src_id = e.id THEN r.dst_id ELSE r.src_id END
      WHERE e.community_id = c.id AND (e2.community_id IS NULL OR e2.community_id <> c.id)))`
    const isoTotal = countSql(`SELECT COUNT(*) AS c FROM community c WHERE ${isoWhere}`)
    const isoRows = this.db.prepare(`SELECT c.id, c.member_count FROM community c WHERE ${isoWhere} ORDER BY c.member_count ASC, c.id ASC LIMIT ?`)
      .all(BigInt(lim)) as Array<{ id: number | bigint; member_count: number | bigint }>
    const isoCommunities = isoRows.map(r => {
      const sample = (this.db.prepare('SELECT name FROM entity WHERE community_id = ? ORDER BY id LIMIT 3').all(BigInt(Number(r.id))) as Array<{ name: string }>).map(x => x.name)
      return { id: Number(r.id), memberCount: Number(r.member_count), sample }
    })

    // 3) 低置信有效关系：0 ≤ confidence < 0.5（confidence<0 是审查排除，不计）
    const lowTotal = countSql('SELECT COUNT(*) AS c FROM relation r WHERE r.confidence >= 0 AND r.confidence < 0.5')
    const lowRows = this.db.prepare(`SELECT r.id, r.type, r.confidence, s.name AS src_name, d.name AS dst_name
      FROM relation r JOIN entity s ON s.id = r.src_id JOIN entity d ON d.id = r.dst_id
      WHERE r.confidence >= 0 AND r.confidence < 0.5 ORDER BY r.confidence ASC, r.id ASC LIMIT ?`)
      .all(BigInt(lim)) as Array<{ id: number | bigint; type: string; confidence: number; src_name: string; dst_name: string }>

    // 4) 陈旧/未完成来源：尚未到 merged 终态（pending/chunked/extracting/extracted/failed/quarantined）
    const staleWhere = `s.state NOT IN ('merged', 'disabled', 'deleted')`
    const staleTotal = countSql(`SELECT COUNT(*) AS c FROM source s WHERE ${staleWhere}`)
    const staleRows = this.db.prepare(`SELECT s.path, s.state FROM source s WHERE ${staleWhere} ORDER BY s.id LIMIT ?`)
      .all(BigInt(lim)) as Array<{ path: string; state: string }>

    // 5) 连通分量（当前有效关系；含孤立单点），按规模降序取 Top N 并给样本
    const entRows = this.db.prepare('SELECT id, name FROM entity ORDER BY id').all() as Array<{ id: number | bigint; name: string }>
    const relRows = this.db.prepare('SELECT src_id, dst_id FROM relation WHERE confidence >= 0').all() as Array<{ src_id: number | bigint; dst_id: number | bigint }>
    const parent = new Map<number, number>()
    const find = (x: number): number => {
      let r = x
      while (parent.get(r) !== r) r = parent.get(r) as number
      let c = x
      while (parent.get(c) !== c) { const next = parent.get(c) as number; parent.set(c, r); c = next }
      return r
    }
    const union = (a: number, b: number): void => {
      if (!parent.has(a)) parent.set(a, a)
      if (!parent.has(b)) parent.set(b, b)
      const ra = find(a); const rb = find(b)
      if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb))
    }
    for (const e of entRows) parent.set(Number(e.id), Number(e.id))
    for (const r of relRows) union(Number(r.src_id), Number(r.dst_id))
    const groups = new Map<number, string[]>()
    for (const e of entRows) {
      const root = find(Number(e.id))
      const list = groups.get(root) ?? []
      list.push(e.name)
      groups.set(root, list)
    }
    const sorted = [...groups.values()].sort((a, b) => b.length - a.length)
    const componentsTop = sorted.slice(0, lim).map(g => ({ size: g.length, sample: g.slice(0, 3) }))

    const counts = {
      orphanEntities: orphanTotal,
      isolatedCommunities: isoTotal,
      lowConfidenceRelations: lowTotal,
      staleFiles: staleTotal,
      components: sorted.length,
    }
    const recommendations: string[] = []
    if (orphanTotal > 0) recommendations.push(`有 ${orphanTotal} 个孤儿实体（无有效关系）：补充关系证据/别名，确认无价值时再考虑 graphrag_forget(entity)（需审批）。`)
    if (isoTotal > 0) recommendations.push(`有 ${isoTotal} 个孤立/薄弱社区（成员≤1 或无跨社区有效边）：检查是否漏抽跨模块关系或社区摘要过时，必要时重建索引。`)
    if (lowTotal > 0) recommendations.push(`有 ${lowTotal} 条低置信关系（<0.5）：优先回查原文；抽取错误的可在面板审查排除，避免当作结论引用。`)
    if (staleTotal > 0) recommendations.push(`有 ${staleTotal} 个陈旧/未完成来源：运行 graphrag_index 续跑或重索引（需审批），完成前回答需标注可能不完整。`)
    if (sorted.length > 1) recommendations.push(`图谱分为 ${sorted.length} 个连通分量：跨分量问题若无证据，考虑补充文档/关系或调整别名后重建索引。`)
    if (recommendations.length === 0) recommendations.push('未发现启发式缺口；仍需以原文证据 path+lines 为准。')
    return {
      kbName, generatedAt: Date.now(), heuristic: true,
      note: '只读启发式分析（建议不是结论，未改图谱）：孤儿=无有效关系的实体；孤立/薄弱社区=成员≤1或无跨社区有效边；低置信=0≤confidence<0.5（<0 为已排除）；陈旧=非 merged/disabled/deleted 来源；连通分量忽略已排除边。列表按上限截断，counts 为全量计数。',
      counts,
      orphanEntities: orphanRows.slice(0, lim).map(r => ({ name: r.name, type: r.type, degree: 0 })),
      isolatedCommunities: isoCommunities,
      lowConfidenceRelations: lowRows.map(r => ({ id: Number(r.id), src: r.src_name, dst: r.dst_name, type: r.type, confidence: r.confidence })),
      staleFiles: staleRows.map(r => ({ path: r.path, state: r.state })),
      componentsTop,
      recommendations,
    }
  }

  // ── 记忆笔记（P2·受控写入）：pending 不入图谱；approve 落受控来源+chunk+FTS ──

  addMemoryNote(input: MemoryNoteInput): MemoryNoteRow {
    this.db.prepare(
      'INSERT INTO memory_note (id, title, note, tags_json, evidence, source_ref, status, created_at) VALUES (?, ?, ?, ?, ?, ?, \'pending\', ?)',
    ).run(input.id, input.title, input.note, JSON.stringify(input.tags), input.evidence, input.sourceRef, BigInt(input.createdAt))
    return this.getMemoryNote(input.id) as MemoryNoteRow
  }

  getMemoryNote(id: string): MemoryNoteRow | null {
    const r = this.db.prepare('SELECT * FROM memory_note WHERE id = ?').get(id) as unknown as MemoryNoteRowRaw | undefined
    return r === undefined ? null : mapMemoryNote(r)
  }

  listMemoryNotes(status?: MemoryNoteRow['status']): readonly MemoryNoteRow[] {
    const rows = (status === undefined
      ? this.db.prepare('SELECT * FROM memory_note ORDER BY created_at DESC').all()
      : this.db.prepare('SELECT * FROM memory_note WHERE status = ? ORDER BY created_at DESC').all(status)) as unknown as MemoryNoteRowRaw[]
    return rows.map(mapMemoryNote)
  }

  /** 状态机：pending → approved（合入受控来源）/ rejected。非 pending 一律
   * NOTE_ALREADY_REVIEWED；幂等性由唯一 id 保证，绝不重复合入。 */
  reviewMemoryNote(
    id: string,
    decision: 'approve' | 'reject',
    opts: { readonly actor: string; readonly reason?: string | null } = { actor: 'user' },
  ): MemoryNoteRow {
    return this.tx(() => {
      const row = this.getMemoryNote(id)
      if (row === null) throw new GraphRagError('NOTE_NOT_FOUND', `记忆笔记不存在：${id}`)
      if (row.status !== 'pending') throw new GraphRagError('NOTE_ALREADY_REVIEWED', `记忆笔记已复核（${row.status}），不可再次操作：${id}`)
      const now = Date.now()
      if (decision === 'reject') {
        this.db.prepare('UPDATE memory_note SET status=\'rejected\', reviewed_at=?, review_actor=?, review_reason=? WHERE id=?')
          .run(BigInt(now), opts.actor, opts.reason ?? null, id)
        return this.getMemoryNote(id) as MemoryNoteRow
      }
      // 合入：受控来源（state='note'，终态——scanner diff 与索引恢复都跳过），
      // 单 chunk 覆盖全文，FTS 可检索；绝不写 entity/relation/mention（不污染抽取）。
      const path = MEMORY_NOTE_PATH_PREFIX + id
      const res = this.db.prepare(
        'INSERT INTO source (path, abs_path, content_hash, size_bytes, mtime_ms, state) VALUES (?, ?, ?, ?, ?, \'note\')',
      ).run(path, path, noteContentHash(row.note), BigInt(Buffer.byteLength(row.note, 'utf8')), BigInt(now))
      const sourceId = Number(res.lastInsertRowid)
      const text = row.note
      const lineCount = text.split('\n').length
      const chunkRes = this.db.prepare(
        'INSERT INTO chunk (source_id, ordinal, start_line, end_line, start_col, end_col, text, token_est) VALUES (?, 0, 1, ?, 0, 0, ?, ?)',
      ).run(BigInt(sourceId), BigInt(lineCount), text, BigInt(estimateTokens(text)))
      const chunkId = Number(chunkRes.lastInsertRowid)
      this.db.prepare('INSERT INTO chunk_fts (rowid, text, path) VALUES (?, ?, ?)').run(chunkId, text, path)
      this.db.prepare('UPDATE memory_note SET status=\'approved\', reviewed_at=?, review_actor=?, review_reason=NULL, source_id=?, chunk_id=? WHERE id=?')
        .run(BigInt(now), opts.actor, BigInt(sourceId), BigInt(chunkId), id)
      return this.getMemoryNote(id) as MemoryNoteRow
    })
  }

  // ── 事务 ───────────────────────────────────────────────────────────────────

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
}

function normOf(name: string): string {
  return name.trim().toLowerCase().replace(/[\s`*_\-./\\()[\]{}<>"'!?,;:]+/g, '')
}

function dedupeEdges(edges: readonly EdgeRow[]): EdgeRow[] {
  const seen = new Set<number>()
  const out: EdgeRow[] = []
  for (const e of edges) {
    if (seen.has(e.relation.id)) continue
    seen.add(e.relation.id)
    out.push(e)
  }
  return out
}
