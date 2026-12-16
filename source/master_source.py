"""Read-only adapter for an explicitly configured local Rust Master."""
import json
import os
from pathlib import Path
import re
import socket as unix
import subprocess

from local_storage import native_program

DEFAULT_MASTER = native_program("master", "agentreflect-master")
NATIVE = {
    "event_facts": ("事件事实", None),
    "event_tools": ("工具调用与返回", "tools"),
    "event_activity": ("UTC 事件时间分布", "activity"),
    "event_sessions": ("事件会话汇总", "sessions"),
}
OPTIONS = ("project", "source", "session", "tool", "since_ms", "until_ms", "limit", "snapshot")


def fields(name):
    pairs = [("source", "string")]
    if name == "event_facts":
        pairs += [(s, "integer") for s in ("id", "seq", "time_ms")]
        pairs += [(s, "string") for s in ("session_id","project","phase","tool","call_id","outcome")]
        pairs.append(("available", "boolean"))
    else:
        pairs += {"event_tools":[("tool","string")], "event_activity":[("day","string")],
                  "event_sessions":[("session_id","string"),("project","string"),("available","boolean")]}[name]
        pairs += [(s,"integer") for s in ("events","calls","results","failed","ok","unknown",
                                          "invalid","unindexed","missing_time","first_ms","last_ms")]
    return [{"name":key, "type":kind} for key,kind in pairs]


class MasterError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class Master:
    """The database/socket/binary are deployment settings, never request fields."""
    def __init__(self, *, db=None, socket=None, binary=DEFAULT_MASTER):
        if db and socket:
            raise ValueError("请选择数据库或 socket 之一")
        self.address = ("--connect" if socket else "--db", os.fspath(socket or db)) if db or socket else None
        self.binary = Path(binary)

    @property
    def enabled(self):
        return bool(self.address and (self.address[0]=="--connect" or self.binary.is_file()))

    def _request(self, rollup, params):
        # Use the wire protocol directly in resident mode. No shell, subprocess
        # or database path supplied by a dashboard can reach this branch.
        if self.address[0]=="--connect" and os.name != "nt":
            wire={"rollup":rollup} if rollup else {"facts":True}
            for key,value in params.items():
                wire[key]=int(value) if key in ("after","limit","since_ms","until_ms") else value
            with unix.socket(unix.AF_UNIX) as client:
                client.settimeout(20)
                client.connect(self.address[1])
                client.sendall(json.dumps(wire,ensure_ascii=False).encode()+b"\n")
                with client.makefile("rb") as response:
                    raw=response.readline(16*1024*1024)
                if not raw.endswith(b"\n"):
                    raise MasterError(502,"Rust Master 响应过大或未完成")
                return raw
        args=[self.binary,*self.address]+(["--rollup",rollup] if rollup else ["--facts"])
        args.extend("--"+key.replace("_","-")+"="+value for key,value in params.items())
        proc=subprocess.run(args,capture_output=True,timeout=20,stdin=subprocess.DEVNULL)
        if proc.returncode:
            if b"snapshot changed" in proc.stderr:
                raise MasterError(409,"数据快照已变化，请从第一页重新查询")
            raise MasterError(503,"Rust Master 查询失败，请检查版本、索引与连接")
        return proc.stdout

    def read(self, name, params):
        rollup = NATIVE[name][1]
        allowed = set(OPTIONS)
        if not rollup:
            allowed.add("after")
        if (params.keys() - allowed or ("source" in params) != ("session" in params)
                or params.get("source","codex") not in ("dsh","codex")
                or not re.fullmatch(r"current|[0-9a-f]{32}", params.get("snapshot","current"))):
            raise ValueError("invalid scope")
        for key in ("since_ms","until_ms","after","limit"):
            if key in params and not (re.fullmatch(r"-?[0-9]{1,19}", params[key])
                                      and -2**63 <= int(params[key]) < 2**63):
                raise ValueError("invalid integer")
        if (int(params.get("after",0)) < 0 or not 1 <= int(params.get("limit",100)) <= 500
                or ("since_ms" in params and "until_ms" in params
                    and int(params["since_ms"]) >= int(params["until_ms"]))):
            raise ValueError("invalid range")
        if not self.enabled:
            raise MasterError(503, "未连接 Rust Master，请检查本机启动设置")
        try:
            raw=self._request(rollup,{"snapshot":"current",**params})
        except (OSError,subprocess.TimeoutExpired):
            raise MasterError(503,"Rust Master 连接失败或超时") from None
        try:
            data=json.loads(raw)
            if not isinstance(data,dict):
                raise ValueError
            if "error" in data:
                if "snapshot changed" in str(data["error"]):
                    raise MasterError(409,"数据快照已变化，请从第一页重新查询")
                raise MasterError(503,"Rust Master 查询失败，请检查版本、索引与连接")
            rows = data["rows" if rollup else "facts"]
            if (data["schema_version"] != 1 or not isinstance(rows,list) or
                    not re.fullmatch(r"[a-f0-9]{32}",data["snapshot"])):
                raise ValueError
            # Even an accidentally upgraded local binary cannot add body fields.
            cols = fields(name)
            result = dict(fields=cols, rows=[{f["name"]:row[f["name"]] for f in cols} for row in rows],
                          snapshot=data["snapshot"], coverage=data.get("coverage",{}),
                          next_after=data.get("next_after"), truncated=data.get("truncated",False))
            return result
        except (KeyError, TypeError, ValueError):
            raise MasterError(502, "Rust Master 响应格式不兼容") from None
