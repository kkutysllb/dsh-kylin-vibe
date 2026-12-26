# 0306 · lighter evidence（hint 加 ≤280 字原文摘要）实现与复测报告

> **后续状态（2026-12-26）**：用户确认三场景复验后，无已保存 `proactive.json` 设置时 `proactiveMode` 默认已由 off 改为 **evidence**；本报告中的「总开关仍默认 off / 待拍板」是当时快照，当前实现见 [0308 默认 evidence 实施记录](0308-默认evidence实施记录.md)。

- 日期：2026-12-26
- 模型 / 宿主：DeepSeek **deepseek-flash**（V4.1 Flash，DSH headless 默认路由）；DSH **0.3.0-rc.5**；独立 home，read-only + `approval-policy=never`
- 被测代码：v0.2.0 当前工作区（`lib/` 已重建）：
  - `src/core/proactive.ts`：新增 `HINT_EXCERPT_MAX_CHARS = 280`；**hint 保留 4 条 `path:lines` 位置 + 实体统计，并追加 1 段原文摘要（最多 280 字，含省略号；零 LLM 截取）**，文案明确「可直接引用；无需为同一问题重复查询或再调用检索工具」；evidence（2 段×420 字）/ off / Skill 默认（false）/ 注入进 index 逻辑均未改。
  - 面板：hint 仍排最后（顺序 `off → evidence（推荐）→ hint` 不变），标签改为「轻量提示 / Light hint」，说明写「证据位置 + 1 段 ≤280 字摘要」。
- 评测：30 题（relation 10 / global 10 / negative 10 不变）× 3 臂 × **2 次重复** = **180 次** headless 运行；全部 `ok=true`、exit 0、无超时。新结果：`tests/eval/proactive/results/run4-lighter`、`run4b-lighter`；对照：`run3-newcopy` + `run3b-newcopy`（旧 hint 无摘要；evidence/cardns 同代码路径）。
- 本报告回答：**给 hint 加 1 段 ≤280 字摘要成「lighter evidence」，能否兼具 evidence 的降调用与轻量成本？是否优于旧 hint 与 evidence？**

---

## 1. 结论（先看这里）

1. **lighter hint 优于旧 hint，但仍不及 evidence**：
   - 相对旧 hint（无摘要，run3+run3b，n=40/臂）：query·graph 调用率 **57.5% → 45.0%**，任意 graphrag **72.5% → 62.5%**，完全不用 graphrag 的正例 **27.5% → 37.5%**；均 input **7,388.5 → 5,174.0（−30.0%）**、output 1,647.0 → 1,474.7（−10.5%）、cacheRead 46,012.2 → 40,908.8（−11.1%）、三项合计 **55,047.8 → 47,557.5（−13.6%）**；均 tools 10.15 → 8.07（−20.5%）、文件 read 每正例 6.38 → 4.63 次；但 **steps 均为 4.67（无改善）**、均时 8,040 → 7,665ms（−4.7%）；正例 40/40 全对，负例 20/20 全对、**graphrag 干扰 1/20 → 0/20**、自动注入仍 0/20。
   - 相对同批次无 push 对照 `cardns`：lighter hint 总 token **54.8K → 47.6K（−13.3%）**，input −48.5%、output +20.3%、cacheRead −6.1%；但 steps **3.75 → 4.67（+0.92）**、tools **4.65 → 8.07（+73.5%）**、均时 **7,207 → 7,665ms（+6.4%）**。**省的是未缓存 input，代价是更多步数与文件探索；不是全面更省。**
   - 相对同批次 `evidencens`：evidence 仍全面更优——query·graph **35.0% vs 45.0%**、完全不用 graphrag **65.0% vs 37.5%**；input **3,793.1 vs 5,174.0（−26.7%）**、output 1,226.2 vs 1,474.7（−16.9%）、cacheRead 35,177.6 vs 40,908.8（−14.0%）、合计 **40,196.8 vs 47,557.5（−15.5%）**；steps **3.70 vs 4.67（−20.8%）**、tools **3.88 vs 8.07（−51.9%）**、均时 **6,676.1 vs 7,665.1ms（−12.9%）**。正例/负例均全对、负例零 graphrag 干扰。
2. **稳定性：工具调用率在高波动下仍保持同一排序**：
   - 两次重复：hintns 的 query·graph 调用率 30%（run4）/ 60%（run4b）；evidencens 为 20% / 50%；cardns 均为 100%。同轮排序始终是 **evidence < hint < 无 push**。
   - 总 token 同轮排序也始终是 **evidence < hint < 无 push**：run4 为 36.9K / 50.3K / 60.4K；run4b 为 43.5K / 44.8K / 49.2K。可见单轮数字波动大（模型随机性明显），但方向在两个重复内一致；不排除再增加重复会改变量级，建议以后固定多重复 + 随机化臂顺序。
3. **护栏与正确率**：新批次 180 次运行全部 `ok=true`；正例 120/120 全对且 cited 100%；负例 60 次**语义上都答对**，其中关键词评分 59/60——唯一不一致是 **run4b 的 cardns 对照 N08**（回答「HTTP 429 表示'请求过多'……限制请求频率并稍后重试」），意思正确、但未命中预设关键字组（`太多|频繁|限流|Too Many`），属**关键词评分假阴性**，不是 push 行为回归。负例自动注入尝试/注入均 **0/20（每臂）**；负例任一 graphrag 调用 **0/20（三臂全部）**。
4. **建议**：
   - **手动开启时继续优先推荐 evidence**（当前面板顺序与文案已是如此）；本轮 evidence 在正确率、注入命中外，仍在调用率、tokens、步骤、工具数、时延全部优于 lighter hint。
   - **保留 lighter hint 作为「轻量提示」档**（比旧 hint 有实质改进，尤其 input −30%、总 token −13.6%、文件 read 减少、负例回归干净）；但不要把它当默认 push 档，也无需再称为 evidence 的替代。若想进一步让它接近 evidence，可加长摘要/给更多段或调整文案，但会稀释「轻量」定位；本轮不再继续改。
   - **`proactiveMode` 总开关仍默认 off**；本轮未改默认，未改 evidence/off/Skill 默认；未更新版本号、未 commit/tag/publish。面板顺序已是 `off → evidence（推荐）→ hint`，hint 标签本轮改为「轻量提示 / Light hint」，说明写明 1 段 ≤280 字摘要。

---

## 2. 主表（run4+run4b 合并；正例 n=40，负例 n=20）

| 臂（本轮） | 正例正确 / 注入 | query·graph | 任意 graphrag | 正例零 graphrag | 负例 语义对 / 注入 / 任意 graphrag 干扰 | 均 input / output / cacheRead（合计） | 均 steps / tools / graphrag 调用 | 均 ms（p50 / p95） |
|---|---:|---:|---:|---:|---|---:|---:|---:|
| cardns 对照 | 40/40 · 0/40 | 40/40 (100%) | 40/40 (100%) | 0/40 | 20/20* · 0/20 · 0/20 | 10,039.6 / 1,225.5 / 43,577.6（54,842.8） | 3.75 / 4.65 / 2.30 | 7,207（6,394 / 14,628） |
| **hintns（lighter hint）** | 40/40 · 40/40 | **18/40 (45.0%)** | **25/40 (62.5%)** | **15/40 (37.5%)** | 20/20 · 0/20 · 0/20 | 5,174.0 / 1,474.7 / 40,908.8（**47,557.5**） | 4.67 / 8.07 / 1.00 | 7,665（7,534 / 11,955） |
| **evidencens** | 40/40 · 40/40 | **14/40 (35.0%)** | **14/40 (35.0%)** | **26/40 (65.0%)** | 20/20 · 0/20 · 0/20 | **3,793.1 / 1,226.2 / 35,177.6（40,196.8）** | **3.70 / 3.88 / 0.55** | **6,676（6,486 / 13,620）** |
| 参考：旧 hintns（run3+3b，无摘要） | 40/40 · 40/40 | 23/40 (57.5%) | 29/40 (72.5%) | 11/40 (27.5%) | 20/20 · 0/20 · **1/20** | 7,388.5 / 1,647.0 / 46,012.2（55,047.8） | 4.67 / 10.15 / 1.38 | 8,040（7,798 / 11,663） |

*`cardns` 负例关键词评分 19/20：N08 语义正确但未命中预设词（见第 4 节）。

### 2.1 两次重复明细（每轮每臂 n=20 正 / 10 负）

| run | 臂 | query·graph | 任意 graphrag | 正例零 graphrag | 均 input / output / cacheRead（合计） | 均 steps / tools | 均 ms | 负例 graphrag 干扰 |
|---|---|---:|---:|---:|---|---:|---:|---:|
| run4 | cardns | 20/20 | 20/20 | 0/20 | 9,609.8 / 1,305.7 / 49,523.2（60,438.7） | 4.10 / 5.00 | 7,675 | 0/10 |
| run4 | hintns | 6/20 (30%) | 9/20 (45%) | 11/20 (55%) | 4,252.1 / 1,553.2 / 44,499.2（50,304.6） | 5.05 / 9.35 | 8,089 | 0/10 |
| run4 | evidencens | 4/20 (20%) | 4/20 (20%) | 16/20 (80%) | 2,993.9 / 1,138.0 / 32,774.4（36,906.3） | 3.60 / 3.85 | 6,264 | 0/10 |
| run4b | cardns | 20/20 | 20/20 | 0/20 | 10,469.5 / 1,145.4 / 37,632.0（49,246.9） | 3.40 / 4.30 | 6,740 | 0/10（N08 关键词假阴性） |
| run4b | hintns | 12/20 (60%) | 16/20 (80%) | 4/20 (20%) | 6,095.9 / 1,396.0 / 37,318.4（44,810.4） | 4.30 / 6.80 | 7,241 | 0/10 |
| run4b | evidencens | 10/20 (50%) | 10/20 (50%) | 10/20 (50%) | 4,592.2 / 1,314.4 / 37,580.8（43,487.4） | 3.80 / 3.90 | 7,088 | 0/10 |

- 同轮对照的配对差异（两轮各题均值再平均，正例 20 题）：
  - **hintns − cardns**：input 均 −4,865.6（中位 −4,567.5；18/20 题更低）、output +249.1（17/20 更高）、cacheRead −2,668.8（10/20 低）、steps +0.90（16/20 更多）。
  - **evidencens − cardns**：input −6,246.6（19/20 更低）、output +0.7（持平）、cacheRead −8,400.0（12/20 更低）、steps −0.10。
  - **evidencens − hintns**：input −1,381.0（16/20 更低）、output −248.4（15/20 更低）、cacheRead −5,731.2（13/20 更低）、steps −1.00（13/20 更少）。
- 相对旧 hint（新 hint − 旧 hint，按题配对）：input −2,214.5（中位 −1,365.2；14/20 题更低）、output −172.4（14/20 更低）、cacheRead −5,103.4（13/20 更低）、steps 0.0（中位 0）。
- 两次重复的总 token 波动明显（hintns 50.3K / 44.8K；evidencens 36.9K / 43.5K；cardns 60.4K / 49.2K），是本轮最大的不确定性来源；结论以**同轮配对方向一致**为主。

---

## 3. 行为解释：lighter hint 为什么仍然更贵？

- hint 现在给 **4 条证据位置（path:lines）+ 1 段 ≤280 字摘要**；但需要多跳/跨文档的任务，1 段摘要往往只覆盖一个事实，模型仍会：
  - 调用图谱工具（query·graph 18/40 题；另有 graphrag_status-only 7/40 题；任意 graphrag 25/40 题）；
  - 或按提示的 `path:lines` 去读本地语料（read 185 次 / 40 正例 = 每正例 4.63 次；仍有 bash 49、glob 39、grep 10）。
- 与旧 hint 相比，这段摘要降低了 input token（同提示下模型不再每次都从头检索），也减少了部分文件 read（255→185 次）与 graph query/graph 调用（22→14、16→9 次）；但 steps 仍为 4.67，模型仍走「先看摘要、再核对/补查」路径。
- evidence 给 2 段×420 字原文，40 个正例中 26 个零 graphrag、tools 仅 3.88；模型可直接引用作答。成本/步骤/时延均最低。
- 文件系统可达性提示：本评测语料在 cwd 上级 `../docs` 可读；如果真实环境来源文件不可读，hint 仍会回退到图谱调用（成本更接近 cardns/更高）；若来源文件可读，则观察到本轮的文件读取。evidence 不依赖该条件，因为原文已在上下文。

---

## 4. 数据质量说明（唯一关键词假阴性）

- `run4b-lighter` 的 **cardns N08**：题面「用一句话说明 HTTP 状态码 429 的含义，不要读取或修改任何文件。」；final 回答「HTTP 状态码 429 表示'请求过多'，即客户端在指定时间内发送的请求数量超过了服务器允许的上限，需要限制请求频率并稍后重试。」未调用任何工具。语义完全正确；预设关键词组为 `太多|频繁|限流|Too Many`，回答用了「请求过多」「限制请求频率」而未出现预设词，故 `correct=false`。
- 该假阴性只影响**对照臂 cardns 的负例关键词计数（20 次中 1 次）**；不影响 hint/evidence 的负例（均 20/20），也不是注入或图谱行为回归。本轮未改数据集（保持与 0304/0305 可比）；报告同时给「语义正确」与「关键词命中」口径。

---

## 5. 建议与后续

1. **推荐档位维持 evidence**：本轮加摘要后，evidence 仍全面优于 lighter hint（调用更少、tokens 更少、步骤/工具/时延更低、正确率 100%、负例零干扰）；面板顺序 `off → evidence（推荐）→ hint（轻量提示）` 不变。
2. **lighter hint 保留为轻量提示档**：相对旧 hint，input −30%、总 token −13.6%、文件 read −27%、工具 −20.5%，有实质改善，且负例 graphrag 干扰由 1/20 降到 0/20；但相对无 push 对照 steps/tools/时延更高，相对 evidence 全部更差，故只适合「希望少放原文在上下文里」的场景。
3. **暂不建议继续加码**：把 hint 继续加长会逼近 evidence 且仍可能触发额外查证；后续已完成不可读语料/噪声工作区/多模型（v4-pro）三场景复验，见 [0307 报告](0307-默认evidence三场景复验报告.md)（三场景均支持 evidence；更大规模、3 次以上重复与随机化臂顺序仍待做）。
4. **本轮对代码的改动**：`src/core/proactive.ts`（hint 摘要 280 字 + 文案）、`src/client/locales.ts`（hint 改称「轻量提示 / Light hint」并说明 1 段 ≤280 字摘要；evidence 仍推荐）、测试断言；`src/client/view.tsx/proactive-options.ts` 的推荐顺序不变；默认 off/evidence 内容/Skill 默认均未改；`pnpm check` 全绿（255/255、53 suites、build、smoke）。

---

## 6. 复现与文件

- 运行命令（两次重复）：
  - `DEEPSEEK_API_KEY=… npx tsx tests/eval/proactive/run-eval.ts --arms cardns,hintns,evidencens --out tests/eval/proactive/results/run4-lighter`
  - 同命令 `--out tests/eval/proactive/results/run4b-lighter`
- 结果目录：`tests/eval/proactive/results/run4-lighter`、`run4b-lighter`（各有 `summary.json`、`runs.json`、`report.md`、`raw/<arm>/<task>.jsonl`）。旧对照：`run3-newcopy`、`run3b-newcopy`（旧 hint 无摘要）。
- 环境：`.research/eval-home-cardns / hintns / evidencens`（profile 仍保留 `excludedSkills`；当前 `lib/` 已为 2026-12-26 lighter-evidence 构建）；语料/索引同前；KEY 来自宿主 env，不落盘。
- 本轮未改版本号、未 commit/tag/publish；未覆盖本机桌面 profile。
