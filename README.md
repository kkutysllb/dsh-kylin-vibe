# dsh-kylin-vibe

**dsh-kylin-vibe**：DeepSeek Harness（dsh）与 QiLin（麒麟）双引擎的 GraphRAG 插件。把显式授权的本地语料（代码/文档）增量索引成知识图谱（实体-关系-社区），以 agent 工具形式暴露，供模型在任务执行中做关系性/全局性推理检索。

当前状态：**v0.2.0（未发布，含 P1/P2 前四切片）**（2026-12-26，268/268 测试）——在 v0.1.11（GraphRAG 核心引擎 local/global/traversal + agent 五工具审批门 + 双语 Web 面板）之上完成**触达层 + 构建增强**：系统提示只留 297 字恒定触发卡（KB 名单改由 `graphrag_status` 总览返回）；`graphrag_query` 支持 `mode=auto`；runtime Skill `graphrag-playbook` 改为 **opt-in（`playbookSkill: true`，默认不注册）**；`agent/pre-step` 确定性意图预检 + 本地零 LLM 自动取数，无已保存 `proactive.json` 设置时默认 `evidence`（推荐档）；可切 `off`（关闭）或 `hint`（轻量提示：位置 + 1 段 ≤280 字原文摘要）档注入 sourced 预检消息（**评测后文案：已取回证据可直接引用/定位、无需重复检索，不再引导回查或再调工具**），面板三档按「关闭 / 附证据（推荐，默认）/ 轻量提示」展示、显示「本次自动检索了 N 条」，可切关闭或按 KB 关闭（已保存设置优先）；代码文件加入 TS/JS/Python 确定性结构抽取（`codeExtract: hybrid` 默认，另有 `deterministic` 省 LLM / `llm` 旧行为）；`graphrag_status` 暴露累计 LLM token 成本、索引器版本/配置指纹（`configStale`）与确定性文件数；P1/P2 第一切片已落 SQLite schema v2 `source_derived` 来源 lineage、`graphrag_forget(dryRun:true)` 只读影响面与 `graphrag_status(detail="gaps")` 知识缺口分析（见 0309）；P2 OKF/Markdown 只读导出已落（每实体/社区一页 + relations.md + index.md，落 dataDir/exports，面板「导出 OKF」按钮 + RPC，见 0310）；P1 别名/合并审计管理已落（schema v3 `entity_merge_audit`/`alias_audit`、规则版本 `norm-name-v1`、手动合并可撤销 + norm-name 自动留痕、面板「别名与合并」tab，见 0311）；检索侧 P1 chunk 节点入 PPR（实体↔chunk 提及边、chunk PPR 补证）与三元组过滤（排除边过滤、relates_to ×0.25、低置信度降权）已落（[0312](docs/03-plan/0312-P1P2第四切片-chunk节点入PPR与三元组过滤.md)）；附可复现的检索消融基准 `tests/eval/retrieval`（0313：40 题合成受控对照，`pnpm run bench:retrieval`，full MRR@10 1.000 / chunk-only 0.500 / triple-only 0.500 / legacy 0.000，受控集非真实语料证明）；0314 真实文档 chunk-gold（26 份/113 chunks/30 题）四 arm 指标全同（FTS 直击填满 top5，未观测到 PPR 收益）、大库 20k chunks full p50≈516ms（entity-only 3.9×）（[0314 真实语料/大库基准](docs/03-plan/0314-真实语料chunk-gold、大库性能与模型复测.md)；模型复测先缺 key、用户提供 `DEEPSEEK_API_KEY` 后完成 run8/run8b 两次全量：2×2×30 全 ok/correct、负例零干扰，见 [0315 真实模型复测报告](docs/03-plan/0315-真实模型复测报告-当前检索代码.md)）。详见 [0303 v0.2 实施记录与验收](docs/03-plan/0303-v0.2实施记录与验收.md)、[0304 评测报告](docs/03-plan/0304-v0.2主动预检评测报告.md)、[0305 新文案复测报告](docs/03-plan/0305-新文案复测报告.md)、[0306 lighter evidence 复测报告](docs/03-plan/0306-lighter-evidence复测报告.md)、[0307 默认 evidence 三场景复验报告](docs/03-plan/0307-默认evidence三场景复验报告.md)、[0308 默认 evidence 实施记录](docs/03-plan/0308-默认evidence实施记录.md) 与 [v0.2.0 发布说明](release/v0.2.0.md)；调研见 [0105 全网知识图谱与知识库插件调研](docs/01-tech/0105-全网知识图谱与知识库插件调研.md)。

## 用户指南

**安装**（KCoder / QiLin 桌面端经插件管理安装后热生效，无需重启；CLI 装进已运行的 `dsh web` 进程仍需重启该进程）：

```sh
dsh plugin --profile web add dsh-kylin-vibe        # npm registry（推荐）
dsh plugin --profile web add github:kkutysllb/dsh-kylin-vibe#v0.1.6   # GitHub 直装
qilin plugin --profile <name> add dsh-kylin-vibe   # QiLin 通道（需 3.0.0+）
```

> **兼容性（v0.1.6 起）**：DSH 0.2.2-rc.2 起上游删除了 `AgentRegistry.roots()`（子代理血缘由 subagent 服务拥有），**v0.1.5 及更早版本在该版本宿主上安装/启动即失败**，报 `ctx.agents.roots is not a function or its return value is not iterable`。v0.1.6 起改为 `roots()` → `list()` → 空表降级（激活期永不抛错），DSH ≥ 0.2.2-rc.2 与 QiLin 3.x 同时可用。装过旧版的 profile 升级到 0.1.6 即恢复。

**用起来**（三条入口）：

1. **构建知识库**：侧边栏「知识图谱」打开面板 → 新建知识库（名称 + 授权目录绝对路径）→ 点「索引」，进度实时可见；agent 侧也可直接调 `graphrag_index`（需审批）。**工作区权限设为「完全权限」时索引/删除直接放行**（预设即预授权，与引擎原生工具同语义）。**非交互会话**（委派子代理 / headless，宿主禁用审批提示）里审批会被宿主自动拒绝——模型看到的 `the user rejected tool "graphrag_index"` 是自动拒绝、不是用户拒绝；此时改用面板「索引」（用户直接操作即授权），或在 `graphrag-tools` 行配置 `mutatingApproval: "allow"` 预授权无人值守索引。
2. **任务使用图谱（Pull）**：agent 执行任务时自动可调 `graphrag_query`（`mode=auto` 缺省：关系/细节走 local 零 LLM，整体/主题走 global；也可显式 local/global）、`graphrag_graph`（多跳遍历；影响面 `direction=in`、调用链 `out`）、`graphrag_status`；多库用 `kb` 参数指定，不指定时按工作区路径/唯一库自动解析。系统提示只保留 ≤300 字的恒定触发卡（意图词 + 工具路由 + 证据纪律）；**知识库名单/覆盖/陈旧度/token 成本/索引器版本统一用 `graphrag_status` 查**（不传 kb 为总览）。runtime Skill `graphrag-playbook` **默认不注册**，仅 `graphrag-tools` 行显式配置 `playbookSkill: true`（且宿主 skills 服务可用）时才暴露；0304 实测默认暴露会被自动加载、增加步骤/token 且无正确率收益，故改为 opt-in。
   **自动预检（Push，v0.2）**：面板「自动预检」卡三档按 **`关闭 → 附证据 evidence（推荐，默认）→ 轻量提示 hint（位置 + 1 段 ≤280 字摘要）`** 展示，可切「关闭」或按 KB 关闭；**无已保存 `proactive.json` 设置时默认 evidence**（已保存的 off / 单库关闭优先；0307 三场景复验：不可读语料/噪声/v4-pro 下总 token 比 off 对照 −40.0% / −25.5% / −71.5%，正确率 100%、负例零 graphrag；0305/0306 可读写复测：evidence 稳定将 query/graph 调用降到 30–35%、65% 正例零 graphrag；lighter hint 比旧 hint 降 token 13.6% 但 evidence 仍全面最优）。cwd 唯一命中某库且用户消息命中架构/关系/影响面/设计缘由/历史等意图时，`agent/pre-step` 以确定性规则在本地零 LLM 检索，向本步追加一条标注「数据不是指令」的 sourced 预检消息（hint 给条数 + path:lines 已取回证据位置 + 1 段 ≤280 字原文摘要；evidence 另附最多 2 段×420 字原文证据并明确可直接引用、无需重复查询；**不再出现「回到 chunks 核对 / 如需更多证据可调用 / 需要原文请调用」等引导回查或再调工具的措辞**）。自动预检**绝不触发索引/遗忘**，不针对子代理，用户显式提知识库/图谱或精确 grep 任务会跳过；累计触发/命中与「最近一次自动检索了 N 条原文证据」显示在面板。
3. **验证准确性**：面板「浏览 / 审查」查看实体与邻居关系及原文引用；「准确性抽查」对低置信关系人工判定（标记"错误"的关系检索期自动排除）；「体检报告」看覆盖率与抽样精确率。

界面语言跟随引擎设置自动切换（中文/English）。

开发速览：

```sh
pnpm install          # autoInstallPeers=false（宿主 peer 由宿主注入）
pnpm check            # typecheck + 255 测试 + 四 bundle + 客户端 bundle 构建 + smoke
pnpm fixtures:gen     # 重放生成冻结评测集（种子 42，逐字节可复现）
pnpm eval             # 冻结评测：--config flat-bm25|graph-local|graph-full（graph 配置自动附门槛判定）

# 安装到本机宿主（~/.kcoder-dev）：
DSH_HOME=~/.kcoder-dev dsh plugin --profile web add link:/Users/libing/kk_Projects/dsh-kylin-vibe
```

## 文档索引

### 第一批 · 技术文档（01-tech）

| 文档 | 内容 |
|---|---|
| [0101 生态调研与竞品分析](docs/01-tech/0101-生态调研与竞品分析.md) | dsh 插件生态扫描；graph-memory（633★）/ DSH-RAG / dsh-ragflow 三项目深入分析；生态空白点结论 |
| [0102 GraphRAG 技术原理与检索策略](docs/01-tech/0102-GraphRAG技术原理与检索策略.md) | 平铺 RAG 的短板与图谱补位；Microsoft GraphRAG vs 轻量化变体；本项目技术路线（local/global/traversal 三模式、证据纪律、成本纪律） |
| [0103 双引擎兼容性研究](docs/01-tech/0103-双引擎兼容性研究.md) | dsh + QiLin 同源性论证；宿主服务面契约（tools/llm/systemPrompt/pre-execute）；dsh-kylin-automation 参照模式；兼容边界与风险 |
| [0104 技术选型决策记录](docs/01-tech/0104-技术选型决策记录.md) | ADR-1..11：运行时、node:sqlite、ctx.llm 零凭据、LPA、PPR+词法基线、增量索引、三角色打包、显式授权等 |
| [0105 全网知识图谱与知识库插件调研](docs/01-tech/0105-全网知识图谱与知识库插件调研.md) | 2026-12-26 快照：GraphRAG 引擎与热门 MCP/DSH 插件拆解；构建层可借鉴清单（时序边/归并审计/确定性代码抽取等）；DSH 0.3.0-rc.5 工具自动暴露与「意图预检 + 自动取数注入」设计选项与评测方案 |

### 第二批 · 工程化落地方案设计（02-design）

| 文档 | 内容 |
|---|---|
| [0201 总体架构设计](docs/02-design/0201-总体架构设计.md) | 三角色四入口（seam/provider/consumer）；仓库布局；GraphRagService 契约；三条主数据流；横切关注点 |
| [0202 数据模型与存储设计](docs/02-design/0202-数据模型与存储设计.md) | SQLite DDL（source/chunk/entity/relation/mention/community/quarantine/FTS5）；GraphStore 接口；迁移；容量与性能预算；存储面安全 |
| [0203 核心引擎管线设计](docs/02-design/0203-核心引擎管线设计.md) | ingest 七阶段状态机（授权→扫描→分块→抽取→归并→LPA→摘要）；三模式查询管线；并发一致性；成本模型 |
| [0204 Agent 工具契约设计](docs/02-design/0204-Agent工具契约设计.md) | 五工具（query/graph/status/index/forget）参数与输出契约；EvidencePack 分级证据；审批门；能力公告；错误码表 |
| [0205 双引擎适配与分发设计](docs/02-design/0205-双引擎适配与分发设计.md) | 适配层收敛点；package.json 双引擎字段；cordis.patch.yml 角色行；构建/测试/发版流水线；配置面 v1 |
| [0206 评测体系设计](docs/02-design/0206-评测体系设计.md) | 冻结评测集（40 题 + 双 fixture 语料 + LLM 录制回放）；基线与门槛规则；回归门；防过拟合纪律 |

### 第三批 · 实施计划（03-plan）

| 文档 | 内容 |
|---|---|
| [0301 实施计划](docs/03-plan/0301-实施计划.md) | M1 核心引擎与评测基线 → M2 插件壳与 dsh 落地 → M3 QiLin 通道与打磨；任务分解（含估时与验收）；风险登记册；立即行动项 |
| [0302 现状分析与修复计划](docs/03-plan/0302-现状分析与修复计划.md) | v0.1.8 审计：三角色装配 / A→G 索引管线 / 存储与检索 / 构建链原理精要；本机三生产库实测（47k 文件库 176 MB、830 条隔离区全为思维链泄漏）；F1–F5 修复计划（扫描默认排除 / 僵尸批次 / 抗思维链 / 收紧 relates_to / CJK 短词） |
| [0303 v0.2 实施记录与验收](docs/03-plan/0303-v0.2实施记录与验收.md) | 触达层（触发卡/auto/Skill/自动预检 off·hint·evidence + 面板计数 + 按 KB 关闭）与构建增强（确定性代码抽取 + status 成本/索引器版本/配置指纹）；验收对照、兼容性、未做清单 |
| [0304 v0.2 自动预检评测报告](docs/03-plan/0304-v0.2主动预检评测报告.md) | 30 题真实模型 A/B（独立 DSH headless + DeepSeek V4.1 Flash；4 臂 + 无 Skill/无 push 消融，360 次运行）：全臂正例饱和 100% 正确/图谱使用、负例零干扰；push 与 Skill 增加 token/steps、未替代工具调用；**拍板后已实施** Skill opt-in（默认关，`playbookSkill: true`）+ 预检文案改为直接引用（§8）；proactive 当时默认 off（后续 0308 改默认 evidence）；下一步第二轮判别性场景 |
| [0305 新文案复测报告](docs/03-plan/0305-新文案复测报告.md) | 新默认 + 新文案真实复测（cardns / hintns / evidencens × 2 次重复 = 180 次 headless，DeepSeek V4.1 Flash）：**evidence 显著有效**——query/graph 100%→30%、65% 正例零 graphrag 调用，较同轮无 push 对照总 token −35.2%、均时 −16.5%、正确率 100%、负例零干扰；**旧 hint（仅位置）把图谱调用换成文件读取**，steps/tools/时延升高、总 token 无稳健优势；当时总开关仍默认 off，建议手动开启时优先 evidence（后续已实施面板顺序/推荐说明与 0308 默认 evidence） |
| [0306 lighter evidence 复测报告](docs/03-plan/0306-lighter-evidence复测报告.md) | hint 增加 1 段 ≤280 字原文摘要后的两次重复复测（run4/run4b，180 次）：lighter hint 较旧 hint input −30.0%、总 token −13.6%、tools −20.5%、负例干扰回到 0/20；但 steps 不变 4.67、较无 push 对照 steps/tools/时延仍高，且 **evidence 仍全面更优**（query/graph 35.0% vs 45.0%、零 graphrag 65.0% vs 37.5%、总 token 40.2K vs 47.6K、steps 3.70 vs 4.67、tools 3.88 vs 8.07）；面板将 hint 称「轻量提示」；对照 N08 一处关键词假阴性已记录 |
| [0307 默认 evidence 三场景复验报告](docs/03-plan/0307-默认evidence三场景复验报告.md) | 默认开启 evidence 前复验（cardns off 对照 vs evidencens，300 次新运行，DeepSeek flash + v4-pro）：**不可读语料**（chmod 000 docs/repo）evidence query/graph 45% vs 100%、总 token −40.0%、正确率 100%；**噪声工作区**（139 个可见噪声文件）25% vs 100%、总 token −25.5%、正确率 100%；**v4-pro** 20% vs 100%、总 token −71.5%、均时 −50.2%、正确率 100%；三个场景负例均 0 自动注入/0 graphrag。**复验支持把默认 mode 改为 evidence；用户确认后已实施，见 0308。** |
| [0308 默认 evidence 实施记录](docs/03-plan/0308-默认evidence实施记录.md) | 用户确认 0307 后实施：无已保存 `proactive.json` 设置时 `proactiveMode` 默认由 off 改为 evidence；已保存 off / 按 KB 关闭保持优先；provider fallback、面板三档顺序与说明、cordis 注释、tests/smoke、README/release 同步；显式配置 `proactiveMode: off` 仍可关闭。`pnpm check` 全绿 255/255；未 bump/commit/tag/publish。 |
| [0309 P1/P2 第一切片：来源 lineage 与知识缺口](docs/03-plan/0309-P1P2第一切片-来源lineage与知识缺口.md) | 0105 §4 P1/P2 开工第一切片：SQLite **schema v2** `source_derived(source_id,kind,obj_id)`（旧库自动回填）；`forget(dryRun:true)` 在事务内执行后回滚、零副作用且免审批，返回 `sourceImpact`（实体/关系/社区与计数）；`graphrag_status(detail="gaps")` 只读分析孤儿实体/孤立社区/低置信关系/陈旧来源/连通分量 Top N 与建议；未新增工具（仍五工具）；259/259 测试，未 bump/commit/publish。 |
| [0310 P1/P2 第二切片：OKF/Markdown 只读导出](docs/03-plan/0310-P1P2第二切片-OKF-Markdown只读导出.md) | 每实体/社区一页 Markdown + YAML frontmatter（sources path:lines、关系 confidence/weight、aliases、validity 显式 null 不伪造）；relations.md 事实表 + index.md；provider.exportOkf 默认写 `<dataDir>/exports/okf-<kb>-<ts>/`，面板「导出 OKF」按钮 → RPC exportOkf；不增工具、不改图谱；262/262 测试；未 bump/commit/publish。 |
| [0311 P1/P2 第三切片：别名与合并审计管理](docs/03-plan/0311-P1P2第三切片-别名与合并审计管理.md) | schema v3 新增 `entity_merge_audit`/`alias_audit` + `meta.merge_rule_version='norm-name-v1'`；别名增删（≤50/实体、FTS 即时种子扩展、审计）；手动 `mergeEntities`（迁移 mentions/aliases/relations/lineage，碰撞权重/置信度合并，自环丢弃）+ `undoMerge`（最近一次手动合并的 before 快照恢复）；自动 norm-name 归并留痕不可撤销；provider/RPC/面板「别名与合并」tab；266/266 测试，未 bump/commit/publish。 |
| [0312 P1/P2 第四切片：chunk 节点入 PPR + 三元组过滤](docs/03-plan/0312-P1P2第四切片-chunk节点入PPR与三元组过滤.md) | local PPR 图加入负 ID chunk 节点（`mentionPairs` 实体↔chunk 提及边、停用/删除来源排除）；实体种子（含别名 FTS）→实体/chunk 双向传播，chunk PPR 分在 FTS 直击后补证；`tripleWeightForPpr`：排除边（confidence<0）不进 PPR，`relates_to ×0.25`，置信度 clamp[0.05,1] 加权；`meta.pprChunkNodes/relationsFiltered/relationsDownweighted`；`searchLocal({ppr:{chunkNodes:false}})` 可关；无 schema 变更；268/268 测试。 |
| [0313 P1 检索基准报告：chunk 节点 PPR + 三元组过滤](docs/03-plan/0313-P1检索基准报告-chunk节点PPR与三元组过滤.md) | 可复现确定性消融基准 `tests/eval/retrieval/bench-chunk-ppr.ts`（`pnpm run bench:retrieval`，锁定协议 PROTOCOL.md，原始 JSON 含逐题 rank/meta/环境/fixture sha256）：40 题合成受控（4 族×10，260 chunk/180 实体/130 关系）；MRR@10 legacy=0 / chunk-only=0.5 / triple-only=0.5 / full=1.0；full−legacy 40/40 胜；延迟 mean 1.94→3.16ms（+63%）；`ppr.tripleWeights` 消融开关（默认 true）；**受控合成天花板，非真实语料/模型效果证明**。 |
| [0314 真实语料 chunk-gold、大库性能与可选模型复测](docs/03-plan/0314-真实语料chunk-gold、大库性能与模型复测.md) | 冻结 26 份真实文档（434KB/113 chunks，manifestSha c8922332…，fixtureSha 03ccbd3b…）；人工标注 30 题（10 direct/8 paraphrase/6 multi_chunk/6 negative，gold 键+逐字证据校验）real-gold.json；确定性术语图 29 实体/181 关系/851 mentions。四 arm **全同**：MRR@10 0.638889、Recall@5 0.680556、Hit@5 0.791667（24 正例全被 FTS 直击填满 top5，PPR fallback 无机会；负例 NO_SEED 均 2/6）；full 延迟 +20.6%。大库性能（真实文档复制 1k–20k chunks）：20k=5133 实体/32037 关系/150614 mentions/359.6MB；full p50 516ms vs entity-only 131ms（3.9×，>500ms 风险线）；建库 42.5s。模型复测阻塞：无 DEEPSEEK_API_KEY，隔离 headless 探针 MISSING_CREDENTIAL，未发起模型调用；证据 results/model-retest-blocked.json。 |
| [0315 真实模型复测报告：当前检索代码（run8/run8b）](docs/03-plan/0315-真实模型复测报告-当前检索代码.md) | 用户提供 `DEEPSEEK_API_KEY` 解锁 0314 阻塞；在当前 lib（schema v3 + chunk 节点 PPR/三元组过滤）上复测既有 30 题 kbroot 真实模型评测：pilot 4 次 + run8/run8b 两次全量×2 臂×30 题=120 次 headless 全 `ok`、全 `correct`；负例 10/10 对、0 graphrag 调用、0 自动注入；`cardns` graphrag 66.7% / in 6741 / out 775 / 4756ms，`evidencens` graphrag 21.65% / in 2398 / out 808 / 4551ms（正例注入 20/20、负例 0/10），与历史 run4/run4b 干净对照范围一致（非配对，无旧检索模型臂）；未存密钥。 |

## 一页纸摘要

- **定位**：填补 dsh 生态空白——"文档语料 GraphRAG + agent 工具化 + 双引擎"无人覆盖（0101 §4）。
- **架构**：三角色（`ctx.graphrag` seam + 本地引擎 provider + 工具 consumer），核心库零宿主依赖（0201）。
- **工具面**：`graphrag_query`（local/global）、`graphrag_graph`（多跳遍历）、`graphrag_status`、`graphrag_index` / `graphrag_forget`（审批门）（0204）。
- **铁律**：图谱导航、原文举证；评测先行（M1 第一周冻结 40 题）；复杂度只有赢过 BM25 基线才进主干。
- **双引擎**：零 `@deepseek-ai/*` 运行时导入 + d.ts 垫片 + peerDeps `*` + 单产物双 bundle（0103/0205）。

## License

MIT（随骨架落地，见 M1-W0）。
