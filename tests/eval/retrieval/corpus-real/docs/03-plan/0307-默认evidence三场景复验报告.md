# 0307 · 默认开启 evidence 前三场景复验报告（不可读语料 / 噪声工作区 / 多模型）

> **后续状态（2026-12-26）**：用户已确认建议并实施默认 evidence（见文末 §6 与 [0308 实施记录](0308-默认evidence实施记录.md)）；正文的「本轮仍保持 off / 待拍板」为复验当时状态。

- 日期：2026-12-26
- 宿主：DSH **0.3.0-rc.5**（headless，read-only + `approval-policy=never`，独立隔离 home）
- 模型：
  - 默认路由 DeepSeek **deepseek-flash**（V4.1 Flash，下称 flash）
  - 多模型验证 DeepSeek **deepseek-v4-pro**（下称 v4-pro；通过 `--patch .research/eval-patches/v4pro.yml` 覆盖 `agent-default-model`）
- 被测代码：当前 v0.2.0 工作区；runtime Skill 默认关（`playbookSkill` false）；自动预检新文案（evidence 2 段×420 字；hint 轻量提示）；`proactiveMode` **仍默认 off**（code 未改，本轮仅复验）
- 对照臂：`cardns`（v0.2 触发卡 + auto，自动预检 off，即默认总开关）vs `evidencens`（总开关若开则走 evidence）；为聚焦「默认 off vs 默认 evidence」的决策，本轮只跑这两臂（hint 的定位已在 0306 单独复测，不再纳入）。
- 题目：30 题（relation 10 / global 10 / negative 10）不变；场景：
  - A 可读写干净工作区（flash）：复用 0306 的 `run4-lighter + run4b-lighter`（2 重复 × 2 臂 × 30 题 = 120 次；每臂正例 40 / 负例 20），作对照基线。
  - B **不可读语料**（flash）：`run5a-unreadable` + `run5b-unreadable`（2 重复 × 2 臂 = 120 次）。运行前将 `kbroot/docs`、`kbroot/repo` 递归 `chmod 000`，并验证 `cat` 报错；shell trap 运行后恢复（已核验 docs/repo 为 755、文件 644、可读）。cwd 的 `project` 不封。
  - C **噪声工作区**（flash）：`run6-noisy` + `run6b-noisy`（2 重复 × 2 臂 = 120 次）。临时在 `project` 放入 **139 个噪声文件**（`logs` 78 个 .log、`build` 36 个 .js/.map、`backups` 25 个 .ts.bak，共约 556KB；内容含其他服务日志与「旧版/非权威」过时参数），均为 scanner 默认排除项（KB 索引/陈旧不受影响）；原 `config.yaml/README.md/logger.ts` 保留且结束 shasum 校验未变，噪声已清理。`glob **/*` 结果中可见这些噪声文件。
  - D **多模型**：flash 见 A–C；v4-pro 在干净可读写工作区跑 `run7-v4pro`（1 重复 × 2 臂 = 60 次）。
- 合计本轮新跑 **300 次**（不可读 120 + 噪声 120 + v4-pro 60）；全部 `ok=true`、exit 0、正确（语义与关键词均 100%，本轮无 N08 类假阴性）。

---

## 1. 一页结论

1. **三类复验全部通过：evidence 对 off 对照在三场景均一致胜出，且正确率/负例护栏完全不变。**
   - 对照 `cardns`（默认 off）：可读写干净场景 query·graph 使用率 100%；不可读 100%；噪声 100%；v4-pro 100%。
   - `evidencens`：相应 35.0%（可读写，0306 基线）/ **45.0%（不可读）** / **25.0%（噪声）** / **20.0%（v4-pro）**；零 graphrag 正例比例 65.0% / 55.0% / 65.0% / 75.0%。
   - 相对 off 对照的总 token：可读写 **−26.7%**（0306）、不可读 **−40.0%**、噪声 **−25.5%**、v4-pro **−71.5%**；steps 分别为 −0.05、**−0.73**、**−0.42**、**−3.45**；均时 −7.4%、−6.2%、−5.9%、**−50.2%**。
   - 正确率：evidence 在不可读 40/40、噪声 40/40、v4-pro 20/20 正例全部正确；负例 0 次自动注入、0 次 graphrag 调用、全部正确；对照同样正确。
2. **不可读语料不再依赖文件系统旁路**：docs/repo 被 chmod 000 后，evidence 正例中 **55%（22/40）仍完全不调用任何 graphrag 工具**，直接用注入的 2 段原文答对；调用 query/graph 的只 18/40（45%），较可读写场景的 35% 略高（需要时模型仍会查图补证），但仍远低于 off 对照的 100% 与 40–46K token（evidence 28.0K）。读文件尝试失败（工具错误存在）但没有导致答错。
3. **噪声工作区无显著干扰**：139 个噪声文件出现在 `glob **/*` 列表里（模型可见），但 80 个正例运行中没有 read/grep/bash 直接打开或检索噪声文件；对照 100% 用图、evidence 25% 用 query/graph、65% 完全不用 graphrag；两者正确率均 40/40，总 token evidence 38.8K vs 对照 52.1K（−25.5%）。短时噪声未改变模型策略，也未触发错误答案。
4. **多模型（v4-pro）优势更大**：v4-pro 在无 push 时 reasoning 开销巨大（正例 6.1 steps、96.5K tokens、35.7s/题）；evidence 将其降到 2.65 steps、27.5K tokens、17.8s/题，同时 20/20 正确、75% 正例零 graphrag、负例 10/10 且 0 干扰。说明 evidence 新文案不只对 flash 有效，也显著缓解强推理模型的冗余探索。
5. **决策建议**：本轮结果**支持把 `proactiveMode` 的默认值从 `off` 改成 `evidence`**（仅当没有用户已保存的 `proactive.json` 设置时得到 evidence；面板仍可关闭、可按 KB 关闭；无匹配 KB/无种子/异常自动跳过）。这比此前在单场景下改默认更有依据：三个压力维度（文件不可读、噪声干扰、更强推理模型）均未削弱 evidence 的收益，且正确率与负例护栏保持。
   - **当前代码仍保持默认 off（本轮未改默认，遵守先复验再定）**；是否执行 `DEFAULT_PROACTIVE_MODE='evidence'` 及版本/发布说明由你拍板，确认后我改常量、默认设置、cordis.patch.yml 注释、测试与文档。
6. **主要限制（不要过度外推）**：
   - 「多模型」是同一 provider 的 DeepSeek 两模型（flash 与 v4-pro），不是跨厂商；v4-pro 仅 1 次重复（20 正例）。
   - 不可读场景仅封 docs/repo 文件系统权限，图谱索引本身可读（正是预检要测的）；不是对抗性安全测试。
   - 噪声来自默认排除的日志/构建/备份文件，模型在 glob 中看到但未打开；对「与源文档同类的噪声 Markdown」未测试。
   - 语料仍小（16 文件、101 实体）、关键词评分、两臂（未测 hint），以及跨时段 token 漂移（见 0305/0306）。因此该结果支持改默认而非保证所有真实仓库无风险；建议灰度/可回退。

---

## 2. 四组场景主表（flash 每臂正例 n=40 / 负例 n=20；v4-pro 正例 n=20 / 负例 n=10）

| 场景 / 模型 | 臂 | 正例 query·graph | 任意 graphrag | 正例零 graphrag | 负例 正确 / 自动注入 / 任何 graphrag | 正例均 input / output / cacheRead（合计） | 均 steps / tools | 均 ms |
|---|---|---:|---:|---:|---|---:|---:|---:|
| A 可读写干净 · flash（0306 run4+4b） | cardns | 100% | 100% | 0% | 20/20* · 0/20 · 0/20 | 10,039.6 / 1,225.5 / 43,577.6（54,842.8） | 3.75 / 4.65 | 7,207 |
| A | evidencens | **35.0%** | 35.0% | **65.0%** | 20/20 · 0/20 · 0/20 | **3,793.1 / 1,226.2 / 35,177.6（40,196.8）** | **3.70 / 3.88** | **6,676** |
| B 不可读语料 · flash（run5a+5b） | cardns | 100% | 100% | 0% | 20/20 · 0/20 · 0/20 | 10,185.4 / 1,193.1 / 35,235.2（46,613.7） | 3.35 / 3.70 | 6,642 |
| B | evidencens | **45.0%** | 45.0% | **55.0%** | 20/20 · 0/20 · 0/20 | **4,291.8 / 1,211.0 / 22,470.4（27,973.3）** | **2.62 / 2.77** | **6,232** |
| C 噪声工作区 · flash（run6+6b） | cardns | 100% | 100% | 0% | 20/20 · 0/20 · 0/20 | 9,532.0 / 1,104.7 / 41,424.0（52,060.7） | 3.65 / 4.42 | 6,631 |
| C | evidencens | **25.0%** | 35.0% | **65.0%** | 20/20 · 0/20 · 0/20 | **3,541.6 / 1,190.2 / 34,044.8（38,776.6）** | **3.23 / 4.17** | **6,243** |
| D 可读写干净 · v4-pro（run7） | cardns | 100% | 100% | 0% | 10/10 · 0/10 · 0/10 | 11,072.6 / 2,054.3 / 83,411.2（96,538.1） | 6.10 / 9.30 | 35,656 |
| D | evidencens | **20.0%** | 25.0% | **75.0%** | 10/10 · 0/10 · 0/10 | **2,217.6 / 1,460.5 / 23,814.4（27,492.5）** | **2.65 / 3.55** | **17,765** |

* A 的 cardns 负例关键词 19/20（N08 语义正确但措辞未命中预设词，见 0306 第 4 节）；语义 20/20。本轮 B/C/D 全部关键词与语义均 100%。

### 2.1 evidence 相对 off 对照的配对收益（同场景/同轮）

| 场景 | Δinput | Δoutput | ΔcacheRead | Δ总 token | Δsteps | Δtools | Δ均时 | 正确率/负例 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| A flash 可读写（0306） | −62.2% | +0.1% | −19.3% | **−26.7%** | −0.05 | −0.77 | −7.4% | 均 100%，负例干净 |
| B flash 不可读 | −57.9% | +1.5% | −36.2% | **−40.0%** | **−0.73** | **−0.93** | −6.2% | 均 100%，负例干净 |
| C flash 噪声 | −62.8% | +7.7% | −17.7% | **−25.5%** | **−0.42** | −0.25 | −5.9% | 均 100%，负例干净 |
| D v4-pro | −80.0% | −28.9% | −71.4% | **−71.5%** | **−3.45** | **−5.75** | **−50.2%** | 均 100%，负例干净 |

- **离群项**：C 噪声场景 evidence 输出比对照 +7.7%（1,190 vs 1,105），但 input/cache/total 均显著更低；B 只 prompt 相关输出与对照接近（+1.5%）。
- 重复一致性：
  - B 两重复 evidence query·graph 为 40% / 50%（对照均 100%）；总 token 28.6K / 27.4K（对照 45.9K / 47.3K）；两轮均 20/20 正确、负例零干扰。
  - C 两重复 evidence query·graph 均 25%（对照均 100%）；总 token 44.3K / 33.2K（对照 48.2K / 55.9K）；两轮均 20/20 正确、负例零干扰。
  - D v4-pro 仅 1 重复：总 token 27.5K vs 96.5K；p50 11.1s vs 25.4s，p95 41.4s vs 113.7s；steps 2.65 vs 6.10。

---

## 3. 场景细节与观察

### 3.1 B 不可读语料（chmod 000 docs/repo）
- 运行前确认 `cat docs/01-overview.md` 与 `cat repo/src/payment-router.ts` 均失败；运行期间 120 次无中断；结束后立刻恢复权限并核验 755/644 可读。
- 正例 40/40 正确，负例 20/20 正确且 0 graphrag。evidence 的零 graphrag 比例 22/40（55%），比可读写的 65% 略低，但仍远高于对照 0%；说明模型在无本地文件可读时，用注入的 2 段原文完成多数问题，其余问题自行用图谱补证。
- 工具错误计数（来自 NDJSON `tool_result status=error`）：cardns 正例 12 次、evidencens 正例 35 次（含读取失败/路径找不到等）；未影响正确率。JSON 中的失败大多未带标准 `Permission denied` 字样；权限阻断已由运行前后的 `cat/stat` 与 trap 核验。
- 读取文档/代码路径被阻断后，cardns 仍每正例调用 query·graph（100%）；其单题 input 均值 10.2K，高于可读写对照 10.0K（略增、属于波动范围）；evidence 则因不再“先读再查”而 cacheRead 从 35.2K 降至 22.5K，总 token 仅 28.0K（−40%）。
- **结论：evidence 的优势不依赖“源文件可被 agent 读取”这一旁路，反而在不可读场景扩大。**

### 3.2 C 噪声工作区
- 噪声构成与可见性：139 个新增文件（78 `.log`、36 `build/*.js|.map`、25 `.bak`）。默认 scanner 排除它们（`*.log`、`build`、`*.bak` 均在 `DEFAULT_EXCLUDES`），因此未改 KB 索引；原三文件 shasum 前后一致，场景结束已清理。
- 噪声确实进入工具可见范围：在一部分 `glob **/*` 的返回中出现了 `logs/...`、`build/...` 等文件名；但我们按工具输入检索，所有 80 个正例没有一次 `read`/`grep`/`bash` 指向 `logs`、`build`、`backups` 或 `.bak`。模型看到列表后选择忽略，不影响正确率。
- 对照与 evidence 的 token/步骤差异与可读写场景同方向：evidence 总 token —25.5%、steps −0.42、均时 −5.9%；不同轮间波动（evidence 44.3K vs 33.2K）仍大于该收益的细项，但两轮都低于同轮对照。
- **结论：节点/构建日志噪声未导致误注入或错答；模型未主动打开噪声。若噪声与源文档同为 Markdown 且入索引，仍需另测。**

### 3.3 D v4-pro 多模型
- 通过 `--patch .research/eval-patches/v4pro.yml` 将 `agent-default-model` 设为 `deepseek-v4-pro`（DeepSeek 官方模型列表中的第二个模型）；同进程 runner 已支持 `--patch` 并在 summary.meta 记录。
- v4-pro 在无 push 时表现出大量冗余文件/工具探索（tools/正例 9.3；steps 6.1；均时 35.7s），说明强推理模型在缺少直达证据时更容易走长链路；evidence 把 steps 压到 2.65、tools 3.55、总 token 从 96.5K 降至 27.5K（−71.5%）、均时减半，且正确率保持 20/20、负例 10/10 无干扰。
- **结论：evidence 在更强模型上并非只省一点，而是大幅抑制了探索成本；支持作为默认档。**
- 局限：v4-pro 只跑 1 次重复且与 flash 同 provider；跨厂商模型（Claude/GPT/Gemini 等）未测，不能外推为「所有模型」。

---

## 4. 默认值建议与明确的未做事项

### 4.1 建议（待你拍板）
- 复验结论：**「未设置 `proactiveMode`（无 `proactive.json` 设置）时默认用 off」已缺乏依据；三场景 + 两模型均显示 evidence 至少不差且显著省成本。建议将默认模式改为 `evidence`。**
  - 生效范围要写清：仅当用户从未设置（无 `proactive.json` 或其中无有效 mode）时走配置默认；已保存 `off` 或按 KB 关闭的老用户保持现状；面板可一键切回，删除 `proactive.json` 重置。
  - 改默认还需同步：`DEFAULT_PROACTIVE_MODE` 与 `DEFAULT_PROACTIVE_SETTINGS` 测试、`cordis.patch.yml` 注释、README/0303/0305/0306、release 说明与「v0.2.0 未发布」状态；建议灰度一个版本（保持可一键关闭，观察真实会话误注入投诉）。
- **本轮未改默认**：当前工作区仍 `DEFAULT_PROACTIVE_MODE='off'`；仅在评测 runner 加了 `--patch` 支持与新增报告/结果文件。
- 不推荐同时改 hint 为默认；默认档若改，选 evidence（0306 已显示 lighter hint 虽改善但仍全面不如 evidence）。

### 4.2 仍未覆盖
- 真实桌面已安装 profile / QiLin 3.x 集成、真实大仓库/大语料、跨厂商模型、与源文档同类的噪声 Markdown、用户既有 `proactive.json` 迁移/灰度、成本货币化（仅 tokens/墙钟）。
- 采样波动明显（flash evidence query·graph 20–50%），建议若继续做多模型/噪声实验至少 3 重复并随机化臂顺序。

---

## 5. 复现与文件

- 运行（本轮）：
  - B 不可读：运行前 `chmod -R 000 tests/eval/proactive/kbroot/docs tests/eval/proactive/kbroot/repo`，完成后恢复 `chmod -R u+rwX,go+rX ...`；两次：
    `npx tsx tests/eval/proactive/run-eval.ts --arms cardns,evidencens --out tests/eval/proactive/results/run5a-unreadable` / `run5b-unreadable`
  - C 噪声：临时生成 139 文件后两次：
    `npx tsx tests/eval/proactive/run-eval.ts --arms cardns,evidencens --out tests/eval/proactive/results/run6-noisy` / `run6b-noisy`；结束清理并 sha256 核对原三文件。
  - D v4-pro：
    `npx tsx tests/eval/proactive/run-eval.ts --arms cardns,evidencens --patch .research/eval-patches/v4pro.yml --out tests/eval/proactive/results/run7-v4pro`
- 结果目录：`tests/eval/proactive/results/run5a-unreadable`、`run5b-unreadable`、`run6-noisy`、`run6b-noisy`、`run7-v4pro`（各含 `summary.json`、`runs.json`、`report.md`、`raw/<arm>/<task>.jsonl`）；A 可读写基线复用 `run4-lighter`、`run4b-lighter`。
- 环境/工具：`tests/eval/proactive/run-eval.ts`（新增 `--patch <yml>` 选项，写 summary.meta.patch）；patch 文件 `.research/eval-patches/v4pro.yml`；噪声脚本曾位于 `.research/run-noisy.sh`（已执行清理）；权限恢复核验：docs/repo 均 755、文件 644、可读。
- 本轮未更新版本号、未 commit/tag/publish、未覆盖本机桌面 profile。

---

## 6. 后续：用户确认，默认 evidence 已实施（0308）

用户确认本报告建议后，已按 [0308 默认 evidence 实施记录](0308-默认evidence实施记录.md) 将无已保存 §proactive.json§ 设置时的默认档从 §off§ 改为 §evidence§（§DEFAULT_PROACTIVE_MODE§ / §DEFAULT_PROACTIVE_SETTINGS§ / §cordis.patch.yml§ 注释 / 面板说明 / 测试与 smoke 同步；已保存 §off§、按 KB 关闭、显式配置 §proactiveMode: off§ 保持生效）。本报告 §1.5、§4.1 的「仍保持 off / 待拍板」是 0307 复验当时状态，现以 0308 为准。
