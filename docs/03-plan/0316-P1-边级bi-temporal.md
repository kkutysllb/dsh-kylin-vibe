# 0316 · P1 切片：边级时序有效性（bi-temporal）与 asOf

- 日期：2026-12-26
- 依据：0105 §4 P1「边级时序有效性（bi-temporal）」（Graphiti 启发）；0312 报告遗留项。
- 状态：源码/测试/build/smoke 完成；**276/276 测试（60 suites）全绿**（新增用例：tests/core-bitemporal.test.ts 7 个 + tests/rpc.test.ts 1 个，tool 契约测试内嵌 6 组 asOf 断言）；lib/ 已重建但按规不提交；版本仍 0.2.0，未 tag/publish。
- 分支：feat/bitemporal（worktree dsh-kylin-vibe-wt-bitemporal）。

---

## 1. 数据模型 / 迁移（schema v3 → v4）

- SCHEMA_VERSION = 4（src/core/graphstore.ts）。relation 表重建为版本化边表：
  - 新列：valid_from（epoch ms，事实生效起点）、valid_to（epoch ms，**排他上界**；NULL=仍生效/current）、superseded_by（取代者 relation id，显式取代标记）、recorded_at（系统记录时间）；
  - **删除 (src_id,dst_id,type) UNIQUE**——同三元组允许历史版本并存；「同三元组至多一个 current（valid_to IS NULL 且 superseded_by IS NULL）」由写入语义保证（upsert / supersede / merge / updateRelationEnds 四处收敛）；
  - 新索引：idx_relation_valid_from、idx_relation_valid_to（原 src/dst 索引随重建恢复）。
- 迁移（upgradeRelationTableV4，幂等）：检测 relation 缺 valid_from 列时执行——PRAGMA foreign_keys=OFF 下建 relation_v4 → 复制全部行（validity 置 NULL）→ DROP 旧表 → RENAME → 重建索引 → 恢复外键。FK 必须临时关闭，否则 DROP 会级联清空 relation_evidence（证据随重建保留）。
- 回填（backfillRelationValidTimeTx，仅在 schema_version < 4 的事务内执行一次）：valid_from = 该关系证据 chunk 的**最早来源 mtime**（与写入语义同一观测时间口径）；recorded_at = 迁移墙钟；valid_to / superseded_by 保持 NULL（**旧库全部事实默认当前可见**，行为与 v3 完全一致）。未来版本仍抛 SCHEMA_FUTURE。
- Relation 类型新增必填 validFrom / validTo / supersededBy: number | null（mapRelation 恒回填）；merge 快照（capture/undo）包含全部版本字段，撤销合并完整恢复版本历史。

## 2. 写入语义（applyExtraction / upsertRelationTx）

- ExtractionDelta.observedAt?: number（epoch ms）：关系观测时间，缺省 Date.now()。索引管线（src/core/ingest.ts）统一传**来源文件 mtimeMs**——同一事实的有效时间以来源时间为基准，与 lineage 的 mtime 口径一致。
- 同 (src,dst,type) 的 upsert 决策（基于 current 版本）：
  1. 无 current → 插入新版本（valid_from=observedAt，weight=1，confidence=新证据值）；
  2. observedAt >= current.valid_from（同/新时间）→ **更新 current**：weight+1、置信度加权均值（0203 §1.6 原式）、描述先到先得补位；**不改 valid_from/valid_to**。重复同时间应用是幂等的（不开新版本、不取代；weight 聚合沿用 v3 行为，旧测试/重索引兼容）；
  3. observedAt < current.valid_from（更旧的证据晚到）→ **关闭 current 并新建版本**：旧版本 valid_to=observedAt、superseded_by=新 id（聚合值冻结）；新版本 valid_from=observedAt、聚合重开。
- 权重/置信度聚合始终落在 current 版本上。
- 边界语义（明确）：有效期区间**左闭右开 [valid_from, valid_to)**。asOf=T 可见条件：valid_from <= T AND (valid_to IS NULL OR valid_to > T)。被取代版本若 valid_to < valid_from（被更旧观测追溯关闭）则区间为空，任何 asOf 都不可见——取代以**新证据的观测时间**为切分点，这是单时间轴（valid time ≈ source mtime）下的简化，见 §5 局限。
- 人工操作兼容：excludeRelation（confidence=-1）与 forget 不变，作用于版本化行；updateRelationEnds 与 mergeEntities 撞三元组时**只并入 current 版本**（加权聚合 + 证据/lineage 迁移 + 删除被更正/被合并行），历史版本不受影响。

## 3. 读取语义 / API 面

- 默认查询**只返回 current**：neighbors、relationsAmong、allRelations、bfs（经 relationVisibility 统一拼接 SQL；allRelations(opts?: { asOf?, includeHistorical? })，includeHistorical 供审计/迁移测试）。confidence<0 排除过滤不变。
- LocalOptions.asOf / TraverseOptions.asOf（string | number）：searchLocal（PPR 边集 + relationsAmong 证据）与 searchTraversal（BFS）按 asOf 取当时有效版本；meta.asOf 回显 ISO。global 不涉及关系版本（社区摘要为 LLM 文本），忽略 asOf（局限见 §5）。
- 输出契约：EvidenceRelation / SubgraphEdge 增加可选 validFrom/validTo/supersededBy——**仅在调用带 asOf 时附带**，缺省输出与旧版完全一致（兼容旧测试/旧调用方）。Relation（core 类型）恒带三字段。
- Provider / 工具 / RPC：
  - QueryInput.asOf?: string | number、TraverseInput.asOf?: string | number（src/index.ts + src/dts/index.d.ts）；provider.query/traverse 透传；
  - graphrag_query / graphrag_graph 参数 schema 增加 asOf（description 说明 epoch ms / ISO、缺省只看当前、global 忽略）；工具层拒绝非 string/number 类型（ToolRejection invalid），不可解析时间由 core parseAsOf 抛 GraphRagError INVALID → 工具面 INVALID 短文案；
  - RPC recall 路由接受可选 asOf（string ≤64 字符或非负有限 number；非法类型忽略不透传）。
- parseAsOf(input: string | number): number（src/core/types.ts）：epoch ms（number 或纯数字字符串）或 ISO 8601；负数/NaN/空串/不可解析 → INVALID。

## 4. 测试

- tests/core-bitemporal.test.ts（新增 7 用例）：新证据落版本；同/新时间聚合与重复同时间幂等（不开新版本）；更旧证据取代（validTo/supersededBy、左闭右开边界 asOf=validTo 排他、validFrom 之前不可见）；asOf 在 local 证据包与 traversal 的版本选择 + 兼容输出（未带 asOf 时无有效期字段）；parseAsOf 合法/非法；**v3→v4 迁移**（手工把库退化成 v3 形状：DROP COLUMN 有效期列 + 版本号回写 3，重开自动迁移、按证据来源 mtime=7000 回填 valid_from、迁移后继续产生取代版本、二次重开幂等）；excludeRelation 在版本化边上仍生效。
- tests/tool.test.ts：五工具契约测试内嵌 asOf 断言（ISO 合法 + meta 回显、epoch ms 合法、非法类型 → invalid、非法时间串 → INVALID ×2）。
- tests/rpc.test.ts（新增 1 用例）：recall 的 asOf 透传与非法类型忽略。
- 既有断言更新：tests/core-graphstore.test.ts schema_version 期望 3→4（2 处，1 处用例改名 v1→v4）。
- 全量验证：typecheck 0 error；**276/276（60 suites）**；build 五 bundle；smoke ALL CHECKS PASSED（2026-12-26）。lib/ 重建后按规 git checkout -- lib 不提交。

## 5. 已知限制 / 未做

- **单时间轴简化**：recorded/transaction time 仅落 recorded_at 列未参与查询；「更旧证据晚到」会追溯性关闭旧版本（可能产生空区间版本，历史 asOf 看不到它）——未实现 Graphiti 式双时间轴（transaction/valid 分离）。取代判定是启发式（同三元组按观测时间），未做 LLM「是否取代既有事实」判断。
- asOf 与 global：global 模式忽略 asOf（社区摘要不含关系版本）；受影响社区增量重算未实现，社区/LPA 仍基于 current 全量边。
- OKF 导出（src/core/okf.ts）的 validity 占位仍输出 from/to/asOf: null（0310 的「不伪造」口径）；关系级有效期已实现但导出尚未接线（避免本轮触碰导出格式与既有快照断言）。
- 权重兼容代价：同时间重复应用仍会 +1 weight（沿用 v3 聚合语义，重索引同一文件时与旧行为一致），未改为严格幂等——改变会影响既有 weight 语义与多处测试基线，留待单独评估。
- 未做真实模型/评测基准对照（本轮为确定性检索/存储改动 + 单测）；客户端面板未展示有效期字段。chunk 提及边（mention）无版本语义（mention 随 chunk 重建）。
- updateRelationEnds / merge 只保护 current 唯一性；直接 SQL 写库绕过写入语义时无约束兜底（UNIQUE 已移除）。

## 6. P1/P2 进度更新

| 项 | 状态 |
|---|---|
| 0309–0312 已完成切片（lineage/缺口/OKF/别名合并/chunk PPR+三元组过滤） | 完成 |
| **P1 边级 bi-temporal（validFrom/validTo/supersededBy + asOf）** | **完成（本切片 0316；schema v4，旧库自动迁移默认当前可见）** |
| P1 受影响社区增量重算 + 稳定社区身份；类型层级/自定义 schema；多层级社区；受控 remember；自动 norm-name 拆分 | 未做 |

下一步建议：OKF 导出接线关系有效期（消除 §5 第 3 条）；若需要真正的历史时间线，评估 transaction/valid 双时间轴（recorded_at 参与查询）。

## 7. 改动文件

- src/core/types.ts：Relation/QueryMeta/EvidenceRelation/SubgraphEdge 有效期字段；parseAsOf。
- src/core/graphstore.ts：SCHEMA_VERSION=4、v4 重建迁移 + 回填、版本化 upsertRelationTx、relationVisibility（current/asOf/includeHistorical）、neighbors/bfs/relationsAmong/allRelations 透传、merge 快照/undo/updateRelationEnds/mergeEntities 的版本收敛。
- src/core/ingest.ts：runPipeline 传来源 mtime 作 observedAt（5 处 delta）。
- src/core/search.ts：asOf 解析与 local/traversal 透传、meta.asOf、有效期字段按需附带。
- src/index.ts / src/dts/index.d.ts：QueryInput/TraverseInput.asOf。
- src/provider.ts：query 透传 asOf。
- src/tool.ts：graphrag_query / graphrag_graph schema 与 asOf 解析、参数校验。
- src/rpc.ts：recall 路由可选 asOf。
- tests/core-bitemporal.test.ts（新）、tests/tool.test.ts、tests/rpc.test.ts、tests/core-graphstore.test.ts。

集成注意：宿主/外部引擎若直接读 SQLite relation 表，注意 v4 无 (src,dst,type) UNIQUE、需按 valid_to IS NULL AND superseded_by IS NULL 过滤 current；Relation 消费方若做 deepEqual 全量比较会新增三个字段（本仓测试已全部适配）。