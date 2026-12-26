# 0312 · P1/P2 第四切片：chunk 节点入 PPR + 三元组过滤

> **后续（2026-12-26）**：[0313 检索基准报告](0313-P1检索基准报告-chunk节点PPR与三元组过滤.md) 已补可复现基准（40 题合成受控消融，`pnpm run bench:retrieval`），并给 `LocalOptions.ppr` 增加 `tripleWeights?: boolean`（默认 true，仅消融对照用）。

- 日期：2026-12-26
- 依据：用户指定「做 chunk 节点入 PPR + 三元组过滤」（0105 §4 P1·段落节点入图 + PPR + 三元组过滤，HippoRAG 2 启发）。
- 状态：源码/测试/build/smoke 完成，**268/268 测试（59 suites）全绿**；`lib/` 已重建；版本仍 `0.2.0`，未 commit/tag/publish，未覆盖桌面 profile；**无需 schema 迁移**（仍 v3），工具面/面板逻辑不变，仍五工具。

---

## 1. 改动

### 1.1 chunk 节点入 PPR

- `src/core/graphstore.ts` 新增 `mentionPairs(limit = 200_000)`：
  - `SELECT DISTINCT m.entity_id, m.chunk_id FROM mention m JOIN chunk c ... JOIN source s ... WHERE s.state NOT IN ('disabled','deleted') ORDER BY chunk_id, entity_id LIMIT ?`；
  - 返回实体↔chunk 的提及边（同一实体/块去重；停用/删除来源不参与；按块、实体确定序）。
- `src/core/search.ts` `searchLocal`：
  - PPR 节点集 = 全部实体 ID（正数） + 有 mention 的 chunk 虚拟节点（用 **`-chunkId` 负 ID** 与实体 ID 隔离）；边 = 原有实体↔实体关系边（经下面三元组权重过滤） + 实体↔chunk 提及边（weight=1）。
  - 种子仍是实体种子（实体 FTS 直击按 bm25 秩权重 + chunk FTS 反查 mention 的实体）；**别名种子**在上一版本已通过实体 FTS 重建纳入，现在种子质量也能沿提及边进入 chunk 节点。
  - `runPpr` 本身不改（无向加权稀疏迭代）；实体展示排序仍用「种子分 ⊕ PPR 分」凸组合，但 `maxPpr` 明确只在实体节点上取最大值（不让 chunk 节点改变归一化尺度）。
  - **chunk 证据补足**：FTS 直击 chunk 排在前面（保留 bm25 score）；其后按 chunk 节点 PPR 分数降序（分数平手按 chunk ID 降序确定性）通过 `getChunkById(-node)` 补 chunk（`score=null`，因为它是图传播补证而非独立检索分），再走原有 top 实体 `chunksForEntities([...topIds], chunkPerEntity)` 兜底；总 chunk 数与 token 预算沿用原来的 `chunkLimit` / `fitTokenBudget` 约束。
  - 新增可选参数 `LocalOptions.ppr.chunkNodes?: boolean`（缺省 `true`；`false` 可完全回到旧实体图 PPR，用于 A/B 与降级）；`tolerance` 也透传给 `runPpr`。
  - `QueryMeta` 新增可选字段：`pprChunkNodes`（本次入图 chunk 节点数）、`relationsFiltered`、`relationsDownweighted`；local 查询总返回这三个字段，global/traversal 不带，旧调用方不受影响。

### 1.2 三元组过滤 / 降权

- 新增导出常量/纯函数：`RELATES_TO_PPR_FACTOR = 0.25`；`tripleWeightForPpr(rel)`：
  - `confidence < 0`（人工排除/审查作废，含非数值安全判定）：`{weight:0, filtered:true, downweighted:false}`，**不进 PPR** 也不计入传质量（旧实现会把 `confidence=-1` 边也作为权重传入，已修正）；
  - `confidence >= 0`：`weight = max(1, relation.weight) * typeFactor * confFactor`，其中 `typeFactor = (type === 'relates_to') ? 0.25 : 1`，`confFactor = clamp(confidence, 0.05, 1.0)`；
  - 泛化 `relates_to` 标记 `downweighted:true`（降权而非删除）；自环实体关系不进 PPR；其它具体关系（uses/calls/imports/defines/depends_on/configures/tests）保持原权重比例 × 置信度；weight 低/高仍按关系聚合权重相对贡献。
- 过滤范围：仅影响 **local PPR 的边权重与传播**；不改数据库中的 relation、不删 `relates_to` 证据边；证据包 `relations` 仍由 `relationsAmong` 提供（已过滤 `confidence<0`，泛化边仍展示供审阅）；global 社区摘要与 traversal 不受影响。
- 可观察：证据包 `meta.relationsFiltered` / `meta.relationsDownweighted` 分别记录被过滤与仅降权的三元组数（与 `pprChunkNodes` 一同返回；工具面渲染 `graphrag_query` JSON 自动包含）。

---

## 2. 测试与验证

- 新增 `tests/core-algorithms.test.ts` 2 个用例（前 18 个旧用例保持通过）：
  1. **chunk 节点**：仅对 `AlphaMark` 加别名 `LegacyAlias`，查询 `LegacyAlias` 只命中实体种子、chunk FTS 不命中 `co.md`；`topK:2, chunkPerEntity:0`：
     - 默认 `chunkNodes` 下 `meta.pprChunkNodes=1`，共现实体 `BetaCo` 经 chunk 节点获得质量进入前二（挤掉更早入 id 的零分干扰实体），且 `co.md` 经 PPR chunk 分补回 `pack.chunks`；
     - `ppr:{chunkNodes:false}` 下 `pprChunkNodes=0`，`BetaCo` 不进前二、`pack.chunks.length=0`。
  2. **三元组过滤**：实体 `AlphaTarget` 对一个使用 `relates_to`、一个 `uses`、一个 `uses(0.1 置信度)`、一个被 `excludeRelation` 排除为 `-1` 的 `uses`；查询 `AlphaTarget` 后断言 `GammaSpecific（uses）> BetaGeneric（relates_to）> EpsilonLow（conf=0.1）`，`DeltaExcluded` 不比 EpsilonLow 高或不在列表；`meta.relationsFiltered=1`、`relationsDownweighted=1`、`pprChunkNodes=0`；纯函数断言 `relates_to weight 2/conf 0.5 → weight 0.25`、`conf=-1 → filtered`、`uses conf 0.4 → 0.4`。
- 全量验证（2026-12-26）：`pnpm check` 全绿——typecheck 0 error；**268/268 tests（59 suites）**；build 五 bundle（`lib/provider.js/rpc.js/tool.js/client.js` 等重建，`lib/` 已包含新 PPR）；smoke `ALL CHECKS PASSED`。定向 `core-algorithms` 20/20 通过。
- 未做真实模型/30 题评测对比（本轮只做本地确定性检索改动与单测）；未做大规模性能基准。

---

## 3. 限制与未做

- chunk 节点仅由 **mention** 建立；`relation_evidence` 不额外连 chunk→实体（若某关系有证据但该 chunk 无实体 mention，不会直接进入 PPR）；无 mention 的 chunk 不入 PPR。
- PPR 仍是无向图、固定阻尼 0.85/最多 20 迭代；chunk 提及边权重固定 1；chunk 节点未直接作为 seed（只由实体种子传播）；`mentionPairs` 默认上限 200,000 条，超限后截断且无告警；节点规模大幅增加时的墙钟/内存未跑真实大语料基准，`runPpr` 未做图压缩或懒迭代。
- 三元组过滤阈值/因子是代码常量（`relates_to 0.25`、置信度下限 0.05、置信度线性），非可配置项，也尚未在真实模型任务上验证排序收益；`relations` 展示层不隐藏 `relates_to`，仅在 PPR 中降权；`tests/entities/relations` 输出行为与旧版相比只有排序/补证顺序变化（旧测试全通过）。
- 新 meta 字段为 local-only 可选扩展；客户端 Recall/预检 UI 尚未显式展示这些计数；错过的别名种子/三元组过滤配置入口只存在于 `searchLocal` 选项，未加面板开关。
- schema 仍 v3（本切片纯检索逻辑）；版本号未变、未 commit/tag/publish、真机桌面/QiLin 未复验。

---

## 4. P1/P2 进度（截至 0312）

| 项 | 状态 |
|---|---|
| P1 来源 lineage + forget dry-run / P2 缺口 / P2 OKF 导出 / 别名与合并审计 | 完成（0309–0311） |
| P1 别名种子扩展 | 完成（0311；别名重建实体 FTS，经实体种子参与 local/PPR/traversal） |
| **P1 chunk 节点入 PPR + 三元组过滤** | **完成（本切片 0312；chunkNodes 可关；relates_to 降权/排除边过滤）** |
| P1 bi-temporal 边有效期与 asOf | 未做（需 schema v4 + 抽取/检索适配） |
| P1 受影响社区增量重算 + 稳定社区身份 | 未做 |
| P1 可选类型层级 / KB 自定义 schema | 未做 |
| P2 多层级社区 + 动态选层/延迟摘要 | 未做 |
| P2 受控 `graphrag_remember`（审批/隔离/待复核面板） | 未做 |
| P1 自动 norm-name 归并的拆分 | 未做（手动合并可撤销） |

下一步可做：P1 bi-temporal（需先定 schema/旧库回填策略与 asOf 语义），或给 chunk PPR/三元组过滤补真实评测基准后再决定是否常驻默认（当前默认 chunkNodes=true）；亦或推进受控 `graphrag_remember` / 自定义 schema。
