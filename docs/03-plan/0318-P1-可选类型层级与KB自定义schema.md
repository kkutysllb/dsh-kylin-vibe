# 0318 · P1 实施记录：可选类型层级 / KB 级自定义 schema

- 日期：2026-12-26（Asia/Shanghai）
- 基线：ae50ea7（v0.2 + 0312/0313 检索改动）
- 分支：feat/custom-schema（独立 worktree dsh-kylin-vibe-wt-custom-schema）
- 对应调研：docs/01-tech/0105 §4 P1「可选类型层级 / KB 级自定义 schema」（Graphiti type hierarchies / Cognee OWL / KAG SPG 的克制版落地）

## 1. 目标与不做什么

目标：默认保持封闭 ENTITY_TYPES/RELATION_TYPES（旧行为/旧测试零改动兼容）；允许按 KB 配置扩展实体/关系类型（可带父类层级与说明），注入抽取提示词并扩大解析接受集；配置严格校验，非法明确返回 INVALID_SCHEMA。

明确不做（与 0105 判断一致）：不做强制本体推理；层级只用于提取归类（父类写进提示词帮模型选型）；不改全局 SQLite SCHEMA_VERSION（避免与 bi-temporal v4 冲突）；不做类型迁移/重写历史数据——历史图谱中的类型字符串只是文本，永久可读。

## 2. 数据模型与持久化

- 新文件 `src/core/schema.ts`：`SchemaTypeDef { name, parent?, description? }`、`KbSchema { version: 1, updatedAt, entityTypes[], relationTypes[] }`、`SchemaView`（抽取/解析链消费视图）、`SCHEMA_LIMITS`。
- 持久化位置：KB 注册表条目（kbs.json 的 KB 对象上挂可选 `schema` 字段）。**kbs.json version 仍为 1**：旧实现把该字段当普通 JSON 属性忽略，新实现读不到就是默认内置——双向兼容，无迁移。不触碰 SQLite。
- 读路径防御：`coerceKbSchema`——外部进程写入的非法/漂移配置回落 null（纯内置），永不因配置漂移崩查询/状态接口。

## 3. 严格校验（全部错误码 INVALID_SCHEMA）

- 顶层必须是对象；version 仅支持 1（显式其它值报错）。
- 类型名：`/^[a-z][a-z0-9_]*$/` 小写蛇形、长度 2–64；拒绝 `__proto__`/`constructor`/`prototype`（名称与 parent 都查，原型污染不可能透传）。
- 冲突：同侧重名、与内置集冲突（entity 对 ENTITY_TYPES、relation 对 RELATION_TYPES）、跨侧重名均拒绝。
- 层级：parent 必须存在于同侧集合（内置或自定义）；不能自指；自定义环检测（内置类型无 parent 恒为根）。
- 说明 ≤200 字符；单侧类型 ≤64；序列化整体 ≤64KB；两侧全空归一化为 null（等价无自定义）。

## 4. 类型系统与抽取链

- `EntityType`/`RelationType` 改为字面量联合 `| (string & {})`：内置补全与既有约束保留，自定义类型是合法字符串（编译安全 + 渲染/检索零改动透传）。
- `buildExtractionSystem(schema)` / `schemaPromptSection`：无自定义时**逐字节等于** EXTRACTION_SYSTEM（默认回归有测试锁住）；有自定义时在尾部追加「本库扩展类型」段（名称/父类/说明）。视觉抽取 VISION_SYSTEM 同款注入。
- `validateExtraction(raw, minConf, schema?)`：接受集 = 内置 ∪ 自定义（knownTypeSets）；越界条目照旧丢弃计数（dropped），全丢弃仍走 PARSE_FAILED 隔离语义。
- `extractChunk` / `extractImage` 的 opts 增加 `schema`；`IngestConfig.schema` 由 provider 在两条索引路径（index / indexBackground）从 `registry.schemaOf(kb.id)` 注入。

## 5. Provider / RPC / 工具面

- provider 新增 `getKbSchema(id)`（无配置 `{ schema: null }`）与 `setKbSchema(id, schema|null)`；GraphRagProvider 接口为可选方法（旧 provider 兼容），dts/index.d.ts 同步。
- RPC 端点 `getKbSchema` / `setKbSchema`（schema 传对象严格校验、传 null 清除、其它形态直接 INVALID_SCHEMA）；`snapshot` 每库带 `schema` 字段供面板展示。
- 工具面无需改动：检索/遍历/证据包/OKF/渲染一路按 string 透传自定义类型；merge/alias/forget 均不感知类型集，不受影响。

## 6. 面板（双语）

- KB 卡片新增「自定义 Schema / Custom Schema」按钮 → JSON 编辑器：打开时经 getKbSchema 预填（无配置给 `{entityTypes:[],relationTypes:[]}` 模板），客户端只做 JSON 语法预检，保存/清除走 RPC；结构校验失败把服务端 INVALID_SCHEMA 文案原样展示。
- locale：zh/en 各 10 键对齐（schemaEdit/schemaClose/schemaHint/schemaSave/schemaClear/schemaInvalidJson/schemaNotObject/noticeSchemaSaved/noticeSchemaSaveFailed）。

## 7. 测试（tests/core-schema.test.ts，16 例）+ 回归

- 校验边界：合法归一化 / 非对象与版本 / 名称正则与长度与保留字 / 三类冲突 / 层级（父类缺失、自指、双节点环、父类为内置合法）/ 说明长度 / 数量上限 / coerce 读防御 / knownTypeSets。
- 持久化：setSchema 落库重载可见、非法抛 INVALID_SCHEMA、null 清除、update 其它字段保留 schema、两侧全空归一化 null。
- 抽取链：默认 system 逐字节回归；自定义段注入（含父类/说明）；validateExtraction 缺 schema 拒收自定义、带 schema 内置+自定义都收；extractChunk 端到端 fake llm。
- E2E：setKbSchema → provider.index（fake llm 输出自定义类型）→ graphAll 实体带自定义 type → query local 证据包 entities/relations 携带自定义类型，quarantined=0。
- RPC：set 非法 INVALID_SCHEMA 信封、schema 非对象拒绝、set/get/snapshot/清除全链路。
- 全量：`pnpm typecheck` 通过；`pnpm test` 284 pass / 0 fail（含旧 268 例零改动回归）。

## 8. 集成注意事项 / 已知限制

1. **合并顺序**：本分支改了 `EntityType/RelationType` 为开放联合——若 bi-temporal v4 或其它并行分支对这两类做穷举 switch/`satisfies Record<EntityType,…>`，合并时需补 default 分支（typecheck 会直接暴露）。
2. kbs.json 由多进程共享（mtime 刷新已存在）；schema 写入走 KbRegistry.save 原子整写，读路径 coerce 兜底，外部手改坏数据不会崩面板。
3. schema 更新**不重建图谱**：只影响后续抽取；想让旧语料用新类型需重建（forgetGraph 或重索引不删实体类型，需全量重建）。
4. 层级是「提示词归类」不是推理：查询 entity 类型过滤（traverse 的 relationTypes 参数）不会自动展开父类命中子类；这是 0105 明确的克制范围。
5. RPC_BODY_LIMIT 1MB 足够任何合法 schema（64KB 上限）；超出大小限制由 validateKbSchema 报 INVALID_SCHEMA 而非 413。
6. config 托管 KB（managed=config）面板只读其它字段，但 schema 走独立端点未拦 `managed`：KbRegistry.update 对 config 库会拒绝（「配置托管的知识库请修改 cordis.patch.yml 配置」），因此 config 库 setSchema 会失败并返回该 INVALID 错误——行为符合托管语义。

## 9. 改动清单

- 新增：`src/core/schema.ts`、`tests/core-schema.test.ts`、本文档。
- 修改：src/core/{types,extractor,ingest,kb}.ts、src/provider.ts、src/rpc.ts、src/tool.ts（错误文案）、src/index.ts、src/dts/index.d.ts、src/client/{protocol,runtime,view,locales}.ts、scripts/gen-fixtures.ts（开放联合后 map 回退 `?? r`）。
- 未动：README、release/*、package.json version、SQLite DDL/SCHEMA_VERSION、lib/（未提交）。