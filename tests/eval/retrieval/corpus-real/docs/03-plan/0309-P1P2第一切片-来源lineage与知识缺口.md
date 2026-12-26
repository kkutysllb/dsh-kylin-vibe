# 0309 · P1/P2 第一切片：来源 lineage、forget dry-run 与知识缺口分析

> **后续（2026-12-26）**：第二切片 0310 完成 OKF 导出；**第三切片 [0311 别名与合并审计管理](0311-P1P2第三切片-别名与合并审计管理.md) 完成手动合并/撤销、自动 norm-name 留痕、别名管理与面板 tab**（自动 norm-name 拆分仍未做）。

> **后续（2026-12-26）**：第二切片 [0310 OKF/Markdown 只读导出](0310-P1P2第二切片-OKF-Markdown只读导出.md) 已完成；下面 §4 的进度表中 OKF 行已由未做变为完成，其余项仍待做。

- 日期：2026-12-26
- 依据：用户选择「② 开工 P1/P2」。按 0105 第 4 节「不要一次性上齐」原则，先落两个低–中风险、可独立验收的切片：
  1. **P1·来源→衍生对象反查 / recovery anchors**：显式 lineage 表（schema v2）+ 旧库自动回填 + `forget` 只读预演影响面（dry-run）。
  2. **P2·知识缺口分析工具化**：优先参数化进已有 `graphrag_status`（`detail="gaps"`），不新增工具，保持五工具面。
- 状态：源码/单测/build/smoke 完成，**259/259 测试（55 suites）全绿**；`lib/` 已重建；版本仍 `0.2.0`，未 commit/tag/publish，未覆盖桌面 profile。

---

## 1. P1：来源 lineage 与 forget dry-run

### 1.1 schema v2 与旧库迁移

- `src/core/graphstore.ts` 新增 **`SCHEMA_VERSION = 2`** 与迁移：
  ```sql
  CREATE TABLE IF NOT EXISTS source_derived (
    source_id INTEGER NOT NULL REFERENCES source(id) ON DELETE CASCADE,
    kind      TEXT NOT NULL,          -- 'entity' | 'relation'
    obj_id    INTEGER NOT NULL,
    PRIMARY KEY (source_id, kind, obj_id)
  );
  CREATE INDEX IF NOT EXISTS idx_source_derived_obj ON source_derived(kind, obj_id);
  ```
- `migrate()`：新库建到 v2；**v1 旧库自动回填**——实体来自 `mention`（chunk→source）∪ 关系两端（`relation_evidence`→relation→src/dst，覆盖无 mention 的确定性抽取实体）；关系来自 `relation_evidence`；随后把 `meta.schema_version` 置 `'2'`。全程事务，幂等。未来版本仍抛 `SCHEMA_FUTURE`。
- 观察：**社区映射不另存表**，`sourceDerived().communityIds` 由当前实体 `community_id` 动态导出，避免 LPA 重算后 lineage 过期。

### 1.2 写入与清理边界

- `applyExtraction(delta)`：`delta.entities` 全部记 `entity`、每条新/旧关系记 `relation`、每个 mention 再确认 `entity`（`INSERT OR IGNORE` 幂等）。
- `replaceChunks(sourceId, ...)`：先清该来源旧 lineage（变更/重索引文件时旧证据已作废，抽取后重建）。
- `forget(file/entity/graph)`：删除对应 source/entity/relation 的 lineage，最后 `pruneSourceDerivedTx()` 清 dangling（包括 `cleanupOrphanEntities()` 删实体后）；`replaceChunks`/`forget` 在同一事务内完成，不产生悬挂项。
- 新增 store 诊断：`sourceDerived(sourceId, limit=50)`（未知来源返回 null；列表按 entity/relation ID 有界 1..200，`counts` 为全量计数，`truncated` 标注截断）；`derivedLineageCounts()` 返回 `{entities, relations, dangling}`。

### 1.3 forget dry-run（零副作用、无需审批）

- 类型（`src/core/types.ts`）：`ForgetOptions { dryRun?: boolean; limit?: number }`；`ForgetReport` 增加 **仅 dry-run 才出现**的 `dryRun: true` 与 `sourceImpact?: SourceDerivedSummary`（普通 forget 返回形状不变，向后兼容）。
- `SourceDerivedSummary`：`{ sourceId, path, counts:{entities,relations,communities}, entities:[{id,name,type}], relations:[{id,src,dst,type}], communityIds, truncated }`。
- `SqliteGraphStore.forget(target, opts)`：
  - 非 dry-run：仍在单事务内执行原删除逻辑。
  - **dry-run：手动 `BEGIN IMMEDIATE` → 执行完全相同的 `forgetTx`（含级联/孤儿清理）→ 总是 `ROLLBACK`**。返回与真实操作一致的 `deleted` 计数与 `communitiesRebuilt`，并附 `sourceImpact`（file 目标，先读取当前 lineage 再删除），数据/lineage 零变化。
- 透传：`GraphRagProvider.forget(target, inner, cwd?, opts?)`（`src/index.ts`、`src/provider.ts`）；`graphrag_forget` 新增参数 `dryRun: boolean`（缺省 false），调用 provider 时传 `{dryRun:true}`。
- **审批门**：`approvalDecision` 在 mounted/aborted 守卫之后、任何策略之前，对 `graphrag_forget` 且 `arguments.dryRun === true` 返回 `undefined`（只读预演免审批）；真实删除仍走原审批/拒绝文案。`tools/pre-execute` 仍先等下游 allow 再调此函数，语义不变。
- 示例：先 `graphrag_forget({target:{kind:"file",path:"docs/03-inventory.md"}, dryRun:true})` 看 `sourceImpact.counts.entities/relations/communities` 与列表，确认后再以同 target 不带 dryRun 执行（需审批）。
- 本轮未加：RPC/面板 dry-run 按钮（仅 agent 工具参数）；历史多次重建的 lineage 考古（表记录的是当前来源→对象关系，回填是当前 mention/evidence 的等价投影）。

---

## 2. P2：知识缺口分析（`graphrag_status` 参数化）

- 工具：`graphrag_status` 新增 `detail: "summary" | "gaps"`（缺省 summary，原有 overview/单库返回形状不变）；`detail="gaps"` 时调用 `provider.gaps(target, cwd, 10)`，缺省按 cwd/唯一库解析，多库请传 `kb`；非法 detail 返回 `invalid`。
- 存储：`SqliteGraphStore.knowledgeGaps(kbName, limit=10)`，`KnowledgeGaps` 含 `counts`（全量）、各 Top N 列表、`recommendations`、`heuristic: true`、`note`、`kbName`、`generatedAt`。**只读，不修改图谱/索引**。
- 启发式定义（均在 `note` 说明，建议非结论）：
  | 缺口 | 定义 | 返回 |
  |---|---|---|
  | 孤儿实体 | 不存在任何 `confidence >= 0` 关系的实体（已审查排除的 `confidence < 0` 不算有效边） | `orphanEntities: [{name,type,degree:0}]` |
  | 孤立/薄弱社区 | `community.member_count <= 1`，或没有成员经有效关系连到社区外 | `isolatedCommunities: [{id,memberCount,sample≤3}]` |
  | 低置信关系 | 有效且 `0 <= confidence < 0.5`（不含已排除的 <0） | `lowConfidenceRelations: [{id,src,dst,type,confidence}]` |
  | 陈旧/未完成来源 | `source.state NOT IN ('merged','disabled','deleted')`（pending/chunked/extracting/extracted/failed/quarantined） | `staleFiles: [{path,state}]` |
  | 连通分量 Top N | 忽略排除边后对有实体做并查集（含孤立单点），按规模降序取前 N，给样本≤3 | `componentsTop: [{size,sample}]` |
- `recommendations` 按缺失类型给出补关系/查原文/重索引等建议；无缺口时提示仍以原文 `path+lines` 为准。每次最多返回 10 条（内部 store 可调 limit 1..50）。
- 限制：纯启发式，可能误报；"陈旧"只看来源状态，不是按 mtime 的长期未更新；孤立社区依赖 `member_count` 与 `community_id`；小语料下意义有限。
- 为什么不新增 `graphrag_gaps` 工具：保持五工具面与触发成本，复用 `graphrag_status` 入口；后续若数据模型独立再评估。

---

## 3. 变更文件与验证

- 源码：`src/core/types.ts`（SourceDerivedSummary/ForgetOptions/ForgetReport 可选字段/KnowledgeGaps）、`src/core/graphstore.ts`（schema v2、lineage、dry-run、knowledgeGaps）、`src/provider.ts`（forget opts、gaps）、`src/index.ts`（GraphRagProvider 契约）、`src/tool.ts`（forget.dryRun + 免审批、status.detail=gaps）。
- 测试：
  - `tests/core-graphstore.test.ts`：schema_version 期望 1→2；新增「来源 lineage 与 forget dry-run」3 用例（lineage 写入/清旧/未知来源；dry-run 的计数、sourceImpact、limit 截断、事务回滚、真实删除清理；v1→v2 回填迁移）；新增「知识缺口」1 用例（5 类计数、样本、建议、只读）。
  - `tests/tool.test.ts`：端到端加入 status detail=gaps/非法 detail、forget dryRun 预演返回 sourceImpact 且随后仍可真实删除；审批用例覆盖 dryRun 在 approvalPolicy=never 下放行。
  - `tests/provider.test.ts` stub 补 `gaps`。
- 验证（2026-12-26）：`pnpm check` typecheck 0 error；**259/259 tests（55 suites）**通过；build 五 bundle（`lib/tool.js`、`lib/provider.js`、`lib/rpc.js`、`lib/client.js` 等已更新）；smoke `ALL CHECKS PASSED`。定向 `core-graphstore + tool` 55/55 通过。
- 文档：README 状态/索引、0303 未做清单、本记录；版本仍 0.2.0 未发布；未 commit/tag/publish。

---

## 4. P1/P2 余项（尚未做，待续）

| 项 | 状态 |
|---|---|
| P1 来源→衍生对象反查 / dry-run 影响面 | **本切片完成** |
| P2 知识缺口分析工具化 | **本切片完成**（`graphrag_status(detail="gaps")`） |
| P1 边级 bi-temporal 有效性（validFrom/validTo/supersededBy、asOf） | 未做（需 schema v3 迁移 + 抽取/检索/遍历适配 + 兼容旧库） |
| P1 受影响社区增量重算 + 稳定社区身份（按成员 hash） | 未做（当前每次仍全量 LPA） |
| P1 段落节点入 PPR + 三元组过滤 + 种子别名扩展 | 未做（当前 PPR 仅实体节点；`entity_alias` 表已在但仅并入 FTS） |
| P1 可选类型层级 / KB 级自定义 schema | 未做（仍封闭 11 实体类 / 8 关系类） |
| P2 多层级社区 + 动态选层/延迟摘要 | 未做（LPA 恒 level 0） |
| P2 受控 `graphrag_remember`（审批+隔离/待复核+面板审核） | 未做（还需审计/来源与 UI 审核流程） |
| P2 OKF / Markdown 可携带导出 | **后续 0310 已完成**（只读导出；validity 暂为 null；不回读导入） |
| 既有 P0 余项：实体 merge/split 审计与别名管理面板 | **后续 0311 完成别名管理与手动合并/撤销审计 + 自动 norm-name 留痕**；自动 norm-name 归并的拆分未做 |

建议下一刀顺序：先做 P2 OKF 导出（只读、可独立验收）或 P1 chunk PPR/别名种子（影响检索质量，需基准），再排 bi-temporal 与增量社区（高成本、需全量重建兜底与评测门槛）；`remember` 等审计/审核能力就绪后再开。
