"""Read-only, typed board datasets. No I/O, client paths, event payloads or task prose."""
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from itertools import combinations
from wait_intervals import LIMIT as WAIT_LIMIT
from workstations import project_sessions

_ZONE = timezone(timedelta(hours=8))
_PAIR_BUDGET = 250_000
_PERIODS = (7, 14, 30, 90)


def _frame(source, title, columns, *, review=False, session=False):
    # An explicit allowlist also prevents new upstream fields appearing in exports.
    fields = []
    for column in columns.split():
        name, _, kind = column.partition(":")
        fields.append({"name": name, "type": kind or "string"})
    return {"source": source, "title": title, "fields": fields,
            "required": ["session"] if session else [],
            "defaults": {"review": "1"} if review else {}}


FRAMES = {
    "daily_activity": _frame("analytics", "按开始日分组的会话与累计用量",
        "agent day sessions:integer known:integer tokens:integer state"),
    "monthly_activity": _frame("analytics", "来源按开始月汇总",
        "agent month sessions:integer known:integer tokens:integer peak_day peak_sessions:integer state"),
    "weekday_activity": _frame("analytics", "来源按星期汇总（周一为 0）",
        "agent weekday:integer sessions:integer known:integer tokens:integer peak_day peak_sessions:integer state"),
    "daily_totals": _frame("analytics", "所有来源按开始日汇总",
        "day sessions:integer known:integer tokens:integer agents:integer"),
    "monthly_totals": _frame("analytics", "所有来源按开始月汇总",
        "month sessions:integer known:integer tokens:integer peak_day peak_sessions:integer"),
    "weekday_totals": _frame("analytics", "所有来源按星期汇总（周一为 0）",
        "weekday:integer sessions:integer known:integer tokens:integer peak_day peak_sessions:integer"),
    "project_usage": _frame("directory", "项目用量 · 按会话创建日统计累计 Token",
        "project agent day main:integer children:integer known:integer tokens:integer"),
    "project_summary": _frame("directory", "项目概况（默认未归档）",
        "project main:integer children:integer delegated:integer outside:integer depth:integer "
        "latest:integer unknown_dates:integer"),
    "project_models": _frame("directory", "未归档会话的已知模型",
        "project model sessions:integer"),
    "created_activity": _frame("directory", "未归档主会话与委派创建记录",
        "project session kind created:integer day weekday:integer hour:integer"),
    "creation_heatmap": _frame("directory", "未归档创建时段（周一为 0）",
        "kind weekday:integer hour:integer sessions:integer"),
    "history_totals": _frame("analytics", "可读客户端历史合计",
        "sessions:integer known:integer tokens:integer bytes:integer active_days:integer "
        "unknown_date:integer peak_sessions:integer"),
    "client_totals": _frame("analytics", "客户端历史汇总",
        "agent state sessions:integer known:integer tokens:integer bytes:integer "
        "unknown_date:integer active_days:integer peak_sessions:integer"),
    "client_periods": _frame("analytics", "客户端分周期汇总",
        "agent state period:integer start end sessions:integer known:integer tokens:integer "
        "active_days:integer previous:integer change:integer unknown_date:integer"),
    "storage_usage": _frame("analytics", "来源磁盘占用", "agent kind bytes:integer state"),
    "workstations": dict(_frame("projects", "独立对话与委派 · 跨客户端",
        "project session agent kind name model parent status via created:integer updated:integer "
        "calls:integer skills:integer size:integer archived:boolean"),
        defaults={"workstations":"1","review":"1"}),
    "project_list": _frame("projects", "项目与主会话数", "project name count:integer"),
    "session_directory": _frame("projects", "会话目录",
        "project session name model parent archived:boolean created:integer updated:integer "
        "children:integer pinned:boolean outside:boolean via tokens:integer log_bytes:integer "
        "text_chars:integer text_partial:boolean"),
    "delegations": _frame("projects", "直接委派",
        "project parent session model outside:boolean created:integer archived:boolean"),
    "lifecycle": _frame("projects", "主会话生命周期（包含空闲）",
        "project session created:integer updated:integer span_ms:integer children:integer"),
    "branch_stats": _frame("projects", "主会话委派分布",
        "project session children:integer descendants:integer depth:integer outside_count:integer"),
    "model_distribution": _frame("projects", "记录模型分布",
        "project model main:integer child:integer"),
    "skill_usage": _frame("projects", "Skill 读取证据",
        "project session skill reads:integer line:integer time status", review=True),
    "skill_pairs": _frame("projects", "同会话共同读取的 Skill",
        "project first second sessions:integer", review=True),
    "tool_totals": _frame("projects", "所选复盘范围的工具调用与明确失败",
        "project tool calls:integer failed:integer", review=True),
    "tool_usage": _frame("projects", "工具与明确失败",
        "project session tool calls:integer failed:integer status", review=True),
    "session_timeline": _frame("projects", "单会话工具轨迹",
        "project session line:integer time tool failed:boolean", session=True),
    "session_context": _frame("projects", "单会话上下文轨迹",
        "project session line:integer time kind name failed:boolean", session=True),
    "wait_intervals": _frame("projects", "协作等待调用区间",
        "project session tool start end start_line:integer end_line:integer elapsed_ms:integer status",
        review=True),
    "team_progress": _frame("team", "开发团队工单",
        "task title rev:integer state stage owner events:integer actors:integer writers:integer"),
    "team_events": _frame("team", "工单修订记录", "task rev:integer time actor action state stage"),
    "collaboration_events": _frame("team", "协作证据事件",
        "task relation kind actor peer time evidence artifact"),
    "protection_versions": _frame("protection", "备份版本",
        "agent snapshot created:integer verified:integer size:integer files:integer "
        "changed:integer removed:integer missing:integer"),
    "protection_groups": _frame("protection", "来源保护范围",
        "agent group online:boolean files:integer count:integer protected:integer "
        "changed:integer absent:integer missing:integer"),
}


def _model(row, coverage):
    value = row.get("model")
    if value is not None and not isinstance(value, str):
        coverage["invalid_values"] = coverage.get("invalid_values", 0) + 1
        return None
    return value or None


def _directory(name, data, coverage):
    coverage["ambiguous_sessions"] = data.get("ambiguous_sessions", 0)
    coverage["missing_projects"] = sum(bool(p.get("missing")) for p in data["projects"])
    if name == "project_usage":
        from project_usage import aggregate
        yield from aggregate(data, coverage)
        return
    if name in ("created_activity", "creation_heatmap"):
        yield from _created(name, data, coverage)
        return
    if name == "project_summary":
        coverage.update(unreachable=0, unreachable_by_project={})
    for project in data["projects"]:
        key = project["id"]
        if project.get("missing"):
            if name == "project_summary":
                yield dict(project=key)
            continue
        rows = project["rows"]
        if name != "project_summary" or not data.get("include_archived"):
            rows = [row for row in rows if not row.get("archived")]
        if name == "project_models":
            models = Counter(m for row in rows if (m := _model(row, coverage)))
            for model, count in models.most_common():
                yield dict(project=key, model=model, sessions=count)
            continue
        # Directory counts include detached children. Depth and delegation
        # describe only branches reachable from the current main sessions.
        branch_coverage = {}
        branches = list(_branches(key, rows, branch_coverage))
        detached = branch_coverage["unreachable"]
        if detached:
            coverage["unreachable"] += detached
            coverage["unreachable_by_project"][key] = detached
        updates = [r["updated"] for r in rows if (r.get("updated") or 0) > 0]
        yield dict(project=key, main=len(branches), children=sum(bool(r.get("parent")) for r in rows),
                   delegated=sum(b["children"] > 0 for b in branches),
                   outside=sum(bool(r.get("outside")) for r in rows),
                   depth=max((b["depth"] for b in branches), default=0),
                   latest=max(updates, default=None), unknown_dates=len(rows)-len(updates))


def _created(name, data, coverage):
    bins, missing = Counter(), Counter()
    coverage.update(timezone="UTC+08:00", weekday_start="monday")
    for project in data["projects"]:
        if project.get("missing"):
            continue
        for row in project["rows"]:
            if row.get("archived"):
                continue
            kind = "child" if row.get("parent") else "main"
            stamp = row.get("created")
            day = weekday = hour = None
            try:
                if stamp and stamp > 0:
                    start = datetime.fromtimestamp(stamp // 1000, _ZONE)
                    day, weekday, hour = start.date().isoformat(), start.weekday(), start.hour
            except (OverflowError, ValueError, OSError):
                pass
            if day:
                bins[kind, weekday, hour] += 1
            else:
                missing[kind] += 1
            if name == "created_activity":
                yield dict(project=project["id"], session=row["id"], kind=kind,
                           created=stamp if day else None, day=day, weekday=weekday, hour=hour)
    coverage["unknown_date"] = {k: missing[k] for k in ("main", "child")}
    if name == "creation_heatmap":
        for kind in ("main", "child"):
            for weekday in range(7):
                for hour in range(24):
                    yield dict(kind=kind, weekday=weekday, hour=hour,
                               sessions=bins[kind, weekday, hour])


def _totals(days):
    tokens = [d["tokens"] for d in days if d["tokens"] is not None]
    return dict(sessions=sum(d["sessions"] for d in days),
                known=sum(d["known"] for d in days), tokens=sum(tokens) if tokens else None)


def _history(sources):
    # Count the union of dates across sources. Undated sessions contribute to
    # lifetime totals only, never to a peak or a time bucket.
    if not sources:
        return {}
    days = [d for source in sources for d in source["days"]]
    sizes = [s["bytes"] for s in sources if s.get("bytes") is not None]
    daily = Counter()
    for row in days:
        if row["day"]:
            daily[row["day"]] += row["sessions"]
    return dict(_totals(days), bytes=sum(sizes) if sizes else None, active_days=len(daily),
                peak_sessions=max(daily.values(), default=None),
                unknown_date=sum(d["sessions"] for d in days if not d["day"]))


def _beijing_date(stamp):
    if type(stamp) not in (int, float) or stamp <= 0:
        return None
    try:
        return datetime.fromtimestamp(stamp // 1000, _ZONE).date()
    except (OverflowError, ValueError, OSError):
        return None


def _window_stats(days, start, end):
    rows = [row for row in days if row["day"] and start <= row["day"] <= end]
    tokens = [row["tokens"] for row in rows if row["tokens"] is not None]
    return dict(sessions=sum(row["sessions"] for row in rows),
                known=sum(row["known"] for row in rows),
                tokens=sum(tokens) if tokens else None,
                active_days=len({row["day"] for row in rows}))


def _client_periods(source, end, readable, unknown):
    agent, state, days = source["id"], source["state"], source["days"]
    total = sum(row["sessions"] for row in days) if readable else 0
    dated = any(row["day"] for row in days) if readable else False
    measured = readable and not (state == "partial" and not total) and (dated or not total)
    for period in _PERIODS:
        start = end - timedelta(days=period - 1) if end else None
        row = dict(agent=agent, state=state, period=period,
                   start=start.isoformat() if start else None,
                   end=end.isoformat() if end else None,
                   sessions=None, known=None, tokens=None, active_days=None,
                   previous=None, change=None, unknown_date=unknown)
        if measured and end:
            previous_end = start - timedelta(days=1)
            previous_start = previous_end - timedelta(days=period - 1)
            row.update(_window_stats(days, start.isoformat(), end.isoformat()))
            previous = sum(day_row["sessions"] for day_row in days
                           if day_row["day"]
                           and previous_start.isoformat() <= day_row["day"] <= previous_end.isoformat())
            row.update(previous=previous, change=row["sessions"] - previous)
        yield row


def _periods(name, days, agent, state):
    monthly = name.startswith("monthly_")
    groups = defaultdict(list)
    for row in days:
        if row["day"]:
            key = row["day"][:7] if monthly else date.fromisoformat(row["day"]).weekday()
            groups[key].append(row)
    for key in sorted(groups, reverse=True) if monthly else range(7):
        rows = groups[key]
        # Prefer the latest date among equally high peaks, as in the calendar.
        peak = max(rows, key=lambda row: (row["sessions"], row["day"]), default={})
        yield dict(_totals(rows), agent=agent, state=state, peak_day=peak.get("day"),
                   peak_sessions=peak.get("sessions"), **({"month": key} if monthly else {"weekday": key}))


def _analytics(name, data, coverage):
    coverage.update(updated=data.get("updated"), timezone="UTC+08:00", sources={}, unknown_date={})
    end = _beijing_date(data.get("updated")) if name == "client_periods" else None
    by_day = defaultdict(list)
    sources_by_day = defaultdict(set)
    for source in data["sources"]:
        agent, state = source["id"], source["state"]
        coverage["sources"][agent] = state
        days = source["days"]
        readable = state in ("ready", "partial")
        unknown = sum(d["sessions"] for d in days if not d["day"]) if readable else None
        coverage["unknown_date"][agent] = unknown
        if name == "history_totals":
            continue
        if name in ("daily_totals", "monthly_totals", "weekday_totals"):
            if readable:
                for row in days:
                    if row["day"]:
                        by_day[row["day"]].append(row)
                        sources_by_day[row["day"]].add(agent)
        elif name in ("monthly_activity", "weekday_activity"):
            if readable:
                yield from _periods(name, days, agent, state)
        elif name == "daily_activity":
            for day in days:
                yield dict(agent=agent, state=state, day=day["day"] or None,
                           sessions=day["sessions"], known=day["known"], tokens=day["tokens"])
        elif name == "client_periods":
            yield from _client_periods(source, end, readable, unknown)
        elif name == "storage_usage":
            for kind, size in source.get("storage", {}).items():
                yield dict(agent=agent, state=state, kind=kind, bytes=size)
        else:
            # An empty directory is distinct from an inaccessible source.
            row = dict(agent=agent, state=state, bytes=source.get("bytes"))
            if readable:
                row.update(_history([source]))
            yield row
    if name == "history_totals":
        yield _history([s for s in data["sources"] if s["state"] in ("ready", "partial")])
    if name == "daily_totals":
        for day in sorted(by_day):
            yield dict(day=day, **_totals(by_day[day]),
                       agents=len(sources_by_day[day]))
    elif by_day:
        # Recompute the peak from each day's sum, never sum per-source peaks.
        combined = [dict(day=day, **_totals(rows)) for day, rows in by_day.items()]
        yield from _periods(name, combined, None, None)


def _branches(project, sessions, coverage):
    # Queue each reachable session once. Root depth is zero. Keep malformed or
    # detached nodes out of totals instead of silently promoting them to roots.
    children = defaultdict(list)
    for row in sessions:
        children[row.get("parent")].append(row)
    seen = set()
    for root in children[None]:
        key = root["id"]
        if key in seen:
            continue
        seen.add(key)
        depth = descendants = outside = 0
        stack = [(key, 0)]
        while stack:
            parent, level = stack.pop()
            for child in children.get(parent, ()):
                if child["id"] in seen:
                    continue
                seen.add(child["id"])
                descendants += 1
                depth = max(depth, level + 1)
                outside += int(bool(child.get("outside")))
                stack.append((child["id"], level + 1))
        yield dict(project=project, session=key, children=len(children[key]),
                   descendants=descendants, depth=depth, outside_count=outside)
    coverage["unreachable"] = len(sessions) - len(seen)


def _reviews(name, project, sessions, coverage):
    statuses = Counter()
    pairs = Counter()
    totals = {}
    budget = _PAIR_BUDGET
    multiple = 0
    for row in sessions:
        review = row.get("review")
        if not review:
            statuses["not_requested"] += 1
            continue
        status = review.get("status") or "unknown"
        statuses[status] += 1
        if name == "skill_pairs":
            # Enumerate only within a session. Count a pair once per session,
            # irrespective of repeated reads or duplicate names.
            skills = sorted({s["name"] for s in review.get("skills", ())})
            multiple += len(skills) > 1
            budget -= len(skills) * (len(skills) - 1) // 2
            if budget < 0:
                raise ValueError("Skill 组合超过 250000 对，请缩小会话范围")
            pairs.update(combinations(skills, 2))
        elif name == "skill_usage":
            for skill in review.get("skills", ()):
                yield dict(project=project, session=row["id"], status=status, skill=skill["name"],
                           reads=skill["reads"], line=skill.get("line"), time=skill.get("time"))
        else:
            for tool in review.get("tools", ()):
                if name == "tool_totals":
                    entry = totals.setdefault(tool["name"], dict(project=project, tool=tool["name"],
                                                               calls=0, failed=0))
                    entry["calls"] += tool["count"]
                    if tool.get("failed") is None:
                        entry["failed"] = None
                    elif entry["failed"] is not None:
                        entry["failed"] += tool["failed"]
                else:
                    yield dict(project=project, session=row["id"], status=status, tool=tool["name"],
                               calls=tool["count"], failed=tool.get("failed"))
    yield from totals.values()
    coverage["reviews"] = dict(statuses)
    if name == "skill_pairs":
        coverage["multiple_sessions"] = multiple
    for (first, second), count in pairs.most_common():
        yield dict(project=project, first=first, second=second, sessions=count)


def _waits(project, sessions, coverage):
    dropped = unavailable = unmatched = 0
    for row in sessions:
        review = row.get("review")
        if isinstance(review, dict) and review.get("status") == "unavailable":
            unavailable += 1
        source = review if isinstance(review, dict) else row
        waits = source.get("wait_intervals", row.get("wait_intervals"))
        if not isinstance(waits, list):
            continue
        meta_dropped = source.get("wait_dropped", row.get("wait_dropped"))
        meta_unmatched = source.get("wait_unmatched", row.get("wait_unmatched"))
        if type(meta_dropped) is int:
            dropped += max(0, meta_dropped)
        else:
            dropped += max(0, len(waits) - WAIT_LIMIT)
        if type(meta_unmatched) is int:
            unmatched += max(0, meta_unmatched)
        else:
            unmatched += sum(1 for item in waits if isinstance(item, dict)
                             and item.get("status") == "unmatched")
        if len(waits) > WAIT_LIMIT:
            waits = waits[-WAIT_LIMIT:]
        for item in waits:
            if not isinstance(item, dict):
                continue
            yield dict(project=project, session=row["id"], tool=item.get("tool"),
                       start=item.get("start"), end=item.get("end"),
                       start_line=item.get("start_line"), end_line=item.get("end_line"),
                       elapsed_ms=item.get("elapsed_ms"), status=item.get("status"))
    coverage.update(dropped=dropped, unavailable=unavailable, unmatched=unmatched)


def _timeline(name, project, sessions, coverage):
    # project_view only attaches a timeline to the selected session; delegated
    # reviews have aggregates, never fabricated timeline records.
    selected = [row for row in sessions if "timeline" in row]
    if len(selected) != 1:
        raise ValueError("请选择一条会话")
    row, = selected
    review = row.get("review") or {}
    timeline, context = row["timeline"], row.get("context") or {}
    calls = sum(tool["count"] for tool in review.get("tools", ()))
    missing = review.get("status") == "unavailable"
    dropped = review.get("timeline_dropped", max(0, calls-len(timeline)))
    coverage.update(session=row["id"], status=review.get("status") or "unknown",
                    calls=None if missing else calls,
                    timeline_count=None if missing else review.get("timeline_count", len(timeline)+dropped),
                    evidence_missing=None if missing else review.get("evidence_missing", 0),
                    timeline_dropped=None if missing else dropped,
                    timeline_truncated=None if missing else dropped > 0,
                    turns=None if missing else context.get("turns"),
                    completed=None if missing else context.get("completed"),
                    context_truncated=None if missing else context.get("truncated"))
    records = []
    if name == "session_context":
        records.extend(context.get("events", ()))
    for event in timeline:
        records.append(dict(event, kind="tool", tool=event["name"]))
        if name == "session_context":
            records.extend(dict(event, kind="skill", name=skill) for skill in event.get("skills", ()))
    for item in sorted(records, key=lambda event: event["line"]):
        yield dict(item, project=project, session=row["id"])


def _projects(name, data, coverage):
    if name == "workstations":
        yield from project_sessions(data, coverage)
        return
    if name == "project_list":
        for item in data["projects"]:
            yield dict(project=item["id"], name=item["name"], count=item.get("count"))
        return
    project, sessions = data["project"], data["sessions"]
    coverage.update(project=project, directory_rows=len(sessions))
    if name == "wait_intervals":
        yield from _waits(project, sessions, coverage)
    elif name in ("session_timeline", "session_context"):
        yield from _timeline(name, project, sessions, coverage)
    elif FRAMES[name]["defaults"].get("review"):
        yield from _reviews(name, project, sessions, coverage)
    elif name == "lifecycle":
        children = Counter(s.get("parent") for s in sessions)
        roots = [r for r in sessions if not r.get("parent")]
        records = [r for r in roots if (r.get("created") or 0) > 0 and
                   (r.get("updated") or 0) >= r["created"]]
        coverage["invalid_times"] = len(roots) - len(records)
        for row in sorted(records, key=lambda r: r["created"]):
            yield dict(project=project, session=row["id"], children=children[row["id"]],
                       created=row["created"], updated=row["updated"], span_ms=row["updated"]-row["created"])
    elif name == "branch_stats":
        yield from _branches(project, sessions, coverage)
    elif name == "model_distribution":
        models = defaultdict(Counter)
        for row in sessions:
            models[_model(row, coverage)]["child" if row.get("parent") else "main"] += 1
        for model, counts in models.items():
            yield dict(project=project, model=model, main=counts["main"], child=counts["child"])
    else:
        children = Counter(s.get("parent") for s in sessions)
        for row in sessions:
            if name == "delegations" and not row.get("parent"):
                continue
            yield dict(row, project=project, session=row["id"], children=children[row["id"]])


def _team(name, data, coverage):
    if name == "collaboration_events":
        coverage["invalid"] = data.get("collaborationInvalid", 0)
        for task in data["tasks"]:
            records = task.get("collaboration")
            if isinstance(records, list):
                for event in records:
                    if isinstance(event, dict):
                        yield dict(event, task=task["id"])
        return
    for task in data["tasks"]:
        if name == "team_progress":
            reflection = task.get("reflection")
            yield dict(task, task=task["id"], events=len(task["events"]),
                       actors=len(reflection["actors"]) if reflection else None,
                       writers=reflection.get("writers") if reflection else None)
        else:
            for event in task["events"]:
                yield dict(event, task=task["id"])


def _protection(name, data, coverage):
    agent = data["agent"]
    coverage.update(agent=agent, broken=data.get("broken"), auto=data.get("auto"),
                    unavailable=bool(data.get("error")))
    if name == "protection_versions":
        for item in data["versions"]:
            yield dict(item, agent=agent, snapshot=item["id"])
    else:
        for group, item in data["groups"].items():
            # Offline live counts are placeholders. Vault.report gets protected
            # from the latest valid snapshot, independent of live availability.
            if not item["online"]:
                item = {"online": False, "protected": item.get("protected")}
            yield dict(item, agent=agent, group=group)


_READERS = {"directory": _directory, "analytics": _analytics, "projects": _projects, "team": _team, "protection": _protection}


def make_frame(name: str, data: dict) -> dict:
    """Project a source snapshot to nullable scalar rows and pre-filter coverage."""
    spec = FRAMES[name]
    fields = [field.copy() for field in spec["fields"]]
    coverage = {}
    records = _READERS[spec["source"]](name, data, coverage)
    # Keep even malformed upstream values from smuggling a nested payload
    # into a frame. Optional timestamps from older sources may be absent.
    types = {"string": str, "integer": int, "boolean": bool}
    columns = [(field["name"], types[field["type"]]) for field in fields]
    rows = []
    for record in records:
        row = {}
        for key, expected in columns:
            value = record.get(key)
            if value is not None and type(value) is not expected:
                if expected is int and type(value) is float and value.is_integer():
                    value = int(value)
                else:
                    coverage["invalid_values"] = coverage.get("invalid_values", 0) + 1
                    value = None
            row[key] = value
        rows.append(row)
    return dict(fields=fields, rows=rows, coverage=coverage)

def make_frames(source, data, names):
    """Reuse one scope and one snapshot. Reject mixed sources or excess requests."""
    names = list(names)
    if len(names) > 16 or len(names) != len(set(names)):
        raise ValueError("请指定最多 16 个不重复的数据集")
    if any(name not in FRAMES or FRAMES[name]["source"] != source for name in names):
        raise ValueError("请求的数据集与来源不匹配")
    return {name: make_frame(name, data) for name in names}
