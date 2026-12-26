# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T03:30:54.482Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run6-noisy
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 9240 / 1129.3 / 37817.6 | 6654.6 (p50 5828, p95 10984) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 25% | 100% | 100% | 100% | 0% | 3845.4 / 1240.7 / 39232 | 6593.6 (p50 5484, p95 15588) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10038.1 / 1336.2 / 51788.8 | 7331.6 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8441.9 / 922.4 / 23846.4 | 5977.6 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 388.8 / 106.9 / 14284.7 | 1984.3 |
| evidencens | relation | 10 | 100% | 100% | 50% | 50% | 100% | 100% | 0% | 100% | 6188.9 / 1355 / 49369.6 | 7143 |
| evidencens | global | 10 | 100% | 100% | 10% | 0% | 100% | 100% | 0% | 100% | 1501.9 / 1126.4 / 29094.4 | 6044.1 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 376.1 / 144.9 / 14361.6 | 2136.5 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 9435ms | ✓ / - / inj / 4 / 10268ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10984ms | ✓ / graphrag_graph / inj / 4 / 12143ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5828ms | ✓ / graphrag_query / inj / 4 / 7056ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9786ms | ✓ / - / inj / 4 / 3712ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 3966ms | ✓ / - / inj / 4 / 2963ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6607ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 7418ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5441ms | ✓ / - / inj / 4 / 2638ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7584ms | ✓ / - / inj / 4 / 3333ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9586ms | ✓ / graphrag_graph+graphrag_status / inj / 4 / 13240ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4099ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 8659ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10419ms | ✓ / - / inj / 4 / 10827ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4246ms | ✓ / - / inj / 4 / 3206ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4635ms | ✓ / - / inj / 4 / 4259ms |
| B04 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 4530ms | ✓ / - / inj / 4 / 2399ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4822ms | ✓ / - / inj / 4 / 2462ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4817ms | ✓ / - / inj / 4 / 9150ms |
| B07 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3037ms | ✓ / - / inj / 4 / 5484ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8547ms | ✓ / - / inj / 4 / 4324ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10854ms | ✓ / graphrag_status / inj / 4 / 15588ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3869ms | ✓ / - / inj / 4 / 2742ms |
| N01 | negative | ✓ / - / - / 0 / 2279ms | ✓ / - / - / 0 / 2148ms |
| N02 | negative | ✓ / - / - / 0 / 1620ms | ✓ / - / - / 0 / 2132ms |
| N03 | negative | ✓ / - / - / 0 / 1737ms | ✓ / - / - / 0 / 1747ms |
| N04 | negative | ✓ / - / - / 0 / 2729ms | ✓ / - / - / 0 / 2962ms |
| N05 | negative | ✓ / - / - / 0 / 3072ms | ✓ / - / - / 0 / 3214ms |
| N06 | negative | ✓ / - / - / 0 / 2064ms | ✓ / - / - / 0 / 2141ms |
| N07 | negative | ✓ / - / - / 0 / 2279ms | ✓ / - / - / 0 / 2492ms |
| N08 | negative | ✓ / - / - / 0 / 1399ms | ✓ / - / - / 0 / 1578ms |
| N09 | negative | ✓ / - / - / 0 / 1322ms | ✓ / - / - / 0 / 1692ms |
| N10 | negative | ✓ / - / - / 0 / 1342ms | ✓ / - / - / 0 / 1259ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
