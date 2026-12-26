# 检索改动基准协议：chunk 节点 PPR + 三元组过滤（v1）

- 起算日期：2026-12-26（在运行最终结果前锁定本协议）
- 范围：仅评估 `searchLocal` 的 0312 检索改动；不含 LLM 生成、不含 global 社区摘要、不含 traversal。
- 可复现命令：`pnpm run bench:retrieval`（脚本 `tests/eval/retrieval/bench-chunk-ppr.ts`，输出 `tests/eval/retrieval/results/chunk-ppr-bench.json`）。

## 1. 可反驳假设

| 编号 | 假设（方向） | 机制 |
|---|---|---|
| H1 | 在 alias-co-mention 与 multi-hop 两类问题上，`chunk-only`（chunk 节点开、三元组过滤关）的 MRR@10 与 Hit@5 高于 `legacy`（全关） | 实体种子经实体↔chunk 提及边传播，共现 chunk/实体获得质量并补回证据 |
| H2 | 在 generic-relates-to 与 excluded-edge 两类问题上，`triple-only`（chunk 节点关、过滤开）的 MRR@10 与 Hit@5 高于 `legacy` | `relates_to` 降权到 0.25、低置信度降权、排除边（confidence<0）不传播 |
| H3 | 汇总 40 题上，`full`（双开）对 `legacy` 的 MRR@10 与 Hit@5 正向提升；且 `full` 不低于任一单组件 | 两机制分别覆盖不同失败族，互补；不预设效应大小 |
| H4（成本） | `chunkNodes=true` 的查询延迟可能高于 `legacy`；只报告实测与差值，不设通过阈值 | 图节点/边增加、PPR 计算量增大 |

**证伪条件**：若某组件在其目标族不优于 legacy，或 full 汇总不优于 legacy，则如实报告为阴性/回退，不修改测试集或指标来掩盖。

## 2. 数据与样本（固定、确定性）

- 合成受控基准，不是真实用户语料；由脚本以固定名称、固定顺序在内存 SQLite 生成（零随机、零 LLM）。
- 40 条查询 = 4 族 × 10 题，每族 10 个独立命名空间（实体/路径带编号，跨族不共享词），每题恰有 **1 个 gold chunk**：
  1. `alias-co-mention`：仅实体别名可被 FTS 命中（查询词不在任何 chunk 文本中），gold chunk 共现种子实体与共现实体；种子另有 2 条先插入的纯种子噪声 chunk。
  2. `generic-relates-to`：种子→3 个泛化邻居各 3 条证据权重的 `relates_to`（conf 0.9，各带 2 个噪声 chunk）；种子→核心实体 1 条 `uses`（conf 0.8，1 个 gold chunk 只含核心）；无 chunk 文本含种子名。
  3. `excluded-edge`：种子→3 个错误邻居各 3 条证据权重的 `uses`（conf 0.8，各带 2 个噪声 chunk），随后全部 `excludeRelation` 置 conf=-1；种子→正确实体 1 条 `uses`（conf 0.8，1 个 gold chunk 只含正确实体）；无 chunk 文本含种子名。
  4. `multi-hop-co-mention`：种子→bridge `uses`（0.8）、bridge→leaf `calls`（0.2）、种子→3 个 aux `uses`（0.8）；bridge/aux 各有 2 条单实体噪声 chunk；gold chunk 只共现 bridge 与 leaf；无 chunk 文本含种子名，种子只通过实体 FTS 命中。
- 全部查询都纳入（无剔除）；每个 arm 在同一读存储、同一查询上运行；不存在训练/测试划分（全部为固定测试题）。
- 数据生成后记录固定 SHA-256（upstream fixture docs + queries/gold）与实体/关系/chunk 计数到结果文件，重复运行应同哈希。

## 3. 对照组（消融，统一 `topK=15, chunkLimit=5, chunkPerEntity=2, maxTokens=120000`）

| Arm | `ppr.chunkNodes` | `ppr.tripleWeights` | 含义 |
|---|---|---|---|
| `legacy` | false | false | 0312 之前的实体图 PPR 行为（基线） |
| `chunk-only` | true | false | 单独加 chunk 节点（原有边权重规则） |
| `triple-only` | false | true | 单独加三元组过滤/降权 |
| `full` | true | true | 当前默认（双开） |

- 所有 arm 共享 G0 之外的一切：实体/关系/别名/排除态数据、分词与 FTS 实现、种子规则、候选数、最大 token、进程与硬件。
- `tripleWeights=false` 是基准新增的消融开关：PPR 使用原 `relation.weight` 且不过滤 confidence<0（与 0312 前实现一致）；显示层关系仍走原过滤，无影响。

## 4. 指标与分析计划

- **主指标**：MRR@10（gold chunk 在返回 chunks 中的名次 r：若 1≤r≤10 取 1/r，否则 0）。
- **次指标**：Hit@1、Hit@3、Hit@5；NDCG@5（单 gold 二元相关，IDCG=1）；按族同指标；`NO_SEED` 作为 miss 单独计数。
- **成本/负载**：`chunksReturned`、`meta.pprIterations`、`meta.pprChunkNodes`、`meta.relationsFiltered`、`meta.relationsDownweighted` 的均值；查询延迟在每 arm 每查询 2 次预热后测 20 次取均值，再报告 40 题的 mean/p50/p95（ms，单进程内存库；非真实系统 SLA）。
- **对比**：预设配对差值 `full−legacy`、`chunk-only−legacy`、`triple-only−legacy`、`full−chunk-only`、`full−triple-only` 的 MRR@10 与 Hit@5 差；报告逐题胜/平/负数量、按族分解、2000 次配对 bootstrap 的 95% 百分位区间（固定 PRNG 种子 20261226）。此区间只描述固定 40 题上的抽样不确定性，不是真实语料置信区间；不进行多重比较显著性宣称。
- 不做事后更改的"通过"阈值；不根据结果移除题目/调参。若发现脚本 bug，须在报告中记录偏离与原因。

## 5. 已知效度威胁（预设限制）

- **合成作者偏置**：4 个场景族由同一实现者设计，刻意区分机制；不代表自然语料分布、长文档、HTML/PDF、多语言或真实用户问题。
- **单 gold + 小 n=40**：MRR 粒度粗；每族仅 10 题；CI 只反映题集内的重采样。
- **非独立标注**：gold 是生成器事实（路径由构造确定），非人工相关性评级，无标注者一致性。
- **无真实 LLM**：只测 chunk 证据召回排序，不测最终回答正确性、token 成本或"必用证据"约束。
- **性能边界**：内存小图，mentionPairs 未触及 200,000 上限；未测磁盘/大库/并发；延迟受机器与 JIT 顺序影响，仅作量级参考。
- **消融边界**：`tripleWeights=false` 只模拟旧 PPR 权重（不模拟 0311 之前的其他代码差异）；不能声称真实用户收益。

## 6. 产物

- 脚本：`tests/eval/retrieval/bench-chunk-ppr.ts`；固定协议：本文件；原始结果：`tests/eval/retrieval/results/chunk-ppr-bench.json`；解释报告：`docs/03-plan/0313-P1检索基准报告-chunk节点PPR与三元组过滤.md`。
