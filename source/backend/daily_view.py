"""Opt-in, read-only per-device creation cohorts for the owner's local dataset API."""

import json
import os
import re
import stat
import subprocess
from pathlib import Path

from local_storage import check_private_file, native_program, native_env, is_link

NODE = native_program("collector", "agentreflect-node")
SOURCES = {"codex", "dsh", "cursor", "workbuddy", "kimi"}
FIELDS = [
    {"name": "day", "type": "string"},
    {"name": "sessions", "type": "integer"},
    {"name": "known", "type": "integer"},
    {"name": "tokens", "type": "integer"},
]
MAX_SAFE = (1 << 53) - 1


class NotReceived(OSError):
    """No committed snapshot. An explicitly submitted empty table is valid."""


def register(settings):
    if len(settings) > 8:
        raise ValueError("too many device views")
    tables = {}
    for alias, path, device, agent in settings:
        name = "device_daily_" + alias
        if (
            not re.fullmatch(r"[a-z][a-z0-9_]{0,31}", alias)
            or name in tables
            or not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", device)
            or agent not in SOURCES
        ):
            raise ValueError("invalid device view")
        tables[name] = DailyView(name, alias, Path(path).absolute(), device, agent)
    return tables


class DailyView:
    def __init__(self, name, alias, path, device, agent):
        self.name = name
        self.alias = alias
        self.path = path
        self.device = device
        self.agent = agent

    def describe(self):
        title = f"{self.alias} · {self.agent} · 按会话创建日统计的累计用量"
        return {
            "name": self.name,
            "title": title,
            "source": "device_daily",
            "kind": "frame",
            "shape": "table",
            "enabled": True,
            "params": ["snapshot"],
            "fields": FIELDS,
        }

    def read(self):
        # Rust checks permission, revision and digest together. Never reuse a
        # previous request's rows if access is withdrawn or the store disappears.
        try:
            info = self.path.lstat()
            if not stat.S_ISREG(info.st_mode) or is_link(self.path):
                raise ValueError
            with self.path.open("rb") as stream:
                check_private_file(self.path, stream.fileno())
            result = subprocess.run(
                [NODE, "daily-baseline", self.path, self.device, self.agent],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                env=native_env(),
                timeout=10,
                check=True,
            )
            snapshot = json.loads(result.stdout)
            if (
                snapshot["version"] != 1
                or snapshot["device"] != self.device
                or snapshot["agent"] != self.agent
            ):
                raise ValueError
            if snapshot["state"] == "missing":
                raise NotReceived
            revision = snapshot["revision"]
            if (
                snapshot["state"] != "ready"
                or not 1 <= revision <= MAX_SAFE
                or len(snapshot["days"]) > 10_000
            ):
                raise ValueError
            rows = []
            for item in snapshot["days"]:
                counts = {key: item[key] for key in ("sessions", "known", "tokens")}
                if any(
                    n is not None and not 0 <= n <= MAX_SAFE for n in counts.values()
                ):
                    raise ValueError
                rows.append(dict(day=item["day"] or None, **counts))
            coverage = {
                "agent": self.agent,
                "revision": revision,
                "timezone": "UTC+08:00",
                "grain": "session_creation_day",
                "tokens": "known_cumulative",
                "observed_at": None,
                "state": "ready",
            }
            # The receipt covers the private device and agent. Bind the local
            # page token to it, but do not put the receipt on the wire.
            return {
                "fields": FIELDS,
                "rows": rows,
                "coverage": coverage,
                "scope_receipt": snapshot["committed"],
            }
        except NotReceived:
            raise
        except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
            raise OSError("daily view unavailable") from None
