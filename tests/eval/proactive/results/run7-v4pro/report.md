# v0.2 自动预检 30 题 A/B 实测报告

- 时间：2026-12-26T03:36:14.611Z；模型：DeepSeek deepseek-flash（DSH headless 默认路由，thinking 由宿主路由控制）；模式：read-only、approval-policy=never
- 输出目录：/Users/libing/kk_Projects/dsh-kylin-vibe/tests/eval/proactive/results/run7-v4pro
- 任务：30（relation 10 / global 10 / negative 10）；arm：cardns, evidencens

## 总表（positive = relation+global 20 题；negative = 10 题）

| arm | 正例正确率 | 正例图谱调用率(query/graph) | 正例自动预检率 | 正例「有用使用」率 | 负例正确率 | 负例误触发率(图谱调用或自动注入) | 正例均 tokens(in/out/cached) | 正例均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns (v0.2 触发卡+auto（无Skill消融）) | 100% | 100% | 0% | 100% | 100% | 0% | 11072.6 / 2054.4 / 83411.2 | 35655.7 (p50 25384, p95 113680) |
| evidencens (v0.2 无Skill + 自动预检 evidence) | 100% | 20% | 100% | 100% | 100% | 0% | 2217.6 / 1460.5 / 23814.4 | 17765.3 (p50 11133, p95 41410) |

## 分桶明细

| arm | bucket | n | ok率 | 正确率 | 图谱调用率 | query/graph率 | 自动注入率 | 有用使用率 | 误触发率 | cited率 | 均 tokens in/out/cached | 均耗时ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cardns | relation | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 11417 / 2223.8 / 89011.2 | 32066.6 |
| cardns | global | 10 | 100% | 100% | 100% | 100% | 0% | 100% | 0% | 100% | 10728.2 / 1884.9 / 77811.2 | 39244.7 |
| cardns | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 180.6 / 141 / 17011.2 | 4016.3 |
| evidencens | relation | 10 | 100% | 100% | 30% | 20% | 100% | 100% | 0% | 100% | 2026.3 / 1510.2 / 28992 | 18303.2 |
| evidencens | global | 10 | 100% | 100% | 20% | 20% | 100% | 100% | 0% | 100% | 2408.9 / 1410.8 / 18636.8 | 17227.3 |
| evidencens | negative | 10 | 100% | 100% | 0% | 0% | 0% | 0% | 0% | 10% | 425.4 / 146.6 / 16755.2 | 4214.3 |

## 逐题结果

| task | bucket | cardns 正确/调用/预检/条数/ms | evidencens 正确/调用/预检/条数/ms |
|---|---|---|---|
| A01 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 39071ms | ✓ / - / inj / 4 / 36827ms |
| A02 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 38177ms | ✓ / graphrag_graph / inj / 4 / 39682ms |
| A03 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 70706ms | ✓ / - / inj / 4 / 9384ms |
| A04 | relation | ✓ / graphrag_query+graphrag_graph / - / 0 / 32436ms | ✓ / - / inj / 4 / 24506ms |
| A05 | relation | ✓ / graphrag_query+graphrag_status / - / 0 / 24250ms | ✓ / graphrag_status / inj / 4 / 16815ms |
| A06 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 15506ms | ✓ / graphrag_graph / inj / 4 / 22093ms |
| A07 | relation | ✓ / graphrag_status+graphrag_graph+graphrag_query / - / 0 / 25384ms | ✓ / - / inj / 4 / 6377ms |
| A08 | relation | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 39526ms | ✓ / - / inj / 4 / 8350ms |
| A09 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 16949ms | ✓ / - / inj / 4 / 11133ms |
| A10 | relation | ✓ / graphrag_status+graphrag_query / - / 0 / 18661ms | ✓ / - / inj / 4 / 7865ms |
| B01 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 70546ms | ✓ / - / inj / 4 / 27386ms |
| B02 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 12723ms | ✓ / - / inj / 4 / 10081ms |
| B03 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 22790ms | ✓ / - / inj / 4 / 7410ms |
| B04 | global | ✓ / graphrag_query+graphrag_status / - / 0 / 21395ms | ✓ / - / inj / 4 / 7781ms |
| B05 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 20468ms | ✓ / - / inj / 4 / 5285ms |
| B06 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 38847ms | ✓ / graphrag_status+graphrag_graph+graphrag_query / inj / 4 / 40304ms |
| B07 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 22822ms | ✓ / - / inj / 4 / 9569ms |
| B08 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 44391ms | ✓ / - / inj / 4 / 14839ms |
| B09 | global | ✓ / graphrag_status+graphrag_query+graphrag_graph / - / 0 / 113680ms | ✓ / graphrag_query / inj / 4 / 41410ms |
| B10 | global | ✓ / graphrag_status+graphrag_query / - / 0 / 24785ms | ✓ / - / inj / 4 / 8208ms |
| N01 | negative | ✓ / - / - / 0 / 3836ms | ✓ / - / - / 0 / 4886ms |
| N02 | negative | ✓ / - / - / 0 / 4672ms | ✓ / - / - / 0 / 3622ms |
| N03 | negative | ✓ / - / - / 0 / 3590ms | ✓ / - / - / 0 / 3491ms |
| N04 | negative | ✓ / - / - / 0 / 5022ms | ✓ / - / - / 0 / 5109ms |
| N05 | negative | ✓ / - / - / 0 / 5388ms | ✓ / - / - / 0 / 6756ms |
| N06 | negative | ✓ / - / - / 0 / 5079ms | ✓ / - / - / 0 / 5739ms |
| N07 | negative | ✓ / - / - / 0 / 5199ms | ✓ / - / - / 0 / 5484ms |
| N08 | negative | ✓ / - / - / 0 / 2285ms | ✓ / - / - / 0 / 2107ms |
| N09 | negative | ✓ / - / - / 0 / 2558ms | ✓ / - / - / 0 / 2475ms |
| N10 | negative | ✓ / - / - / 0 / 2534ms | ✓ / - / - / 0 / 2474ms |

> 注：正例「有用使用率」= 答案正确且（模型调用了 graphrag_query/graphrag_graph 或触发了自动预检注入）。负例「误触发率」= 发生了任意 graphrag 工具调用或自动预检注入。
