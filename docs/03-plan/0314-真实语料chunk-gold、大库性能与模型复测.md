# 0314 · 真实语料 chunk 级 gold、大库性能测试与可选模型复测

> **后续更新（2026-12-26）**：用户提供 `DEEPSEEK_API_KEY` 后，模型复测阻塞已解除，已完成 [0315 真实模型复测报告](0315-真实模型复测报告-当前检索代码.md)（run8/run8b 120 次全 ok/correct）；本报告第三节保留为提供密钥前的阻塞记录。

- 日期：2026-12-26
- 依据：用户指定「在真实语料上补 chunk 级 gold、大库性能测试和可选模型复测」（接 0313 基准的局限）。
- 状态：两项完成、一项凭据阻塞；源码未改检索行为，新增基准脚本/快照/原始结果/协议；**268/268 测试（59 suites）全绿**，typecheck/build/smoke 通过；版本仍 `0.2.0`，未 commit/tag/publish，桌面 profile 未覆盖。

---

## 一、真实文档语料 chunk 级 gold（完成）

### 1.1 语料与 gold 标注

- **冻结语料**：`tests/eval/retrieval/corpus-real/`，26 份本仓库真实文档（README.md、release/v0.2.0.md、docs/01-tech 5 份、docs/02-design 7 份、docs/03-plan/0301–0312 12 份），**434,291 bytes / 113 chunks**；用项目真实 `chunkText()` 默认参数（target 1000 / max 1400 / overlap 100）切分；**不含** 0313 基准文档。
- 结果显示：`manifestSha=c8922332f4b4a7bde53afe387619e16115d01be02af99dbbb25d732212d21417`、`fixtureSha=03ccbd3b7bb324a2682b6772fa785b9febbcfc5cc729803167b656050a192222`；全部逐文件哈希在原始 JSON。
- **gold**：`tests/eval/retrieval/real-gold.json`，人工阅读冻结文档/实际分块后标注 **30 题**——10 direct + 8 paraphrase + 6 multi_chunk（24 可答）+ 6 negative；每题列出 1–3 个 gold chunk 键（`相对路径#起行-止行`）并保存每条 gold 的逐字证据引语与理由。脚本已校验：gold 键存在、无重复、证据引语是 gold chunk 精确子串；标注未使用任何检索 arm 输出。6 条负例明确超出语料。
- **确定性代理图**（非 LLM 抽取）：`tests/eval/retrieval/real-graph.json`——29 个真实项目概念实体（含实际别名）、28 条原文引语核验的类型关系（uses/defines/calls/relates_to），再加同 chunk 共现 `relates_to` 边；实现后 **29 实体 / 181 关系（relates_to 157、uses 17、defines 3、calls 4）/ 851 mentions**；112 个 chunk 有可入 PPR 的 mention。该图是人工术语代理，不代表真实 LLM 抽取图，限制见协议。

### 1.2 四 arm 对照结果（n=24 正例 + 6 负例，统一 topK=15, chunkLimit=5, chunkPerEntity=2）

| Arm | MRR@10 | Recall@5 | Hit@1 | Hit@3 | Hit@5 | NDCG@5 | 负例 NO_SEED | 延迟 mean / p50 / p95（ms，正例） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `legacy` | 0.638889 | 0.680556 | 0.541667 | 0.708333 | 0.791667 | 0.603390 | 2/6 | 6.9873 / 6.9177 / 7.8577 |
| `chunk-only` | 0.638889 | 0.680556 | 0.541667 | 0.708333 | 0.791667 | 0.603390 | 2/6 | 8.3990 / 8.3087 / 9.4562 |
| `triple-only` | 0.638889 | 0.680556 | 0.541667 | 0.708333 | 0.791667 | 0.603390 | 2/6 | 6.9597 / 6.9289 / 7.8920 |
| `full` | 0.638889 | 0.680556 | 0.541667 | 0.708333 | 0.791667 | 0.603390 | 2/6 | 8.4263 / 8.3891 / 9.3954 |

- **四 arm 指标完全相同**：`full−legacy`、`chunk-only−legacy`、`triple-only−legacy` 的 MRR@10 / Recall@5 配对差均为 **0**，逐题 **0 胜 / 24 平 / 0 负**；分桶也完全一致（direct MRR 0.6750 / Recall 0.8000；paraphrase 0.65625 / 0.6875；multi_chunk 0.55556 / 0.47222）。
- **负例**：所有 arm 都是 2/6 `NO_SEED`、4/6 返回 5 个候选（平均 3.333）；改动不改变负例行为（H-R2 支持）。24 正例零 `NO_SEED`。
- **延迟**：真实小库上 `full` 相对 `legacy` mean 6.9873→8.4263 ms（**+20.6%**），p50 6.9177→8.3891（+21.3%）；主要由 chunk 节点（`chunk-only` 8.399ms）贡献；`triple-only` 基本持平（6.9597 vs 6.9873）。
- 原始结果：[results/real-corpus-gold.json](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/results/real-corpus-gold.json)；协议：[PROTOCOL-REAL.md](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/PROTOCOL-REAL.md)。

### 1.3 关键发现（阴性，如实报告）

- 24 条可答查询的 `pack.chunks` **全部为 5 条，且全部来自 `chunk_fts` FTS 直击**（单 gold 命中 rank 集合见原始 JSON）；`searchLocal` 把 PPR chunk 补证排在 FTS 直击之后，而 `chunkLimit=5` 已被 FTS 直击填满——**chunk 节点 PPR 与三元组过滤在默认设置下没有 fallback 槽位可影响 top5，chunk 级指标不可能变化**。
- 这与 0313 合成对照的 0→1 不矛盾：0313 的受控题刻意让别名仅命中实体、chunk FTS 无直击（整条链路依赖 PPR 补证）；本次真实文档问题几乎都被词法 FTS 直接命中。因此 **不能把 0313 的受控增益外推为真实语料上的排序提升；本真实基准没有观测到 MRR/Recall 增益**。
- 真实可答集仍有提升空间（Hit@1 54.2%，Hit@5 79.2%，5 道正例 top5 未命中），但当前 append-only 融合结构使 PPR chunk 补证无法参与前 5 排序；**下一步若要让 chunk PPR 真正影响检索质量，应改融合/排序位置（例如把 chunk PPR 分纳入主排序）或研究 FTS 截断策略**——本轮按锁定协议未临时改 `chunkLimit` 或调题来人为制造差异。

---

## 二、大库性能测试（完成）

- 脚本：[bench-large.ts](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/bench-large.ts)；协议：[PROTOCOL-LARGE.md](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/PROTOCOL-LARGE.md)（运行前锁定）；命令 `pnpm run bench:large`；原始结果：[results/large-kb-perf.json](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/results/large-kb-perf.json)。
- 方法：以冻结真实文档 113-chunk/29-entity/181-relation 基底复制到磁盘 SQLite，副本 R=ceil(N/113)，每副本实体名加 `R<r>` 后缀独立成节点；六个固定真实问题（RD01/RD06/RP02/RP04/RM02/RM04），每 arm 每查询 warmup 1 后重复 3 次取均值；报告 6 题均值的 mean/p50/p95。环境 Node v24.24.0 / darwin arm64 / Apple M4 Max / 16 核；单进程顺序运行，无并发。
- 对照：`entity-only`（chunkNodes=false, tripleWeights=true）vs `full`（chunkNodes=true, tripleWeights=true，当前默认）。

| 规模 N chunks | 实体 / 关系 / mentions | 磁盘 db | 建库耗时 | RSS | entity-only mean / p50 / p95 (ms) | full mean / p50 / p95 (ms) | full/entity p50 |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1,000 | 261 / 1,604 / 7,497 | 19.9 MB | 1.80 s | 39.8 MB | 13.06 / 12.42 / 14.82 | 28.87 / 28.26 / 30.41 | 2.28× |
| 5,000 | 1,305 / 8,060 / 37,685 | 91.4 MB | 9.70 s | 253.0 MB | 34.88 / 33.50 / 38.53 | 131.68 / 131.44 / 135.68 | 3.92× |
| 10,000 | 2,581 / 16,054 / 75,321 | 181.9 MB | 18.28 s | 395.1 MB | 63.65 / 62.89 / 70.37 | 247.72 / 246.56 / 252.90 | 3.92× |
| 20,000 | 5,133 / 32,037 / 150,614 | 359.6 MB | 42.50 s | 444.2 MB | 134.84 / 131.27 / 145.27 | **518.70 / 516.44 / 533.63** | 3.93× |

- 在 5k+ chunks 起，`full` 的 p50 延迟稳定约为 `entity-only` 的 **3.9×**；增量绝对值：5k +97.9ms、10k +183.7ms、20k +385.2ms（p50）。20k 时 `full` 的 mean/p50/p95 均超过协议预设的 **500ms 风险线**；`entity-only` 20k p50 为 131.3ms。20k 的 `pprChunkNodes` 数为 19,823（部分 chunk 无 glossary mention），PPR 迭代 full=20 次 / entity-only=15 次。
- 20k mentions 150,614 低于 `mentionPairs` 200,000 上限（未覆盖截断场景）；RSS/磁盘体积随 N 近线性（20k db 359.6MB，RSS 444MB）；建库 42.5s 是磁盘 SQLite 写入成本，不在查询延迟内。
- **结论/风险**：chunk 节点入 PPR 在默认全图 PPR 下使本地查询延迟约 4×，20k chunks 时 p50 已达 0.516s / p95 0.534s（1k 时仅增加约 15.8ms）。结合真实 chunk-gold 未观测到检索增益，当前默认开 `chunkNodes` 的收益/成本需要决策：建议要么把 chunk 分纳入主排序验证质量，要么设规模上限/开关默认关，或将 PPR 限制到候选子图/并行/懒迭代后再开。本轮未改默认与实现。

---

## 三、可选真实模型复测（凭据阻塞）

- 尝试：当前 shell 仅有 `DSH_NODE_EXECUTABLE` / `DSH_INSTALL_DIR`，**`DEEPSEEK_API_KEY` 为 MISSING**。用临时目录复制 `.research/eval-home-v02` + 宿主 `.credentials.yaml` 副本，在 `tests/eval/proactive/kbroot/project` 运行最小 DSH headless 探针（60s 超时保护）；结果 exit=1，错误：
  `MISSING_CREDENTIAL：llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service ... or export DEEPSEEK_API_KEY in the launching environment`。
- **未发起任何真实模型推理**；未改 `~/.dsh` 配置/凭据、未覆盖桌面 profile；临时目录和凭据副本已删除。阻塞证据见 [results/model-retest-blocked.json](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/retrieval/results/model-retest-blocked.json)。
- 解锁方式：在运行环境提供 `DEEPSEEK_API_KEY`（或可用模型路由）后，先跑单题 pilot，再按 [tests/eval/proactive/README.md](/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/README.md) 用 `run-eval.ts` 复测；若要做旧/新检索的配对模型 A/B，还需保持同一时段、同一索引与模型，并以旧 `lib/` worktree 或显式检索开关构造对照（当前未加该检索配置开关）。本轮不能声称模型任务收益；此前的 0304–0307 模型数据与本次检索改动不构成对照。

---

## 四、产物、验证与限制

- **新增/更新文件**：
  - 真实 gold 与图：`tests/eval/retrieval/real-gold.json`、`real-graph.json`；冻结语料快照 `tests/eval/retrieval/corpus-real/`（26 文件）。
  - 脚本：`tests/eval/retrieval/bench-real.ts`、`bench-large.ts`；`package.json` 新增 `bench:real`、`bench:large`。
  - 协议：`PROTOCOL-REAL.md`、`PROTOCOL-LARGE.md`（均先锁定再最终运行）；结果：`results/real-corpus-gold.json`、`results/large-kb-perf.json`、`results/model-retest-blocked.json`。
- **验证**：`pnpm check` 全绿——typecheck 0 error（含两份基准脚本）；**268/268 测试（59 suites）**；build 五 bundle、smoke `ALL CHECKS PASSED`；本轮未修改 `src/` 检索实现与测试断言，`lib/` 重建。真实基准两次运行（初次与 package 运行）manifest/fixture 哈希与 24×4 排名一致；大库为锁定单次运行。
- **限制**：
  1. 真实 chunk-gold 由实现者人工标注（30 题（24 条可答正例，含 6 条多 gold 题），无多人一致性），问题/证据可能带作者偏置；负例较容易、仅 6 条。
  2. 真实基准图是确定性人工术语/共现图，不是 LLM 抽取图；结果依赖该代理图；direct/paraphrase 题大量被 FTS 直接命中，导致默认融合下 PPR 无机会——这是默认实现的真实行为，但只覆盖 `chunkLimit=5` 的一组设置。
  3. 大库是真实文档/图的复制扩展（同 6 题、顺序执行、无并发、无冷/热缓存控制、单机 Apple M4 Max），实体名加副本后缀使种子经 chunk FTS 反查，不能直接外推真实生产混合负载或跨机器 SLA；20k mentions 未触及 200k 上限，未测 10 万级。
  4. 模型复测未执行（凭据缺失）；不能给出真实模型行为/成本结论。
- 版本仍 `0.2.0`，未 commit/tag/publish；下一步建议：先决定是否将 chunk PPR 分纳入主排序并设定大库性能/默认开关边界，再在提供 `DEEPSEEK_API_KEY` 后做真实模型配对复测。
