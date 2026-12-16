# 安装与升级

[交给 Agent 安装](prompts/INSTALL.md) · [配置数据源](CONFIGURATION.md) · [只用合成数据体验](#两条合成会话)

## 使用便携包

选择匹配系统和架构的 ZIP。用可信的 SHA256 清单核对下载文件。Windows 可在 PowerShell 运行 `Get-FileHash -Algorithm SHA256 文件名`，Mac 可运行 `shasum -a 256 文件名`，Linux 可运行 `sha256sum 文件名`。校验不符就停止。解压到新的空目录，保留整个 Agent Reflect 文件夹。

| 系统 | 在解压目录启动 |
| --- | --- |
| macOS Apple Silicon | 双击「启动.command」或运行 `./ark` |
| Windows x64 | 全部提取后双击 start.cmd，浏览器会自动打开 |
| Linux ARM64 glibc | 运行 `sh start.sh` 或 `./ark` |

启动器会初始化缺少的配置。使用终端打印的本机地址。不要为了访问另一个实例而停止原服务。没有对应平台的包时不要混用其他平台的二进制文件。

### 下载或启动遇到问题

- 已有便携 ZIP 时直接校验、解压，无需再查找 Release。浏览器下载受阻时，可用已获授权的 GitHub CLI 运行 `gh release download <版本号> -R ReefRuan/AgentReflect -p <便携包文件名>`，先替换两个占位符。找不到匹配版本时向提供方索取 ZIP 和校验值。
- Mac 和 Linux 上，`./ark --help` 只显示帮助。请在解压后的目录运行 `./ark`。
- 如果浏览器提示仅支持本机同源访问，将终端显示的完整地址粘贴到地址栏直接打开。已有配置或数据时先核对实例和端口，保留原服务和数据。

### Windows x64

#### 下载和校验

在 [Releases](https://github.com/ReefRuan/AgentReflect/releases) 选择对应版本的 `AgentReflect-windows-x64.zip`。已有 ZIP 可直接校验。直接启动只需完整的 ZIP，无需另装 GitHub CLI、Python、Node.js 或 Rust。

浏览器下载受阻时，可在空目录打开 PowerShell，用有仓库访问权限的 GitHub CLI 按文件名下载。私有草稿仅对有相应权限的账号可见。输入提供方给出的完整版本标签，避免选到其他平台或旧版本。

```powershell
$tag = Read-Host '输入完整版本标签'
gh release download $tag -R ReefRuan/AgentReflect -p 'AgentReflect-windows-x64.zip' -D .
if ($LASTEXITCODE -ne 0) { throw '下载失败，请检查版本、权限和网络' }
```

在 ZIP 所在目录运行以下命令。输入同一版本发行说明中列出的 ZIP SHA-256，或提供方给出的可信摘要。

```powershell
$zip = '.\AgentReflect-windows-x64.zip'
$expected = (Read-Host '输入 ZIP 的 SHA-256').Trim()
if ($expected -notmatch '^[0-9a-fA-F]{64}$') { throw '摘要应为 64 位十六进制字符' }
$actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256 -ErrorAction Stop).Hash
if ($actual -ne $expected) { throw '摘要不匹配，请勿解压或运行' }
Write-Output 'ZIP 校验通过'
```

- `windows-x64.pin` 是包含版本标签和 ZIP 摘要的文本文件。核对标签后使用第二列，不能用 pin 文件自身的哈希值。若 ZIP 打开后只有一行文本，请检查是否把 pin 保存成了 ZIP。
- 下载中断或校验失败时，换一个空目录重新下载并校验。自动安装工具应按附件的 `name` 匹配，不能依赖返回顺序。优先使用上面的下载命令，避免用文本管道保存二进制响应。

#### 解压和启动

右键 ZIP 选择「全部提取」，解压到新的空目录。打开解压后的 `Agent Reflect` 文件夹，确认 `start.cmd` 和 `app` 在同一层，再双击 `start.cmd`。请勿从压缩包预览窗口启动或只复制脚本。

保留命令行窗口，浏览器未自动打开时访问窗口显示的本机地址。要指定空闲端口，在 `Agent Reflect` 文件夹内运行 `.\start.cmd --port 18841 --no-browser`。按 Ctrl+C 停止本次启动的服务。更换端口不会隔离用户配置。

首次使用时选择「数据管理 → 数据源」。一键注册会添加检测到的默认来源并开始本机采集。只授权部分来源时使用「手动注册」，输入盘符开头的完整路径，按需启用并应用配置。默认配置和索引保存在 `%USERPROFILE%\.agentreflect`，独立于安装目录。命令行工具在 `app\bin\ark.exe`。

**独立验收遇到权限错误时**，如果提示 `expected current-user-only protected directory`，先检查是否手动设置了 `ARK_HOME`。普通安装无需设置它。需要隔离测试时，在新的 PowerShell 窗口中进入解压后的 `Agent Reflect` 目录，指定一个尚不存在的子目录，让启动器创建仅当前用户可访问的目录。不要预先创建该子目录、放宽权限或删除原有配置。

```powershell
$env:ARK_HOME = Join-Path $env:LOCALAPPDATA ("AgentReflect-Test-" + [guid]::NewGuid())
.\start.cmd --port 18848 --no-browser
```

此设置只影响当前窗口及其子进程。请选空闲端口。独立配置仍可发现本机数据源，空白验收时不要注册或启用来源。

从源码启动时，请先确认仓库中有 `portable\versions\windows-x64.pin`，再在项目根目录运行 `.\portable\start.cmd`。缺少指针时使用上面的 ZIP 安装方式。

## 从源码运行

在 macOS 或 Linux 的项目根目录执行。需要 Rust、C 编译工具和带 SQLite 的系统 Python 3.9 或更高版本。首次编译可能需要下载锁定依赖。以下测试使用临时目录，退出后不保留演示数据。

```sh
sh build.sh
python3 -B tests/smoke.py
```

若仓库带匹配的版本指针，也可以在根目录执行 `sh portable/start.sh`，首次下载需要 gh、unzip、SHA256 工具和仓库读取权限。没有指针就按上面的源码步骤操作。

要使用本机配置，从项目根目录执行下面的命令。遇到权限、路径或配置错误请停止检查，不要删除旧配置。

```sh
APP="$PWD/source"
ARK="$APP/backend/registry/target/release/ark"
if [ ! -e "${ARK_HOME:-$HOME/.agentreflect}/default/agentreflect.toml" ]; then
  "$ARK" init || exit 1
fi
"$ARK" start "$APP" --manage
```

## 接入本机

用真实用户环境启动。打开「数据管理 → 数据源」，在授权范围内[注册并验证来源](CONFIGURATION.md)。如果只想试用，请跳过注册，用下面的独立示例。

## 两条合成会话

先开一个新终端，源码版进入已经构建的 source 目录，便携版进入含 ark 的解压根目录。把输出的目录位置记下来。示例文件和运行状态都留在代码目录外。下次重开时复用该目录，不要重复生成示例。

```sh
umask 077
APP="$(pwd -P)"
LAB="$(mktemp -d "$HOME/agent-reflect-demo.XXXXXXXX")" || exit 1
printf '演示目录 %s\n' "$LAB"
mkdir -p "$LAB/.workbuddy/projects/sample" "$LAB/tmp" || exit 1
printf '%s\n' '{"type":"message","timestamp":1735689600,"providerData":{"messageId":"sample-a","usage":{"totalTokens":37}}}' > "$LAB/.workbuddy/projects/sample/a.jsonl"
printf '%s\n' '{"type":"message","timestamp":1735689600,"providerData":{"messageId":"sample-b"}}' > "$LAB/.workbuddy/projects/sample/b.jsonl"
cat > "$LAB/boards.json" <<'JSON'
{"version":1,"datasets":[
  {"name":"clients","title":"客户端历史","dataset":"client_totals","method":"query","params":{},"transform":{}}
],"boards":[
  {"title":"各客户端的会话数","from":"clients","view":"bars","label":"agent","value":"sessions"}
]}
JSON
```

示例只有日志，没有 WorkBuddy 会话数据库。页面提示「部分缺失」符合预期。第二条会话没有用量记录，不能把它当作消耗为零。

## 实例与启动

```sh
if [ -x "$APP/ark" ]; then ARK="$APP/ark"; else ARK="$APP/backend/registry/target/release/ark"; fi
demo() { HOME="$LAB" ARK_HOME="$LAB/profiles" "$ARK" --profile demo "$@"; }
demo init
demo source add workbuddy --path "$LAB/.workbuddy"
demo source inspect workbuddy
demo config set boards "$LAB/boards.json"
demo config validate
demo start "$APP" --manage
```

最后一条命令在前台运行。看到本机地址后，保留该终端。打开地址进入总览。要试网页操作，在「数据管理 → 数据源」点击「应用配置」，等待采集完成，点击「查看总览」。已由 CLI 注册的路径无需再次添加。若由 Agent 启动，保留运行会话并记录如何停止。

## 核对结果

1. 使用终端输出的本机地址。不要假定端口固定。看板首次加载可能需要几秒。总览清除筛选或选择 2025-01-01，应显示 2 条会话、1 条有 Token 记录、合计 37 Token。
2. 在「数据管理 → 派生集与看板」选「Agent 配置」，打开「各客户端的会话数」。WorkBuddy 应为 2。也可把 `/apollo.html?view=protection&tab=boards&origin=agent` 接在本机地址的端口后。
3. 无浏览器时，检查同一端口的 `/api/v1/boards` 和 `/api/v1/datasets/client_totals`。核对看板定义和 workbuddy 行的 sessions、known、tokens 分别为 2、1、37。明确说明没有验收页面。遇到空结果先等首轮采集结束，检查来源状态和路径，避免重复注册。
4. 用 Ctrl+C 停止本次服务。保留 APP、LAB 和上面的 demo 函数，重新执行 `demo start "$APP" --manage`，使用新输出的地址复查。重开终端时先还原 APP、LAB、ARK 和 demo 函数。不要再次 init。

## 升级、停止与卸载

按 Ctrl+C 停止本次启动的进程。升级前先保存配置副本、记录配置实例和版本，并备份需要保留的数据。在新目录验证新版本。同一配置一次只启动一个进程。回退前核对配置和数据库格式兼容性。

卸载时只移走本次安装的程序目录。来源文件、实例、备份和浏览器数据独立保存。不要删除原始会话或把整个主目录当作安装目录。
