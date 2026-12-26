# 0308 · 默认自动预检档改为 evidence（拍板实施记录）

- 日期：2026-12-26
- 依据：用户确认 [0307 三场景复验报告](0307-默认evidence三场景复验报告.md) 的建议——在 confirm 后把无保存设置时的默认档从 `off` 改为 `evidence`。
- 状态：**已实施并重建 lib/**；版本仍 `0.2.0`（未发布版本）；未 commit / tag / npm publish；未覆盖本机桌面 profile 的已安装副本。

---

## 1. 生效语义（重要，含已有未设置用户）

| 情形 | 生效模式 |
|---|---|
| 没有 `<dataDir>/proactive.json`（从未保存过面板设置、也从未触发过有结果预检） | **evidence（新默认）** |
| `proactive.json` 有 `settings.mode = off / hint / evidence` | **原样保留用户选择**（含历史升级前保存的 off） |
| `proactive.json` 缺失或损坏，或文件里无有效 `settings.mode` | 回落配置 `proactiveMode`；未配置则 **evidence** |
| 显式配置 `proactiveMode: off`（`cordis.patch.yml` 的 provider 行），且没有已保存 settings | off |
| 某 KB 在 `disabledKbIds` 中（面板取消勾选） | 该 KB 恒为 off（仍可按 KB 关闭） |
| 面板点「关闭」 | 写入 `settings.mode: off`，持久化，之后升级/重启保持 off |

- **对所有没有 `proactive.json` 设置的已有安装（而不只是新装）默认都会变成 evidence**。旧默认下 `proactiveStateLoad` 读到 off 时不写文件，因此从未保存过设置的用户通常没有 `proactive.json`，升级后会进入新默认。若要关闭：面板点「关闭」（推荐），或在无保存 settings 时把配置行改为 `proactiveMode: off`。
- **删除 `proactive.json` 之后回到新的默认 evidence**，不再是 off。旧文档里「删文件恢复默认 off」已失效。
- 生效前提不变：只有 cwd 严格命中唯一 KB、有索引、命中意图、非显式提图谱/知识库、非精确 grep/小编辑、非子代理、非 user 来源以外等 guardrail 通过，才发起本地零 LLM `searchLocal` 并注入 evidence；**绝不自动 index/delete**。每次返回 2 段×420 字原文（evidence），按 KB 关闭仍有效。
- 面板三档顺序保持 `off → evidence（推荐）→ hint（轻量提示）`（0305/0306 复验）；新默认只是初始 `mode` 为 evidence，不改顺序。

---

## 2. 代码改动

| 文件 | 改动 |
|---|---|
| `src/core/proactive.ts` | `DEFAULT_PROACTIVE_MODE: ProactiveMode = 'evidence'`；`DEFAULT_PROACTIVE_SETTINGS` 自动变为 `{ mode: 'evidence', disabledKbIds: [] }`；文件头注释更新为 0307 拍板与 saved-settings 优先语义 |
| `src/provider.ts` | 无需改常量：`clampConfig` 的缺省（无效/未设 `proactiveMode`）与 `proactiveStateLoad` 的 fallback 都引用 `DEFAULT_PROACTIVE_MODE` / `normalizeProactiveSettings(..., this.config.proactiveMode)`；已保存 `settings.mode` 仍优先，`disabledKbIds` 逻辑不变 |
| `src/client/locales.ts` | `proactiveDesc` zh/en 改为「默认开启附证据（推荐）…可切回关闭/轻量提示、按 KB 关闭；已保存设置/关闭优先」；`proactiveNone` 改为「默认开启附证据；命中后显示本次条数，可在面板切换或关闭」 |
| `src/client/view.tsx`、`src/client/proactive-options.ts`、`src/tool.ts` | 仅注释同步新默认；面板顺序与渲染不变 |
| `cordis.patch.yml` | 注释由 `proactiveMode: off … 默认` 改为 `proactiveMode: evidence（缺省；无已保存 proactive.json 时）| off 关闭 | hint 轻量提示；已保存设置/单库关闭优先` |
| 未改 | `src/provider.ts` 预检门槛/搜索预算/注入格式、`src/tool.ts` pre-step、`src/client/proactive-options.ts` 顺序、Skill opt-in、RPC/协议、hint/evidence 文案、DEFAULT_PROACTIVE_MODE 以外的任何默认值 |

---

## 3. 测试与验证

- 更新断言（未新增 `test()` 计数，仍 255/255）：
  - `tests/core-router-proactive.test.ts`：`DEFAULT_PROACTIVE_SETTINGS = {mode:'evidence', disabledKbIds:[]}`；同时断言 `normalizeProactiveSettings(null,'off') → off`、saved `{mode:'off'}` 保留（显式 off 配置/已保存选择仍有效）。
  - `tests/provider-v02.test.ts`：新 provider 无文件默认 `evidence`；写入 `{mode:'off'}` 后新建 provider 仍为 off（**已保存 off 优先于新默认 evidence**）；后续显式设置 hint 跨实例持久化断言保留。
  - `tests/tool.test.ts`：原来的默认 off pre-step 用例改为「显式 `setup('off')` 档」，行为断言不变；hint/evidence 档与 guardrail 用例保持通过。
  - `tests/client.test.ts`：locales 断言 evidence 推荐标签、面板顺序不变、说明/空状态含「默认开启 / on by default / by default」等。
  - `scripts/smoke-plugin.mjs`：默认 `provider.proactiveStats().settings.mode === 'evidence'`。
- 已运行并全绿（2026-12-26）：
  - `pnpm check`：typecheck 0 error；**255/255 tests（53 suites）**；build 五 bundle（`lib/core/proactive.ts` 已打入 `lib/tool.js`、`lib/provider.js`，`lib/client.js` 已重建）；smoke `ALL CHECKS PASSED`。
  - 针对上述四组测试的定向运行 47/47 通过；`lib/` 已重建。
- **未重跑真实模型评测**：0307 的三场景/多模型数据是改默认前的对照实验（`cardns` 显式 off vs `evidencens`）；改默认不改变 evidence 注入本身与 off 档行为，只改变无保存设置时的初始选择。已有评测的复现方式见 `tests/eval/proactive/README.md`（runner 每题写 `proactive.json` 指定 mode，因此历史 arm 语义仍确定；新默认不会影响这些对照）。

---

## 4. 文档同步与回退

- 当前行为文档：`README.md` 状态/使用节与索引、`release/v0.2.0.md`（该版本未发布，补记默认变化）、`docs/03-plan/0303-v0.2实施记录与验收.md` 配置/档位/面板/验证行、`tests/eval/proactive/README.md`（新增 0308 与「历史评测默认 off、现默认 evidence」标注）。
- 历史报告 `0304/0305/0306/0307` 正文中的「默认 off / 待拍板」保留为当时快照；顶部或末尾加后续状态注记并链接本记录。
- 回退：把 `DEFAULT_PROACTIVE_MODE` 改回 `'off'`（需重新 build）即可恢复旧默认；单用户可立即在面板点「关闭」（写 `proactive.json`，以后保留）或在未设置时把 provider 配置 `proactiveMode: off`。**不要删除 `proactive.json` 作为关闭手段**（会回到 evidence 新默认）。
- 未 bump 版本、未 commit/tag/publish、未更新桌面 profile 已安装副本；版本发布前可把这些变更合并进 v0.2.0 说明。
