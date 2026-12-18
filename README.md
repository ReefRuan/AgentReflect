# Agent Reflect Kit · ARK v0.2.0

[![哔哩哔哩](assets/readme/bilibili.svg)](https://www.bilibili.com/video/BV1f4UizgE6X) [![GitHub](assets/readme/github.svg)](https://github.com/ReefRuan) [![交流群](assets/readme/qq-group.svg)](https://qm.qq.com/q/TpFfZHWfw4)　欢迎 ⭐ Star 支持

**简体中文** · [English](README.en.md)

**ARK 是一个本地 Agent 数据平台，提供一张你和 Agent 都能看的统计看板。**

[**↓ 复制这段提示词，发给 Agent 帮你安装**](#安装与首次运行)　·　[手动安装指南](docs/INSTALL.md)　·　[下载正式版 ZIP](https://github.com/ReefRuan/AgentReflect/releases)

<!-- 安装 Agent 请先读 docs/INSTALL.md 和 docs/prompts/INSTALL.md。默认取正式版便携包。缺少匹配包时停止，不自动编译。 -->

<div>
<a href="assets/readme/codex-card.webp"><img align="left" src="assets/readme/codex-card.webp" alt="Codex 统计卡片，展示会话趋势、Token 用量和项目分工" width="288"></a>
<br><br>
<p><em>——你知道 Codex 在你的电脑上留下了多少 GB 的上下文吗？</em></p>
<p><strong>ARK 可以找到 Codex、DSH、Cursor 等 Agent 在本机留下的工作记录与上下文日志。</strong></p>
<p><strong>ARK 也是 Agent 的自省平台，提供只读反射接口，让 Agent 自主搜索这些记录、复盘协作、接手其他 Agent 的工作。</strong></p>
<br clear="all">
</div>

## 总览看板

程序只有几十 MB，免安装依赖。

[![Apollo 总览中的五种客户端、活动日历与项目用量排行](assets/readme/01-apollo.webp)](assets/readme/01-apollo.webp)

这张总览记录了 ARK 自己的开发过程。排在项目用量榜首的 `projectdashboard`，就是 ARK。

## 进入项目，看 Agent 如何协作

选一个项目，打开**协作分析**，看看谁给谁派了任务，哪些 Agent 在同时工作。

*——哦，光是「看板开发」这一个会话，就叫来了 32 个 Luna 子 Agent。* 谁在 *Mega Swarm*？

[![项目的协作结构、模型构成、时间线与协作强度](assets/readme/02b-collaboration.webp)](assets/readme/02b-collaboration.webp)

## 安装与首次运行

把下面这段话复制给能操作你电脑的 Agent。

```text
请按这个仓库的 docs/INSTALL.md 帮我安装 Agent Reflect。下载并校验适合本机的正式版 ZIP，解压启动后告诉我访问地址。不要编译源码。
https://github.com/ReefRuan/AgentReflect
```

<details>
<summary><strong>展开安装提示词，复制给本机 Agent</strong></summary>

```text
请在本机安装或检查 Agent Reflect。先确认操作系统、处理器架构和已有实例。已有可用实例就复用，保留原配置、历史和备份，不停止其他服务。

按仓库根目录的 docs/INSTALL.md 安装正式版便携包。默认使用 https://github.com/ReefRuan/AgentReflect/releases 上最新的稳定版，若我指定正式版本则以指定版本为准。按系统和架构在 Assets 中精确匹配文件名。已有同版 ZIP 可直接校验。用同一版本发行说明中的 SHA-256 核对文件，校验通过后才能解压。

不要下载 Source code、草稿、预发布版或第三方镜像。无需克隆仓库、安装编译工具或自行编译。若无法访问发行页、没有匹配的包或无法通过校验，停止安装并说明原因，不要自动改走源码构建。

如果已有源码检出，先用 git rev-parse --show-toplevel 核对仓库根目录。只做本地安装，不提交、不推送，不修改远程地址。

完整解压到新目录。Windows x64 运行 start.cmd，Apple Silicon Mac 运行启动.command，Linux ARM64 运行 sh start.sh。使用空闲端口，只监听本机，不注册系统服务。需要帮助时查看包内 app/docs/INSTALL.md。

只接入我授权的客户端，范围不明确时先问我。在「数据管理 → 数据源」注册并应用配置，保留已有停用项和自定义路径。不要修改反射共享范围、上传数据或展示对话正文。

确认实际启动的是本次选定的实例，检查总览可以打开，逐个核对已接入的数据源和采集结果。若总览为空，检查实例、路径、权限、索引和日期筛选。最后告诉我访问地址、版本、配置位置、各来源状态，以及怎样停止和重新启动。
```

</details>

**自己安装**

从 [Releases](https://github.com/ReefRuan/AgentReflect/releases) 的 **Assets** 下载与你的系统匹配的 ZIP，按[安装指南](docs/INSTALL.md)校验后完整解压到新目录。**无需编译，也无需另装 Python。**

| 系统 | 在解压目录中启动 |
| --- | --- |
| macOS · Apple Silicon | 双击 `启动.command` |
| Windows x64 | 双击 `start.cmd` |
| Linux ARM64 · glibc | 运行 `sh start.sh` |

1. **选一个客户端。** 打开终端显示的本机地址，进入「数据管理 → 数据源」。可以先手动注册一个客户端，也可以用「一键注册数据源」接入全部默认来源。
2. **看第一个项目。** 等采集完成，点「查看总览」。在项目用量排行里挑一个熟悉的项目，看看哪些会话贡献了这些用量。

原始历史只读，配置和索引保存在本机。你可以单独决定哪些内容允许 Agent 查询。

[总览为空怎么办](docs/CONFIGURATION.md#已找到为什么总览还是空的) · [让 Agent 配置数据源](docs/prompts/SOURCES.md)

## 说完「Swarm it」，到底来了几个 Agent？

在 **项目 → 协作分析 → 委派树** 选中主会话，顺着分支看谁又叫了帮手。

[![产品主会话直接委派给三位助手](assets/readme/02-product.webp)](assets/readme/02-product.webp)

主会话直接委派了三个助手，连同主会话共四条记录。

<details>
<summary>哪些会话读过同一项 Skill？</summary>

在「能力复盘」里选一项 Skill，查看有读取记录的会话。

[![能力复盘按主对话分组并按 Skill 覆盖会话数排行](assets/readme/02c-skills.webp)](assets/readme/02c-skills.webp)

**11 条会话**读过 `luna-parallel`。

</details>

## 不唤醒旧对话，也能接手工作

在 **反射 → 我的视角** 设置共享范围，再从 **Agent 接口** 复制接入提示词，发给新 Agent。只开放目录时能查到标题，核对原话还需开放历史消息。

> 找到这个项目上次的讨论，告诉我最后定了什么。

[![左侧反射搜索与右侧新 Agent 对同一会话的回答](assets/readme/03-reflection.webp)](assets/readme/03-reflection.webp)

左侧是搜索结果，右侧是新 Agent 的回复排版。两边都找到了会话，Agent 未获原文读取权限。

[反射与授权](docs/REFLECTION.md) · [交接提示词](docs/prompts/HANDOFF.md)

## 查看原始数据，定制看板

在 **数据管理 → 数据接口** 打开 `client_totals`，查看各客户端有多少会话记录了 Token 用量。

[![上方为 client_totals 原始数据，下方为同一范围的自定义看板预览](assets/readme/04-data.webp)](assets/readme/04-data.webp)

上方是原始数据，下方是按客户端分组的看板预览。

在 **总览 → ＋** 复制提示词，让 Agent 按你的需求做一张看板。

[看板提示词](docs/prompts/DASHBOARD.md) · [自定义数据集与看板](docs/DASHBOARDS.md)

## 更多指南

[完整使用指南](docs/GUIDE.md) · [多设备与集群](docs/CLUSTER.md) · [便携启动说明](portable/README.md)

## 许可

产品代码使用 [AGPL-3.0-only](LICENSE.txt)。第三方组件见[署名与许可](THIRD-PARTY.txt)。
