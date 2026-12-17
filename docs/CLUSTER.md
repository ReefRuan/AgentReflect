# 多设备与集群

单机使用无需部署集群。跨设备汇总时，Worker 在各自的设备上提取增量，同一汇总库由一个 Master 写入。Worker 可以不上看板，按需上报后退出。普通便携包不会自动发现其他电脑，也不会自动建立网络连接。

## 用合成数据在一台机器上演练

在 macOS 或 Linux 上，便携版进入解压后的 Agent Reflect 目录，源码版进入已构建的 source 目录。以下命令在独立临时目录里生成 Codex 样例，不读取已注册的来源。

```sh
umask 077
APP="$(pwd -P)"
if [ -x "$APP/ark" ]; then BASE="$APP/app/server"; else BASE="$APP"; fi
NODE="$BASE/backend/collector/target/release/agentreflect-node"
DIR=$(mktemp -d "${TMPDIR:-/tmp}/node.XXXXXXXX") || exit 1
printf '%s\n' '{"type":"session_meta","timestamp":"2025-01-01T00:00:00Z","payload":{"id":"11111111-1111-4111-8111-111111111111","cwd":"/work/demo"}}' '{"type":"event_msg","timestamp":"2025-01-01T00:00:00Z","payload":{"type":"task_complete"}}' > "$DIR/sample.jsonl"
"$NODE" stage "$DIR/queue.sqlite" device1 demo codex "$DIR/sample.jsonl"
"$NODE" status "$DIR/queue.sqlite"
"$NODE" send "$DIR/queue.sqlite" > "$DIR/batch"
"$NODE" receive "$DIR/master.sqlite" device1 demo codex < "$DIR/batch" > "$DIR/receipt"
"$NODE" ack "$DIR/queue.sqlite" < "$DIR/receipt"
"$NODE" status "$DIR/queue.sqlite"
"$NODE" ledger "$DIR/master.sqlite"
```

## 跨设备时要核对什么

- 分别在来源设备运行 stage、send，在汇总设备运行 receive。通过受信任的私有通道传递批次与回执。设备标识、项目别名和来源类型必须匹配。摘要不能代替身份校验。
- 只有回执确认后才释放对应的积压。回执丢失时重发原批次。不要直接改写序号或复制正在写入的数据库。
- 核对 status 的 acked 和 ledger 的 received。恢复旧库后，即使队列为空也可能存在缺口。先保留双方现场，核对备份和流标识。
- 批次可能包含时间、工具、来源等信息。队列不能代替原始文件备份。演练只验证交付与回执，汇总库不会自动接入当前看板。
