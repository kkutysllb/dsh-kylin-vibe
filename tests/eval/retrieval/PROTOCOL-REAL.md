# 真实文档语料 chunk 级 gold + 检索消融协议（v1）

- 锁定日期：2026-12-26（在运行最终 arm 结果前写定）；范围：local 检索（`searchLocal`）在**冻结真实项目文档快照**上的 chunk 级标注与四 arm 对照，不涉及 LLM 生成/回答正确性。
- 命令：`pnpm run bench:real`；脚本 `tests/eval/retrieval/bench-real.ts`；原始输出 `tests/eval/retrieval/results/real-corpus-gold.json`。

## 1. 语料与图（可复现、非合成文本）

- **冻结快照**：`tests/eval/retrieval/corpus-real/`，26 份本仓库真实文档（README.md、release/v0.2.0.md、docs/01-tech/* 5 份、docs/02-design/* 7 份、docs/03-plan/0301–0312 12 份），472 KB 原文，固定清单与 SHA-256 写入结果 JSON；不含 0313/0314 基准文档。
- **分块**：项目真实 `chunkText()` 默认参数（target 1000 / max 1400 / overlap 100 tokens），得到 **113 个 chunk**（键为 `相对路径#起行-止行`）；每条 gold 直接引用冻结快照的实际分块键。
- **图（确定性代理，非 LLM 抽取）**：`tests/eval/retrieval/real-graph.json` 定义 29 个真实项目概念实体（含真实别名，如 OKF、schema v3、chunk 节点、合并审计）、28 条带原文引语校验的类型关系（uses/calls/defines/relates_to），并在同一 chunk 共现实的实体间按每块至多 10 实体/12 对生成 `relates_to` 共现边（conf 0.5，权重=共现 chunk 数）。所有图的建立只依赖冻结语料与谱系/引语，不读任何搜索结果。**该图不是真实 LLM 抽取结果**，只作为可复现的检索排序评测代理。
- 数据哈希（文档+图+gold）与图统计（实体/关系/mention 数）写入结果文件。

## 2. Chunk 级 gold（人工标注规则）

- `tests/eval/retrieval/real-gold.json`：**30 条查询** = 直接 10 + 改写 8 + 跨块 6 + 负例 6；24 条可答、6 条语料无答案。
- 标注方法：作者先读冻结文档章节和实际分块，选定问题并写 **gold chunk 键集合**与每条 gold 内的**逐字证据引语**；脚本校验 (a) 所有 gold 键存在，(b) 每条证据引语是其 gold chunk 的精确子串，(c) gold 集合无重复、positive 非空、negative 为空。标注过程不使用任何 arm 的检索结果；不改已冻结文档/查询（若需修证据引语笔误仅作记录）。
- 相关性口径：gold = 直接回答问题的原始证据 chunk；跨块题允许多 gold（最多 3 个）。含系统概览摘要但未完整回答的其它文档不纳入，遵循"主证据 chunk"口径；该口径的局限见 §5。
- 负例 6 条明确超出语料范围；不要求必须 NO_SEED（词法重叠允许返回候选），只如实报告 NO_SEED 与返回情况，不计入 MRR 等正例指标。

## 3. 对照与指标

- 四个 arm（与 0313 合成对照一致；全部在同一内存图、同一查询、统一 `topK=15, chunkLimit=5, chunkPerEntity=2, maxTokens=120000` 下）：
  - `legacy`: `ppr.chunkNodes=false, ppr.tripleWeights=false`
  - `chunk-only`: `true, false`
  - `triple-only`: `false, true`
  - `full`: `true, true`（当前默认）
- **正例（n=24）主指标**：MRR@10（第一个 gold chunk 名次 r：1/r，r>10 或未命中为 0）与 Recall@5（top5 中命中的 gold 数 / |gold|）。
- 次指标：Hit@1/@3/@5（top5 至少命中一个 gold）、NDCG@5（多 gold 二元相关性：DCG=Σ 1/log2(rank+1)，IDCG 按 gold 数；单 gold 时退化为 1/log2(rank+1)）、按 bucket（direct/paraphrase/multi_chunk）分解、平均返回 chunks 数与 PPR 迭代/节点/过滤计数。
- **负例（n=6）**：`NO_SEED` 抛错数（abstain）与平均返回 chunk 数（非空=候选噪声）；不并入正例 MRR。
- **成本**：每 arm 每查询预热 2 次、重复 20 次取均值，报告全 30 题 mean/p50/p95 延迟；内存库、单机，仅量级参考。
- **对比**：预设配对差 `full−legacy`、`chunk-only−legacy`、`triple-only−legacy` 的 MRR@10 与 Recall@5，附 2000 次配对 bootstrap 95% 区间（固定种子 20261226）、逐题胜/平/负。小样本，区间仅描述题集内不确定性。

## 4. 假设（先写后跑）

- **H-R1（不退化）**：在 24 条真实文档可答查询上，`full` 相对 `legacy` 的 MRR@10 与 Recall@5 配对差均值不小于 0；若出现明确负向且区间上界 <0 或主指标回退，则如实报告并视作需修正/限用默认的信号。
- **H-R2（负例行为一致）**：6 条负例上，`full` 与 `legacy` 的 NO_SEED 数/返回 chunk 数行为一致（不因改动额外召回或额外抛错）。
- **H-R3（探索性，不预设方向为正）**：若存在提升，更可能出现在 paraphrase/multi_chunk 桶而非 FTS 直击的 direct 桶；如实报告任何分桶差异，不作确认性宣称。
- **H-R4（成本）**：`chunkNodes=true` 的延迟预计高于 legacy；只报实测。

## 5. 效度威胁与限制（预设）

- **作者偏置**：标注与实现同作者；题目与 gold 是对文档事实的解释性选择，非多人标注/真实用户查询日志；无标注一致性系数。
- **FTS 直击天花板可能**：chunkLimit=5 时 FTS 直击已占满候选，PPR fallback 无机会，导致 arm 间无差异——这本身是重要阴性结果（说明 0312 改动主要作用于补证/非直击场景）；不调小 chunkLimit 来人为制造差异（除非另设探索性设置并单列）。
- **图代理**：概念表/别名/关系是人工整理的确定性近似，不是 LLM 抽取或真实用户知识图；PPR 效果依赖图质量，因此结果只说明在该代理图上排序表现；不声称对真实 LLM 索引库的普适效应。
- **小样本**：30 题、24 正例、每桶 6–10 题；bootstrap CI 不构成总体置信保证；负例为远离领域的问题，区分度有限。
- **无模型**：不测最终回答正确性、token、agent 行为；模型复测另记。
