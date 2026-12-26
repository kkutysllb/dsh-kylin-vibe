# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:31:56.188Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run2-pushns
- 任务：30（relation 10 / global 10 / negative 10）；arm：hintns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| hintns (v0.2 无Skill + 自动预检 hint) | 100% | 100% | 100% | 100% | 100% | 0% | 11127.6 / 1214 / 44736 | 7331.7 (p50 6339, p95 15207) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 100% | 100% | 100% | 100% | 0% | 11565.8 / 1359.1 / 53926.4 | 7969.6 (p50 7262, p95 16028) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| hintns | relation | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 11857.4 / 1303.2 / 47052.8 | 6894.6 |
| hintns | global | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 10397.7 / 1124.7 / 42419.2 | 7768.8 |
| hintns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 400.4 / 142.9 / 14310.4 | 2012.7 |
| evidencens | relation | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 12252.8 / 1451.5 / 66944 | 8067.6 |
| evidencens | global | 10 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 10878.8 / 1266.7 / 40908.8 | 7871.6 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 397.5 / 116.9 / 14284.8 | 1917 |

## 逐题结果

| task | bucket | hintns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6810ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 6028ms |
| A02 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 13983ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 13663ms |
| A03 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6821ms | ✓ / graphrag_query / inj / 4 / 10032ms |
| A04 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 4251ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 8882ms |
| A05 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 3495ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6156ms |
| A06 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6303ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 7920ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 8890ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 6127ms |
| A08 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 8484ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6622ms |
| A09 | relation | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6218ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 8100ms |
| A10 | relation | ✓ / graphrag_query / inj / 4 / 3691ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 7146ms |
| B01 | global | ✓ / graphrag_query / inj / 4 / 12397ms | ✓ / graphrag_query / inj / 4 / 9275ms |
| B02 | global | ✓ / graphrag_query / inj / 4 / 6316ms | ✓ / graphrag_query / inj / 4 / 7339ms |
| B03 | global | ✓ / graphrag_query+graphrag_graph / inj / 4 / 4901ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 7262ms |
| B04 | global | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6266ms | ✓ / graphrag_query / inj / 4 / 5485ms |
| B05 | global | ✓ / graphrag_query / inj / 4 / 5228ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 5778ms |
| B06 | global | ✓ / graphrag_query / inj / 4 / 6339ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 10834ms |
| B07 | global | ✓ / graphrag_query / inj / 4 / 5101ms | ✓ / graphrag_query / inj / 4 / 5176ms |
| B08 | global | ✓ / graphrag_query+graphrag_status / inj / 4 / 8191ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 7135ms |
| B09 | global | ✓ / graphrag_query+graphrag_status / inj / 4 / 15207ms | ✓ / graphrag_query / inj / 4 / 16028ms |
| B10 | global | ✓ / graphrag_query / inj / 4 / 7742ms | ✓ / graphrag_query / inj / 4 / 4404ms |
| N01 | negative | ✓ / - / - / 0 / 1972ms | ✓ / - / - / 0 / 1841ms |
| N02 | negative | ✓ / - / - / 0 / 1874ms | ✓ / - / - / 0 / 1481ms |
| N03 | negative | ✓ / - / - / 0 / 1817ms | ✓ / - / - / 0 / 1732ms |
| N04 | negative | ✓ / - / - / 0 / 2423ms | ✓ / - / - / 0 / 2460ms |
| N05 | negative | ✓ / - / - / 0 / 3368ms | ✓ / - / - / 0 / 2765ms |
| N06 | negative | ✓ / - / - / 0 / 2234ms | ✓ / - / - / 0 / 2270ms |
| N07 | negative | ✓ / - / - / 0 / 1687ms | ✓ / - / - / 0 / 2183ms |
| N08 | negative | ✓ / - / - / 0 / 1318ms | ✓ / - / - / 0 / 1612ms |
| N09 | negative | ✓ / - / - / 0 / 2078ms | ✓ / - / - / 0 / 1396ms |
| N10 | negative | ✓ / - / - / 0 / 1356ms | ✓ / - / - / 0 / 1430ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
