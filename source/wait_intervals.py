"""Pair explicit wait tool calls inside one Codex rollout scan.

Only tool names, ISO timestamps, line numbers and pairing states leave this
module. Arguments, outputs, message bodies, raw identifiers and paths never do.
"""
from collections import OrderedDict, defaultdict
from datetime import datetime, timezone
import math
import re

LIMIT = 200
_PENDING_LIMIT = 4096
_PRIORITY = {"explicit": 0, "item": 1, "collab": 2, "function": 3}
_ISO_TIME = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})"
    r"(?:\.(\d{1,9}))?(Z|z|[+-]\d{2}:?\d{2})?$")
_WAIT_TOOL = re.compile(r"^wait(?:[_-](?:agent|threads))?$", re.I)
_COLLAB_TOOLS = frozenset(("wait_agent", "wait_threads"))
_TOOL_FIELDS = ("tool", "tool_name", "name", "function_name", "wait_tool")
_KEY_FIELDS = ("call_id", "item_id", "id", "tool_call_id", "wait_id")
_NON_WAIT_ITEMS = frozenset((
    "commandexecution", "filechange", "localshellcall", "shellcommand",
    "shell", "shell_command", "exec_command", "unified_exec", "file_change"))


def _parse_time(value):
    if not isinstance(value, str):
        return None, None
    text = value.strip()
    if not text or len(text) > 64:
        return None, None
    match = _ISO_TIME.match(text)
    if match:
        date, clock, fraction, zone = match.groups()
        zone = "+00:00" if not zone or zone in ("Z", "z") else zone
        if len(zone) == 5:
            zone = zone[:3] + ":" + zone[3:]
        micros = (fraction or "")[:6].ljust(6, "0")
        normalized = f"{date}T{clock}" + (f".{micros}" if fraction else "") + zone
    else:
        normalized = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        parsed = datetime.fromisoformat(normalized)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc), text
    except (ValueError, OverflowError):
        return None, None


def _ms_time(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    try:
        parsed = datetime.fromtimestamp(value / 1000, timezone.utc)
    except (ValueError, OverflowError, OSError):
        return None
    return parsed.isoformat(timespec="milliseconds")


def normalize_tool(value):
    if not isinstance(value, str):
        return None
    name = value.strip()
    if not name or len(name) > 64:
        return None
    candidates = [name]
    low = name.lower()
    for prefix in ("functions.", "function.", "tools."):
        if low.startswith(prefix):
            candidates.append(name[len(prefix):])
    for separator in ("__", "/"):
        if separator in name:
            candidates.append(name.rsplit(separator, 1)[-1])
    for candidate in candidates:
        candidate = candidate.strip().lower().replace("-", "_")
        if _WAIT_TOOL.fullmatch(candidate):
            return candidate
    return None


def _tool_from(*mappings):
    for mapping in mappings:
        if not isinstance(mapping, dict):
            continue
        for field in _TOOL_FIELDS:
            tool = normalize_tool(mapping.get(field))
            if tool:
                return tool
    return None


def _invalid_declared_tool(*mappings):
    for mapping in mappings:
        if not isinstance(mapping, dict):
            continue
        for field in _TOOL_FIELDS:
            value = mapping.get(field)
            if not isinstance(value, str) or not value.strip():
                continue
            text = value.strip().lower()
            if normalize_tool(value) is not None:
                return False
            if field != "name" or text.startswith(("wait", "shell")):
                return True
    return False


def _item_tool(item):
    if not isinstance(item, dict):
        return None
    kind = item.get("type")
    if isinstance(kind, str) and kind.strip().lower() in _NON_WAIT_ITEMS:
        return None
    tool = _tool_from(item)
    if tool is None:
        tool = normalize_tool(kind)
    if tool == "wait":
        if isinstance(kind, str) and kind.strip().lower() == "collabagenttoolcall":
            return "wait_agent"
        return None
    return tool


def _key_from(*mappings):
    for field in _KEY_FIELDS:
        for mapping in mappings:
            if not isinstance(mapping, dict):
                continue
            value = mapping.get(field)
            if isinstance(value, str):
                value = value.strip()
                if value and len(value) <= 256:
                    return value
            elif type(value) is int:
                return str(value)
    return None


def _record(kind, side, tool, stamp, line):
    parsed, text = _parse_time(stamp)
    return dict(kind=kind, side=side, tool=tool, dt=parsed, stamp=text, line=line)


def _elapsed_ms(start, end):
    delta = end - start
    return delta.days * 86_400_000 + delta.seconds * 1000 + delta.microseconds // 1000


class Collector:
    """Accumulate wait call events from one already-decoded log scan."""

    def __init__(self):
        self._by_key = {}
        self._pending_outputs = OrderedDict()
        self._no_key = []
        self._sequence = 0

    def _seq(self):
        self._sequence += 1
        return self._sequence

    def _add(self, key, rec):
        rec["seq"] = self._seq()
        if key is None:
            self._no_key.append(rec)
            return
        bucket = self._by_key.setdefault(key, {"start": [], "end": []})
        bucket[rec["side"]].append(rec)
        if rec["side"] == "start":
            pending = self._pending_outputs.pop(key, None)
            if pending:
                bucket["end"].extend(pending)

    def item(self, payload, stamp, line, started):
        if not isinstance(payload, dict):
            return
        item = payload.get("item")
        tool = _item_tool(item)
        if not tool:
            return
        key = _key_from(item, payload)
        if not started:
            start_stamp = _ms_time(payload.get("started_at_ms"))
            end_stamp = _ms_time(payload.get("completed_at_ms"))
            if start_stamp is not None and end_stamp is not None:
                if key is None:
                    key = ("wait_pair", self._seq())
                self._add(key, _record("explicit", "start", tool, start_stamp, line))
                self._add(key, _record("explicit", "end", tool, end_stamp, line))
                return
        self._add(key, _record("item", "start" if started else "end",
                               tool, stamp, line))

    def collab(self, payload, stamp, line, started):
        if not isinstance(payload, dict):
            return
        nested = payload.get("item") if isinstance(payload.get("item"), dict) else None
        tool = _tool_from(payload, nested)
        if tool is None:
            if _invalid_declared_tool(payload, nested):
                return
        elif tool == "wait":
            tool = "wait_agent"
        key = _key_from(payload, nested)
        self._add(key, _record("collab", "start" if started else "end",
                               tool, stamp, line))

    def function(self, payload, stamp, line):
        if not isinstance(payload, dict):
            return
        ptype = payload.get("type")
        key = _key_from(payload)
        if ptype == "function_call":
            tool = _tool_from(payload)
            if not tool:
                return
            if tool == "wait" and key is None:
                return
            self._add(key, _record("function", "start", tool, stamp, line))
            return
        if ptype != "function_call_output":
            return
        tool = _tool_from(payload)
        if not tool:
            if _invalid_declared_tool(payload):
                return
            tool = None
        elif tool == "wait" and key is None:
            return
        if key is None:
            if tool:
                self._add(None, _record("function", "end", tool, stamp, line))
            return
        rec = _record("function", "end", tool, stamp, line)
        rec["seq"] = self._seq()
        if key in self._by_key:
            self._by_key[key]["end"].append(rec)
        elif tool is not None:
            self._add(key, rec)
        else:
            pending = self._pending_outputs.setdefault(key, [])
            pending.append(rec)
            if len(self._pending_outputs) > _PENDING_LIMIT:
                self._pending_outputs.popitem(last=False)

    @staticmethod
    def _select(records):
        if not records:
            return None, False
        grouped = defaultdict(list)
        for record in records:
            grouped[record["kind"]].append(record)
        best = min(grouped, key=lambda kind: _PRIORITY[kind])
        chosen = grouped[best]
        return chosen[0], len(chosen) > 1

    @staticmethod
    def _effective_tool(record):
        if record is None:
            return None
        tool = record["tool"]
        if record["kind"] == "function" and tool == "wait":
            return "wait_agent"
        return tool

    @classmethod
    def _side_values(cls, record):
        if record is None:
            return None, None, None
        return record["stamp"], record["line"], cls._effective_tool(record)

    def _row_for_key(self, bucket):
        start, start_ambiguous = self._select(bucket["start"])
        end, end_ambiguous = self._select(bucket["end"])
        if start is None and end is None:
            return None
        records = bucket["start"] + bucket["end"]
        evidence = any(record["kind"] != "function" for record in records)
        if not evidence:
            evidence = any(record["kind"] == "function" and
                           record["tool"] in _COLLAB_TOOLS
                           for record in records)
        if not evidence:
            # A bare functions.wait polling call is not a collaboration wait.
            return None
        tools = {self._effective_tool(record) for record in records
                 if self._effective_tool(record) is not None}
        shared_tool = next(iter(tools)) if len(tools) == 1 else None
        start_value, start_line, start_tool = self._side_values(start)
        end_value, end_line, end_tool = self._side_values(end)
        conflict = bool(start_tool and end_tool and start_tool != end_tool)
        lines = [record["line"] for record in records
                 if type(record["line"]) is int]
        anchor = max(lines, default=0)

        if start_ambiguous:
            start_value, start_line = None, None
        if end_ambiguous:
            end_value, end_line = None, None
        fallback_tool = shared_tool if shared_tool is not None else (
            None if tools else "wait")

        elapsed = None
        if start_ambiguous or end_ambiguous or conflict:
            status = "ambiguous"
            tool = fallback_tool
        elif start is None or end is None:
            status = "unmatched"
            tool = start_tool or end_tool or fallback_tool
        elif start["dt"] is None or end["dt"] is None:
            status = "invalid"
            tool = start_tool or end_tool or fallback_tool
        elif end["dt"] < start["dt"] or end["line"] < start["line"]:
            status = "invalid"
            tool = start_tool or end_tool or fallback_tool
        else:
            status = "paired"
            tool = start_tool or end_tool or fallback_tool
            elapsed = _elapsed_ms(start["dt"], end["dt"])
        return dict(_anchor=anchor, tool=tool, start=start_value, end=end_value,
                    start_line=start_line, end_line=end_line,
                    elapsed_ms=elapsed, status=status)

    def result(self):
        items = []
        for bucket in self._by_key.values():
            row = self._row_for_key(bucket)
            if row is not None:
                items.append((row["_anchor"], self._seq(), row))
        for record in self._no_key:
            tool = record["tool"] or "wait"
            anchor = record["line"] if type(record["line"]) is int else 0
            if record["side"] == "start":
                row = dict(tool=tool, start=record["stamp"], end=None,
                           start_line=record["line"], end_line=None,
                           elapsed_ms=None, status="unmatched")
            else:
                row = dict(tool=tool, start=None, end=record["stamp"],
                           start_line=None, end_line=record["line"],
                           elapsed_ms=None, status="unmatched")
            row["_anchor"] = anchor
            items.append((anchor, record.get("seq", self._seq()), row))
        items.sort(key=lambda item: (item[0], item[1]))
        total = len(items)
        unmatched = sum(1 for _, _, row in items
                        if row.get("status") == "unmatched")
        dropped = max(0, total - LIMIT)
        if dropped:
            items = items[-LIMIT:]
        return dict(rows=[{key: row[key] for key in (
                    "tool", "start", "end", "start_line", "end_line",
                    "elapsed_ms", "status")} for _, _, row in items],
                    dropped=dropped, unmatched=unmatched, total=total)
