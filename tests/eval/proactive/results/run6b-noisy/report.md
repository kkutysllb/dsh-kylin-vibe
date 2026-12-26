# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T03:33:28.204Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run6b-noisy
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 9824.1 / 1080 / 45030.4 | 6608.2 (p50 6631, p95 10860) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 25% | 100% | 100% | 100% | 0% | 3237.7 / 1139.8 / 28857.6 | 5891.9 (p50 6258, p95 12502) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8860.9 / 1189.8 / 50956.8 | 6598.2 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10787.2 / 970.2 / 39104 | 6618.2 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 405.2 / 110.6 / 14336 | 2101.2 |
| evidencens | relation | 10 | 100% | 100% | 60% | 50% | 100% | 100% | 0% | 100% | 4888.3 / 1184.4 / 27763.2 | 5816.8 |
| evidencens | global | 10 | 100% | 100% | 20% | 0% | 100% | 100% | 0% | 100% | 1587.1 / 1095.1 / 29952 | 5966.9 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 404.5 / 133.6 / 15091.2 | 2174.7 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4505ms | ✓ / graphrag_graph / inj / 4 / 7315ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 9946ms | ✓ / graphrag_graph / inj / 4 / 6258ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7106ms | ✓ / graphrag_status / inj / 4 / 8826ms |
| A04 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 7410ms | ✓ / - / inj / 4 / 6204ms |
| A05 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 3574ms | ✓ / - / inj / 4 / 2867ms |
| A06 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 5211ms | ✓ / graphrag_graph+graphrag_query / inj / 4 / 7011ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6631ms | ✓ / - / inj / 4 / 3157ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 9829ms | ✓ / - / inj / 4 / 2518ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4287ms | ✓ / graphrag_query+graphrag_graph / inj / 4 / 8285ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7483ms | ✓ / graphrag_query / inj / 4 / 5727ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7283ms | ✓ / - / inj / 4 / 4054ms |
| B02 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10860ms | ✓ / - / inj / 4 / 4291ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4112ms | ✓ / graphrag_status / inj / 4 / 7330ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 6009ms | ✓ / - / inj / 4 / 4597ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4369ms | ✓ / - / inj / 4 / 2717ms |
| B06 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 7296ms | ✓ / - / inj / 4 / 8051ms |
| B07 | global | ✓ / graphrag_query / - / 0 / 4748ms | ✓ / - / inj / 4 / 3323ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5972ms | ✓ / graphrag_status / inj / 4 / 6351ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10458ms | ✓ / - / inj / 4 / 12502ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5075ms | ✓ / - / inj / 4 / 6453ms |
| N01 | negative | ✓ / - / - / 0 / 2161ms | ✓ / - / - / 0 / 2074ms |
| N02 | negative | ✓ / - / - / 0 / 1819ms | ✓ / - / - / 0 / 1762ms |
| N03 | negative | ✓ / - / - / 0 / 1903ms | ✓ / - / - / 0 / 2208ms |
| N04 | negative | ✓ / - / - / 0 / 2689ms | ✓ / - / - / 0 / 2939ms |
| N05 | negative | ✓ / - / - / 0 / 3994ms | ✓ / - / - / 0 / 3449ms |
| N06 | negative | ✓ / - / - / 0 / 1968ms | ✓ / - / - / 0 / 1955ms |
| N07 | negative | ✓ / - / - / 0 / 2009ms | ✓ / - / - / 0 / 2339ms |
| N08 | negative | ✓ / - / - / 0 / 1498ms | ✓ / - / - / 0 / 1673ms |
| N09 | negative | ✓ / - / - / 0 / 1350ms | ✓ / - / - / 0 / 1667ms |
| N10 | negative | ✓ / - / - / 0 / 1621ms | ✓ / - / - / 0 / 1681ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
