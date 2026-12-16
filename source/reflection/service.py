"""No host commands, model calls, wakeups or writes to historical sources."""

import sqlite3
import unicodedata
from collections import Counter
from datetime import datetime, timezone
from time import monotonic

import dataset_service
import session_messages
from dataset_service import digest

from .history import dsh_messages
from .index import Index
from .policy import Changed

READ = {
    "search_messages",
    "read_task",
    "search",
    "describe",
    "messages",
    "read",
    "query_board",
}
PARAMS = {
    "search_messages": {"query", "role", "project"},
    "read_task": {"ref"},
    "storage_history": set(),
    "storage_snapshot": set(),
    "source_info": set(),
    "search": {"query", "type"},
    "describe": {"ref"},
    "messages": {"ref", "query", "role"},
    "read": {"ref"},
    "query_board": {"ref"},
    "policy": set(),
    "configure": {"grants", "policy_revision"},
}


def normalize(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def validate(body):
    if not isinstance(body, dict) or not isinstance(body.get("action"), str):
        raise TypeError
    action = body["action"]
    if action not in PARAMS or body.keys() - PARAMS[action] - {
        "action",
        "preview",
        "offset",
        "limit",
        "snapshot_id",
    }:
        raise ValueError
    if type(body.get("preview", False)) is not bool:
        raise ValueError
    for field in (
        "project",
        "ref",
        "type",
        "query",
        "snapshot_id",
        "policy_revision",
        "role",
    ):
        value = body.get(field, "")
        if not isinstance(value, str) or len(value) > 512 or "\x00" in value:
            raise ValueError
        value.encode()
    for field, low, high in [("offset", 0, 100000000), ("limit", 1, 100)]:
        if field in body and (
            type(body[field]) is not int or not low <= body[field] <= high
        ):
            raise ValueError
    if body.get("type", "all") not in (
        "all",
        "session",
        "project",
        "board",
    ) or body.get("role", "") not in ("", "user", "assistant"):
        raise ValueError
    if body.get("offset") and not body.get("snapshot_id") and action != "read":
        raise Changed
    if action not in READ and body.keys() - PARAMS[action] - {"action", "preview"}:
        raise ValueError
    return action


def paginate(rows, body):
    start = body.get("offset", 0)
    end = start + body.get("limit", 30)
    return rows[start:end], {
        "total": len(rows),
        "next_offset": end if end < len(rows) else None,
    }


def compact_name(value):
    # Workspace names often omit the separators used in display titles.
    return normalize(value).translate(str.maketrans("", "", " -_"))


def search(index, body):
    query = normalize(body.get("query", ""))
    compact = compact_name(query)
    kind = body.get("type", "all")
    names = index.historical_names() if query else {}
    hits = []
    for obj in index.objects.values():
        title = normalize(obj["title"])
        if not query and obj["type"] != ("project" if kind == "project" else "board"):
            continue
        if (
            query
            and query not in title
            and query not in obj["ref"]
            and not (compact and compact in compact_name(title))
        ):
            alias = next(
                (
                    entry
                    for entry in names.get(obj.get("session"), [])
                    if query in normalize(entry["name"])
                    or (compact and compact in compact_name(entry["name"]))
                ),
                None,
            )
            if not alias:
                continue
            obj = dict(obj, matched_title=alias["name"], matched_time=alias["time"])
        hits.append(obj)
    hits.sort(
        key=lambda obj: (
            normalize(obj["title"]) != query and compact_name(obj["title"]) != compact,
            obj["type"] != "project",
            -(obj["updated"] or 0),
            obj["title"],
            obj["ref"],
        )
    )
    counts = Counter(obj["type"] for obj in hits)
    selected = [obj for obj in hits if kind in ("all", obj["type"])]
    page, info = paginate(selected, body)
    return dict(
        items=page,
        counts={
            "all": len(hits),
            "project": counts["project"],
            "session": counts["session"],
            "board": counts["board"],
        },
        **info,
    ), digest(selected)


def transcript_for(index, obj, **options):
    request = index.request
    if obj["agent"] == "DSH":
        transcript = dsh_messages(
            request.server.catalog,
            index.dsh_roots[obj["project"]],
            obj["session"],
            **options,
        )
    else:
        transcript = session_messages.query(
            request.server.codex_home,
            request.index,
            obj["project"],
            obj["session"],
            obj["archived"],
            **options,
        )
    return transcript


def citation(obj, row):
    return f"message.{obj['project']}.{obj['session']}.{row['line']}.{digest(row)}"


EXCERPT_SIZE = 320


def match_span(text, query, position):
    """Map the first normalized match back to original character offsets."""
    end = position + len(query)
    if normalize(text[position:end]) == query:
        return position, end

    # NFKC, case folding and whitespace collapse can all change offsets.
    # Search prefixes only on the slow path, without a per-character index.
    lo, hi = 0, len(text)
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if len(normalize(text[:mid])) > position:
            hi = mid
        else:
            lo = mid
    start = lo
    hi = len(text)
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if query in normalize(text[:mid]):
            hi = mid
        else:
            lo = mid
    return start, hi


def excerpt(obj, row, query, position):
    text = row["text"]
    truncated = len(text) > EXCERPT_SIZE
    start = 0
    if query and truncated:
        left, right = match_span(text, query, position)
        padding = max(0, (EXCERPT_SIZE - (right - left)) // 2)
        start = min(max(0, left - padding), len(text) - EXCERPT_SIZE)
    result = dict(
        row,
        ref=citation(obj, row),
        text=text[start : start + EXCERPT_SIZE],
        truncated=truncated,
    )
    if query:
        result["excerpt_start"] = start
    return result


SCAN_SESSIONS = 24
SCAN_BYTES = 8 * 1024 * 1024
MAX_HITS = 2000


def search_messages(index, body):
    query = normalize(body.get("query", ""))
    if not query:
        raise ValueError
    sessions = [
        o
        for o in index.objects.values()
        if "messages" in o["capabilities"]
        and (not body.get("project") or o["project"] == body["project"])
    ]
    sessions.sort(key=lambda o: (-(o["updated"] or 0), o["ref"]))
    scanned = 0
    hits = []
    deadline = monotonic() + 4
    for obj in sessions[:SCAN_SESSIONS]:
        if monotonic() >= deadline or len(hits) >= MAX_HITS:
            break
        scanned += 1
        try:
            transcript = transcript_for(index, obj, scan_bytes=SCAN_BYTES)
        except (KeyError, OSError, Changed, sqlite3.Error):
            index.partial = True
            continue
        index.partial |= transcript["partial"]
        for row in reversed(transcript["messages"]):
            if body.get("role") and row["role"] != body["role"]:
                continue
            position = normalize(row["text"]).find(query)
            if position < 0:
                continue
            hits.append(
                dict(
                    excerpt(obj, row, query, position),
                    session_ref=obj["ref"],
                    session_title=obj["title"],
                    project=obj["project"],
                    project_title=index.objects["project." + obj["project"]]["title"],
                )
            )
            if len(hits) >= MAX_HITS:
                index.partial = True
                break
    index.partial |= scanned < len(sessions)
    page, info = paginate(hits, body)
    return dict(items=page, scanned=scanned, eligible=len(sessions), **info), digest(
        [hits, scanned, len(sessions), index.partial]
    )


def historical_messages(index, body):
    is_read = body["action"] == "read"
    ref = body["ref"]
    if is_read:
        parts = ref.split(".")
        if len(parts) != 5 or parts[0] != "message" or not parts[3].isdigit():
            raise KeyError
        ref = "session." + parts[1] + "." + parts[2]
    obj = index.objects[ref]
    if "messages" not in obj["capabilities"]:
        raise KeyError
    transcript = transcript_for(index, obj)
    index.partial |= transcript["partial"]
    messages = transcript["messages"]
    if is_read:
        row = next((m for m in messages if str(m["line"]) == parts[3]), None)
        if row is None or citation(obj, row) != body["ref"]:
            raise Changed
        offset = body.get("offset", 0)
        end = offset + 4096
        text = row["text"]
        return {
            "message": dict(row, ref=citation(obj, row), text=text[offset:end]),
            "next_offset": end if end < len(text) else None,
        }, digest(row)
    query = normalize(body.get("query", ""))
    rows = []
    positions = {}
    for row in reversed(messages):
        if body.get("role") and row["role"] != body["role"]:
            continue
        position = normalize(row["text"]).find(query) if query else 0
        if position >= 0:
            rows.append(row)
            positions[row["line"]] = position
    page, info = paginate(rows, body)
    return dict(
        items=[excerpt(obj, row, query, positions[row["line"]]) for row in page],
        **info,
    ), digest(rows)


def lookup(index, body):
    action = body["action"]
    if action == "search_messages":
        return search_messages(index, body)
    if action == "read_task":
        _, rows, _ = index.table("board.task_history")
        record = next((r for r in rows if r["ref"] == body["ref"]), None)
        if record is None:
            raise KeyError
        return {"record": record}, digest(record)
    if action == "search":
        return search(index, body)
    if action in ("messages", "read"):
        return historical_messages(index, body)
    ref = body["ref"]
    obj = index.objects[ref]
    if action == "describe":
        links = [
            dict(index.objects[k], relation=v) for k, v in index.relations[ref].items()
        ]
        page, info = paginate(links, body)
        return dict(object=obj, relations=page, **info), digest([obj, links])
    fields, rows, partial = index.table(ref)
    index.partial |= partial
    page, info = paginate(rows, body)
    return dict(fields=fields, rows=page, **info), digest([fields, rows])


def execute(server, body, *, agent=False, allow_write=False):
    try:
        action = validate(body)
        preview = agent or body.get("preview", False)
        if action not in READ and (
            preview or (action in ("configure", "storage_snapshot") and not allow_write)
        ):
            return 403, {"error": "需要本机看板所有者权限"}
        policy = server.reflection_policy
        revision, grants = policy.load()
        if action in ("source_info", "storage_history", "storage_snapshot"):
            from .observations import observe

            return 200, observe(server, action)
        index = Index(dataset_service.Request(server), grants, preview)
        if action == "configure":
            if not isinstance(body.get("grants"), list):
                raise ValueError
            grants = {}
            for item in body["grants"]:
                if (
                    not isinstance(item, dict)
                    or set(item) != {"ref", "messages"}
                    or type(item["messages"]) is not bool
                ):
                    raise ValueError
                ref = item["ref"]
                if (
                    not isinstance(ref, str)
                    or ref in grants
                    or index.objects[ref]["type"] != "board"
                    or (item["messages"] and ref not in index.can_messages)
                ):
                    raise ValueError
                grants[ref] = item["messages"]
            revision = policy.replace(body["policy_revision"], grants)
        if action not in READ:
            result = {
                "boards": [
                    dict(
                        o,
                        enabled=k in grants,
                        messages=grants.get(k, False),
                        can_messages=k in index.can_messages,
                    )
                    for k, o in index.objects.items()
                    if o["type"] == "board"
                ]
            }
            version = digest(result)
        else:
            result, version = lookup(index, body)
        scope = {
            k: v
            for k, v in body.items()
            if k not in ("offset", "limit", "snapshot_id", "preview")
        }
        snapshot = digest([revision, preview, scope, version])
        if (
            body.get("snapshot_id", snapshot) != snapshot
            or policy.load()[0] != revision
        ):
            raise Changed
        coverage = "partial" if index.partial else "ready"
        if preview and not index.objects and not index.partial:
            coverage = "unconfigured"
        return 200, dict(
            result,
            policy_revision=revision,
            snapshot_id=snapshot,
            coverage=coverage,
            observed_at=datetime.now(timezone.utc).isoformat(),
        )
    except Changed:
        return 409, {"error": "来源、引用或授权已变化，请重新查询"}
    except KeyError:
        return 404, {"error": "未找到可见对象"}
    except (ValueError, TypeError, OverflowError, RecursionError):
        return 400, {"error": "反射查询参数无效"}
    except (OSError, sqlite3.Error):
        return 503, {"error": "来源暂不可读"}
