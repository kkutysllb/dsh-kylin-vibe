# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T03:15:06.809Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run4b-lighter
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, hintns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 90% | 0% | 10469.5 / 1145.4 / 37632 | 6739.7 (p50 6318, p95 13484) |
| hintns (v0.2 无Skill + 自动预检 hint) | 100% | 60% | 100% | 100% | 100% | 0% | 6096 / 1396.1 / 37318.4 | 7241.2 (p50 6794, p95 12010) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 50% | 100% | 100% | 100% | 0% | 4592.2 / 1314.4 / 37580.8 | 7088.1 (p50 6553, p95 13620) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 12404.4 / 1219 / 41958.4 | 6732.8 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8534.6 / 1071.8 / 33305.6 | 6746.6 |
| cardns | negative | 10 | 100% | 90% | 0% | 0% | 0% | 0% | 0% | 10% | 416.3 / 116.8 / 15065.6 | 2116.3 |
| hintns | relation | 10 | 100% | 100% | 80% | 70% | 100% | 100% | 0% | 100% | 7030.4 / 1371.4 / 35750.4 | 7083.6 |
| hintns | global | 10 | 100% | 100% | 80% | 50% | 100% | 100% | 0% | 100% | 5161.5 / 1420.7 / 38886.4 | 7398.7 |
| hintns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 395.9 / 119.2 / 15065.6 | 2044.5 |
| evidencens | relation | 10 | 100% | 100% | 70% | 70% | 100% | 100% | 0% | 100% | 6408.6 / 1453.6 / 40524.8 | 7552.2 |
| evidencens | global | 10 | 100% | 100% | 30% | 30% | 100% | 100% | 0% | 100% | 2775.8 / 1175.2 / 34636.8 | 6623.9 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 375.9 / 86.6 / 14297.6 | 2156.9 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | hintns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5154ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6191ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 7544ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7415ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6359ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 13620ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 8987ms | ✓ / - / inj / 4 / 8620ms | ✓ / graphrag_query / inj / 4 / 6553ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7535ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 7534ms | ✓ / - / inj / 4 / 11893ms |
| A05 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 3108ms | ✓ / - / inj / 4 / 5347ms | ✓ / - / inj / 4 / 7276ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6318ms | ✓ / graphrag_graph+graphrag_status / inj / 4 / 9201ms | ✓ / graphrag_graph / inj / 4 / 7188ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9175ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6794ms | ✓ / graphrag_query / inj / 4 / 6208ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5425ms | ✓ / graphrag_status / inj / 4 / 8435ms | ✓ / - / inj / 4 / 3115ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10753ms | ✓ / graphrag_query / inj / 4 / 6024ms | ✓ / graphrag_query / inj / 4 / 6371ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 3458ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 6331ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 5754ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 11921ms | ✓ / graphrag_status / inj / 4 / 8806ms | ✓ / - / inj / 4 / 3249ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4656ms | ✓ / graphrag_query / inj / 4 / 4843ms | ✓ / - / inj / 4 / 6486ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4601ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 5765ms | ✓ / - / inj / 4 / 3639ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3759ms | ✓ / graphrag_query / inj / 4 / 5752ms | ✓ / - / inj / 4 / 5036ms |
| B05 | global | ✓ / graphrag_query / - / 0 / 3991ms | ✓ / graphrag_query / inj / 4 / 6007ms | ✓ / - / inj / 4 / 5944ms |
| B06 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 8590ms | ✓ / graphrag_status / inj / 4 / 7873ms | ✓ / graphrag_query / inj / 4 / 9245ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4323ms | ✓ / graphrag_status / inj / 4 / 8110ms | ✓ / - / inj / 4 / 7011ms |
| B08 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 4840ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 9778ms | ✓ / graphrag_query / inj / 4 / 6690ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 13484ms | ✓ / - / inj / 4 / 12010ms | ✓ / graphrag_query / inj / 4 / 12742ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7301ms | ✓ / - / inj / 4 / 5043ms | ✓ / - / inj / 4 / 6197ms |
| N01 | negative | ✓ / - / - / 0 / 1947ms | ✓ / - / - / 0 / 1777ms | ✓ / - / - / 0 / 1728ms |
| N02 | negative | ✓ / - / - / 0 / 2469ms | ✓ / - / - / 0 / 1870ms | ✓ / - / - / 0 / 1877ms |
| N03 | negative | ✓ / - / - / 0 / 2108ms | ✓ / - / - / 0 / 1889ms | ✓ / - / - / 0 / 3376ms |
| N04 | negative | ✓ / - / - / 0 / 2573ms | ✓ / - / - / 0 / 2743ms | ✓ / - / - / 0 / 2971ms |
| N05 | negative | ✓ / - / - / 0 / 3119ms | ✓ / - / - / 0 / 2879ms | ✓ / - / - / 0 / 2764ms |
| N06 | negative | ✓ / - / - / 0 / 2707ms | ✓ / - / - / 0 / 2283ms | ✓ / - / - / 0 / 1902ms |
| N07 | negative | ✓ / - / - / 0 / 1880ms | ✓ / - / - / 0 / 2430ms | ✓ / - / - / 0 / 2085ms |
| N08 | negative | ✗ / - / - / 0 / 1509ms | ✓ / - / - / 0 / 1681ms | ✓ / - / - / 0 / 1665ms |
| N09 | negative | ✓ / - / - / 0 / 1397ms | ✓ / - / - / 0 / 1255ms | ✓ / - / - / 0 / 1296ms |
| N10 | negative | ✓ / - / - / 0 / 1454ms | ✓ / - / - / 0 / 1638ms | ✓ / - / - / 0 / 1905ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
