# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:23:52.288Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run2-cardns
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 10305.4 / 1102.6 / 34470.4 | 7084.7 (p50 6758, p95 12413) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 12062.5 / 1277.8 / 45209.6 | 7387.8 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8548.3 / 927.3 / 23731.2 | 6781.6 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 419.9 / 115.6 / 15091.2 | 2015.6 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms |
|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6265ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 10592ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 12051ms |
| A04 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6090ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4107ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 6833ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7881ms |
| A08 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 7815ms |
| A09 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 5486ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 6758ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 12413ms |
| B02 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 3720ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7958ms |
| B04 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4168ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3489ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3835ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3464ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 5597ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 12231ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10941ms |
| N01 | negative | ✓ / - / - / 0 / 2376ms |
| N02 | negative | ✓ / - / - / 0 / 1951ms |
| N03 | negative | ✓ / - / - / 0 / 1728ms |
| N04 | negative | ✓ / - / - / 0 / 2757ms |
| N05 | negative | ✓ / - / - / 0 / 2847ms |
| N06 | negative | ✓ / - / - / 0 / 2009ms |
| N07 | negative | ✓ / - / - / 0 / 2052ms |
| N08 | negative | ✓ / - / - / 0 / 1668ms |
| N09 | negative | ✓ / - / - / 0 / 1480ms |
| N10 | negative | ✓ / - / - / 0 / 1288ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
