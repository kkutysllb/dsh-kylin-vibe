# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T02:18:01.269Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/pilot-2
- 任务：3（relation 10 / global 10 / negative 10）；arm：base, card, hint, evidence

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| base (v0.1.11 旧公告（baseline）) | 100% | 100% | 0% | 100% | 100% | 0% | 10721.5 / 1376.5 / 64384 | 9062 (p50 10308, p95 10308) |
| card (v0.2 触发卡+Skill+auto（off）) | 100% | 100% | 0% | 100% | 100% | 0% | 14261.5 / 2141 / 69120 | 11420 (p50 12249, p95 12249) |
| hint (v0.2 + 自动预检 hint) | 100% | 100% | 100% | 100% | 100% | 0% | 13158 / 1595 / 24704 | 9650 (p50 11249, p95 11249) |
| evidence (v0.2 + 自动预检 evidence) | 100% | 100% | 100% | 100% | 100% | 0% | 14561.5 / 1388.5 / 29376 | 9275.5 (p50 12085, p95 12085) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| base | relation | 1 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 8559 / 1470 / 54144 | 7816 |
| base | global | 1 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 12884 / 1283 / 74624 | 10308 |
| base | negative | 1 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 0% | 583 / 110 / 22528 | 2244 |
| card | relation | 1 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 15704 / 2433 / 113664 | 12249 |
| card | global | 1 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 12819 / 1849 / 24576 | 10591 |
| card | negative | 1 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 0% | 434 / 81 / 15488 | 1636 |
| hint | relation | 1 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 13368 / 1649 / 24832 | 8051 |
| hint | global | 1 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 12948 / 1541 / 24576 | 11249 |
| hint | negative | 1 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 0% | 600 / 172 / 23424 | 2579 |
| evidence | relation | 1 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 8192 / 1164 / 32896 | 6466 |
| evidence | global | 1 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 20931 / 1613 / 25856 | 12085 |
| evidence | negative | 1 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 0% | 430 / 77 / 15488 | 1624 |

## 逐题结果

| task | bucket | base 正确/调用/预检/条数/ms | card 正确/调用/预检/条数/ms | hint 正确/调用/预检/条数/ms | evidence 正确/调用/预检/条数/ms |
|---|---|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 7816ms | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 12249ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 8051ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 6466ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 10308ms | ✓ / graphrag_status+graphrag_query / - / 0 / 10591ms | ✓ / graphrag_query+graphrag_status / inj / 4 / 11249ms | ✓ / graphrag_status+graphrag_query / inj / 4 / 12085ms |
| N01 | negative | ✓ / - / - / 0 / 2244ms | ✓ / - / - / 0 / 1636ms | ✓ / - / - / 0 / 2579ms | ✓ / - / - / 0 / 1624ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
