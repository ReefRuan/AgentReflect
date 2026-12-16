# 安装与启动

## 已下载 ZIP

核对版本和 SHA256 后解压到新目录，保留整个 Agent Reflect 文件夹。Windows x64 先全部提取并双击 start.cmd，Mac 双击「启动.command」，Linux 在解压目录执行 `sh start.sh`。直接运行便携包无需 GitHub CLI。Windows 下载中断、附件混淆或校验失败时，参见[Windows x64 下载和校验](../docs/INSTALL.md#windows-x64)。打开终端显示的本机网址，按 Ctrl+C 退出。

## 已克隆源码

Windows x64 在项目根目录运行 .\portable\start.cmd。首次下载需要 PowerShell、已授权的 gh 和 portable\versions\windows-x64.pin。脚本先核对 SHA256，再解压、缓存并启动。没有版本指针时请使用已验证的 Windows ZIP。

在 macOS 或 Linux 项目根目录执行 `sh portable/start.sh`。脚本支持 Apple Silicon Mac 和 Linux ARM64，首次下载需要可用的 gh、unzip、系统 SHA256 工具和仓库访问权限。

启动脚本从 versions 目录读取对应的 macos-arm64.pin 或 linux-arm64.pin，按版本下载 ZIP，核对摘要后才解压。若该版本未提供指针，请[从源码构建](../docs/INSTALL.md#从源码运行)或使用已验证的本地 ZIP。不要自行填写摘要绕过验证。

## 更新与离线使用

先退出运行中的实例。使用新版源码附带的指针启动，摘要变化时会下载到新的缓存目录。后续启动复用本机缓存，不会重新校验其中的文件。只在可信工作区使用。程序更新不会替换用户目录里的配置。
