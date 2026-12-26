# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T05:51:09.847Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run9a-v030-retrieval-new
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 90% | 0% | 10627.3 / 1178.7 / 43884.3 | 6853.5 (p50 6264, p95 14040) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 45% | 100% | 100% | 100% | 0% | 5274.2 / 1112 / 23520 | 5552.8 (p50 5848, p95 7895) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 11762.9 / 1382.6 / 44582.1 | 7273.1 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9491.7 / 974.8 / 43186.5 | 6433.9 |
| cardns | negative | 10 | 100% | 90% | 0% | 0% | 0% | 0% | 0% | 10% | 328.7 / 136.3 / 16524.8 | 2441.5 |
| evidencens | relation | 10 | 100% | 100% | 90% | 80% | 100% | 100% | 0% | 100% | 8501.5 / 1263.8 / 25292.8 | 5732.9 |
| evidencens | global | 10 | 100% | 100% | 10% | 10% | 100% | 100% | 0% | 100% | 2046.8 / 960.2 / 21747.2 | 5372.6 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 597.3 / 148.6 / 16256 | 2404.3 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 14040ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 7260ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 8369ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / inj / 4 / 7465ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4087ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 5618ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6730ms | ✓ / graphrag_status / inj / 4 / 7895ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6224ms | ✓ / graphrag_query / inj / 4 / 4155ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6412ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 5215ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 9155ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 6933ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6151ms | ✓ / - / inj / 4 / 2382ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6823ms | ✓ / graphrag_query / inj / 4 / 6101ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4740ms | ✓ / graphrag_query / inj / 4 / 4305ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10181ms | ✓ / - / inj / 4 / 5996ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4212ms | ✓ / - / inj / 4 / 4073ms |
| B03 | global | ✓ / graphrag_query+graphrag_graph / - / 0 / 5428ms | ✓ / - / inj / 4 / 3550ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4303ms | ✓ / - / inj / 4 / 4938ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6264ms | ✓ / - / inj / 4 / 3048ms |
| B06 | global | ✓ / graphrag_query / - / 0 / 6024ms | ✓ / graphrag_query / inj / 4 / 6603ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4908ms | ✓ / - / inj / 4 / 6856ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5632ms | ✓ / - / inj / 4 / 5848ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10927ms | ✓ / - / inj / 4 / 7027ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6460ms | ✓ / - / inj / 4 / 5787ms |
| N01 | negative | ✓ / - / - / 0 / 2100ms | ✓ / - / - / 0 / 1938ms |
| N02 | negative | ✓ / - / - / 0 / 1775ms | ✓ / - / - / 0 / 1597ms |
| N03 | negative | ✓ / - / - / 0 / 3242ms | ✓ / - / - / 0 / 1649ms |
| N04 | negative | ✓ / - / - / 0 / 2828ms | ✓ / - / - / 0 / 2828ms |
| N05 | negative | ✓ / - / - / 0 / 4257ms | ✓ / - / - / 0 / 3277ms |
| N06 | negative | ✓ / - / - / 0 / 2376ms | ✓ / - / - / 0 / 2405ms |
| N07 | negative | ✓ / - / - / 0 / 2904ms | ✓ / - / - / 0 / 3045ms |
| N08 | negative | ✗ / - / - / 0 / 1812ms | ✓ / - / - / 0 / 1879ms |
| N09 | negative | ✓ / - / - / 0 / 1297ms | ✓ / - / - / 0 / 1619ms |
| N10 | negative | ✓ / - / - / 0 / 1824ms | ✓ / - / - / 0 / 3806ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
