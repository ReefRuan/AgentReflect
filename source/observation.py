"""Shared Agent board scope, ordering and sampled content metrics."""

import json
import time
from collections import Counter
from datetime import date


def query_scope(arg):
    workspace = arg("workspace")
    raw_dirs = arg("dirs")
    directories = None
    if raw_dirs is not None:
        directories = json.loads(raw_dirs)
        if not isinstance(directories, list) or len(directories) > 80 or any(
            not isinstance(path, str) or len(path) > 4096 for path in directories
        ):
            raise ValueError("工作目录筛选无效")
    elif workspace is not None:
        directories = [workspace]
    start, end = arg("from"), arg("until")
    started_day = arg("startedDay")
    for day in (start, end, started_day):
        if day:
            date.fromisoformat(day)
    if start and end and start > end:
        raise ValueError("起始日期不能晚于结束日期")
    tokens = []
    for key in ("minTokens", "maxTokens"):
        value = arg(key)
        tokens.append(int(value) if value else None)
    if any(value is not None and value < 0 for value in tokens) or (
        None not in tokens and tokens[0] > tokens[1]
    ):
        raise ValueError("Token 区间无效")
    if directories is not None and arg("includeUnknown") == "1" and "" not in directories:
        directories.append("")
    return {
        "agent": arg("agent"), "day": arg("day"), "record_state": arg("record"),
        "directories": directories, "start": start, "end": end, "started_day": started_day,
        "date_field": "startedAt" if arg("dateBy") == "start" else "modifiedAt",
        "relation": arg("relation"), "content": arg("content"), "model": (arg("model") or "").casefold(),
        "min_tokens": tokens[0], "max_tokens": tokens[1],
        "session_sort": arg("sessionSort") or "recent", "reverse_sort": arg("sessionDirection") == "reverse",
        "runtime_dirs": arg("runtimeDirs") == "1",
    }


def matches_dates(row, scope):
    if scope["day"] and not (row["startedAt"] or row["modifiedAt"] or "").startswith(scope["day"]):
        return False
    if scope["started_day"] and (row["startedAt"] or "")[:10] != scope["started_day"]:
        return False
    if not (scope["start"] or scope["end"]):
        return True
    stamp = (row[scope["date_field"]] or "")[:10]
    return bool(stamp and (not scope["start"] or stamp >= scope["start"])
                and (not scope["end"] or stamp <= scope["end"]))


def board_selection(catalog, scope, runtime, budget):
    rows = catalog.sessions(scope["agent"], record_state=scope["record_state"])
    parent_pairs = {(row["agent"], row["nativeId"]) for row in catalog.sessions()
                    if row["nativeId"] and row["parentId"]}
    directories = scope["directories"]
    running = {item["cwd"] for item in runtime["instances"]
               if item["cwd"] and (not scope["agent"] or item["agent"] == scope["agent"])}
    candidates = []
    for row in rows:
        path = row["cwd"] or ""
        if directories is not None and path not in directories:
            continue
        if scope["runtime_dirs"] and path not in running:
            continue
        relation = scope["relation"]
        if relation and relation != "all":
            child = bool(row["parentId"])
            parent = (row["agent"], row["nativeId"]) in parent_pairs
            # Root membership is not asserted by the current adapters.
            if not {"child": child, "parent": parent, "unknown": not child and not parent}.get(relation):
                continue
        candidates.append((row, matches_dates(row, scope)))

    sort = scope["session_sort"]
    content_filter = scope["content"] or scope["model"] or scope["min_tokens"] is not None or scope["max_tokens"] is not None
    use_reports = content_filter or sort in ("tokens", "duration")
    selected, metrics, skipped = [], {}, 0
    available_dates = Counter()
    dates_partial = False
    # Spend the read budget on the visible scope first.
    for row, in_range in sorted(candidates, key=lambda item: not item[1]):
        report = catalog.board_report(row, budget) if content_filter or (in_range and use_reports) else None
        if (content_filter or (in_range and use_reports)) and (report is None or report["partial"]):
            if in_range:
                skipped += 1
            if content_filter:
                dates_partial = True
                continue
        if content_filter and not matches_report(report, scope):
            continue
        stamp = row[scope["date_field"]]
        if stamp:
            available_dates[stamp[:10]] += 1
        if not in_range:
            continue
        if report:
            metrics[row["key"]] = {"tokens": (report["usage"] or {}).get("total"), "duration": report["observedSpan"]}
        selected.append(row)

    reverse = scope["reverse_sort"]
    if sort in ("started", "oldest", "recent"):
        field = "startedAt" if sort == "started" else "modifiedAt"
        known = [row for row in selected if row[field]]
        selected = sorted(known, key=lambda row: (row[field], row["key"]), reverse=(sort != "oldest") != reverse) \
            + [row for row in selected if not row[field]]
    if sort == "title":
        selected.sort(key=lambda row: row["title"].casefold(), reverse=reverse)
    if sort in ("tokens", "duration"):
        known = [row for row in selected if metrics.get(row["key"], {}).get(sort) is not None]
        selected = sorted(known, key=lambda row: metrics[row["key"]][sort], reverse=not reverse) \
            + [row for row in selected if metrics.get(row["key"], {}).get(sort) is None]
    return selected, metrics, skipped, available_dates, dates_partial


def matches_report(report, scope):
    if not report:
        return False
    if scope["content"] == "tools" and not report["tools"]:
        return False
    if scope["content"] == "failures" and not report["failures"]:
        return False
    if scope["model"] and not any(scope["model"] in name.casefold() for name in report["models"]):
        return False
    tokens = (report["usage"] or {}).get("total")
    minimum, maximum = scope["min_tokens"], scope["max_tokens"]
    return not ((minimum is not None and (tokens is None or tokens < minimum)) or
                (maximum is not None and (tokens is None or tokens > maximum)))


def board_runtime(runtime, scope):
    agent = scope["agent"]
    paths = scope["directories"]
    instances = [item for item in runtime["instances"] if not agent or item["agent"] == agent]
    return {**runtime,
            "instances": [item for item in instances if paths is None or (item["cwd"] or "") in paths],
            "unknownDirectories": sum(not item["cwd"] for item in instances)}


def board_payload(catalog, scope, runtime, read_budget, report_budget, offset, limit, include_stats):
    chosen, metrics, skipped, available_dates, dates_partial = board_selection(catalog, scope, runtime, read_budget)
    directory_totals = {}
    for row in chosen:
        path = row["cwd"] or ""
        item = directory_totals.setdefault(path, {"path": path, "count": 0, "latest": None})
        item["count"] += 1
        if row["modifiedAt"] and (item["latest"] is None or row["modifiedAt"] > item["latest"]):
            item["latest"] = row["modifiedAt"]

    known_paths = {row["cwd"] or "" for row in catalog.sessions(scope["agent"])}
    all_processes = [item for item in runtime["instances"] if item["agent"] == scope["agent"] or not scope["agent"]]
    known_paths.update(item["cwd"] or "" for item in all_processes)
    for path in known_paths:
        directory_totals.setdefault(path, {"path": path, "count": 0, "latest": None})
    process_counts = Counter(item["cwd"] or "" for item in all_processes)
    for path, item in directory_totals.items():
        item["processes"] = process_counts[path]

    dates = Counter(row["startedAt"][:10] for row in chosen if row["startedAt"])
    payload = {
        "total": len(chosen), "rows": [{**catalog.public(row), "metrics": metrics.get(row["key"])}
                                       for row in chosen[offset:offset + limit]],
        "next": offset + limit if offset + limit < len(chosen) else None,
        "skipped": skipped, "directories": list(directory_totals.values()),
        "dates": sorted(dates.items(), reverse=True),
        "availableDates": sorted(available_dates.items(), reverse=True), "availableDatesPartial": dates_partial,
        "unknownStart": len(chosen) - sum(dates.values()),
        "latest": max((row["modifiedAt"] for row in chosen if row["modifiedAt"]), default=None),
        "runtime": board_runtime(runtime, scope),
    }
    if include_stats:
        payload["statistics"] = statistics(catalog, chosen, report_budget)
    return payload


def statistics(catalog, rows, budget):
    dates = Counter(row["startedAt"][:10] for row in rows if row["startedAt"])
    result = {"dates": sorted(dates.items(), reverse=True), "read": 0,
              "tokensKnown": 0, "tokens": 0, "tools": 0, "failures": 0, "partial": 0}
    counted_usage = set()
    for row in sorted(rows, key=lambda row: row["modifiedAt"] or "", reverse=True):
        report = catalog.board_report(row, budget)
        if report is None or report["partial"]:
            result["partial"] += 1
            continue
        result["read"] += 1
        tokens = (report["usage"] or {}).get("total")
        identity = (row["agent"], row["nativeId"] or row["key"])
        if tokens is not None and identity not in counted_usage:
            counted_usage.add(identity)
            result["tokensKnown"] += 1
            result["tokens"] += tokens
        result["tools"] += report["toolCount"]
        result["failures"] += report["explicitOutcomes"].get("failed", 0)
    return result
