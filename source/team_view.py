"""Read-only B/C/D projections. Match writers only against the local catalog."""
import hashlib
import json
import os
import re
import stat
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

from handoff import predecessors
from catalog import ReadBudget, SourceUnavailable
from sources import time_value

ROOT = Path(__file__).resolve().parent
COLLABORATION = Path(__file__).resolve().with_name("collaboration.jsonl")
_COLLAB_MAX = 256 * 1024
_COLLAB_FIELDS = ("task", "relation", "kind", "actor", "peer", "time", "evidence", "artifact")
_COLLAB_KINDS = {"request", "reply", "adopt", "reject", "wait_start", "wait_end"}
_COLLAB_LIMITS = {"task": 128, "relation": 64, "actor": 128, "peer": 128, "time": 64,
                  "evidence": 1024, "artifact": 512}
_RELATION = re.compile(r"[\w.:-]{1,64}")


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def _reject_constant(_):
    raise ValueError("invalid constant")


def _text(value, limit):
    return (type(value) is str and len(value) <= limit and "\ufffd" not in value
            and not any(unicodedata.category(ch).startswith("C") for ch in value))


def _relative_reference(value):
    if (not value or value.startswith(("/", "\\", "~"))
            or re.match(r"^[A-Za-z]:", value) or "\\" in value):
        return False
    return all(part not in ("", ".", "..") for part in value.split("/"))


def _collaboration_event(row):
    if not isinstance(row, dict) or set(row) != set(_COLLAB_FIELDS):
        return None
    if not all(_text(row[key], _COLLAB_LIMITS[key])
               for key in ("task", "relation", "actor", "peer", "evidence", "artifact")):
        return None
    if not row["task"] or not _RELATION.fullmatch(row["relation"]) or row["relation"] in (".", ".."):
        return None
    if type(row["kind"]) is not str or row["kind"] not in _COLLAB_KINDS:
        return None
    if row["time"] is not None:
        if not _text(row["time"], _COLLAB_LIMITS["time"]) or time_value(row["time"]) is None:
            return None
    if not _relative_reference(row["artifact"]):
        return None
    return {key: row[key] for key in _COLLAB_FIELDS}


def load_collaboration():
    events, invalid = [], 0
    path = Path(COLLABORATION)
    try:
        if path.is_symlink():
            return events, invalid
        flags = (os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
                 | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_CLOEXEC", 0))
        fd = os.open(path, flags)
    except OSError:
        return events, invalid
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return events, invalid
        chunks, remaining = [], _COLLAB_MAX + 1
        while remaining and (chunk := os.read(fd, min(8192, remaining))):
            chunks.append(chunk)
            remaining -= len(chunk)
        raw = b"".join(chunks)
    except OSError:
        return events, invalid
    finally:
        os.close(fd)
    truncated = len(raw) > _COLLAB_MAX
    if truncated:
        raw = raw[:_COLLAB_MAX]
    lines = raw.split(b"\n")
    if truncated and raw and not raw.endswith(b"\n"):
        lines.pop()
    for index, line in enumerate(lines):
        if index == 0 and line.startswith(b"\xef\xbb\xbf"):
            line = line[3:]
        if not line.strip():
            continue
        try:
            row = json.loads(line.decode("utf-8"), object_pairs_hook=_unique_pairs,
                             parse_constant=_reject_constant)
        except (UnicodeDecodeError, ValueError, RecursionError):
            invalid += 1
            continue
        event = _collaboration_event(row)
        if event is None:
            invalid += 1
        else:
            events.append(event)
    return events, invalid


def load_snapshot():
    """No project task provider is configured in a standalone installation."""
    return dict(schema=1, observedAt=None, tasks=[], catalog={"capabilities": {}, "workflows": {}})


def writer_index(catalog):
    result = defaultdict(list)
    for row in catalog.sessions("codex"):
        if row.get("nativeId"):
            ref = hashlib.sha256(("codex\0" + row["nativeId"]).encode()).hexdigest()
            result[ref].append(row["key"])
    return result


def project(data, index, task=None, rev=None):
    """A past revision contains no later events or present-day attribution."""
    if rev is not None and not task:
        raise ValueError("回放需要任务编号")
    tasks = {t["id"]: t for t in data["tasks"]}
    if task:
        data["tasks"] = [entry for entry in data["tasks"] if entry["id"] == task]
        if not data["tasks"]:
            raise KeyError(task)
    for t in data["tasks"]:
        if rev is not None:
            n = int(rev)
            if not 1 <= n <= len(t["events"]):
                raise ValueError("该版本没有事件")
            t["events"] = t["events"][:n]
            last = t["events"][-1]
            for key in ("rev", "state", "stage", "owner", "next"):
                t[key] = last[key]
            # Dependencies, file comparisons and prescribed capabilities are live.
            for field in ("waits", "artifactStatus", "needs", "collaboration"):
                t.pop(field, None)
        brief = (ROOT / t["issue"]).resolve()
        if not brief.is_relative_to(ROOT):
            raise ValueError("工单路径无效")
        t["brief"] = brief.read_text(encoding="utf-8") if rev is None else None
        for e in t["events"]:
            e["sources"] = index.get(e.get("writerRef"), [])
        if rev is None:
            t["prior"] = predecessors(tasks, t)
        t["reflection"] = reflect(t)
    return data


def reflect(t):
    events = t["events"]
    actors = {}
    by_writer = defaultdict(set)
    missing = []
    for event in events:
        actor = event["actor"]
        summary = actors.setdefault(actor, {"revisions": [], "capabilities": [], "skills": []})
        summary["revisions"].append(event["rev"])
        for key, field in (("capabilities", "capabilities"), ("skills", "reportedSkills")):
            for name in event.get(field) or []:
                if name not in summary[key]:
                    summary[key].append(name)
        if event.get("writerRef"):
            by_writer[event["writerRef"]].add(actor)
        else:
            missing.append(event["rev"])
    lines = [f'{t["id"]} · {t["title"]}', f'截至 r{t["rev"]} · {t["stage"]} / {t["state"]}']
    for e in events:
        if e.get("evidence"):
            lines.append(f'[r{e["rev"]}] {e["actor"]} · {e["evidence"]}')
    if t.get("next"):
        lines.append("下一步 · " + t["next"])
    if missing:
        lines.append("写入来源未知 · " + "、".join(f"r{n}" for n in missing))
    shared = [sorted(names) for names in by_writer.values() if len(names) > 1]
    for names in shared:
        lines.append("写入来源相同 · " + "、".join(names) + "。需另查实际分工。")
    lines.append("核对工单 · " + t["issue"])
    lines.append("依据 · " + t["log"] if events else "尚无执行记录")
    return {"actors": actors, "unknown": missing, "shared": shared, "writers": len(by_writer),
            "candidate": "\n".join(lines)}


def review(catalog, key, start, end):
    """Metadata only. Same-window activity does not imply task ownership."""
    row = catalog.row(key)
    quality = Counter()
    budget = ReadBudget(128 * 1024 * 1024, 6)
    tools, skills, mcp = {}, {}, {}
    start, end = time_value(start), time_value(end)
    if not start or not end or start > end:
        raise ValueError("事件时间范围无效")
    reader = catalog.events(row, quality, budget)
    try:
        for item in reader:
            if item["kind"] not in ("tool_input", "tool_output"):
                continue
            at = item.get("time")
            if not at:
                quality["missingTime"] += 1
                continue
            if not start <= at <= end:
                continue
            name = item.get("label") or "未命名"
            ref = {"line": item["line"], "stamp": item["stamp"]}
            if item["kind"] == "tool_output":
                if name in tools:
                    tools[name]["results"] += 1
                    if item.get("outcome") == "failed":
                        tools[name]["failed"] += 1
                continue
            tool = tools.setdefault(name, {**ref, "calls": 0, "results": 0, "failed": 0})
            tool["calls"] += 1
            if name.startswith("mcp__"):
                mcp[name] = tool
            # A reference in a command is not proof of use, execution or installation.
            for skill in re.findall(r"/skills/([\w.-]+)/SKILL\.md", item["text"][:65536]):
                skills.setdefault(skill, ref)
    finally:
        reader.close()
    return dict(source=key, start=start, end=end, tools=tools, mcp=mcp, references=skills,
                partial=bool(quality) or budget.exhausted, coverage=dict(quality))


def query(catalog, task=None, rev=None, source=None):
    data = project(load_snapshot(), writer_index(catalog), task, rev)
    if not source:
        if rev is None:
            events, invalid = load_collaboration()
            if invalid:
                data["collaborationInvalid"] = invalid
            by_task = defaultdict(list)
            for event in events:
                by_task[event["task"]].append(event)
            for entry in data["tasks"]:
                if by_task.get(entry["id"]):
                    entry["collaboration"] = by_task[entry["id"]]
        return data
    if not task or rev is None:
        raise ValueError("能力复盘需要指定任务和版本")
    events = data["tasks"][0]["events"]
    event = events[-1]
    if source not in event["sources"]:
        raise ValueError("当前版本未关联该来源")
    start = next((e for e in reversed(events) if e["action"] == "claim"
                  and e["actor"] == event["actor"]), event)
    return review(catalog, source, start["time"], event["time"])
