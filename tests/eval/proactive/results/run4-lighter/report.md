# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T03:11:51.196Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run4-lighter
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, hintns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 9609.8 / 1305.7 / 49523.2 | 7675 (p50 6563, p95 19818) |
| hintns (v0.2 无Skill + 自动预检 hint) | 100% | 30% | 100% | 100% | 100% | 0% | 4252.1 / 1553.3 / 44499.2 | 8089 (p50 7962, p95 11955) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 20% | 100% | 100% | 100% | 0% | 2993.9 / 1138 / 32774.4 | 6264.2 (p50 6085, p95 13955) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9263.5 / 1254.7 / 45900.8 | 6752.9 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9956 / 1356.7 / 53145.6 | 8597.1 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 383.4 / 167.5 / 14297.6 | 2301.8 |
| hintns | relation | 10 | 100% | 100% | 70% | 50% | 100% | 100% | 0% | 100% | 5717.2 / 1641.2 / 47180.8 | 8482.6 |
| hintns | global | 10 | 100% | 100% | 20% | 10% | 100% | 100% | 0% | 100% | 2787 / 1465.3 / 41817.6 | 7695.3 |
| hintns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 401.5 / 126.3 / 14310.4 | 2208.9 |
| evidencens | relation | 10 | 100% | 100% | 40% | 40% | 100% | 100% | 0% | 100% | 5067.3 / 1305.8 / 42483.2 | 7201.4 |
| evidencens | global | 10 | 100% | 100% | 0% | 0% | 100% | 100% | 0% | 100% | 920.5 / 970.2 / 23065.6 | 5326.9 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 379.6 / 111.7 / 14310.4 | 2143.5 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | hintns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|---|
| A01 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 5134ms | ✓ / - / inj / 4 / 10887ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 8765ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 14628ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 8759ms | ✓ / graphrag_graph / inj / 4 / 12324ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7719ms | ✓ / - / inj / 4 / 8986ms | ✓ / - / inj / 4 / 7820ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5093ms | ✓ / - / inj / 4 / 7527ms | ✓ / - / inj / 4 / 7613ms |
| A05 | relation | ✓ / graphrag_query / - / 0 / 3744ms | ✓ / graphrag_status / inj / 4 / 7962ms | ✓ / - / inj / 4 / 2662ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7584ms | ✓ / graphrag_graph+graphrag_status+graphrag_query / inj / 4 / 7680ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 7513ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 4762ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 5738ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 8961ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6343ms | ✓ / graphrag_status / inj / 4 / 10639ms | ✓ / - / inj / 4 / 6085ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5340ms | ✓ / graphrag_status+graphrag_graph / inj / 4 / 9405ms | ✓ / - / inj / 4 / 5339ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7182ms | ✓ / graphrag_status+graphrag_graph / inj / 4 / 7243ms | ✓ / - / inj / 4 / 4932ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10932ms | ✓ / - / inj / 4 / 11644ms | ✓ / - / inj / 4 / 3173ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4859ms | ✓ / - / inj / 4 / 6248ms | ✓ / - / inj / 4 / 3237ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6394ms | ✓ / - / inj / 4 / 5932ms | ✓ / - / inj / 4 / 4225ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5763ms | ✓ / - / inj / 4 / 5547ms | ✓ / - / inj / 4 / 4341ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5229ms | ✓ / graphrag_status+graphrag_graph / inj / 4 / 8591ms | ✓ / - / inj / 4 / 2708ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10292ms | ✓ / - / inj / 4 / 8088ms | ✓ / - / inj / 4 / 6620ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7641ms | ✓ / graphrag_status / inj / 4 / 6569ms | ✓ / - / inj / 4 / 3575ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8480ms | ✓ / - / inj / 4 / 6964ms | ✓ / - / inj / 4 / 6617ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 19818ms | ✓ / - / inj / 4 / 11955ms | ✓ / - / inj / 4 / 13955ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6563ms | ✓ / - / inj / 4 / 5415ms | ✓ / - / inj / 4 / 4818ms |
| N01 | negative | ✓ / - / - / 0 / 2251ms | ✓ / - / - / 0 / 3209ms | ✓ / - / - / 0 / 1815ms |
| N02 | negative | ✓ / - / - / 0 / 2062ms | ✓ / - / - / 0 / 1830ms | ✓ / - / - / 0 / 1789ms |
| N03 | negative | ✓ / - / - / 0 / 1938ms | ✓ / - / - / 0 / 1934ms | ✓ / - / - / 0 / 2766ms |
| N04 | negative | ✓ / - / - / 0 / 2851ms | ✓ / - / - / 0 / 3035ms | ✓ / - / - / 0 / 2308ms |
| N05 | negative | ✓ / - / - / 0 / 4740ms | ✓ / - / - / 0 / 2953ms | ✓ / - / - / 0 / 3241ms |
| N06 | negative | ✓ / - / - / 0 / 2254ms | ✓ / - / - / 0 / 2272ms | ✓ / - / - / 0 / 2064ms |
| N07 | negative | ✓ / - / - / 0 / 1873ms | ✓ / - / - / 0 / 2222ms | ✓ / - / - / 0 / 1919ms |
| N08 | negative | ✓ / - / - / 0 / 1450ms | ✓ / - / - / 0 / 1566ms | ✓ / - / - / 0 / 2069ms |
| N09 | negative | ✓ / - / - / 0 / 1571ms | ✓ / - / - / 0 / 1538ms | ✓ / - / - / 0 / 1756ms |
| N10 | negative | ✓ / - / - / 0 / 2028ms | ✓ / - / - / 0 / 1530ms | ✓ / - / - / 0 / 1708ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
