# 自建看板

[复制看板提示词](prompts/DASHBOARD.md) · [先创建两条合成会话](INSTALL.md#两条合成会话)

先用安装指南生成的 boards.json 做练习。已有看板时请复制配置、保留原文件，使用单独的实例测试。

### 改一张看板

1. 在「数据管理 → 数据接口」查字段。先看 `client_totals`，一行代表一个客户端。sessions 是会话数，known 是有用量记录的会话数，tokens 是已知用量合计。按开始日统计可选 `daily_activity`，不能把会话总量解释成当天增量。
2. 保留安装示例里的 clients 数据集。在 boards 数组追加下面的对象。from 必须对应 datasets 中的 name，不能直接填表名。柱状图需要分类字段 label 和数值字段 value。验证明细时可先用 `"view":"table"`。
3. 将完整 JSON 保存到新文件。用新实例挂载，或在原实例停止后修改 boards 路径再启动。选择「Agent 配置」读取挂载文件。浏览器的「编辑配置 · 导入与导出」保存到当前站点，保存前导出旧配置。换端口后浏览器本地配置可能不同。
4. 新数据集可以在单独的 JSON 文件中定义。例如下方第二段把每天的会话数按客户端汇总。挂载后在接口目录查找 custom_sessions，用同一批数据和原表对账。需要外部转换时，只使用自己审查过的程序，记录输入快照、字段、算法版本和覆盖率。离线结果不会自动更新。

```json
{"title":"有用量记录的会话数","from":"clients","view":"bars","label":"agent","value":"known"}
```

```json
{"datasets":[{"name":"custom_sessions","title":"按客户端汇总会话","from":"daily_activity","transform":{"group_by":["agent"],"metrics":[{"op":"sum","field":"sessions","as":"sessions_sum"}]}}]}
```

在演示终端按 Ctrl+C 停止示例服务。把修改后的完整文件保存为 `$LAB/boards-v2.json`，确认文件存在后执行以下命令。

```sh
demo config set boards "$LAB/boards-v2.json"
demo start "$APP" --manage
```

重新打开看板，第一张显示 2 条会话，第二张显示 1 条有用量记录的会话。要回退，停止示例服务，改回 `demo config set boards "$LAB/boards.json"` 后重启。
