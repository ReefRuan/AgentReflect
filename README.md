# Agent Reflect

上次的对话做到哪了？哪个项目用了最多 Token？Agent Reflect 在本机整理不同客户端的历史，让你按项目查看用量，也让新会话在授权范围内查回原来的决定。

**[复制安装提示词，让本机 Agent 帮你装好](docs/prompts/INSTALL.md)**

| 我想做什么 | 交给 Agent | 自己操作 |
| --- | --- | --- |
| 安装、升级或换台电脑 | [安装提示词](docs/prompts/INSTALL.md) | [安装与启动](docs/INSTALL.md) |
| 接入 Codex、DSH、Cursor、WorkBuddy 或 Kimi | [数据源提示词](docs/prompts/SOURCES.md) | [配置和空白总览排查](docs/CONFIGURATION.md) |
| 做一张自己的看板 | [看板提示词](docs/prompts/DASHBOARD.md) | [定义数据集和图表](docs/DASHBOARDS.md) |
| 不唤醒旧对话，继续上次的工作 | [交接提示词](docs/prompts/HANDOFF.md) | [反射、CLI 和 MCP](docs/REFLECTION.md) |

## 第一次运行

将已核验的便携包解压到新目录。Windows x64 双击 start.cmd，Apple Silicon Mac 双击「启动.command」，Linux ARM64 运行 `sh start.sh`。打开终端显示的本机地址。没有便携包时按[源码构建步骤](docs/INSTALL.md#从源码运行)操作。

想接入全部默认来源，在「数据管理 → 数据源」点击「一键注册数据源」。只想查看某个客户端，选择手动注册。等采集完成后点「查看总览」。原始历史只读，配置和索引写在本机。共享给 Agent 的范围由你另行设置。

[完整使用指南](docs/GUIDE.md) · [多设备与集群](docs/CLUSTER.md) · [便携启动说明](portable/README.md)

## 许可

产品代码使用 [AGPL-3.0-only](LICENSE.txt)。第三方组件见[署名与许可](THIRD-PARTY.txt)。

## 复制给本机 Agent

```text
请在本机安装或检查 Agent Reflect，让我能在总览看到已授权的本机用量。先确认系统、处理器架构和已有实例。已有可用实例就复用，保留原配置、历史和备份，不停其他服务。已有本地便携 ZIP 就校验后直接安装，无需联网查找。缺包时再到 https://github.com/ReefRuan/AgentReflect/releases 下载对应平台的便携包，找不到就向我要，不用第三方镜像。

源码版以同时包含 README.md、docs/GUIDE.md 和 source/ 的目录为产品根，提示词在 docs/prompts/。便携包的文档在 app/docs/。若源码位于 Git 仓库中，先用 git rev-parse --show-toplevel 核对仓库根。进入产品子目录仍会共用外层 Git 历史。只做本地安装与验证，不复制外层目录，不提交、不推送、不修改远程地址。

阅读产品 README 和安装指南（源码版 docs/INSTALL.md，便携包 app/docs/INSTALL.md）。ZIP 核对摘要后解压到新目录，Windows x64 双击 start.cmd，Mac 运行启动.command，Linux 运行 sh start.sh。源码版按指南构建并启动。首次安装使用空闲端口，只监听本机，不注册系统服务。使用实际用户环境，不把演示 HOME 当成真实数据源。

先核对我授权读取的客户端范围。范围不明确时先问我，不自行读取个人历史。可用 ark source discover 核对默认位置。授权全部默认来源后，在「数据管理 → 数据源」点一次「一键注册数据源」，等待自动应用。只授权部分来源就逐个手动注册并应用。保留原有停用项和自定义路径。无需 MCP，不修改反射授权。

核实采集会话数和总览，空白时检查实例、路径、权限、索引和日期筛选。不要把路径已找到当成采集成功。只做演示时，按独立示例验证两条会话合计 37 Token，不把示例接入个人实例。最后告诉我网址、版本、配置位置、各来源状态、停止和重启方法。不要上传数据或展示对话正文。
```
