# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:23:24.941Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run2
- 任务：30（relation 10 / global 10 / negative 10）；arm：base, card, hint, evidence

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| base (v0.1.11 旧公告（baseline）) | 100% | 100% | 0% | 100% | 100% | 0% | 9425.5 / 1346.3 / 44960 | 7823.9 (p50 8449, p95 14054) |
| card (v0.2 触发卡+Skill+auto（off）) | 100% | 100% | 0% | 100% | 100% | 0% | 10715.5 / 1325.9 / 47718.4 | 7696.3 (p50 7385, p95 14954) |
| hint (v0.2 + 自动预检 hint) | 100% | 100% | 100% | 100% | 100% | 0% | 11076.6 / 1247.5 / 40032 | 7123.1 (p50 7328, p95 11516) |
| evidence (v0.2 + 自动预检 evidence) | 100% | 100% | 100% | 100% | 100% | 0% | 11388.6 / 1514.7 / 69599.8 | 8987.6 (p50 9520, p95 19755) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| base | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8627 / 1489.4 / 52467.2 | 7767.3 |
| base | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10223.9 / 1203.1 / 37452.8 | 7880.5 |
| base | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 30% | 389.6 / 111.9 / 15795.2 | 1979.7 |
| card | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 12086.5 / 1491 / 58470.4 | 8237.1 |
| card | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9344.5 / 1160.8 / 36966.4 | 7155.5 |
| card | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 370.4 / 125.3 / 15552 | 1936.1 |
| hint | relation | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 11962.3 / 1470.6 / 52608 | 7986.6 |
| hint | global | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 10190.9 / 1024.4 / 27456 | 6259.5 |
| hint | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 403.5 / 182.7 / 16332.8 | 2220.5 |
| evidence | relation | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 11794.4 / 1640.2 / 75007.6 | 8911.3 |
| evidence | global | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 10982.7 / 1389.1 / 64192 | 9063.9 |
| evidence | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 349.4 / 125.9 / 14758.4 | 2081.7 |

## 逐题结果

| task | bucket | base 正确/调用/预检/条数/ms | card 正确/调用/预检/条数/ms | hint 正确/调用/预检/条数/ms | evidence 正确/调用/预检/条数/ms |
|---|---|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6211ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6696ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 8728ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 6891ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 11121ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / - / 0 / 12685ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 9426ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 11922ms |
| A03 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 4254ms | ✓ / graphrag_status+graphrag_query / - / 0 / 8408ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 6331ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 8091ms |
| A04 | relation | ✓ / graphrag_query / - / 0 / 9336ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9383ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 9568ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 13388ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 3887ms | ✓ / graphrag_status+graphrag_query / - / 0 / 6216ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 7911ms | ✓ / graphrag_query / inj / 4 / 5521ms |
| A06 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 8831ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8383ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 7908ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 10427ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6374ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6457ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 9564ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 10199ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 8449ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10010ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 7653ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 6942ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 14054ms | ✓ / graphrag_status+graphrag_query / - / 0 / 6748ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 5938ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 11190ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5156ms | ✓ / graphrag_status+graphrag_query / - / 0 / 7385ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 6839ms | ✓ / graphrag_query / inj / 4 / 4542ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 9230ms | ✓ / graphrag_status+graphrag_query / - / 0 / 9607ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 9451ms | ✓ / graphrag_query / inj / 4 / 12761ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5145ms | ✓ / graphrag_status+graphrag_query / - / 0 / 4765ms | ✓ / graphrag_query / inj / 4 / 4771ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 9520ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 11950ms | ✓ / graphrag_status+graphrag_query / - / 0 / 6203ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 6348ms | ✓ / graphrag_query / inj / 4 / 4173ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3877ms | ✓ / graphrag_status+graphrag_query / - / 0 / 4540ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 4722ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 7275ms |
| B05 | global | ✓ / graphrag_query / - / 0 / 5040ms | ✓ / graphrag_status+graphrag_query / - / 0 / 4491ms | ✓ / graphrag_query / inj / 4 / 3213ms | ✓ / graphrag_query / inj / 4 / 3372ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 9381ms | ✓ / graphrag_query+graphrag_status / - / 0 / 7599ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 7328ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 11332ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5485ms | ✓ / graphrag_status+graphrag_query / - / 0 / 6160ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 4128ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 6689ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6318ms | ✓ / graphrag_status+graphrag_query / - / 0 / 7645ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 5766ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 9987ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 12590ms | ✓ / graphrag_status+graphrag_query / - / 0 / 14954ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 11516ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 19755ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 9789ms | ✓ / graphrag_status+graphrag_query / - / 0 / 5591ms | ✓ / graphrag_query / inj / 4 / 5352ms | ✓ / graphrag_query / inj / 4 / 5775ms |
| N01 | negative | ✓ / - / - / 0 / 2265ms | ✓ / - / - / 0 / 1718ms | ✓ / - / - / 0 / 1608ms | ✓ / - / - / 0 / 2037ms |
| N02 | negative | ✓ / - / - / 0 / 1799ms | ✓ / - / - / 0 / 1596ms | ✓ / - / - / 0 / 1784ms | ✓ / - / - / 0 / 1926ms |
| N03 | negative | ✓ / - / - / 0 / 1734ms | ✓ / - / - / 0 / 1920ms | ✓ / - / - / 0 / 2080ms | ✓ / - / - / 0 / 1939ms |
| N04 | negative | ✓ / - / - / 0 / 2931ms | ✓ / - / - / 0 / 2498ms | ✓ / - / - / 0 / 2448ms | ✓ / - / - / 0 / 2579ms |
| N05 | negative | ✓ / - / - / 0 / 2371ms | ✓ / - / - / 0 / 2626ms | ✓ / - / - / 0 / 5173ms | ✓ / - / - / 0 / 4828ms |
| N06 | negative | ✓ / - / - / 0 / 1881ms | ✓ / - / - / 0 / 1776ms | ✓ / - / - / 0 / 2601ms | ✓ / - / - / 0 / 1820ms |
| N07 | negative | ✓ / - / - / 0 / 2303ms | ✓ / - / - / 0 / 2485ms | ✓ / - / - / 0 / 2706ms | ✓ / - / - / 0 / 2006ms |
| N08 | negative | ✓ / - / - / 0 / 1528ms | ✓ / - / - / 0 / 1799ms | ✓ / - / - / 0 / 1224ms | ✓ / - / - / 0 / 1324ms |
| N09 | negative | ✓ / - / - / 0 / 1419ms | ✓ / - / - / 0 / 1467ms | ✓ / - / - / 0 / 1347ms | ✓ / - / - / 0 / 1235ms |
| N10 | negative | ✓ / - / - / 0 / 1566ms | ✓ / - / - / 0 / 1476ms | ✓ / - / - / 0 / 1234ms | ✓ / - / - / 0 / 1123ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
