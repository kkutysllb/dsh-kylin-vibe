# 大库性能测试协议：local PPR（chunk 节点开关）规模曲线（v1）

- 锁定日期：2026-12-26（在最终规模运行前写定）；脚本 `tests/eval/retrieval/bench-large.ts`，命令 `pnpm run bench:large`；输出 `tests/eval/retrieval/results/large-kb-perf.json`。
- 目的：回答「chunk 节点入 PPR 在更大知识库上的查询延迟/内存代价」，不是检索质量评测（质量见 `real-corpus-gold.json` 与 0313 合成对照）。

## 1. 数据与规模（真实文档 + 确定性复制扩展）

- 基底：冻结真实文档语料 `tests/eval/retrieval/corpus-real`（26 文件、113 chunks）与 `real-graph.json`（29 概念实体、181 关系、851 mentions，确定性术语图）。
- 扩展：将 113-chunk 基底按 **R = ceil(N/113)** 个副本复制到磁盘 SQLite（临时目录，跑完删除），每个副本的实体名加后缀 `R<r>` 独立成节点（避免跨副本共享实体；保持每副本 29 实体/约 181 关系/851 mentions 比例）；chunk 原文保留真实文本，路径唯一化，mention 跨度沿用原真实文本中术语出现位置（标签名仅用于独立节点 ID；相似度/图规模指标为目的）。
- 规模 N：**1000 / 5000 / 10000 / 20000 chunks**。对应实测实体~261/1305/2581/5133、关系~1604/8060/16054/~32100、mentions~7497/37685/75321/~150k（实际值写入结果 JSON）。20k 的 mentions 预计低于 `mentionPairs` 200,000 上限（不覆盖上限截断）。
- 每个规模重新建库，建库耗时单独记录；不在规模间复用缓存。

## 2. 查询与对照

- 固定 6 条真实文档问题（来自 real-gold，均为可答、能命中：RD01, RD06, RP02, RP04, RM02, RM04），原样传入 `searchLocal`；无 LLM。
- 统一选项：`topK=15, chunkLimit=5, chunkPerEntity=2, maxTokens=120000`。
- 两个 arm：
  - `entity-only`：`chunkNodes=false, tripleWeights=true`（当前三元组过滤、实体图 PPR；无 chunk 节点）——作为 chunk 节点成本的反事实基线；
  - `full`：`chunkNodes=true, tripleWeights=true`（当前默认，含 chunk 节点）。
- 计时：每 arm 每规模先对全部 6 题各 warmup 1 次；随后每 arm 对每题连续重复 **3 次**取均值（不穿插 arm、不手动 GC）；报告 6 个题均值的 mean/p50/p95（ms）。计时只包 `searchLocal`；建库、写盘、JSON 统计不计入查询延迟。脚本无智能并行/优化；单进程顺序运行。
- 内存：每规模建库前/后各做 2 次 `--expose-gc` 回收后记录 `process.memoryUsage()` 的 rss/heapUsed/delta，报告 MB；为进程级粗粒度观测（含 SQLite 页缓存/临时结构），非精确对象计量。
- 规模成本：记录 `dbBytes`（磁盘 db 文件大小）、`buildMs`、counts；每规模结束删除 db。

## 3. 假设与判读规则（先写后跑）

- **H-P1**：`full` 的延迟随 N 增大，且在各规模高于 `entity-only`；预期差距来自 chunk 节点与提及边进入每次查询的全图 PPR。
- **H-P2**：`entity-only` 延迟增长主要随实体/关系规模；`full` 在高 N 的额外成本显著（记实测倍数与绝对 p50/p95）。不设「通过/失败」硬阈值；若 20k full p95 超过 250ms 或 500ms 将在报告中明确标为风险（阈值仅作运维风险标记，非质量门槛）。
- **H-P3**：内存与 db 体积随 N 近线性增长；记录实际值。
- 不做「优化后对比」；若发现明显瓶颈，只在报告给建议并列为后续工作，不在本次跑后再调参/换实现改数字。
- **单次锁定运行**；原始 JSON 保留每规模每 arm 的 6 题延迟与计数。

## 4. 限制（预设）

- 复制扩展的实体名后缀使实体 FTS 不再直接匹配原术语，种子主要由 chunk FTS 反查 mention 得到；这与真实大库的种子分布可能不同，且各副本文本重复，会放大高频词。
- 仅 6 条真实题、单次运行、无并发/多进程/冷热缓存控制；磁盘属于本机 SSD/tmpfs（macOS APFS），不能外推到其他机器或生产 SLA。
- 图谱是人工术语代理图而非真实 LLM 抽取图；关系/提及比例由复制基底决定；20k 未触及 200k mention 上限，也未测试 10 万+ chunks。
- 延迟包含 `searchLocal` 的全量实体/关系/mentionPairs 读取与全图 PPR；这本身可能是优化目标，不代表不可改善。
