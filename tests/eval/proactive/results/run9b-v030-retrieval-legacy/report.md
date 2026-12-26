# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T05:53:51.716Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run9b-v030-retrieval-legacy
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 9808.9 / 1161.5 / 41272.9 | 6605.1 (p50 6058, p95 16875) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 35% | 100% | 100% | 100% | 0% | 4236.7 / 1263 / 35724.8 | 6546.9 (p50 6381, p95 15906) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10690.2 / 1171.1 / 40178.9 | 6199.6 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8927.6 / 1151.9 / 42366.8 | 7010.5 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 322.3 / 98.3 / 15667.2 | 1954.9 |
| evidencens | relation | 10 | 100% | 100% | 60% | 60% | 100% | 100% | 0% | 100% | 5770.4 / 1489.2 / 50534.4 | 7625 |
| evidencens | global | 10 | 100% | 100% | 10% | 10% | 100% | 100% | 0% | 100% | 2703 / 1036.8 / 20915.2 | 5468.7 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 0% | 377.1 / 105.9 / 17318.4 | 2210.8 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10672ms | ✓ / graphrag_graph / inj / 4 / 10009ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7883ms | ✓ / graphrag_graph / inj / 4 / 13243ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 3275ms | ✓ / - / inj / 4 / 8485ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 9607ms | ✓ / graphrag_graph / inj / 4 / 8051ms |
| A05 | relation | ✓ / graphrag_query / - / 0 / 3813ms | ✓ / - / inj / 4 / 5538ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4303ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 7484ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 4677ms | ✓ / - / inj / 4 / 2662ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6783ms | ✓ / graphrag_query / inj / 4 / 8474ms |
| A09 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 4604ms | ✓ / - / inj / 4 / 6381ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6379ms | ✓ / graphrag_query / inj / 4 / 5923ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 9641ms | ✓ / - / inj / 4 / 2424ms |
| B02 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 6782ms | ✓ / - / inj / 4 / 3452ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4339ms | ✓ / - / inj / 4 / 2658ms |
| B04 | global | ✓ / graphrag_query / - / 0 / 5505ms | ✓ / - / inj / 4 / 5213ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6058ms | ✓ / - / inj / 4 / 2139ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3000ms | ✓ / - / inj / 4 / 10004ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4551ms | ✓ / - / inj / 4 / 3068ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4983ms | ✓ / - / inj / 4 / 7260ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 16875ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 15906ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8371ms | ✓ / - / inj / 4 / 2563ms |
| N01 | negative | ✓ / - / - / 0 / 1862ms | ✓ / - / - / 0 / 2012ms |
| N02 | negative | ✓ / - / - / 0 / 1768ms | ✓ / - / - / 0 / 2442ms |
| N03 | negative | ✓ / - / - / 0 / 1947ms | ✓ / - / - / 0 / 2609ms |
| N04 | negative | ✓ / - / - / 0 / 2482ms | ✓ / - / - / 0 / 2688ms |
| N05 | negative | ✓ / - / - / 0 / 3024ms | ✓ / - / - / 0 / 2864ms |
| N06 | negative | ✓ / - / - / 0 / 2743ms | ✓ / - / - / 0 / 2550ms |
| N07 | negative | ✓ / - / - / 0 / 1766ms | ✓ / - / - / 0 / 2564ms |
| N08 | negative | ✓ / - / - / 0 / 1375ms | ✓ / - / - / 0 / 1501ms |
| N09 | negative | ✓ / - / - / 0 / 1281ms | ✓ / - / - / 0 / 1566ms |
| N10 | negative | ✓ / - / - / 0 / 1301ms | ✓ / - / - / 0 / 1312ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
