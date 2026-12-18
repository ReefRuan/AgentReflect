# Agent Reflect Kit · ARK v0.2.0

[![Bilibili](assets/readme/bilibili-en.svg)](https://www.bilibili.com/video/BV1f4UizgE6X) [![GitHub](assets/readme/github.svg)](https://github.com/ReefRuan) [![Community](assets/readme/qq-group-en.svg)](https://qm.qq.com/q/TpFfZHWfw4)　⭐ Star ARK on GitHub

[简体中文](README.md) · **English**

**ARK is a local data platform with a shared dashboard for you and your agents.** Compare token usage, trace how agents work together, and let a new agent pick up where another left off.

[**↓ Copy the install prompt and send it to your agent**](#installation-and-first-run) · [Installation guide](docs/INSTALL.md) · [Download ZIP](https://github.com/ReefRuan/AgentReflect/releases)

<a href="assets/readme/en/codex-card.webp"><img align="left" src="assets/readme/en/codex-card.webp" alt="Codex session trends, token usage and project counts" width="288"></a>
<br><br>
<p><em>How many gigabytes of context has Codex left on your computer?</em></p>
<p>ARK finds the activity records and context logs that Codex, DSH, Cursor and other clients save locally.</p>
<p>Agents can query the same data through the read-only Reflection API. Within the scope you share, they can search past sessions, review how they divided the work and take over a task.</p>
<br clear="all">

## Overview

The download is only a few dozen megabytes. All dependencies are included.

[![Five clients, an activity calendar and projects ranked by token usage](assets/readme/en/01-apollo.webp)](assets/readme/en/01-apollo.webp)

This is the dashboard we used while building ARK. That project at the top of the token chart, `projectdashboard`? That's ARK itself.

## See who delegated what

Open a project and select **Collaboration** to see who assigned each task and which agents worked in parallel.

*One session, “看板开发” (Dashboard development), called in 32 Luna subagents.* Who ordered the *Mega Swarm*?

[![Collaboration graph, model breakdown and timeline, with the 32 Luna subagents circled](assets/readme/en/02b-collaboration.webp)](assets/readme/en/02b-collaboration.webp)

## Installation and first run

ARK starts in Chinese. Select **English** in the header to switch languages. The linked guides are in Chinese. Project and session names appear as recorded.

Send this to an agent that can run commands on your computer.

```text
Follow docs/INSTALL.md in https://github.com/ReefRuan/AgentReflect to install Agent Reflect. Download and verify the stable ZIP for this machine, extract it, start ARK and give me the local URL. Do not build from source.
```

<details>
<summary><strong>Copy the full installation prompt</strong></summary>

```text
Install or check Agent Reflect on this machine. Identify the OS, processor architecture and running instances first. Reuse a working instance if available. Preserve settings, history and backups. Do not stop other services.

Follow docs/INSTALL.md in the repository root. Use the latest stable portable release at https://github.com/ReefRuan/AgentReflect/releases unless I specify a particular stable version. Match the asset filename to the OS and architecture. You can reuse an existing ZIP for that version. Verify its SHA-256 against the release notes for that version before extracting it.

Do not use source archives, drafts, prereleases or third-party mirrors. Do not clone the repository, install build tools or compile anything. If the release is inaccessible, no package matches or verification fails, stop and explain why. Do not fall back to a source build.

If a checkout already exists, verify its root with git rev-parse --show-toplevel. Install locally only. Do not commit, push or change remotes.

Extract the entire ZIP into a new directory. Run start.cmd on Windows x64, 启动.command on Apple silicon or sh start.sh on Linux ARM64. Use an available port, bind only to loopback and do not register a system service. See app/docs/INSTALL.md in the package for help.

Connect only the clients I authorize. Ask if the scope is unclear. Register and apply the configuration in Data → Data sources. Preserve disabled entries and custom paths. Do not change Reflection permissions, upload data or display message contents.

Confirm that you started the selected instance, check that Overview opens and verify the results for each connected source. If Overview is empty, check the instance, paths, permissions, index and date filters. Report the local URL, version, configuration location, source status and how to stop and restart ARK.
```

</details>

**Install it yourself**

Download the ZIP for your platform from **Assets** on the [Releases page](https://github.com/ReefRuan/AgentReflect/releases). [Verify the checksum](docs/INSTALL.md) and extract the entire archive into a new directory. **No compiler or separate Python installation required.**

| Platform | Start from the extracted directory |
| --- | --- |
| macOS · Apple silicon | Double-click `启动.command` |
| Windows x64 | Double-click `start.cmd` |
| Linux ARM64 · glibc | Run `sh start.sh` |

1. **Connect a client.** Open the local URL shown in the terminal. Under **Data → Data sources**, register a single client or add all default sources at once.
2. **Explore a project.** Once collection finishes, open **Overview**. Pick a familiar project in the usage rankings and see which sessions account for its token usage.

ARK reads the original logs without modifying them. Settings and indexes stay on your machine. You control what agents can query.

[Troubleshoot an empty Overview](docs/CONFIGURATION.md#已找到为什么总览还是空的) · [Source setup prompt](docs/prompts/SOURCES.md)

## When you say “Swarm it,” how many agents show up?

In **Projects → Collaboration → Delegation tree**, select the main session and follow the branches to see which agents called for help.

[![The main session delegated directly to three assistants](assets/readme/en/02-product.webp)](assets/readme/en/02-product.webp)

Three direct assistants plus the main session make four records.

<details>
<summary>Which sessions read the same skill?</summary>

Open **Skills** and select a skill to see which sessions have read it.

[![Skills grouped by main session and ranked by session coverage](assets/readme/en/02c-skills.webp)](assets/readme/en/02c-skills.webp)

**11 sessions** read `luna-parallel`.

</details>

## Hand off a task without reopening the old session

Set the sharing scope in **Reflection → My view**. Copy the connection prompt from **Agent API** and send it to the new agent. Directory access lets it find titles. To check the original wording, grant access to message history as well.

> Find our last discussion about this project. What did we decide?

[![Reflection search results beside the new agent’s response](assets/readme/en/03-reflection.webp)](assets/readme/en/03-reflection.webp)

Both searches found the same session. The response on the right shows what the agent could report without access to the messages.

[Reflection and permissions](docs/REFLECTION.md) · [Handoff prompt](docs/prompts/HANDOFF.md)

## Inspect the data and build a dashboard

Open `client_totals` under **Data → Data API** to see how many sessions per client recorded token usage.

[![Raw client_totals rows above a custom dashboard built from the same data](assets/readme/en/04-data.webp)](assets/readme/en/04-data.webp)

The preview below the table groups those records by client.

Select **＋** in **Overview** and copy the prompt to ask an agent to build your own dashboard.

[Dashboard prompt](docs/prompts/DASHBOARD.md) · [Custom datasets and dashboards](docs/DASHBOARDS.md)

## More guides

[User guide](docs/GUIDE.md) · [Multiple devices and clusters](docs/CLUSTER.md) · [Portable launcher](portable/README.md)

## License

ARK is licensed under [AGPL-3.0-only](LICENSE.txt). See [third-party notices](THIRD-PARTY.txt) for component licenses.
