# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T05:59:37.627Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run9d-v030-retrieval-new-r2
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 10229.9 / 1206 / 37599.3 | 7267.3 (p50 6998, p95 12880) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 40% | 100% | 100% | 100% | 0% | 4277.1 / 1236.9 / 35142.4 | 6760.4 (p50 6586, p95 11953) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 11187.1 / 1324.7 / 50290.9 | 7368.8 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9272.6 / 1087.2 / 24907.6 | 7165.7 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 346.9 / 148.6 / 16512 | 2199.1 |
| evidencens | relation | 10 | 100% | 100% | 60% | 60% | 100% | 100% | 0% | 100% | 6363.3 / 1407.7 / 43494.4 | 7473.1 |
| evidencens | global | 10 | 100% | 100% | 20% | 20% | 100% | 100% | 0% | 100% | 2190.8 / 1066.1 / 26790.4 | 6047.7 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 20% | 303.6 / 110.5 / 15705.6 | 2134.5 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6106ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 6189ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9006ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 11225ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 12880ms | ✓ / - / inj / 4 / 11166ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5755ms | ✓ / graphrag_status+graphrag_graph / inj / 4 / 10953ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5107ms | ✓ / - / inj / 4 / 7014ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7086ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 5538ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7041ms | ✓ / graphrag_graph / inj / 4 / 9718ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7389ms | ✓ / - / inj / 4 / 3603ms |
| A09 | relation | ✓ / graphrag_query+graphrag_graph / - / 0 / 6993ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 6693ms |
| A10 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 6325ms | ✓ / - / inj / 4 / 2632ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 11982ms | ✓ / - / inj / 4 / 9954ms |
| B02 | global | ✓ / graphrag_query / - / 0 / 3624ms | ✓ / - / inj / 4 / 4505ms |
| B03 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 5639ms | ✓ / - / inj / 4 / 5955ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4126ms | ✓ / - / inj / 4 / 2872ms |
| B05 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3603ms | ✓ / - / inj / 4 / 4257ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 11545ms | ✓ / graphrag_query / inj / 4 / 7209ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3705ms | ✓ / - / inj / 4 / 3061ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6998ms | ✓ / - / inj / 4 / 6586ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 11497ms | ✓ / graphrag_query / inj / 4 / 11953ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 8938ms | ✓ / - / inj / 4 / 4125ms |
| N01 | negative | ✓ / - / - / 0 / 2497ms | ✓ / - / - / 0 / 1970ms |
| N02 | negative | ✓ / - / - / 0 / 2397ms | ✓ / - / - / 0 / 2086ms |
| N03 | negative | ✓ / - / - / 0 / 1654ms | ✓ / - / - / 0 / 1807ms |
| N04 | negative | ✓ / - / - / 0 / 2906ms | ✓ / - / - / 0 / 2679ms |
| N05 | negative | ✓ / - / - / 0 / 3578ms | ✓ / - / - / 0 / 3280ms |
| N06 | negative | ✓ / - / - / 0 / 2200ms | ✓ / - / - / 0 / 2650ms |
| N07 | negative | ✓ / - / - / 0 / 2187ms | ✓ / - / - / 0 / 2059ms |
| N08 | negative | ✓ / - / - / 0 / 1855ms | ✓ / - / - / 0 / 1619ms |
| N09 | negative | ✓ / - / - / 0 / 1367ms | ✓ / - / - / 0 / 1374ms |
| N10 | negative | ✓ / - / - / 0 / 1350ms | ✓ / - / - / 0 / 1821ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
