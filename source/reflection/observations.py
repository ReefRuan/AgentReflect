"""Owner-only provenance and opt-in observations of the existing analytics snapshot."""

import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from board_frames import FRAMES
from dataset_service import VIEWS, digest
from master_source import NATIVE

FILES = {
    "inventory": ["客户端目录与文件清单"],
    "directory": ["Codex state_5.sqlite"],
    "projects": ["Codex state_5.sqlite"],
    "analytics": [
        "Codex SQLite", "JSONL", "压缩日志", "Cursor IDE / CLI / ACP",
        "WorkBuddy 会话库与 JSONL", "Kimi 桌面端与 CLI 状态文件、事件日志",
    ],
    "team": ["工单 Markdown", "修订 JSONL"],
    "protection": ["本机保护版本与清单"],
}
METHOD = {
    "inventory": "按客户端、检索词和偏移量读取资产清单。",
    "team": "读取工单快照，按指定修订号截断历史记录。",
    "protection": "读取本机保护范围和版本状态。",
    "directory": "合并项目根、会话目录及父子关系，排除归属不明的会话。",
    "projects": "按项目和会话选择器读取目录，需要证据时再读会话日志。",
    "analytics": "读取最近一次客户端汇总，保留未知日期、用量与覆盖状态。",
    "storage_usage": "按客户端和文件类别累加实际字节。文件占用不按消息日期回推。",
    "project_usage": "未归档 Codex 会话与工作目录精确匹配的 DSH 会话，按北京时间创建日汇总累计 Token。",
    "session_directory": "按项目归属筛选会话，保留摘要键与归档标记。",
    "delegations": "按父子会话键列出直接委派关系。",
    "lifecycle": "最后更新减创建时间，包含空闲。",
    "team_events": "按工单和修订号展开执行日志。",
    "collaboration_events": "读取已登记的协作证据关系和产物。",
    "skill_pairs": "按同一会话中共同出现的 Skill 配对。",
    "workstations": "整合项目会话与工作区匹配的客户端目录。",
}


def sources(server):
    items = {}
    for name, (title, _) in VIEWS.items():
        items[name] = {
            "dataset": name,
            "source": name,
            "title": title,
            "inputs": [],
            "file_kinds": FILES[name],
            "method": METHOD[name],
        }
    for name, (title, rollup) in NATIVE.items():
        items[name] = {
            "dataset": name,
            "source": "rust",
            "title": title,
            "inputs": ["event_facts"] if rollup else [],
            "enabled": bool(getattr(getattr(server, "master", None), "enabled", False)),
            "file_kinds": ["Rust Master SQLite"],
            "method": f"按{title}聚合已索引事件，保留未知结果与时间缺口。"
            if rollup
            else "按过滤条件和事件游标读取 Master 事实表。",
        }
    for name, frame in FRAMES.items():
        source = frame["source"]
        kinds = FILES[source].copy()
        if (
            name.startswith(("skill_", "tool_", "session_", "wait_"))
            or name == "workstations"
        ):
            kinds.append("会话 JSONL")
        if name == "project_usage":
            kinds.extend(["DSH JSONL", "DSH 压缩日志"])
        if name == "storage_usage":
            kinds = kinds[1:]
        method = METHOD.get(name)
        if not method and source == "analytics":
            method = "按会话起始日期归集会话及已知累计 Token，缺失用量不补零。"
        items[name] = {
            "dataset": name,
            "title": frame["title"],
            "source": source,
            "file_kinds": kinds,
            "inputs": [source],
            "method": method
            or f"按「{frame['title']}」口径读取 {source}，投影字段 "
            + ", ".join(f["name"] for f in frame["fields"]),
        }
    definitions = getattr(server, "definitions", {})
    for name, table in getattr(server, "extensions", {}).items():
        items[name] = {
            "dataset": name,
            "title": name,
            "source": "extension",
            "file_kinds": [Path(table.path).suffix or "扩展表"],
            "inputs": [name],
            "method": "仅读取已注册扩展表的声明字段。",
        }
    for name, definition in definitions.items():
        root = definition["from"]
        seen = set()
        while root in definitions and root not in seen:
            seen.add(root)
            root = definitions[root]["from"]
        items[name] = {
            "dataset": name,
            "title": definition["title"],
            "source": "derived",
            "file_kinds": items.get(root, {}).get("file_kinds", []),
            "inputs": [definition["from"]],
            "method": json.dumps(definition.get("transform", {}), ensure_ascii=False),
        }
    return list(items.values())


def current(server):
    history = getattr(server, "history", None)
    if not history:
        raise OSError
    with history.lock:
        snapshot = history.snapshot
        if not snapshot or history.index_failed:
            raise OSError
    rows = [
        {"agent": s["id"], "kind": k, "bytes": n, "state": s["state"]}
        for s in snapshot["sources"]
        for k, n in s["storage"].items()
    ]
    if not rows:
        raise OSError
    return {
        "time": datetime.fromtimestamp(
            snapshot["updated"] / 1000, timezone.utc
        ).isoformat(timespec="milliseconds"),
        "bytes": sum(r["bytes"] for r in rows),
        "rows": rows,
        "states": {s["id"]: s["state"] for s in snapshot["sources"]},
    }


def storage(server, save):
    folder = server.reflection_policy.path.parent
    path = folder / "storage-observations.sqlite"
    if not save and not path.exists():
        return []
    if save:
        point = current(server)
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.touch(mode=0o600, exist_ok=True)
    connection = sqlite3.connect(
        path if save else path.absolute().as_uri() + "?mode=ro", uri=not save
    )
    with closing(connection) as db, db:
        if save:
            db.execute(
                "CREATE TABLE IF NOT EXISTS points (stamp TEXT PRIMARY KEY, payload TEXT NOT NULL)"
            )
            # A second click on the same analysis snapshot is not another observation.
            db.execute(
                "INSERT OR IGNORE INTO points VALUES (?,?)",
                (point["time"], json.dumps(point)),
            )
            db.execute(
                "DELETE FROM points WHERE stamp NOT IN (SELECT stamp FROM points ORDER BY stamp DESC LIMIT 365)"
            )
        return [
            json.loads(row[0])
            for row in db.execute("SELECT payload FROM points ORDER BY stamp")
        ]


def observe(server, action):
    if action == "source_info":
        items = sources(server)
        partial = False
    else:
        items = storage(server, action == "storage_snapshot")
        partial = not items or any(
            s != "ready" for p in items for s in p["states"].values()
        )
    return {
        "items": items,
        "coverage": "partial" if partial else "ready",
        "snapshot_id": digest(items),
        "observed_at": datetime.now(timezone.utc).isoformat(),
    }
