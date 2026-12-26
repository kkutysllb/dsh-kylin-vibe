# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:48:38.415Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run3-newcopy
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, hintns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 10650.7 / 1284.9 / 37977.6 | 6931.6 (p50 6915, p95 15590) |
| hintns (v0.2 无Skill + 自动预检 hint) | 100% | 55% | 100% | 100% | 100% | 0% | 7700.7 / 1663.2 / 46163 | 8018 (p50 7686, p95 11676) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 35% | 100% | 100% | 100% | 0% | 4357 / 1087.4 / 30553.6 | 5865.9 (p50 5294, p95 11151) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 12090.4 / 1406.6 / 44531.2 | 7110.3 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9210.9 / 1163.1 / 31424 | 6752.9 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 375.6 / 107.3 / 14310.4 | 1975.2 |
| hintns | relation | 10 | 100% | 100% | 80% | 80% | 100% | 100% | 0% | 100% | 9830.6 / 1763.3 / 47436.3 | 8181.5 |
| hintns | global | 10 | 100% | 100% | 60% | 30% | 100% | 100% | 0% | 100% | 5570.8 / 1563 / 44889.6 | 7854.5 |
| hintns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 381.8 / 112.5 / 14310.4 | 1921.3 |
| evidencens | relation | 10 | 100% | 100% | 70% | 60% | 100% | 100% | 0% | 100% | 6844.1 / 1301.5 / 35008 | 6734.3 |
| evidencens | global | 10 | 100% | 100% | 10% | 10% | 100% | 100% | 0% | 100% | 1869.9 / 873.3 / 26099.2 | 4997.5 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 407.8 / 118 / 15052.8 | 1977.5 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | hintns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7930ms | ✓ / graphrag_query / inj / 4 / 6855ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 8199ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6235ms | ✓ / graphrag_graph+graphrag_status / inj / 4 / 11676ms | ✓ / graphrag_graph / inj / 4 / 8064ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4692ms | ✓ / - / inj / 4 / 11386ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 9540ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 9571ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 10489ms | ✓ / graphrag_status / inj / 4 / 8075ms |
| A05 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 3094ms | ✓ / - / inj / 4 / 5833ms | ✓ / - / inj / 4 / 4274ms |
| A06 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 4650ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 6571ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 6982ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8362ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 8056ms | ✓ / - / inj / 4 / 4928ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9498ms | ✓ / graphrag_query+graphrag_graph+graphrag_status / inj / 4 / 9084ms | ✓ / - / inj / 4 / 4785ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10156ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 5137ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 6032ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6915ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 6728ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 6464ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 9970ms | ✓ / - / inj / 4 / 6853ms | ✓ / - / inj / 4 / 5294ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5168ms | ✓ / graphrag_status / inj / 4 / 8803ms | ✓ / - / inj / 4 / 3431ms |
| B03 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3667ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 8450ms | ✓ / - / inj / 4 / 3171ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7000ms | ✓ / graphrag_status / inj / 4 / 7126ms | ✓ / - / inj / 4 / 4454ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3351ms | ✓ / - / inj / 4 / 5984ms | ✓ / - / inj / 4 / 2510ms |
| B06 | global | ✓ / graphrag_query / - / 0 / 5844ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 7019ms | ✓ / - / inj / 4 / 5273ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5682ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 7686ms | ✓ / - / inj / 4 / 2952ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7611ms | ✓ / - / inj / 4 / 7163ms | ✓ / - / inj / 4 / 6551ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 15590ms | ✓ / graphrag_status / inj / 4 / 11663ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 11151ms |
| B10 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3646ms | ✓ / - / inj / 4 / 7798ms | ✓ / - / inj / 4 / 5188ms |
| N01 | negative | ✓ / - / - / 0 / 1779ms | ✓ / - / - / 0 / 1855ms | ✓ / - / - / 0 / 2579ms |
| N02 | negative | ✓ / - / - / 0 / 1680ms | ✓ / - / - / 0 / 1674ms | ✓ / - / - / 0 / 1774ms |
| N03 | negative | ✓ / - / - / 0 / 1830ms | ✓ / - / - / 0 / 2122ms | ✓ / - / - / 0 / 1945ms |
| N04 | negative | ✓ / - / - / 0 / 2913ms | ✓ / - / - / 0 / 2500ms | ✓ / - / - / 0 / 2720ms |
| N05 | negative | ✓ / - / - / 0 / 3016ms | ✓ / - / - / 0 / 2964ms | ✓ / - / - / 0 / 2603ms |
| N06 | negative | ✓ / - / - / 0 / 1969ms | ✓ / - / - / 0 / 1820ms | ✓ / - / - / 0 / 2186ms |
| N07 | negative | ✓ / - / - / 0 / 2113ms | ✓ / - / - / 0 / 2204ms | ✓ / - / - / 0 / 2046ms |
| N08 | negative | ✓ / - / - / 0 / 1684ms | ✓ / - / - / 0 / 1384ms | ✓ / - / - / 0 / 1379ms |
| N09 | negative | ✓ / - / - / 0 / 1302ms | ✓ / - / - / 0 / 1333ms | ✓ / - / - / 0 / 1228ms |
| N10 | negative | ✓ / - / - / 0 / 1466ms | ✓ / - / - / 0 / 1357ms | ✓ / - / - / 0 / 1315ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
