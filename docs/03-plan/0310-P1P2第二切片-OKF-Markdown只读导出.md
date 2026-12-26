# 0310 · P1/P2 第二切片：OKF/Markdown 只读导出

> **后续（2026-12-26）**：第三切片 [0311 别名与合并审计管理](0311-P1P2第三切片-别名与合并审计管理.md) 已完成（schema v3、手动合并/撤销、别名增删、面板 tab）；自动 norm-name 拆分仍未做。

- 日期：2026-12-26
- 依据：用户确认继续 P1/P2；先做 0105 第 4 节的 **P2·OKF/Markdown 可携带导出**（低风险、只读、单向）。
- 状态：源码/测试/build/smoke 完成，**262/262 测试（56 suites）全绿**；`lib/` 已重建；版本仍 `0.2.0`，未 commit/tag/publish，未覆盖桌面 profile；**仍为五工具**（导出走面板/RPC/provider，不新增 agent 工具）。

---

## 1. 交付形态

### 1.1 文件树（每次导出一个独立快照目录）

```text
<outDir>/
  index.md                      # 总览、统计、实体/社区链接、限制/警告
  relations.md                  # 关系事实表（源/类型/目标/weight/confidence/excluded/证据）
  entities/<id>-<slug>.md       # 每实体一页
  communities/community-<id>.md # 每社区一页
```

- 默认目录：`<dataDir>/exports/okf-<kb-safe-stem>-<generatedAt>`；`exportOkf(..., { outDir })` 可指定目录（会 `resolve` 成绝对路径）。
- 文件名带实体/社区 ID，slug 仅用于可读性；生成路径拒绝绝对路径或 `..` 段（provider 侧二次校验）。
- **OKF 风格**（对齐 0105 §3.6）：纯 Markdown + YAML frontmatter、一概念一文件、无需运行时；frontmatter 值用 JSON 标量/flow 结构（JSON 是 YAML 子集）。

### 1.2 实体页 frontmatter 与正文

```yaml
---
okf_version: "0.3"
type: "entity"
kb: "<知识库名>"
id: "entity-<n>"
name: "<显示名>"
entity_type: "module"
aliases: ["..."]
degree: 3
community: "community-<id>"   # 或 null
confidence: null              # 实体无独立置信度；关系置信度见页内/事实表
validity: {"from":null,"to":null,"asOf":null,"status":"untracked (bi-temporal not implemented; do not treat as valid-time fact)"}
sources: [{"path":"docs/...","lines":"5-9"}]
generated_at: "<ISO>"
---
```

- 正文：概况（类型/规范化名/别名/社区/度数/有效期说明）、描述（标注二手）、当前关系（方向、对端链接、类型、`confidence`、`weight`、人工排除标记、前 3 条关系证据 path:lines）、来源列表与最多 3 段 chunk 摘要（每段截断 500 字）。无有效证据/描述时显式标注占位。
- `sources` 取该实体 mention 的 chunk，去重并最多 20 条（`path` + `startLine-endLine`）。实体页关系可能没有 mention 对应时仍通过关系证据列出。
- **有效期不伪造**：bi-temporal 尚未实现，`validity.from/to/asOf` 一律显式 `null` 且 `status=untracked`，并说明不能当有效时间事实；待 P1 时序落地后再填真实字段。

### 1.3 社区页

- frontmatter：`type:"community"`、`id:"community-<n>"`、`level/label/fingerprint/member_count`、`aliases: []`、`confidence: null`、`content_trust:"summary is LLM-generated secondary information"`、`validity`（同上）、`sources`（成员前 30 的 mention chunk 去重最多 20）、`generated_at`。
- 正文：**摘要明确标注 LLM 二手信息**（无摘要则占位）、摘要时间/指纹、全部成员实体链接（类型/度数）、来源 path:lines。不把摘要冒充原文引用。

### 1.4 事实表与索引

- `relations.md`：Markdown 表格 `id | 源实体 | 类型 | 目标实体 | weight | confidence | excluded | 证据(path:lines)`；实体名链接到实体页，`confidence < 0` 标 `excluded: yes`（未删除、但已人工排除）；证据最多 4 条 `relation_evidence` 引用。
- `index.md`：格式/只读快照/不同步说明、实体/关系/社区计数、全部实体与社区链接、`validity` 限制；空图谱时仅生成 `index.md` + `relations.md` 并在 index 带「图谱为空」警告；统计 `stats` 含 `entities/relations/communities/files/bytes`。

---

## 2. 实现与接线

| 层 | 改动 |
|---|---|
| `src/core/okf.ts`（新增） | 纯构建器 `buildOkfBundle(store, kbName, generatedAt)` → `OkfBundle {format:'okf-markdown-v1', kbName, generatedAt, files:[{path,content}], stats, warnings}`；sort 稳定；不写盘、不改图谱 |
| `src/core/graphstore.ts` | 新增 `aliasesOf(entityId)` 读 `entity_alias`（OKF 别名与后续别名检索/管理共用）；其余复用 `allEntities/allRelations/listCommunities/allSummaries/chunksForEntities/relationEvidence` |
| `src/core/types.ts` | `OkfExportOptions {outDir?, cwd?}`；`OkfExportResult {format,kbName,outDir,generatedAt,files,stats,note}` |
| `src/provider.ts` / `src/index.ts` | `LocalGraphRagProvider.exportOkf(target, opts)`：`resolveKb` → `buildOkfBundle` → 写 `outDir` 逐文件（`mkdirSync` 递归）→ 返回文件相对路径/字节与统计；`GraphRagProvider` 契约新增方法；测试 fake 补 stub |
| `src/rpc.ts` | 新增只读端点 `exportOkf`（`{id}` → `provider.exportOkf({id})`）；无审批门；执行中失败按既有 `fail` 返回 |
| `src/client/runtime.ts` / `protocol` 无新增类型（inline 结构） | `KbRuntime.exportOkf(id)`：调 RPC，成功 `pushNotice`「已导出 OKF/Markdown（n 个文件）：<outDir>」，失败提示错误 |
| `src/client/locales.ts` / `src/client/view.tsx` | 新增 zh/en 文案 `exportOkf`/`noticeOkfExported`/`noticeOkfExportFailed`；KB 卡操作区新增「导出 OKF / Export OKF」按钮（无索引文件或索引运行中时 disabled），任意 KB（含 config 托管）可导出；不弹确认（只读） |
| 工具面 | 不变（仍 `graphrag_query/graph_graph/graph_status/graph_index/graph_forget` 五工具）；agent 仍通过面板/其他方式导出；不改公告/预检/Skill |

- **只读语义**：导出不经过 `graphrag_forget`/索引，不修改 SQLite 图谱（测试对 `graphAll` 前后 JSON 断言）；仅向导出目录写文件。
- 默认不暴露 `outDir` 给面板 RPC（防止任意目录写入）；provider API 的 `outDir` 供测试/受控调用。

---

## 3. 测试与验证

- 新增 `tests/core-okf.test.ts`（2 用例）：
  - 用真实 `SqliteGraphStore` 构造 3 实体/1 关系/1 社区（含别名、描述、摘要、mention chunk）：断言文件数 6、`index.md`/`relations.md`/`entities/<id>-slug.md`/`communities/community-<id>.md`、frontmatter `type`、`aliases`、`confidence`、`validity` 全 null、`sources` path:lines、关系置信度 `0.90`/证据、社区摘要与 LLM 二手标注、空图谱仅 2 文件并带警告；断言 `store.counts()` 前后一致。
  - 空图谱：只 `index.md`/`relations.md`，警告与字节数。
- 扩展 `tests/provider-v02.test.ts`（+1 用例，共 7）：真实 `corpusOf()` 确定性抽取 + `LocalGraphRagProvider.index` 后调用 `exportOkf`：默认目录位于 `dataDir/exports`、文件存在、`stats` 与 `status.graph` 一致、`bytes` 等于文件汇总、实体/事实表/索引内容断言、`graphAll` 前后完全一致、自定义 `outDir` 生效。
- 扩展 `tests/rpc.test.ts`（既有用例内）：`exportOkf` 派发返回 `format/outDir`。
- 扩展 `tests/client.test.ts`（既有用例内）：`runtime.exportOkf('kb1')` 调 `exportOkf` 并 push 成功 notice；locales zh/en 键对齐保持通过。
- 全量验证（2026-12-26）：`pnpm check` typecheck 0 error、**262/262 tests（56 suites）**、build 五 bundle（`lib/tool.js/provider.js/rpc.js/index.d.ts` 等更新）、smoke `ALL CHECKS PASSED`；定向 `core-okf + provider-v02` 7/7 通过。没有新增真实模型调用（导出纯本地确定性）。

---

## 4. 限制与未做

- 仅**单向导出快照**：不回读/导入导出文件，不双向同步，修改 Markdown 不会影响图谱；每次导出生成新时间戳目录（相同时间毫秒极小概率碰撞则由文件覆盖；未做去重/清理旧导出）。
- `validity` 全为 null（bi-temporal 未实现）；别名目前只来自 `entity_alias`（抽取时展示名/规范化差异），**别名管理/merge-split 审计 UI 尚未做**；实体无独立置信度只能 null。
- 无 UI 目录选择/压缩包/ZIP 下载：文件写在服务端 `<dataDir>/exports/<...>`，面板提示路径；用户需到该目录取文件。大 KB 全量导出未分页/限流，文件多时同步写盘可能耗时；未做增量导出。
- 社区摘要若不完整/未生成仅占位；空库只生成警告目录，不抛错。
- 仍是未发布 `0.2.0` 工作区，未真机桌面/QiLin 验证、未 commit/tag/publish。

---

## 5. P1/P2 进度表（截至 0310）

| 项 | 状态 |
|---|---|
| P1 来源→衍生对象反查 / forget dry-run | 完成（0309） |
| P2 知识缺口分析工具化（`status detail="gaps"`） | 完成（0309） |
| P2 OKF/Markdown 只读导出 | **完成（本切片 0310）** |
| P1 bi-temporal 边有效期与 asOf | 未做（需 schema v3 + 抽取/检索适配） |
| P1 受影响社区增量重算 + 稳定社区身份 | 未做 |
| P1 chunk 节点入 PPR + 三元组过滤 + 种子别名扩展 | 未做（`entity_alias` 已供导出读取；别名种子扩展可在下一检索切片接上） |
| P1 可选类型层级 / KB 自定义 schema | 未做 |
| P2 多层级社区 + 动态选层/延迟摘要 | 未做 |
| P2 受控 `graphrag_remember`（审批/隔离/待复核面板） | 未做 |
| P0 余项：实体 merge/split 审计与别名管理面板 | 未做 |

下一建议：**P1 aliases 种子扩展 + chunk 节点入 PPR / 三元组过滤**（检索质量收益直接、可先做评测基准），或先补**别名/合并审计管理**；时序与增量社区仍按 0105 要求先准备全量重建兜底与评测门槛。
