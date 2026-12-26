# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T05:09:58.562Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run8b-v0314-current
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 10384.9 / 1069.6 / 35654.4 | 5892.5 (p50 6037, p95 11861) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 25% | 100% | 100% | 100% | 0% | 2754.6 / 1129.7 / 33548.8 | 5778.6 (p50 5457, p95 11901) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 11776.7 / 1270.4 / 45056 | 6236.1 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8993.1 / 868.7 / 26252.8 | 5548.9 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 20% | 362.5 / 148.7 / 14758.4 | 2020.1 |
| evidencens | relation | 10 | 100% | 100% | 50% | 50% | 100% | 100% | 0% | 100% | 4355 / 1247.7 / 37414.4 | 6156.9 |
| evidencens | global | 10 | 100% | 100% | 10% | 0% | 100% | 100% | 0% | 100% | 1154.1 / 1011.6 / 29683.2 | 5400.3 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 356.4 / 128.5 / 14758.4 | 2093.7 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7422ms | ✓ / graphrag_query / inj / 4 / 7376ms |
| A02 | relation | ✓ / graphrag_status+graphrag_graph+graphrag_query / - / 0 / 8920ms | ✓ / graphrag_graph / inj / 4 / 11901ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4217ms | ✓ / graphrag_query / inj / 4 / 9437ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6117ms | ✓ / - / inj / 4 / 3695ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 3869ms | ✓ / - / inj / 4 / 5402ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6115ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 4410ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6037ms | ✓ / - / inj / 4 / 2939ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6307ms | ✓ / - / inj / 4 / 3732ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6008ms | ✓ / - / inj / 4 / 6443ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7349ms | ✓ / graphrag_status+graphrag_graph / inj / 4 / 6234ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8467ms | ✓ / - / inj / 4 / 3451ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4149ms | ✓ / - / inj / 4 / 4552ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5962ms | ✓ / - / inj / 4 / 5864ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4258ms | ✓ / - / inj / 4 / 5338ms |
| B05 | global | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 3965ms | ✓ / - / inj / 4 / 2361ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6721ms | ✓ / - / inj / 4 / 7645ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3595ms | ✓ / - / inj / 4 / 5457ms |
| B08 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3195ms | ✓ / - / inj / 4 / 5758ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 11861ms | ✓ / graphrag_status / inj / 4 / 9080ms |
| B10 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3316ms | ✓ / - / inj / 4 / 4497ms |
| N01 | negative | ✓ / - / - / 0 / 1578ms | ✓ / - / - / 0 / 1946ms |
| N02 | negative | ✓ / - / - / 0 / 1971ms | ✓ / - / - / 0 / 1878ms |
| N03 | negative | ✓ / - / - / 0 / 2535ms | ✓ / - / - / 0 / 1827ms |
| N04 | negative | ✓ / - / - / 0 / 2785ms | ✓ / - / - / 0 / 2422ms |
| N05 | negative | ✓ / - / - / 0 / 3513ms | ✓ / - / - / 0 / 3143ms |
| N06 | negative | ✓ / - / - / 0 / 2072ms | ✓ / - / - / 0 / 2184ms |
| N07 | negative | ✓ / - / - / 0 / 1773ms | ✓ / - / - / 0 / 2296ms |
| N08 | negative | ✓ / - / - / 0 / 1321ms | ✓ / - / - / 0 / 1751ms |
| N09 | negative | ✓ / - / - / 0 / 1390ms | ✓ / - / - / 0 / 1988ms |
| N10 | negative | ✓ / - / - / 0 / 1263ms | ✓ / - / - / 0 / 1502ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
