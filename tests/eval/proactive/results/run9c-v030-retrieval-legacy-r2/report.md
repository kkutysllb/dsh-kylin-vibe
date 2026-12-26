# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T05:56:55.694Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run9c-v030-retrieval-legacy-r2
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 10368.9 / 1291.6 / 48882.5 | 7103.6 (p50 7093, p95 15448) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 25% | 100% | 100% | 100% | 0% | 3330.2 / 1233.8 / 36236.8 | 6102.9 (p50 5567, p95 12340) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10286.6 / 1325.7 / 54502.1 | 7062.5 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10451.2 / 1257.5 / 43262.8 | 7144.6 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 323.1 / 100.6 / 15680 | 1951.1 |
| evidencens | relation | 10 | 100% | 100% | 50% | 50% | 100% | 100% | 0% | 100% | 5665.7 / 1441.3 / 47334.4 | 7145.8 |
| evidencens | global | 10 | 100% | 100% | 0% | 0% | 100% | 100% | 0% | 100% | 994.6 / 1026.2 / 25139.2 | 5059.9 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 306.9 / 115.9 / 15705.6 | 2097.2 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7993ms | ✓ / graphrag_graph / inj / 4 / 8621ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6022ms | ✓ / graphrag_graph / inj / 4 / 10707ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4998ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 12340ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8634ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 9613ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7316ms | ✓ / - / inj / 4 / 5567ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7586ms | ✓ / - / inj / 4 / 8347ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8107ms | ✓ / - / inj / 4 / 2763ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 9529ms | ✓ / - / inj / 4 / 2666ms |
| A09 | relation | ✓ / graphrag_query / - / 0 / 4067ms | ✓ / graphrag_graph / inj / 4 / 8160ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6373ms | ✓ / - / inj / 4 / 2674ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 13134ms | ✓ / - / inj / 4 / 2769ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4334ms | ✓ / - / inj / 4 / 3390ms |
| B03 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 7360ms | ✓ / - / inj / 4 / 2443ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5814ms | ✓ / - / inj / 4 / 3268ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3223ms | ✓ / - / inj / 4 / 5285ms |
| B06 | global | ✓ / graphrag_query+graphrag_graph / - / 0 / 7093ms | ✓ / - / inj / 4 / 8600ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4608ms | ✓ / - / inj / 4 / 6346ms |
| B08 | global | ✓ / graphrag_query / - / 0 / 5351ms | ✓ / - / inj / 4 / 4312ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 15448ms | ✓ / - / inj / 4 / 11364ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5081ms | ✓ / - / inj / 4 / 2822ms |
| N01 | negative | ✓ / - / - / 0 / 1722ms | ✓ / - / - / 0 / 1756ms |
| N02 | negative | ✓ / - / - / 0 / 1892ms | ✓ / - / - / 0 / 3097ms |
| N03 | negative | ✓ / - / - / 0 / 2313ms | ✓ / - / - / 0 / 1850ms |
| N04 | negative | ✓ / - / - / 0 / 2582ms | ✓ / - / - / 0 / 3228ms |
| N05 | negative | ✓ / - / - / 0 / 3004ms | ✓ / - / - / 0 / 2503ms |
| N06 | negative | ✓ / - / - / 0 / 1935ms | ✓ / - / - / 0 / 2228ms |
| N07 | negative | ✓ / - / - / 0 / 1985ms | ✓ / - / - / 0 / 2110ms |
| N08 | negative | ✓ / - / - / 0 / 1384ms | ✓ / - / - / 0 / 1367ms |
| N09 | negative | ✓ / - / - / 0 / 1427ms | ✓ / - / - / 0 / 1369ms |
| N10 | negative | ✓ / - / - / 0 / 1267ms | ✓ / - / - / 0 / 1464ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
