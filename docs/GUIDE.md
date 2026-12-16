# Agent Reflect 使用指南

| 目标 | 操作说明 | 复制给 Agent |
| --- | --- | --- |
| 首次使用或升级 | [安装与启动](INSTALL.md) | [安装提示词](prompts/INSTALL.md) |
| 注册、启停、备份、排查空白总览 | [配置数据源](CONFIGURATION.md) | [检查来源](prompts/SOURCES.md) |
| 设计数据集与看板 | [自建看板](DASHBOARDS.md) | [看板提示词](prompts/DASHBOARD.md) |
| 共享范围与历史检索 | [反射](REFLECTION.md) | [交接提示词](prompts/HANDOFF.md) |
| 多设备增量同步 | [集群与回执](CLUSTER.md) | 先用合成数据演练 |

## 已有运行中的实例

在「数据管理 → 数据源」复制「让 Agent 管理实例和添加看板」，再写下本次目标。提示词带有当前服务地址。参见[常见问题](CONFIGURATION.md#常见问题)和[选择看板入口](DASHBOARDS.md#选择入口)。

## 安装提示词

```text
请在本机安装或检查 Agent Reflect，让我能在总览看到已授权的本机用量。先确认系统、处理器架构和已有实例。已有可用实例就复用，保留原配置、历史和备份，不停其他服务。已有本地便携 ZIP 就校验后直接安装，无需联网查找。缺包时再到 https://github.com/ReefRuan/AgentReflect/releases 下载对应平台的便携包，找不到就向我要，不用第三方镜像。

源码版以同时包含 README.md、docs/GUIDE.md 和 source/ 的目录为产品根，提示词在 docs/prompts/。便携包的文档在 app/docs/。若源码位于 Git 仓库中，先用 git rev-parse --show-toplevel 核对仓库根。进入产品子目录仍会共用外层 Git 历史。只做本地安装与验证，不复制外层目录，不提交、不推送、不修改远程地址。

阅读产品 README 和安装指南（源码版 docs/INSTALL.md，便携包 app/docs/INSTALL.md）。ZIP 核对摘要后解压到新目录，Windows x64 双击 start.cmd，Mac 运行启动.command，Linux 运行 sh start.sh。源码版按指南构建并启动。首次安装使用空闲端口，只监听本机，不注册系统服务。使用实际用户环境，不把演示 HOME 当成真实数据源。

先核对我授权读取的客户端范围。范围不明确时先问我，不自行读取个人历史。可用 ark source discover 核对默认位置。授权全部默认来源后，在「数据管理 → 数据源」点一次「一键注册数据源」，等待自动应用。只授权部分来源就逐个手动注册并应用。保留原有停用项和自定义路径。无需 MCP，不修改反射授权。

核实采集会话数和总览，空白时检查实例、路径、权限、索引和日期筛选。不要把路径已找到当成采集成功。只做演示时，按独立示例验证两条会话合计 37 Token，不把示例接入个人实例。最后告诉我网址、版本、配置位置、各来源状态、停止和重启方法。不要上传数据或展示对话正文。
```

## 数据源

先看[配置说明](CONFIGURATION.md)。授权范围不明确时，不要一键注册。找到了路径还需核对会话数和总览。

## 自建看板

```text
请先读 Agent Reflect 的 docs/DASHBOARDS.md（便携包用 app/docs/），核对实例地址、目标和验收样例。按我指定的范围选择一条路径，不明确时先问我。

总览：只读检查 /api/v1/datasets 和 /api/v1/boards，另行核对浏览器配置。先对账，再选图表。保留旧定义，另存包含 version、datasets 和 boards 的 boards.json。
项目：按项目键限定数据并验证隔离。增加项目页签或改布局前，检查源码支持范围，不要用总览配置代替。
会话：优先复用 tools、skills 或 drawing，交付可导入的 .session-board.json。导入仅收藏，默认只应用到当前项目。已有视图不足时先说明需要扩展的渲染器和数据来源。

仅用授权数据，保留配置和共享范围。用合成样例验证筛选、缺失值和回退。交付文件、入口、验证结果与撤销步骤。分享文件不包含本机定位键、路径或私人数据。
```
