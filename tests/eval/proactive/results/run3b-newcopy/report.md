# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:51:53.980Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run3b-newcopy
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, hintns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 11152.2 / 1220.3 / 50560 | 7159.6 (p50 7900, p95 16016) |
| hintns (v0.2 无Skill + 自动预检 hint) | 100% | 60% | 100% | 100% | 100% | 10% | 7076.3 / 1631 / 45861.5 | 8062.8 (p50 8080, p95 11141) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 25% | 100% | 100% | 100% | 0% | 3329.8 / 1143.6 / 32614.4 | 5892.7 (p50 5333, p95 12726) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 12043.8 / 1385.8 / 67916.8 | 7525.1 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10260.6 / 1054.8 / 33203.2 | 6794 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 395.4 / 133.1 / 14297.6 | 1970.1 |
| hintns | relation | 10 | 100% | 100% | 80% | 60% | 100% | 100% | 0% | 100% | 8089.8 / 1689 / 48164.7 | 8327.6 |
| hintns | global | 10 | 100% | 100% | 70% | 60% | 100% | 100% | 0% | 100% | 6062.8 / 1572.9 / 43558.3 | 7798 |
| hintns | negative | 10 | 100% | 100% | 10% | 10% | 0% | 0% | 10% | 10% | 931.6 / 118.7 / 14899.2 | 1910 |
| evidencens | relation | 10 | 100% | 100% | 60% | 50% | 100% | 100% | 0% | 100% | 5902.6 / 1400 / 43251.2 | 6916.5 |
| evidencens | global | 10 | 100% | 100% | 0% | 0% | 100% | 100% | 0% | 100% | 756.9 / 887.2 / 21977.6 | 4868.9 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 408.6 / 109.5 / 15052.8 | 1954.9 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | hintns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 8124ms | ✓ / graphrag_status / inj / 4 / 11141ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 6496ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10797ms | ✓ / graphrag_graph+graphrag_query+graphrag_status / inj / 4 / 8080ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 11461ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7900ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 9905ms | ✓ / - / inj / 4 / 6063ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 11036ms | ✓ / graphrag_status / inj / 4 / 7338ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 9312ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 3376ms | ✓ / - / inj / 4 / 6020ms | ✓ / - / inj / 4 / 4533ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6689ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 9302ms | ✓ / graphrag_status+graphrag_graph / inj / 4 / 9382ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4216ms | ✓ / - / inj / 4 / 7611ms | ✓ / graphrag_graph / inj / 4 / 6259ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10210ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 8867ms | ✓ / graphrag_status / inj / 4 / 5333ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8863ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 8519ms | ✓ / - / inj / 4 / 7070ms |
| A10 | relation | ✓ / graphrag_query+graphrag_graph / - / 0 / 4040ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 6493ms | ✓ / - / inj / 4 / 3256ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8211ms | ✓ / - / inj / 4 / 10969ms | ✓ / - / inj / 4 / 3077ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5462ms | ✓ / graphrag_query / inj / 4 / 5484ms | ✓ / - / inj / 4 / 2776ms |
| B03 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3222ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 10385ms | ✓ / - / inj / 4 / 3449ms |
| B04 | global | ✓ / graphrag_query / - / 0 / 7981ms | ✓ / graphrag_query / inj / 4 / 5380ms | ✓ / - / inj / 4 / 6501ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4377ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 5747ms | ✓ / - / inj / 4 / 3127ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7379ms | ✓ / - / inj / 4 / 8247ms | ✓ / - / inj / 4 / 4587ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3224ms | ✓ / graphrag_query / inj / 4 / 7953ms | ✓ / - / inj / 4 / 3190ms |
| B08 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 4008ms | ✓ / graphrag_status / inj / 4 / 7754ms | ✓ / - / inj / 4 / 4864ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 16016ms | ✓ / graphrag_query / inj / 4 / 10573ms | ✓ / - / inj / 4 / 12726ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8060ms | ✓ / - / inj / 4 / 5488ms | ✓ / - / inj / 4 / 4392ms |
| N01 | negative | ✓ / - / - / 0 / 1853ms | ✓ / - / - / 0 / 1622ms | ✓ / - / - / 0 / 2221ms |
| N02 | negative | ✓ / - / - / 0 / 2013ms | ✓ / - / - / 0 / 1832ms | ✓ / - / - / 0 / 2161ms |
| N03 | negative | ✓ / - / - / 0 / 1635ms | ✓ / - / - / 0 / 1898ms | ✓ / - / - / 0 / 1844ms |
| N04 | negative | ✓ / - / - / 0 / 2907ms | ✓ / graphrag_query / - / 0 / 3201ms | ✓ / - / - / 0 / 2715ms |
| N05 | negative | ✓ / - / - / 0 / 3388ms | ✓ / - / - / 0 / 2644ms | ✓ / - / - / 0 / 2397ms |
| N06 | negative | ✓ / - / - / 0 / 1799ms | ✓ / - / - / 0 / 1733ms | ✓ / - / - / 0 / 2023ms |
| N07 | negative | ✓ / - / - / 0 / 2097ms | ✓ / - / - / 0 / 1980ms | ✓ / - / - / 0 / 1935ms |
| N08 | negative | ✓ / - / - / 0 / 1268ms | ✓ / - / - / 0 / 1517ms | ✓ / - / - / 0 / 1483ms |
| N09 | negative | ✓ / - / - / 0 / 1461ms | ✓ / - / - / 0 / 1386ms | ✓ / - / - / 0 / 1335ms |
| N10 | negative | ✓ / - / - / 0 / 1280ms | ✓ / - / - / 0 / 1287ms | ✓ / - / - / 0 / 1435ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
