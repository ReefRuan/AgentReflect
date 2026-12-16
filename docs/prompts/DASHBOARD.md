# 让 Agent 做一张看板

先说清你想用这张看板做什么决定。也可以直接用下方示例。参看[看板配置示例](../DASHBOARDS.md)。

```text
请接手我的 Agent Reflect 看板。先核对问题、统计单位、时间范围和缺失值规则。没有指定题目时，请比较各客户端的会话数与有用量记录的会话数。先用 docs/INSTALL.md 的独立合成示例，便携包文档位于 app/docs。不要直接修改线上实例。

检查同一实例的 /api/v1/datasets 和 /api/v1/boards，优先复用 client_totals。先用表格对账，再选图形。保留原文件，将现有定义和新看板一起另存为 boards.json。若需要新数据集，先检查现有字段与可用转换，说明输入和输出，未经确认不运行外部程序。

按 docs/DASHBOARDS.md 挂载并验证。示例中 WorkBuddy 的 sessions 应为 2、known 应为 1、tokens 应为 37。区分未知与零。检查筛选、重启和回退，交付配置文件、入口网址、计算说明和验证结果。不改共享权限。
```
