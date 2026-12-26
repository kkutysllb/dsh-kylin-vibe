# v0.2 自动预检 30 题 A/B 评测资产

本目录是「dsh-kylin-vibe v0.2 触达层」的真实模型 30 题四臂（+ Skill/自动预检消融）评测：用隔离的 DSH headless profile 加载 v0.2 或 v0.1.11 插件，DeepSeek 真实 API（非 oracle），read-only、approval-policy=never。

> **重要（评测后代码已变）**：`results/run1`、`run2`、`run2-cardns*`、`run2-pushns` 的 360 次运行采于 2026-12-26 **修改前**（runtime Skill 默认注册、旧注入文案）；`results/run3-newcopy`、`run3b-newcopy` 是**新默认 + 只给位置的旧 hint 文案**复测（0305）；`results/run4-lighter`、`run4b-lighter` 是**新默认 + hint 带 1 段 ≤280 字原文摘要的 lighter evidence**复测（各 3 臂 × 30 题 × 2 = 180 次；见 [0306 lighter evidence 复测报告](../../../docs/03-plan/0306-lighter-evidence复测报告.md)）。随后已实施：`ToolConfig.playbookSkill` 默认 false（显式 true 才注册 `graphrag-playbook`）；`buildProactiveMessage` 的 hint/evidence 改为「已取回证据可直接引用/定位、无需重复查询」且不再出现检索工具名或回查引导（详见 0304 §8 与 0303）。**用当前 `lib/` 复跑旧 arm 名不等价于 run2 原实验**：`card`/`hint`/`evidence` 与 `cardns`/`hintns`/`evidencens` 都默认不暴露 Skill。要复现 run2 的「带 Skill」面，需在隔离 home 的 `cordis.patch.yml` 对 `graphrag-tools` 显式加 `playbookSkill: true`；复测新文案直接跑 `cardns,hintns,evidencens` 即可。

- 报告：[0304 v0.2 自动预检评测报告](../../../docs/03-plan/0304-v0.2主动预检评测报告.md)、[0305 新文案复测报告](../../../docs/03-plan/0305-新文案复测报告.md)、[0306 lighter evidence 复测报告](../../../docs/03-plan/0306-lighter-evidence复测报告.md)、[0307 默认 evidence 三场景复验报告](../../../docs/03-plan/0307-默认evidence三场景复验报告.md)
- 数据集：[tasks.json](tasks.json)（30 题：relation 10 / global 10 / negative 10；语料在 [kbroot](kbroot)）
- 索引脚本：[index-corpus.ts](index-corpus.ts)（真实 DeepSeek 文档抽取 + TS 确定性结构边，hybrid）
- 评测执行器：[run-eval.ts](run-eval.ts)
- 结果目录：[results/](results)（修改前：run1 / run2 / run2-cardns 与 run2-cardns2 / run2-pushns / pilot-2；新默认+旧 hint 无摘要：run3-newcopy、run3b-newcopy；lighter evidence（hint ≤280 字摘要）：run4-lighter、run4b-lighter；**0307 三场景复验：run5a-unreadable / run5b-unreadable（docs/repo chmod 000，跑完恢复）、run6-noisy / run6b-noisy（project 临时 139 个噪声文件，跑完清理）、run7-v4pro（--patch 切 deepseek-v4-pro，1 重复）**；每目录含 runs.json、summary.json、report.md、raw/ 逐题 JSONL）

## 前置环境

- DSH 0.3.0-rc.5（Electron App 内置 CLI）：需要 `DSH_NODE_EXECUTABLE`、`DSH_INSTALL_DIR`（本会话已注入；其他 shell 可显式导出）。
- 模型：DeepSeek API，`DEEPSEEK_API_KEY`（本评测从桌面进程 env 读取同名变量；**不要打印或提交密钥**）。
- 隔离 home（不碰用户桌面 profile）：
  - `.research/eval-home-v02`：当前工作区 v0.2.0（link）
  - `.research/eval-home-base`：v0.1.11（HEAD detached worktree 的 link + 同一份 graphrag 数据）
  - `.research/eval-home-card` / `cardns` / `hint` / `evidence` / `hintns` / `evidencens`

## 复现步骤（概要）

```sh
# 1) 基线源码（v0.1.11 = 本次评测时的 HEAD）
git worktree add --detach /tmp/dsh-kylin-base-011 HEAD
ln -s "$PWD/node_modules" /tmp/dsh-kylin-base-011/node_modules

# 2) 初始化隔离 profile 并安装 link 插件（DSH 用 Electron 运行内置 bin.js）
DSH_HOME=$PWD/.research/eval-home-v02 ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" "$DSH_INSTALL_DIR/lib/bin.js" --profile headless --help
DSH_HOME=$PWD/.research/eval-home-v02 ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" "$DSH_INSTALL_DIR/lib/bin.js" plugin --profile headless add link:"$PWD"
# base home 同理，link 指向 /tmp/dsh-kylin-base-011

# 3) 真实模型索引语料（写 .research/eval-home-v02/graphrag）
DEEPSEEK_API_KEY=... npx tsx tests/eval/proactive/index-corpus.ts "$PWD/.research/eval-home-v02/graphrag"

# 4) 生成各臂 home（复制 v02 home + graphrag；base 拷贝 graphrag；cardns/hintns/evidencens 在 profile 的 cordis.patch.yml 对 tool-skill 行配置 excludedSkills:[graphrag-playbook]）
# 5) 运行（arm 间并行、arm 内串行；每次运行前重置该臂 graphrag/proactive.json，略）
DEEPSEEK_API_KEY=... npx tsx tests/eval/proactive/run-eval.ts --out tests/eval/proactive/results/run2
DEEPSEEK_API_KEY=... npx tsx tests/eval/proactive/run-eval.ts --arms cardns --out tests/eval/proactive/results/run2-cardns
DEEPSEEK_API_KEY=... npx tsx tests/eval/proactive/run-eval.ts --arms hintns,evidencens --out tests/eval/proactive/results/run2-pushns
```

`run-eval.ts` 的选项：`--arms base,card,cardns,hint,evidence,hintns,evidencens`、`--only A01,B01,N01`、`--limit N`、`--pilot`（3 题）、`--out <dir>`、`--patch <yml>`（传给 DSH launcher 的额外 profile overlay；summary.meta.patch 记录）。

## 0307 三场景复跑备注

- **不可读语料**：运行前 `chmod -R 000 tests/eval/proactive/kbroot/docs tests/eval/proactive/kbroot/repo`，验证 `cat` 失败；结束后 `chmod -R u+rwX,go+rX` 恢复并确认可读（当前权限已恢复 755/644）。
- **噪声工作区**：曾临时在 `project/` 下生成 `logs/`（.log）、`build/`（.js/.map）、`backups/`（.bak）共 139 个文件，均为 scanner 默认排除项；原 `config.yaml`、`README.md`、`logger.ts` 的 sha256 前后一致；已清理，当前只剩原 3 文件。
- **多模型**：`--patch .research/eval-patches/v4pro.yml`（内容：`- id: agent-default-model` / `config: {provider: deepseek-official, model: deepseek-v4-pro}`）。同 provider 两个模型，不是跨厂商。
- 三场景结果与建议见 [0307 报告](../../../docs/03-plan/0307-默认evidence三场景复验报告.md)；**用户确认后默认档已于 0308 改为 evidence**（仅无已保存 `proactive.json` 设置时；显式 off/已保存 off/取消勾选 KB 仍生效；`lib/` 已重建）；本目录历史 arm（如 cardns）仍以 `proactive.json` 显式重置 mode，不受新默认影响。

## 解读口径（与报告的差异说明）

- `correct`：终极回答命中 `facts` 关键词组数 ≥ `minFacts`（纯文本匹配，无 LLM 裁判；原始 final 文本全部保留，可人工复核）。
- `evidenceToolCalled`：模型调用了 `graphrag_query` 或 `graphrag_graph`（任一即 true）。
- `autoAttempted` / `autoInjected` / `autoResults`：从每臂独立 `graphrag/proactive.json` 读取；`autoResults>0` 且 attempts>0 记注入。每次 run 前重置文件，运行后读取。
- `helpfulUse`：正例 `correct && (evidenceToolCalled || autoInjected)`。**由于本评测全臂 100% 正确且 100% 调用图谱工具，该指标饱和，不代表 push 有增益**。
- `disturbed`：负例 `graphToolCalled(any graphrag_*) || autoInjected`。
- token 来自 headless `--json` 的 `status step_end usage` 累加：`inputTokens` / `outputTokens` / `cacheReadTokens`（分别统计，不把缓存读按 1× 计）。
- 延时是整次 headless 进程墙钟（含启动、网络、模型推理），非纯推理时间。
- 已知边界：语料较小（16 文件，101 实体 / 130 关系 / 13 社区）；工作区 cwd 只含 project 子目录（docs/repo 在上级，但 read-only 的 fs 工具仍可用绝对路径/上级读取）；单模型（DeepSeek V4.1 Flash，默认路由）；每题单次采样；DeepSeek 服务端波动造成 token/时延均值跨 run 有约 5–10% 漂移。详见报告 §局限。
