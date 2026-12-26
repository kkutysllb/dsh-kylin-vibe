# 0319 · 自动 norm-name 归并拆分与审计

- 日期：2026-12-26（worktree 分支 `feat/norm-split`，基线 ae50ea7）
- 依据：0105 P1/P0 余项——把 0311 落地的「自动 norm-name 归并（只留痕、不可撤销）」升级为**可审计、可拆分**：把被自动并入目标的展示名/别名拆回独立实体，恢复该名称的独立身份。
- 状态：源码/测试/build/smoke 完成；`pnpm test` **271/271（61 suites）全绿**，`pnpm run check` 全绿（typecheck 0 error + build 五 bundle + smoke ALL CHECKS PASSED）；提交前 `git checkout -- lib`（lib 不入库）。

---

## 1. 语义与数据模型（仍在 schema v3，幂等加列）

- `entity_merge_audit` 新增列 `split_at INTEGER`（null=未拆分）：
  - 新库由 DDL 直接建列；**旧 v3 库在 `migrate()` 里按 `PRAGMA table_info` 幂等 `ALTER TABLE ADD COLUMN`**，schema_version 不递增（v3 库互开兼容；未来 bitemporal v4 可沿用该列或迁移为边有效期字段）。
- `MergeAuditEntry` 扩展：`rule` 加 `'norm-split'`；新增 `splitAt` 与 `canSplit`（`rule==='norm-name' && split_at===null`）。
- **未来自动归并的轻量审计快照**：`upsertEntityTx` 记自动 norm-name 归并行时 `snapshot_json` 写 `{ kind:'norm-merge', alias, targetId }`（信息性；拆分不依赖）。`invalidateOpenMergeSnapshotsTx` 改为**只失效 `rule='manual-merge'` 的快照**——自动归并的轻量细节不被后续图变更清空（手动合并撤销的失效语义不变）。
- 不新增表、不改既有列语义，v1/v2 迁移路径不受影响。

## 2. 拆分流程（`SqliteGraphStore.splitAutoMerge(auditId)`，单事务）

前置校验（错误码即异常消息前缀，provider 统一映射 `INVALID`）：

| 校验 | 错误码 |
|---|---|
| auditId 非正整数 | `INVALID_SPLIT` |
| 审计行不存在 | `SPLIT_NOT_FOUND` |
| `rule !== 'norm-name'`（手动合并请走撤销） | `SPLIT_NOT_AUTO_MERGE` |
| 已拆分（`split_at` 非空）→ 幂等拒绝 | `SPLIT_ALREADY_DONE` |
| 目标实体已不存在 | `ENTITY_NOT_FOUND` |
| sourceName 已不是目标别名（被手动移除/改名）→ 保守拒绝 | `SPLIT_SOURCE_MISSING` |
| 拆分作用域规范名已被占用（重复拆分防御） | `SPLIT_NAME_CONFLICT` |

恢复动作：

1. **新实体**：`name = sourceName`（trim + 折叠空白），`type` 继承目标，`description/community_id = null`（保守，不猜归属），`degree = 0`。规范名：`normName(sourceName)` 若与目标规范名不同则直接复用；**相同（自动归并的常态）时用拆分作用域规范名 `<norm>::split#<auditId>`** 规避 `norm_name UNIQUE`——作用域规范名仅保证表内唯一，检索走 FTS/别名。注意：后续抽取同 norm 仍会折回目标并再次留痕（norm 规则固有语义，需再次拆分或先改别名）。
2. **mentions 迁移**：遍历目标的全部 mention，按 span 在 **chunk 原文中切片**，`normName(spanText) === normName(sourceName)` 才迁移到新实体；其余保留在目标。基于手头 mentions/原文重建，**不依赖任何 before 快照**——旧库（0319 前的无快照自动归并行）同样可拆。
3. **别名**：从目标 `entity_alias` 删除该名称，写 `alias_audit(action='remove', actor='user')`；新实体展示名即该名称。
4. **lineage**：按迁移 mention 所在 chunk 的 `source_id` 重建新实体的 `source_derived('entity', newId)`（只迁移可可靠归属的部分）。
5. **关系/证据（保守策略，不伪造）**：合并时原始端点信息已丢失，无法可靠归属——**关系与证据一律保留在目标实体，不迁移、不拆分、不复制**；需要重新归属时由用户手动建关系或重建索引。因此新实体初始 `degree=0`。
6. **FTS/degree**：新实体 FTS 行写入展示名；目标 FTS 行按「展示名 + 剩余别名」重建；`recomputeDegreesTx` 全量重算。
7. **审计**：写新行 `rule='norm-split', sourceId=<新实体>, targetId=<目标>, score=1`，`snapshot_json={kind:'norm-split', alias, targetId, newEntityId, newEntityNorm, movedMentions[]}`（迁移清单，供审核/差异排查）；原 norm-name 行置 `split_at=now`（`canSplit=false`，幂等闸门）。拆分**不写 `undone_at`**，与手动合并撤销互不干扰。

## 3. 接口与面板

- **Provider**（`src/provider.ts`）：`splitAutoMerge(target, auditId, cwd?)`；错误经 `identityOrThrow` 统一映射 `GraphRagError('INVALID', …)`。
- **接口声明**：`src/index.ts` 的 `GraphRagProvider` 接口补 `splitAutoMerge`（`src/dts/index.d.ts` 未含身份管理段，无需改动）。
- **RPC**（`src/rpc.ts`）：新端点 `splitMerge {id, auditId}`；`auditId` 必须为正整数，否则 `INVALID`。
- **面板**（`src/client/identity.tsx`「别名与合并」tab）：合并审计列表中 `canSplit` 的行显示「拆分 / Split」按钮，确认框说明 mention 迁移、别名移除、FTS/lineage 重建、关系保守保留在目标；成功推 notice 并刷新；已拆分行显示「已拆分 / split」标记。中英文案（`splitMerge` / `splitMergeConfirm` / `noticeMergeSplit` / `splitDone`）双侧词典对齐（client.test 键对齐检查覆盖）。
- 不新增 agent 工具，不改预检/索引/查询默认行为。

## 4. 测试

- `tests/core-graphstore.test.ts` 新增 2 用例（describe「自动 norm-name 归并拆分（0319）」）：
  1. 端到端：auto merge → split → 新实体/作用域规范名/别名移除/mention 迁移与保留/关系保留在目标/FTS 召回与隔离/lineage 重建/degree；审计 `split_at`、`canSplit`、norm-split 行；错误边界（`SPLIT_NOT_AUTO_MERGE` / `SPLIT_ALREADY_DONE` / `SPLIT_NOT_FOUND` / `INVALID_SPLIT` / `SPLIT_SOURCE_MISSING`）；拆分后可再手动合并并撤销（既有流程不破坏）。
  2. 旧库无快照：清空 `snapshot_json` 后重启库仍可拆（按 mentions/原文重建）；新自动归并行带 `norm-merge` 轻量快照且后续图变更不清空。
- `tests/provider-v02.test.ts` 新增 1 用例：provider 集成（直接 seed 库文件构造自动归并 → identity 概览 `canSplit` → `splitAutoMerge` → 概览/审计/错误映射）。
- `tests/rpc.test.ts`：`splitMerge` 派发与非法 auditId 校验（fake provider 补 stub）。
- `tests/provider.test.ts`：fake provider 补 `splitAutoMerge` stub（TS 结构校验）。
- 回归：既有 alias/merge/identity/lexical 全部用例通过。

## 5. 已知限制

- **关系/证据不拆**：自动归并时端点已折叠，无法可靠归属；拆分后新实体无关系、无证据，需手动补或重建索引。这是有意保守（不伪造归属）。
- 拆分后同 norm 抽取仍会再次折回目标（norm 规则固有）；如需长期独立，先改抽取展示名或把别名管理当作主入口。
- 拆分作用域规范名（`<norm>::split#<id>`）不是检索身份键；`getEntity(norm)` 找不到拆分实体，需走 FTS/别名/identity 概览。
- `SPLIT_NAME_CONFLICT` 仅在作用域规范名被占用（理论上仅重复拆分防御）时触发；未做同库多条同 alias 自动归并的批量拆分（逐条操作）。
- mention 匹配是 span 原文归一化精确匹配；span 与当前 chunk 文本漂移（不应存在——chunk 替换级联删 mention）时按不命中处理，保守留在目标。
- 自动归并轻量快照自本版本起写入；更早的自动归并行无快照，但拆分不依赖快照，行为一致。
- 未做真机桌面验证、未 bump 版本、未 push/tag/publish。

## 6. P1/P2 进度增量（相对 0315）

| 项 | 状态 |
|---|---|
| 自动 norm-name 归并拆分 + 拆分审计（本切片） | **完成** |
| 其余 P1/P2（bi-temporal、社区增量、类型层级、多层社区、受控 remember 等） | 未动，见 0311/0315 进度表 |