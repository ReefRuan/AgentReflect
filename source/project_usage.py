"""Project creation cohorts. No transcript access or native IDs in the frame."""

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from local_storage import client_path

from project_view import key
from workstations import millis

BEIJING = timezone(timedelta(hours=8))


def dsh_index(entries, totals):
    """Retain only metadata for the versions already read by history.refresh."""
    mappings = {}
    ambiguous = set()
    for row in entries:
        if row["agent"] != "dsh":
            continue
        uid = row.get("nativeId")
        if not uid or not row.get("cwd"):
            ambiguous.add(uid)
            continue
        root = client_path(row["cwd"])
        if uid in mappings and mappings[uid] != root:
            ambiguous.add(uid)
        mappings[uid] = root
    return [
        (mappings[uid], millis(row["startedAt"]), bool(row.get("parentId")), tokens)
        for uid, (row, tokens) in totals.items()
        if uid in mappings and uid not in ambiguous
    ], bool(ambiguous)


def attach(request, directory):
    home = request.server.codex_home
    projects = request.index.directory(home)[0]
    roots = defaultdict(set)
    for p in projects:
        if p["path"]:
            roots[client_path(p["path"])].add(key(p["id"]))
    history = getattr(request.server, "history", None)
    state, cached = "missing", ()
    if history:
        with history.lock:
            state, cached = getattr(history, "project_usage", ("loading", ()))
    external = []
    for root, created, child, tokens in cached:
        matches = roots.get(root, ())
        if len(matches) == 1:
            external.append((next(iter(matches)), created, child, tokens))
        elif matches:
            state = "partial"
    return dict(
        directory,
        _usage=request.index.usage,
        _external=external,
        _dsh=state,
        _base_snapshot=request.index.usage_revision,
        _core=getattr(request.index.reader, "core", None),
    )


def observations(data):
    usage = data.get("_usage", {})
    for project in data["projects"]:
        if project.get("missing"):
            continue
        for row in project["rows"]:
            if not row.get("archived"):
                yield (
                    project["id"],
                    "codex",
                    row.get("created"),
                    bool(row.get("parent")),
                    usage.get(row.get("id"), row.get("tokens")),
                )
    for pid, stamp, child, tokens in data.get("_external", ()):
        yield (pid, "dsh", stamp, child, tokens)


def aggregate(data, coverage):
    """Group by creation day. Cumulative usage is not a daily spending delta."""
    coverage.update(dsh=data.get("_dsh", "missing"), timezone="UTC+08:00")
    if data.get("_core") is not None:
        yield from data["_core"].usage(
            observations(data),
            base_snapshot=data["_base_snapshot"],
            loading=coverage["dsh"] == "loading",
            partial=coverage["dsh"] != "ready"
            or bool(coverage.get("ambiguous_sessions") or coverage.get("missing_projects")),
        )
        return
    groups = defaultdict(lambda: [0, 0, 0, 0])
    for project, agent, stamp, child, amount in observations(data):
        day = None
        if type(stamp) in (int, float) and 0 < stamp < 253402272000000:
            day = datetime.fromtimestamp(stamp // 1000, BEIJING).date().isoformat()
        totals = groups[project, agent, day]
        totals[int(bool(child))] += 1
        if type(amount) is int and amount >= 0:
            totals[2] += 1
            totals[3] += amount
    for pid, agent, day in sorted(groups, key=lambda k: (k[0], k[1], k[2] or "99999")):
        main, children, known, total = groups[pid, agent, day]
        yield {
            "project": pid,
            "agent": agent,
            "day": day,
            "main": main,
            "children": children,
            "known": known,
            "tokens": total if known else None,
        }
