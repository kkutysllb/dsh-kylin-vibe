# 版本发布说明 / Release Notes

本目录是 dsh-kylin-vibe 的版本发布事实源：每个发布版本一份
`v<semver>.md`，与 git tag 一一对应。`package.json` 的 `version` 是 KCoder
插件管理检测新版本的信号——**每次发布必须 bump 版本号**；检测到新版本后由
用户手动更新。

## 版本索引

| 版本 | 日期 | 说明 |
|---|---|---|
| [v0.3.0](v0.3.0.md) | 2026-12-26 | P1/P2 路线全部落地 + 触达层/构建增强一并发布：RRF 检索融合与 chunk 规模保护、schema v4 边级 bi-temporal/`asOf`、增量社区 + 稳定身份、多层级社区/动态选层、KB 自定义 schema、自动 norm-name 拆分、受控 `graphrag_remember` + 待复核面板（第 6 工具）；触达层/构建增强沿用 0303–0308（proactive 默认 evidence、playbookSkill opt-in、确定性代码抽取、成本/版本 status）；334 测试 |
| [v0.2.0](v0.2.0.md)（未单独发布，并入 v0.3.0） | 2026-12-26 | 触达层 + 构建增强草案：297 字恒定触发卡、`graphrag_query` 默认 auto、runtime Skill `graphrag-playbook`、确定性意图预检 + 自动取数（默认 evidence）、确定性代码抽取、status 成本/版本；后续 P1/P2 收口后统一以 v0.3.0 发布 |
| [v0.1.11](v0.1.11.md) | 2026-12-22 | 热重载后索引失败修复：插件更新（HMR 重载）后会话路由监听器收不到事件、内存无「最近路由」→ 面板索引立刻 NO_PROVIDER，且 RPC handler 在 reply 前抛错无兜底、面板只报 connection: invalid server-response；上次见到的路由落盘 last-route.json 跨重载保留，`graphrag_status` 新增 `llmUnavailableReason`，RPC 任何异常都回 JSON 信封（500 + BigInt 护栏）；227 测试 |
| [v0.1.10](v0.1.10.md) | 2026-12-22 | 审计修复两轮：生产库实测暴露的扫描默认排除分层（`!pattern` 可撤销）/ 僵尸批次双重收敛 / 推理模型思维链抗解（原文重抽 + 括号配平）/ 收紧 relates_to / CJK 短词 LIKE 兜底；再经全网调研修复分块重叠（默认 100 token）/ token 口径（CJK×0.6、成功也记 outputTokens）/ XLSX 行组 + 表头重复 / 图片失败进隔离区 / 摘要循环 O(n) / forget 报告与 edgeDelta / pre-execute 契约测试；222 测试、冻结评测与基线逐位一致 |
| [v0.1.8](v0.1.8.md) | 2026-12-14 | 公告动态注入知识库目录：每个模型步列出知识库名单、说明、授权范围与索引状态，标注当前工作区默认命中/唯一库，新建/改名/改范围/删除即时生效；公告有界并提示 `graphrag_status` 查全量 |
| [v0.1.7](v0.1.7.md) | 2026-11-18 | 审批门修复：非交互/完全权限会话里 `graphrag_index` / `graphrag_forget` 被误拒（自动拒绝冒充用户拒绝 + 权限语义倒挂）；完全权限预设放行、受限 never 会话准确拒绝并给出路、`mutatingApproval` 预授权 |
| [v0.1.6](v0.1.6.md) | 2026-11-15 | DSH 0.2.2 兼容修复：上游 `b3d4933f39f` 从 `AgentRegistry` 删除 `roots()`，插件激活期 `ctx.agents.roots is not a function` 使安装/启动失败；注册表兼容层改 `roots()` → `list()` → 空表降级，激活期永不抛错；新增 4 项回归测试 |
| [v0.1.5](v0.1.5.md) | 2026-11-07 | 热安装修复：RPC 通道改为「路由无条件注册 + provider 每次请求惰性解析」，插件管理安装/更新后无需重启宿主（此前面板一直报 `transport failure … HTTP 405`）；新增 4 项 RPC 回归测试 |
| [v0.1.4](v0.1.4.md) | 2026-10-04 | 审计修复轮：设计文档×代码全量对照后修复 13 项落地缺口（cwd 解析/审查排除过滤/别名召回/CONTEXT_WINDOW 细分/0600/bridge 接线等）+ global LLM 分批打分 + 评测体系 v2（多跳题/MRR/门槛非劣性）+ local 排序重做（MRR 达结构上限 97.4%）+ 面板五件套（健康灯/预估卡/KB 遗忘/隔离重放/社区列表）+ 薄 d.ts + client 纳入 tsc + 设计文档全量回写 |
| [v0.1.3](v0.1.3.md) | 2026-10-02 | 抽取模型跟随会话：建库表单选定的模型经 Agent 代建全链路生效，不再需要手改插件配置；NO_PROVIDER 改可操作指引 |
| [v0.1.2](v0.1.2.md) | 2026-10-02 | 文档/图片知识抽取 + 知识库管理面 + 全量图谱视图：DOCX/PPTX/XLSX/PDF/图片多模态抽取；文档导入/来源管理表/变更同步/召回测试；浏览页双列布局 + Neo4j 风格全量图谱（世界坐标布局修结块、脏渲染修冻结、搜索/过滤/详情卡，2387 节点满帧率） |
| [v0.1.1](v0.1.1.md) | 2026-10-02 | 面板易用性与审查闭环：目录选择器 + Agent 代建（工作区/模型落点）、滑选驱动更正、知识管理页签（文本入库/来源删除/授权目录）、index 后台化、证据 markdown 渲染与去重、滚动/按钮间距等 12 项 |
| [v0.1.0](v0.1.0.md) | 2026-10-02 | 首个发布：GraphRAG 核心引擎（local/global/traversal 三模式检索）+ agent 五工具（审批门）+ 双语 Web 面板（建库/索引/浏览/准确性抽查/体检报告）+ dsh/QiLin 双引擎验证 |

## 发版约定

每个版本说明固定以下章节（缺项写「无」）：

1. **版本信息**：版本号 / 日期 / tag / 功能提交 / 发布渠道
2. **新增**：新功能、新文件、新渠道
3. **变更**：行为、默认值、文档、元数据的改动
4. **修复**：缺陷修复（写清症状 → 根因 → 修后行为）
5. **删除**：移除的功能、文件、渠道
6. **兼容性与升级说明**：接口契约、配置语义的变化；升级方式
7. **验证**：本版本实际跑过的验证与结果

## 发版 checklist

1. `package.json` bump `version`（semver：修复 → patch，功能 → minor，破坏性 → major）
2. `pnpm check` 全绿（typecheck + 用例 + 五 bundle 构建 + 冒烟）
3. 写 `release/vX.Y.Z.md`（对照上述章节）
4. 提交并打 tag：`git tag -a vX.Y.Z -m "..."`
5. 推送（含 tag）：`git push origin main --tags`
6. npm 渠道（主渠道，版本可被插件管理检测）——**由维护者手动执行**：
   ```sh
   npm whoami            # 首次：npm login
   npm publish           # prepack 自动跑 check
   # 首发显式 --access public 可省（package.json publishConfig 已声明）
   ```
   发布后确认 npmmirror 同步：`npm view dsh-kylin-vibe version`（同步通常 10 分钟内）
7. GitHub Release 页面：`node scripts/create-github-releases.mjs`
   （把 `release/vX.Y.Z.md` 发布为对应 tag 的 Release 页面；幂等可重跑；需 gh CLI 已登录）
8. 镜像仓对账：`node scripts/sync-to-dsh-plugins.mjs && cd ../dsh-plugins && git add -A && git commit -m "sync dsh-kylin-vibe vX.Y.Z" && git push`
   再回本仓 `node scripts/sync-to-dsh-plugins.mjs --check` 零差异
9. 双入口对账：npm / GitHub / dsh-plugins 三个安装源包内容一致（files 白名单 + `package.json` 为准）
   ——**镜像目录必须含 `package.json`**：`files` 里从不写它（npm 打包自动带上），
   但镜像目录是按路径安装的，缺 manifest 时 pnpm 会装成 0.0.0 空壳、插件加载不起来
   （automation v0.3.1 同款教训）。装完可验：`pnpm add <镜像目录>` 后
   `node_modules/dsh-kylin-vibe/package.json` 存在且 `dsh.bundle.patch` / `exports` 齐全。

## 双引擎发版检查单（v0.1.0 实测基线）

| 检查项 | dsh | QiLin |
|---|---|---|
| manifest 通道 | `dsh.bundle.patch` / `dsh.client` | `qilin.bundle.patch` / `qilin.client`（同一份产物） |
| 工具面（只读三工具往返 + 证据引用） | ✅ p0headless headless agent | ✅ QiLin 3.0.7 `--profile <p> headless` |
| 审批 fail-closed（headless 自动拒绝写操作） | ✅ | ✅ |
| Web 面板（建库/索引/浏览/抽查） | ✅ 真实宿主浏览器 | 面板 client 面未逐一评估（同 bundle 交付） |
| 面板双语自适应 | ✅ 引擎语言切换实测 | 同 bundle（locale 服务同源） |

QiLin 侧冒烟要点（复现）：插件须装进 **profile 私有**
`~/.qilin/profiles/<name>/node_modules`（共享 `profiles/node_modules` 为安装
保留区，bundle 层包放那里激活直接失败）；运行需 QiLin 3.0.0+（dsh 兼容层）。
headless 冒烟：`qilin --profile <p> headless "…调用 graphrag_status / graphrag_query…"`
——**必须显式 `--profile`**，裸 `headless` 启动的是缺省 headless profile（无本插件）。

## 安装渠道

```sh
# npm registry（推荐：版本检测 + 手动更新）
dsh plugin --profile web add dsh-kylin-vibe
qilin plugin --profile <name> add dsh-kylin-vibe

# GitHub 直装
dsh plugin --profile web add github:kkutysllb/dsh-kylin-vibe#v0.1.0
qilin plugin --profile <name> add github:kkutysllb/dsh-kylin-vibe#v0.1.0

# dsh-plugins 镜像仓子目录（pnpm 路径安装）
git clone git@github.com:kkutysllb/dsh-plugins.git
dsh plugin --profile web add ./dsh-plugins/dsh-kylin-vibe
```

安装生效：KCoder / QiLin 桌面端经插件管理安装/更新后由 profile HMR 就地重载，**无需重启 app**（v0.1.5 起；此前 RPC 通道会缺席到重启，面板报 `transport failure … HTTP 405`）；命令行装进**另一个**正在运行的进程（如 `dsh web`）时没有跨进程热装通道，仍需重启该进程。
