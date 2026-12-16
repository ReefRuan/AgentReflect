# 安装与升级

[交给 Agent 安装](prompts/INSTALL.md) · [配置数据源](CONFIGURATION.md) · [只用合成数据体验](#两条合成会话)

## 使用便携包

已有可用实例就直接打开。已有 ZIP 可跳到下方校验。源码含对应平台的版本指针时，可用 [portable/start.sh](../portable/README.md) 自动下载、校验并缓存。

### 从 GitHub Release 下载

私有仓库优先用已登录且有读取权限的 GitHub CLI。下面的命令只列出包名、版本、草稿状态和摘要。选择目标版本，草稿只用于明确指定的验收。不要把临时签名链接贴到日志里。

```sh
gh api --paginate repos/ReefRuan/AgentReflect/releases --jq '.[] | .tag_name as $tag | .draft as $draft | .assets[] | [$tag,$draft,.name,.digest] | @tsv'
```

在同一个终端运行以下命令，按提示填写上表的标签和完整文件名。Apple Silicon 选 `AgentReflect-macos-arm64.zip`，Linux ARM64 glibc 选 `AgentReflect-linux-arm64.zip`。

```sh
(
  set -eu
  printf 'Release tag: '
  read -r tag
  printf 'ZIP: '
  read -r asset
  case "$asset" in
    AgentReflect-macos-arm64.zip|AgentReflect-linux-arm64.zip) ;;
    *) exit 1 ;;
  esac
  dest=$(mktemp -d ./agentreflect.XXXXXXXX)
  gh release download "$tag" -R ReefRuan/AgentReflect -p "$asset" -D "$dest"
  printf 'ZIP: %s/%s\n' "$dest" "$asset"
)
```

浏览器下载被拦截时，直接改用上面的命令。下载列表消失不能证明下载失败，先检查保存位置和是否自动解压。缺少原始 ZIP 时重新获取可校验的文件。

### 校验与启动

将本地结果与对应文件的 `digest` 去掉 `sha256:` 前缀后比较。若缺失，先取得可信校验清单。

选择匹配系统和架构的 ZIP。用可信的 SHA256 清单核对下载文件。Mac 可运行 `shasum -a 256 文件名`，Linux 可运行 `sha256sum 文件名`。校验不符就停止。解压到新的空目录，保留整个 Agent Reflect 文件夹。

| 系统 | 在解压目录启动 |
| --- | --- |
| macOS Apple Silicon | 双击「启动.command」或运行 `./ark` |
| Linux ARM64 glibc | 运行 `sh start.sh` 或 `./ark` |

启动器会初始化缺少的配置。使用终端打印的本机地址。不要为了访问另一个实例而停止原服务。没有对应平台的包时不要混用其他平台的二进制文件。

### 页面打不开时

便携版直接运行 `./ark` 会自动初始化缺失的配置并启动。运行 `./ark --help` 只会显示帮助。保留启动终端，每次重启都用新打印的地址。

若自动打开页面提示“仅支持本机同源访问”，将完整地址粘贴到浏览器地址栏并回车。跨站导航可能被拒绝，即使命令行请求返回 HTTP 200。确认浏览器显示总览即可完成启动验收，无需关闭同源检查或重启服务。用户可能已在网页自行接入来源，先确认操作再判断配置变化，保留其配置和索引。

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
