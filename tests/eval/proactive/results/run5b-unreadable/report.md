# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T03:27:55.086Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run5b-unreadable
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 10316.7 / 1210.4 / 35756.8 | 6854.2 (p50 5751, p95 21208) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 50% | 100% | 100% | 100% | 0% | 4294.8 / 1175.7 / 21900.8 | 6192.8 (p50 6400, p95 14842) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 11342.4 / 1389.9 / 45811.2 | 7038.6 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9291 / 1030.8 / 25702.4 | 6669.7 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 395.2 / 100.2 / 15078.4 | 2138.1 |
| evidencens | relation | 10 | 100% | 100% | 70% | 70% | 100% | 100% | 0% | 100% | 5993.9 / 1348.7 / 26547.2 | 6750.5 |
| evidencens | global | 10 | 100% | 100% | 30% | 30% | 100% | 100% | 0% | 100% | 2595.6 / 1002.6 / 17254.4 | 5635.1 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 388 / 121.6 / 14284.8 | 2285.1 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8382ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 8376ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10497ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 7776ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4812ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 8145ms |
| A04 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 10270ms | ✓ / graphrag_graph / inj / 4 / 8297ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6961ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 7122ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5568ms | ✓ / graphrag_graph+graphrag_status+graphrag_query / inj / 4 / 9329ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6902ms | ✓ / - / inj / 4 / 3534ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7588ms | ✓ / - / inj / 4 / 3248ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5751ms | ✓ / - / inj / 4 / 5260ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 3655ms | ✓ / graphrag_query / inj / 4 / 6418ms |
| B01 | global | ✓ / graphrag_query / - / 0 / 8586ms | ✓ / - / inj / 4 / 3595ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3929ms | ✓ / - / inj / 4 / 3803ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4432ms | ✓ / - / inj / 4 / 6400ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6346ms | ✓ / - / inj / 4 / 3100ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4408ms | ✓ / - / inj / 4 / 2478ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3743ms | ✓ / graphrag_query / inj / 4 / 5875ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4140ms | ✓ / graphrag_query / inj / 4 / 3852ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4761ms | ✓ / - / inj / 4 / 7734ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 21208ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 14842ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5144ms | ✓ / - / inj / 4 / 4672ms |
| N01 | negative | ✓ / - / - / 0 / 2229ms | ✓ / - / - / 0 / 2116ms |
| N02 | negative | ✓ / - / - / 0 / 2589ms | ✓ / - / - / 0 / 2987ms |
| N03 | negative | ✓ / - / - / 0 / 1908ms | ✓ / - / - / 0 / 2238ms |
| N04 | negative | ✓ / - / - / 0 / 2742ms | ✓ / - / - / 0 / 3216ms |
| N05 | negative | ✓ / - / - / 0 / 2792ms | ✓ / - / - / 0 / 3529ms |
| N06 | negative | ✓ / - / - / 0 / 2348ms | ✓ / - / - / 0 / 2188ms |
| N07 | negative | ✓ / - / - / 0 / 1813ms | ✓ / - / - / 0 / 2114ms |
| N08 | negative | ✓ / - / - / 0 / 1704ms | ✓ / - / - / 0 / 1598ms |
| N09 | negative | ✓ / - / - / 0 / 1649ms | ✓ / - / - / 0 / 1438ms |
| N10 | negative | ✓ / - / - / 0 / 1607ms | ✓ / - / - / 0 / 1427ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
