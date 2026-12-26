# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:18:41.564Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run1
- 任务：30（relation 10 / global 10 / negative 10）；arm：base, card, hint, evidence

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| base (v0.1.11 旧公告（baseline）) | 100% | 100% | 0% | 100% | 100% | 0% | 9560.2 / 1346.5 / 49516.8 | 7898.9 (p50 8205, p95 16789) |
| card (v0.2 触发卡+Skill+auto（off）) | 100% | 100% | 0% | 100% | 100% | 0% | 11760.9 / 1506.7 / 60377.6 | 9071.3 (p50 8732, p95 21386) |
| hint (v0.2 + 自动预检 hint) | 100% | 100% | 80% | 100% | 100% | 0% | 11178.3 / 1377.2 / 52531.2 | 7825.9 (p50 6982, p95 13469) |
| evidence (v0.2 + 自动预检 evidence) | 100% | 100% | 80% | 100% | 100% | 0% | 11675.6 / 1510.3 / 62963.2 | 8584.1 (p50 7733, p95 15472) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| base | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8804.5 / 1429 / 52697.6 | 7397.4 |
| base | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10315.8 / 1263.9 / 46336 | 8400.4 |
| base | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 605 / 97 / 14771.2 | 1835.5 |
| card | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 11949.3 / 1530.3 / 69606.4 | 8335.4 |
| card | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 11572.4 / 1483.1 / 51148.8 | 9807.2 |
| card | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 372.4 / 140.7 / 15564.8 | 2135.6 |
| hint | relation | 10 | 100% | 100% | 100% | 100% | 90% | 100% | 0% | 100% | 12502.3 / 1458.2 / 53273.6 | 7618.3 |
| hint | global | 10 | 100% | 100% | 100% | 100% | 70% | 100% | 0% | 100% | 9854.3 / 1296.1 / 51788.8 | 8033.5 |
| hint | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 664.7 / 165.6 / 13644.8 | 2091.3 |
| evidence | relation | 10 | 100% | 100% | 100% | 100% | 90% | 100% | 0% | 100% | 11431.8 / 1527.6 / 59020.8 | 8102.7 |
| evidence | global | 10 | 100% | 100% | 100% | 100% | 70% | 100% | 0% | 100% | 11919.4 / 1493 / 66905.6 | 9065.5 |
| evidence | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 371.1 / 124.2 / 15552 | 1923.3 |

## 逐题结果

| task | bucket | base 正确/调用/预检/条数/ms | card 正确/调用/预检/条数/ms | hint 正确/调用/预检/条数/ms | evidence 正确/调用/预检/条数/ms |
|---|---|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 9846ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8261ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 6946ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 8923ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9204ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10154ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 13140ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 11375ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7371ms | ✓ / graphrag_status+graphrag_query / - / 0 / 7216ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 8290ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 10495ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5956ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10307ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 9424ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 6821ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4282ms | ✓ / graphrag_status+graphrag_query / - / 0 / 5908ms | ✓ / graphrag_status+graphrag_query / - / 0 / 4950ms | ✓ / graphrag_status+graphrag_query / - / 0 / 5539ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8436ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6959ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 8975ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 6442ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5654ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10181ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 6770ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 6725ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 8693ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 11763ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 6657ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 11608ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 8868ms | ✓ / graphrag_status+graphrag_query / - / 0 / 6776ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6982ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 5366ms |
| A10 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 5664ms | ✓ / graphrag_query+graphrag_status / - / 0 / 5829ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 4049ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 7733ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 15957ms | ✓ / graphrag_status+graphrag_query / - / 0 / 12881ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 8880ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 13156ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3786ms | ✓ / graphrag_status+graphrag_query / - / 0 / 5782ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 4968ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 5963ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5285ms | ✓ / graphrag_query+graphrag_status / - / 0 / 5667ms | ✓ / graphrag_status+graphrag_query / - / 0 / 5905ms | ✓ / graphrag_query+graphrag_status / - / 0 / 7236ms |
| B04 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3534ms | ✓ / graphrag_status+graphrag_query / - / 0 / 8732ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 5268ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 7129ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5547ms | ✓ / graphrag_status+graphrag_query / - / 0 / 4717ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9422ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8951ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8662ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10577ms | ✓ / graphrag_status+graphrag_query / - / 0 / 12835ms | ✓ / graphrag_status+graphrag_query / - / 0 / 8966ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6716ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8570ms | ✓ / graphrag_query / inj / 4 / 4115ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 7243ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8205ms | ✓ / graphrag_status+graphrag_query / - / 0 / 9262ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 5791ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 9768ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 16789ms | ✓ / graphrag_status+graphrag_query / - / 0 / 21386ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 13469ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 15472ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 9523ms | ✓ / graphrag_status+graphrag_query / - / 0 / 10498ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 9682ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 6771ms |
| N01 | negative | ✓ / - / - / 0 / 1682ms | ✓ / - / - / 0 / 1659ms | ✓ / - / - / 0 / 1634ms | ✓ / - / - / 0 / 1584ms |
| N02 | negative | ✓ / - / - / 0 / 1613ms | ✓ / - / - / 0 / 2434ms | ✓ / - / - / 0 / 1926ms | ✓ / - / - / 0 / 2222ms |
| N03 | negative | ✓ / - / - / 0 / 1609ms | ✓ / - / - / 0 / 1841ms | ✓ / - / - / 0 / 2090ms | ✓ / - / - / 0 / 1907ms |
| N04 | negative | ✓ / - / - / 0 / 2591ms | ✓ / - / - / 0 / 3102ms | ✓ / - / - / 0 / 2298ms | ✓ / - / - / 0 / 2508ms |
| N05 | negative | ✓ / - / - / 0 / 2368ms | ✓ / - / - / 0 / 3681ms | ✓ / - / - / 0 / 4655ms | ✓ / - / - / 0 / 2716ms |
| N06 | negative | ✓ / - / - / 0 / 1820ms | ✓ / - / - / 0 / 2255ms | ✓ / - / - / 0 / 2542ms | ✓ / - / - / 0 / 1827ms |
| N07 | negative | ✓ / - / - / 0 / 2300ms | ✓ / - / - / 0 / 2471ms | ✓ / - / - / 0 / 1667ms | ✓ / - / - / 0 / 2551ms |
| N08 | negative | ✓ / - / - / 0 / 1370ms | ✓ / - / - / 0 / 1226ms | ✓ / - / - / 0 / 1517ms | ✓ / - / - / 0 / 1287ms |
| N09 | negative | ✓ / - / - / 0 / 1394ms | ✓ / - / - / 0 / 1475ms | ✓ / - / - / 0 / 1203ms | ✓ / - / - / 0 / 1269ms |
| N10 | negative | ✓ / - / - / 0 / 1608ms | ✓ / - / - / 0 / 1212ms | ✓ / - / - / 0 / 1381ms | ✓ / - / - / 0 / 1362ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
