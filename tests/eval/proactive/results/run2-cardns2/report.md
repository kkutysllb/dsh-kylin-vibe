# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:28:13.654Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run2-cardns2
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 9805.5 / 1200 / 37132.8 | 7427.8 (p50 6306, p95 21000) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10021.6 / 1298 / 45414.4 | 6964.5 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 9589.4 / 1101.9 / 28851.2 | 7891.1 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 417.1 / 127.1 / 15795.2 | 2173.5 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms |
|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 8996ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 12359ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5264ms |
| A04 | relation | ✓ / graphrag_query+graphrag_status+graphrag_graph / - / 0 / 6306ms |
| A05 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4192ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 7911ms |
| A07 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 5976ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 8965ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 5489ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 4187ms |
| B01 | global | ✓ / graphrag_query / - / 0 / 8643ms |
| B02 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 4212ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4117ms |
| B04 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 5053ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 3825ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10303ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 4727ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 7129ms |
| B09 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 21000ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 9902ms |
| N01 | negative | ✓ / - / - / 0 / 2669ms |
| N02 | negative | ✓ / - / - / 0 / 2625ms |
| N03 | negative | ✓ / - / - / 0 / 1898ms |
| N04 | negative | ✓ / - / - / 0 / 2279ms |
| N05 | negative | ✓ / - / - / 0 / 3631ms |
| N06 | negative | ✓ / - / - / 0 / 2050ms |
| N07 | negative | ✓ / - / - / 0 / 2083ms |
| N08 | negative | ✓ / - / - / 0 / 1708ms |
| N09 | negative | ✓ / - / - / 0 / 1418ms |
| N10 | negative | ✓ / - / - / 0 / 1374ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
