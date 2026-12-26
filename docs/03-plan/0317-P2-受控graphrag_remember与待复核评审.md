# 0317 · P2 受控写入：graphrag_remember 与待复核笔记评审

- 日期：2026-12-26（Asia/Shanghai）
- 分支：`feat/remember`（worktree `dsh-kylin-vibe-wt-remember`，基线 ae50ea7）
- 状态：已实施，typecheck + 全量测试通过（280/280）
- 对应规划：docs/01-tech/0105 §「P2 受控写入 / 记忆」（Graphiti add_memory / Mem0 add / 官方 memory create_entities 对照）

## 1. 目标与边界

agent 在任务中得到的**已验证结论**此前无法写回知识库（只有面板可粘贴笔记）。本次新增可选工具 `graphrag_remember`，但坚持两条铁律：

1. **审批门**：与 `graphrag_index` / `graphrag_forget` 同一审批语义（ask / never 会话可操作拒绝 / `mutatingApproval:"allow"` 与 danger-full-access 预设放行）。
2. **受控落地**：写入先入 `memory_note` 待复核队列（pending），**绝不直接进图谱或检索**；用户在面板审核「合入 / 拒绝」后才生效——合入也不触发 LLM 抽取/归并/社区，不污染原文抽取。

## 2. 设计与实现

### 2.1 存储层（src/core/graphstore.ts，schema v3 → v4）

- 新表 `memory_note`：`id`(uuid)、`title`、`note`、`tags_json`、`evidence`、`source_ref`、`status`(pending/approved/rejected)、`created_at`、`reviewed_at`、`review_actor`、`review_reason`、`source_id`、`chunk_id`（审计闭环：谁在何时以何理由复核，合入后指到受控来源/chunk）。迁移 `CREATE TABLE IF NOT EXISTS` + `schema_version` 升 4，幂等。
- 状态机（`reviewMemoryNote`，单事务）：`pending → approved`（合入）或 `pending → rejected`；非 pending 一律 `NOTE_ALREADY_REVIEWED`，未知 id `NOTE_NOT_FOUND`。绝不重复合入。
- 合入表示：虚拟受控来源 `path = memory-note://<id>`，`source.state='note'`（新增终态），单 chunk 覆盖全文（start/end line 为真实行号）+ `chunk_fts` 一行。**不写 entity/relation/mention**，`source_derived` 不涉及——抽取/图谱零污染。
- `SourceState` 联动：`types.ts` 增加 `'note'`；`ingest.ts` 恢复扫描把 `note` 列为终态（不再打回 pending）；`scanner.ts` `diffAgainstIndex` 把 `memory-note://` 前缀来源排除出 removed 删除集（增量索引永不回收笔记）。

### 2.2 检索层（src/core/search.ts）

合入后的笔记 chunk 无实体 mention，`searchLocal` 原来会因「零种子」抛 NO_SEED。新增**纯 chunk-FTS 兜底**：无实体种子但 chunk FTS 有命中时证据直出（跳过实体/关系/PPR 层），chunk 证据仍带 path+lines，证据纪律不降级。未命中时 NO_SEED 行为不变。

### 2.3 Provider / RPC

- `LocalGraphRagProvider` 新增（`GraphRagProvider` 接口为**可选降级面**，旧 provider 不受影响）：
  - `rememberNote(target, {note,title,tags,evidence,sourceRef}, cwd?)`：校验/钳制（note 非空 ≤8000、title ≤120、tags ≤16×40、evidence ≤2000、sourceRef ≤400）后落 pending，返回 `{noteId, status:'pending', kb}`。
  - `listPendingNotes / approveNote / rejectNote / getMemoryNote`：按 KB 定位（复用 resolveKb 默认解析链）；视图 `MemoryNoteView` 含全部审计字段与合入后 `sourcePath`。
- RPC（src/rpc.ts）：`listPendingNotes` / `approveNote` / `rejectNote` 三端点，非法参数 INVALID，provider 未实现时 INVALID 降级提示（同 setProactive 先例）。

### 2.4 工具面（src/tool.ts）

- `graphrag_remember` 成为第 6 个工具；`MUTATING_TOOLS` 加入（size 2→3），审批 ask 文案注明「先入待复核队列，合入前不进检索/图谱」并摘录 note 前 80 字。
- never 会话拒绝文案（`noApprovalDenial`）为 remember 定制面板出路（管理页粘贴补充知识）与 `mutatingApproval` 预授权出路。
- execute 输出显式 `status:'pending'` + noteId + 状态说明；provider 缺 rememberNote 时报 NO_PROVIDER。

### 2.5 面板（src/client/*）

「知识管理」tab 顶部新增「待复核笔记」卡片：列出 pending（标题/正文/标签/依据/来源）+「合入 / 拒绝」按钮；成功通知区分已合入（可检索）与已拒绝（零写入），失败走 pushNotice；空状态文案；zh/en locale 键完全对齐（既有 locale 测试自动覆盖占位符一致性）。

## 3. 测试

- `tests/core-memorynote.test.ts`（6）：pending 检索隔离；approve 后 FTS/local 检索 + path/lines + state=note；状态机双错误码；reject 零写入；重开库迁移幂等（schema_version=4）；diff 不回收笔记来源。
- `tests/provider-memorynote.test.ts`（4）：remember→隔离（listKnowledge/query 均无）；approve→query(local) 命中且 entities 仍为原文抽取的 2 个（零污染断言）；reject/重复复核/未知 id；RPC 往返含非法参数与错误信封。
- `tests/tool.test.ts`：名册 6 工具、MUTATING_TOOLS=3、挂载数 6、新增 remember 审批门（ask/never 拒绝出路/allow 放行/未挂载不拦截）与 execute（非法参数、pending 输出）。
- 既有 `core-graphstore.test.ts` 两处 `schema_version` 断言 3→4（迁移语义不变，只升版本）。
- 结果：`pnpm run typecheck` 通过；`pnpm test` **280/280 通过**（原 270 + 新 10）；`pnpm run build` 通过（lib 未提交）。

## 4. 集成注意事项 / 已知限制

1. **面板合入是唯一合入通道**：工具只写 pending，模型不能自我审批。批量复核暂未做（逐条点击）。
2. **合入不触发重索引**：笔记 chunk 即刻可检索；但它不产生实体/关系，global（社区摘要）检索不到笔记内容——按「图谱只导航、原文举证」铁律这是有意为之。
3. `forget(graph)` 会清空全部来源含笔记来源（`memory_note.status` 仍为 approved 但 source_id 置 NULL）；按 KB 整图重置会同时失去已合入笔记正文以外的 chunk——正文仍在 memory_note 表，可查审计。
4. `memory-note://` 前缀是虚拟路径契约：scanner/ingest/evidenceText/面板来源清单均按前缀识别；若未来引入其它虚拟来源需同样接线。
5. 纯 FTS 兜底只在「零实体种子」时生效；有实体种子的查询中笔记 chunk 仍按 RRF/append 正常参与融合，优先级不特殊提升。
6. 工具公告（ANNOUNCEMENT ≤300 字）未加 remember 描述，靠工具 description + 审批卡告知；若实测模型不主动用，再评估公告或 playbook 措辞（保持触发卡恒定的缓存纪律）。
