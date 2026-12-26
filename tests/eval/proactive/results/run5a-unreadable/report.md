# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T03:25:25.891Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run5a-unreadable
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 10054.1 / 1175.8 / 34713.6 | 6429.2 (p50 5629, p95 16341) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 40% | 100% | 100% | 100% | 0% | 4288.9 / 1246.5 / 23040 | 6270.2 (p50 5144, p95 12464) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9661.6 / 1125.7 / 35788.8 | 5938.7 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10446.5 / 1225.9 / 33638.4 | 6919.7 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 397.4 / 116.7 / 14284.8 | 2021.6 |
| evidencens | relation | 10 | 100% | 100% | 70% | 70% | 100% | 100% | 0% | 100% | 7538.1 / 1503.6 / 31180.8 | 7455 |
| evidencens | global | 10 | 100% | 100% | 10% | 10% | 100% | 100% | 0% | 100% | 1039.7 / 989.3 / 14899.2 | 5085.4 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 388.8 / 121.2 / 14297.6 | 2000.2 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 4212ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 11168ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9440ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 11795ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4424ms | ✓ / graphrag_graph / inj / 4 / 8793ms |
| A04 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 8305ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 8027ms |
| A05 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 3809ms | ✓ / - / inj / 4 / 5144ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7560ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 10471ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5629ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 5117ms |
| A08 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 6629ms | ✓ / - / inj / 4 / 4302ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5482ms | ✓ / - / inj / 4 / 4271ms |
| A10 | relation | ✓ / graphrag_query / - / 0 / 3897ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 5462ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10796ms | ✓ / - / inj / 4 / 4220ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5476ms | ✓ / - / inj / 4 / 4291ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4457ms | ✓ / - / inj / 4 / 3230ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3471ms | ✓ / - / inj / 4 / 3417ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3178ms | ✓ / - / inj / 4 / 2829ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8546ms | ✓ / - / inj / 4 / 6546ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4762ms | ✓ / - / inj / 4 / 4373ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5874ms | ✓ / - / inj / 4 / 6379ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 16341ms | ✓ / graphrag_query / inj / 4 / 12464ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6296ms | ✓ / - / inj / 4 / 3105ms |
| N01 | negative | ✓ / - / - / 0 / 1894ms | ✓ / - / - / 0 / 1698ms |
| N02 | negative | ✓ / - / - / 0 / 1782ms | ✓ / - / - / 0 / 2263ms |
| N03 | negative | ✓ / - / - / 0 / 1904ms | ✓ / - / - / 0 / 2099ms |
| N04 | negative | ✓ / - / - / 0 / 2656ms | ✓ / - / - / 0 / 2613ms |
| N05 | negative | ✓ / - / - / 0 / 3166ms | ✓ / - / - / 0 / 2452ms |
| N06 | negative | ✓ / - / - / 0 / 2558ms | ✓ / - / - / 0 / 2036ms |
| N07 | negative | ✓ / - / - / 0 / 1983ms | ✓ / - / - / 0 / 2274ms |
| N08 | negative | ✓ / - / - / 0 / 1255ms | ✓ / - / - / 0 / 1567ms |
| N09 | negative | ✓ / - / - / 0 / 1616ms | ✓ / - / - / 0 / 1506ms |
| N10 | negative | ✓ / - / - / 0 / 1402ms | ✓ / - / - / 0 / 1494ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
