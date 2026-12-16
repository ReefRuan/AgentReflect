# 反射、CLI 与 MCP

[复制历史交接提示词](prompts/HANDOFF.md)

反射用于查找已有项目、会话和看板。新对话可以从历史证据接手，不必唤醒旧对话。时间戳表示已记录的活动，无法证明某个进程现在还在运行。

## 授权与撤销

1. 进入「反射 → 我的视角」，打开共享设置。尚未保存授权时，Agent 无法靠弹窗里的预选读取数据。
2. 首次打开会预选全部看板。只想共享一部分，先取消全选再逐项勾选。搜索仅隐藏不匹配的行，仍计入待共享范围。历史消息单独勾选。
3. 核对保存按钮上方的看板数、隐藏项和历史消息范围。保存后到「Agent 接口」验证可见结果。
4. 撤销时取消对应看板或历史消息的勾选并保存。需要全部撤销时清空选择，保存并重新查询验证。切换来源组合或实例后重新检查授权。

## CLI

使用终端实际显示的端口。源码版从项目根目录执行，便携版从解压根目录执行。示例只做只读查询。

```sh
PORT=8851  # 替换成当前实例端口
if [ -x ./ark ]; then
  PY="$PWD/app/python/bin/python3"
  CLI="$PWD/app/server/reflect.py"
else
  PY=python3
  CLI="$PWD/source/reflect.py"
fi
"$PY" -B "$CLI" --port "$PORT" search --type project
"$PY" -B "$CLI" --port "$PORT" search "项目关键词"
```

先从结果复制 ref，用 describe 查看关联，再用 query_board 读取获准的看板。需要历史消息时使用 search_messages、messages 或 read。任务记录可用时用 read_task。分页时保留同一 snapshot_id。过期后重新搜索，不混用不同快照。空结果时核对实例、权限和时间范围。

## MCP

MCP 是可选的标准输入输出接口。Agent 只需要执行 CLI 时可跳过。若宿主要求 MCP，在单独的 Python 3.11 或更高版本环境中安装 `mcp==1.30.0`，不要修改包内 Python。使用上面的 CLI 绝对路径与端口，将宿主启动程序指向该环境的 Python，参数依次为 `-B`、CLI 路径、`--port`、实际端口、`mcp`。不要把凭据写进提示词。

暂停网关后可用 `--local` 查询对应的本地索引。离线环境必须明确匹配原实例的数据和授权范围，不要自动回退到其他用户或其他实例。
