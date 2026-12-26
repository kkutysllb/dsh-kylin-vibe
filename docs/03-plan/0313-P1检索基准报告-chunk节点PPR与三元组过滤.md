# 0313 · P1 检索基准报告：chunk 节点 PPR + 三元组过滤

> **后续（2026-12-26）**：[0314 真实语料 chunk-gold 与性能测试](0314-真实语料chunk-gold、大库性能与模型复测.md) 已补：真实文档 113 chunks / 30 题四 arm 指标全同（FTS 直击占满 top5，0313 受控增益未能外推）；大库 20k chunks full p50 516ms（约 3.9×）；真实模型复测缺 DEEPSEEK_API_KEY 阻塞。

- 日期：2026-12-26
- 依据：用户指定「为本次检索改动补一个基准」（接 0312 的 chunk 节点入 PPR + 三元组过滤）。
- 结论先行：**已交付可复现的确定性消融基准**（脚本 + 锁定协议 + 原始 JSON + 报告）。在 **40 题合成受控对照集**上，legacy 的 MRR@10=0，chunk-only=0.500，triple-only=0.500，**full（当前默认）=1.000**；full−legacy 的 Hit@5 提升 40/40 题。**这是针对机制构造的受控合成集，满分是设计上限，不构成真实语料/模型回答的质量证明**；真实语料基准仍待补。
- 复现：`pnpm run bench:retrieval` → `tests/eval/retrieval/results/chunk-ppr-bench.json`；协议：[PROTOCOL.md](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/PROTOCOL.md)（最终运行前锁定）。

---

## 1. 基准是什么

- **脚本**：`tests/eval/retrieval/bench-chunk-ppr.ts`；纯本地内存 SQLite + 确定性生成器，零随机、零 LLM、零网络。
- **固定数据**：4 个场景族 × 10 题 = **40 条查询**，每族 10 个独立命名空间；每题恰 1 个 gold chunk；共 **260 个 chunk/来源文档、180 个实体、130 条关系、280 条 mention**。fixture SHA-256 = `0d15df92526d771e5765e2406edc62fba6500fc0c3f44925db6c34af79aa3d84`（两次独立运行一致）。
- **四个场景族**（每题一个独立小图，避免跨族串词）：
  1. `alias-co-mention`（10）：查询词只是实体别名（不在任何 chunk 文本里）；gold chunk 共现种子实体与伙伴实体；种子另有 2 条先插入的纯噪声 chunk。
  2. `generic-relates-to`（10）：种子→3 个泛化邻居（各权重 3 的 `relates_to`、conf 0.9，各带 2 条噪声 chunk）；种子→核心实体 1 条 `uses`（conf 0.8，仅 1 个 gold chunk）。
  3. `excluded-edge`（10）：种子→3 个错误邻居（各权重 3 的 `uses`，随后全部 `excludeRelation` 置 `confidence=-1`，各带 2 条噪声 chunk）；种子→正确实体 1 条 `uses`（conf 0.8，1 个 gold chunk）。
  4. `multi-hop-co-mention`（10）：种子→bridge `uses`(0.8)→leaf `calls`(0.2)；种子→3 个支路 `uses`(0.8)；bridge/支路各有 2 条纯噪声 chunk；gold chunk 只共现 bridge+leaf，种子名不出现在任何 chunk 文本。
- **统一检索选项**：`topK=15, chunkLimit=5, chunkPerEntity=2, maxTokens=120000`；全部 arm 共享同一份内存 store、同一查询、同一进程。
- **消融开关**：在 0312 的 `ppr.chunkNodes` 之上，新增 `ppr.tripleWeights?: boolean`（默认 `true`，当前行为）；`false` 时 PPR 使用原 `relation.weight` 且不过滤排除边（仅基准消融/对照用）。`tests/core-algorithms.test.ts` 已补断言锁定该开关与默认过滤行为。

### 四个 arm（同数据同选项）

| Arm | chunkNodes | tripleWeights | 说明 |
|---|---|---|---|
| `legacy` | false | false | 0312 前实体图 PPR（基线） |
| `chunk-only` | true | false | 仅加 chunk 节点 |
| `triple-only` | false | true | 仅加三元组过滤/降权 |
| `full` | true | true | **当前默认** |

---

## 2. 结果（最终锁定运行）

### 2.1 汇总（n=40）

| Arm | MRR@10 | Hit@1 | Hit@3 | Hit@5 | NDCG@5 | 平均返回 chunks | 平均 PPR 迭代 | 平均 chunk 节点 | 平均过滤/降权关系 | 延迟 mean / p50 / p95 (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `legacy` | 0.0000 | 0.000 | 0.000 | 0.000 | 0.0000 | 4.25 | 20 | 0 | 0 / 0 | 1.9414 / 2.0361 / 2.1983 |
| `chunk-only` | 0.5000 | 0.500 | 0.500 | 0.500 | 0.5000 | 5.00 | 20 | 260 | 0 / 0 | 3.1709 / 3.1671 / 3.3442 |
| `triple-only` | 0.5000 | 0.500 | 0.500 | 0.500 | 0.5000 | 4.25 | 20 | 0 | 30 / 30 | 1.9284 / 2.0094 / 2.2728 |
| `full` | 1.0000 | 1.000 | 1.000 | 1.000 | 1.0000 | 5.00 | 20 | 260 | 30 / 30 | 3.1603 / 3.1514 / 3.3488 |

- 每题为二元单 gold，Hit@1/3/5 与 NDCG@5 在此集上随 MRR 同步；所有 arm 的 `NO_SEED=0`。
- 计数解释：`pprChunkNodes=260`、`relationsFiltered=30`、`relationsDownweighted=30` 是每次查询对**全库图**的计数（全库 260 个有 mention 的 chunk；全库 30 条被排除边 + 30 条 `relates_to`，分别来自 10 个实例）；不是「每题 30 条」。因为每个查询都将全库实体+chunk 节点纳入 PPR。
- 延迟为每 arm 每查询 2 次预热后 20 次重复的均值，再取 40 题分布；单进程内存库、Apple M4 Max / Node v24.24.0。两次运行排名/哈希一致，延迟只做量级参考。

### 2.2 分族结果（MRR@10 / Hit@5）

| 族（n=10/族） | legacy | chunk-only | triple-only | full |
|---|---:|---:|---:|---:|
| `alias-co-mention` | 0.000 / 0.000 | **1.000 / 1.000** | 0.000 / 0.000 | **1.000 / 1.000** |
| `generic-relates-to` | 0.000 / 0.000 | 0.000 / 0.000 | **1.000 / 1.000** | **1.000 / 1.000** |
| `excluded-edge` | 0.000 / 0.000 | 0.000 / 0.000 | **1.000 / 1.000** | **1.000 / 1.000** |
| `multi-hop-co-mention` | 0.000 / 0.000 | **1.000 / 1.000** | 0.000 / 0.000 | **1.000 / 1.000** |

- **H1（chunk 节点→别名/多跳族）成立（受控集内）**：chunk-only 恰在 alias-co-mention 与 multi-hop-co-mention 两族从 0→1，另外两族无变化。
- **H2（三元组过滤→泛化/排除族）成立（受控集内）**：triple-only 恰在 generic-relates-to 与 excluded-edge 两族从 0→1，另外两族无变化。
- **H3（两机制互补）成立（受控集内）**：full 在四族全部 1.000，不低于单组件；两组件分别覆盖不同的 20 题。
- **H4（成本）**：full 相对 legacy 的延迟 mean 3.1603 vs 1.9414 ms（**+1.2189 ms，约 +62.8%**），p50 3.1514 vs 2.0361 ms（**+1.1153 ms，约 +54.8%**）；chunk-only 已呈现同样增量（3.1709 vs 1.9414）；triple-only 基本持平（1.9284 vs 1.9414）。成本主要来自 chunk 节点与提及边进入 PPR。

### 2.3 配对对比与不确定性（固定 40 题上的 bootstrap）

| 对比 | ΔMRR@10 | ΔMRR 95% CI | ΔHit@5 | ΔHit@5 95% CI | 逐题 胜/平/负 |
|---|---:|---|---:|---|---|
| `full − legacy` | +1.0000 | [1.000, 1.000] | +1.000 | [1.000, 1.000] | 40 / 0 / 0 |
| `chunk-only − legacy` | +0.5000 | [0.350, 0.650] | +0.500 | [0.350, 0.650] | 20 / 20 / 0 |
| `triple-only − legacy` | +0.5000 | [0.350, 0.650] | +0.500 | [0.350, 0.650] | 20 / 20 / 0 |
| `full − chunk-only` | +0.5000 | [0.350, 0.650] | +0.500 | [0.350, 0.650] | 20 / 20 / 0 |
| `full − triple-only` | +0.5000 | [0.350, 0.650] | +0.500 | [0.350, 0.650] | 20 / 20 / 0 |

- 2000 次配对 bootstrap，PRNG 固定种子 `20261226`；CI 仅描述固定题集的重采样，不是真实语料/用户分布上的置信区间；未做多重比较显著性宣称。
- 无阴性结果；但原因是受控集每个场景都定向针对某一机制（见第 4 节），**不能外推为真实检索的胜率/提升幅度**。

---

## 3. 可复现性与工程验证

- **产物**：
  - 协议：[tests/eval/retrieval/PROTOCOL.md](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/PROTOCOL.md)
  - 脚本：[tests/eval/retrieval/bench-chunk-ppr.ts](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/bench-chunk-ppr.ts)
  - 原始 JSON：[tests/eval/retrieval/results/chunk-ppr-bench.json](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/results/chunk-ppr-bench.json)（含逐题各 arm 的 rank、chunksReturned、pprIterations、pprChunkNodes、relationsFiltered/Downweighted、环境、fixture 哈希）
  - 命令：`pnpm run bench:retrieval`（`package.json` 新增）；可选 `--out <path>`。
- **确定性复验**：连续运行两次，fixture SHA-256 相同、40 题×4 arm 的 rank/meta 完全相同；仅墙钟延迟有正常抖动。完整通过脚本：`pnpm -s typecheck`（含 benchmark TS）、`pnpm -s check`——**268/268 tests（59 suites）**、build 五 bundle、smoke `ALL CHECKS PASSED`；`lib/` 已重建。
- **代码变更补充**：`LocalOptions.ppr` 增加 `tripleWeights?: boolean`（默认 true，0312 默认行为不变）；`bench:retrieval` 脚本与断言（raw PPR 下排除边仍传播、过滤计数为 0）。版本仍 `0.2.0`，未 commit/tag/publish、桌面 profile 未覆盖。

---

## 4. 解读边界与限制（务必与数字一起阅读）

1. **受控合成集，存在作者偏置**：4 个场景族由实现者按机制定向构造；full 的 1.000 是天花板，不是真实语料、真实用户问题或长文档上的效果；真实世界提升/回归未知。
2. **无真实 LLM/答案正确性评测**：只测 `searchLocal` 的 gold chunk 排序；未测 `graphrag_query` 渲染、proactive 预检、token 预算截断、最终回答质量；此前 30 题真实模型评测与本基准无直接互换关系。
3. **样本小且单 gold**：每族仅 10 题；没有 no-seed/无关问题、多 gold、分级相关、跨族噪声、中英文混合、长 chunk、停用来源等覆盖；未做标注者一致性评估。
4. **性能只测小内存图**：全库 260 chunk/180 实体/130 边，单机 Node v24.24.0（Apple M4 Max）；每查询仍建全图 PPR（平均 20 迭代），未触及 `mentionPairs` 200k 上限、磁盘库、并发或 GC 压力；延迟增量（full mean +63%）不能外推到大规模语料，但提示上线前需测大库。
5. **消融开关仅用于对照**：`tripleWeights:false` 让排除边重新参与 PPR，生产默认必须保持 `true`；该开关已在代码选项暴露，文档标注为消融用。
6. **无真实用户样本/隐私问题**（数据全合成）；无网络依赖。**下一步**：若要决定默认策略或证明真实收益，需要外部真实语料上的 chunk 级 gold（含负面/困难题）、大库性能与可选模型 30 题复测；本基准可作为长期回归护栏（`bench:retrieval`）。
