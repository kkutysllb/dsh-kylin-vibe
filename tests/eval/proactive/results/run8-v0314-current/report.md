# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T05:07:08.865Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run8-v0314-current
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 9475.9 / 1122.8 / 40294.4 | 6399.3 (p50 5694, p95 11068) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 35% | 100% | 100% | 100% | 0% | 3944.4 / 1183.4 / 25561.6 | 5858.6 (p50 5207, p95 11329) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9709 / 1312.3 / 44774.4 | 6903 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9242.8 / 933.2 / 35814.4 | 5895.5 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 364.2 / 118.8 / 14758.4 | 1932.9 |
| evidencens | relation | 10 | 100% | 100% | 60% | 60% | 100% | 100% | 0% | 100% | 5975.5 / 1352 / 34995.2 | 6777.1 |
| evidencens | global | 10 | 100% | 100% | 10% | 10% | 100% | 100% | 0% | 100% | 1913.3 / 1014.8 / 16128 | 4940 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 630.9 / 96.4 / 14489.6 | 1938.9 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 4555ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 7529ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5694ms | ✓ / graphrag_graph / inj / 4 / 11329ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 10093ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 9124ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 10747ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 8016ms |
| A05 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 3657ms | ✓ / - / inj / 4 / 4545ms |
| A06 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 7923ms | ✓ / graphrag_graph+graphrag_status+graphrag_query / inj / 4 / 8104ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5012ms | ✓ / - / inj / 4 / 4398ms |
| A08 | relation | ✓ / graphrag_query / - / 0 / 9941ms | ✓ / - / inj / 4 / 3153ms |
| A09 | relation | ✓ / graphrag_query+graphrag_graph / - / 0 / 5199ms | ✓ / - / inj / 4 / 3962ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6209ms | ✓ / graphrag_graph+graphrag_status / inj / 4 / 7611ms |
| B01 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 8125ms | ✓ / - / inj / 4 / 6017ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5095ms | ✓ / - / inj / 4 / 5147ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3974ms | ✓ / - / inj / 4 / 3487ms |
| B04 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 5492ms | ✓ / - / inj / 4 / 3067ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 2609ms | ✓ / - / inj / 4 / 2518ms |
| B06 | global | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6614ms | ✓ / - / inj / 4 / 3319ms |
| B07 | global | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 4298ms | ✓ / - / inj / 4 / 5431ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8316ms | ✓ / - / inj / 4 / 4574ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 11068ms | ✓ / graphrag_query / inj / 4 / 10633ms |
| B10 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3364ms | ✓ / - / inj / 4 / 5207ms |
| N01 | negative | ✓ / - / - / 0 / 1622ms | ✓ / - / - / 0 / 2021ms |
| N02 | negative | ✓ / - / - / 0 / 2226ms | ✓ / - / - / 0 / 2058ms |
| N03 | negative | ✓ / - / - / 0 / 1902ms | ✓ / - / - / 0 / 1656ms |
| N04 | negative | ✓ / - / - / 0 / 2574ms | ✓ / - / - / 0 / 2785ms |
| N05 | negative | ✓ / - / - / 0 / 2919ms | ✓ / - / - / 0 / 2520ms |
| N06 | negative | ✓ / - / - / 0 / 1980ms | ✓ / - / - / 0 / 1836ms |
| N07 | negative | ✓ / - / - / 0 / 1752ms | ✓ / - / - / 0 / 2027ms |
| N08 | negative | ✓ / - / - / 0 / 1606ms | ✓ / - / - / 0 / 1416ms |
| N09 | negative | ✓ / - / - / 0 / 1227ms | ✓ / - / - / 0 / 1576ms |
| N10 | negative | ✓ / - / - / 0 / 1521ms | ✓ / - / - / 0 / 1494ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
