"""Fixed, local agentreflect-core commands. HTTP parameters cannot select a path or a program."""

import json
import subprocess
from pathlib import Path

from local_storage import native_program, native_env

BINARY = native_program("collector", "agentreflect-core")


class NativeCore:
    def __init__(self, path):
        self.path = Path(path).absolute()
        self.call("usage")

    def call(self, operation, *args, stream=None, payload=None):
        try:
            output = subprocess.run(
                [BINARY, operation, self.path, *args],
                input=json.dumps(payload, separators=(",", ":")).encode()
                if payload is not None
                else None,
                stdin=stream if payload is None else None,
                capture_output=True,
                timeout=15,
                check=True,
                env=native_env(),
            )
            envelope = json.loads(output.stdout)
            if envelope["version"] != 1 or not isinstance(envelope["data"], dict):
                raise ValueError
            return envelope["data"]
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
            raise OSError("Rust core unavailable") from None

    def usage_revision(self):
        return self.call("usage-revision")["revision"]

    def usage(self, rows, *, base_snapshot, partial, loading=False):
        return self.call(
            "sync-usage",
            payload={
                "version": 2,
                "base_snapshot": base_snapshot,
                "partial": partial,
                "loading": loading,
                "rows": [
                    dict(project=project, agent=agent, created_ms=created,
                         child=child, cumulative_tokens=tokens)
                    for project, agent, created, child, tokens in rows
                ],
            },
        )["rows"]

    def messages(self, path, session, scan_bytes):
        with path.open("rb") as stream:
            return self.call("messages", session, str(scan_bytes), stream=stream)

    def usage_timeline(self, path):
        from datetime import datetime, timedelta, timezone

        with path.open("rb") as stream:
            result = self.call("usage-timeline", stream=stream)
        zone = timezone(timedelta(hours=8))
        epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)

        def day(ms):
            return (epoch + timedelta(milliseconds=ms)).astimezone(zone).date().isoformat()

        days = {}
        for event in result["events"]:
            start, end = event["from_ms"], event["time_ms"]
            event["day"] = None
            if event["delta"] is None:
                reason = event["kind"]
            elif event["time_regressed"]:
                reason = "out_of_order"
            elif start is None or end is None:
                reason = "missing_boundary"
            elif day(start) != day(end):
                reason = "cross_day"
            else:
                key = event["day"] = day(end)
                days[key] = days.get(key, 0) + event["delta"]
                reason = None
            event["unassigned"] = reason
        result["unassigned_delta"] = sum(
            event["delta"] for event in result["events"]
            if event["day"] is None and event["delta"] is not None
        ) if any(event["delta"] is not None for event in result["events"]) else None
        result["days"] = [{"day": key, "tokens": days[key]} for key in sorted(days)]
        result["timezone"] = "UTC+08:00"
        result["basis"] = "observed_counter_delta"
        return result
