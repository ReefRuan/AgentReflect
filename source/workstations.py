"""Project observations from already indexed DSH headers. No message text."""
from datetime import datetime
from hashlib import sha256
from local_storage import client_path


def millis(value):
    try:
        dt = datetime.fromisoformat(value)
        return int(dt.timestamp()*1000) if dt.tzinfo else None
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def dsh_index(catalog, root):
    if not root or not hasattr(catalog, "lock"):
        return dict(state="missing", rows=[])
    path = client_path(root)
    with catalog.lock:
        entries = tuple(catalog.entries.values())
        sources = [r for r in catalog.coverage if r["agent"] == "dsh"]
        scanned = catalog.observed_at
    if not scanned:
        return dict(state="loading", rows=[])
    states = {s["state"] for s in sources}
    state = "partial" if "partial" in states else "ready" if "ready" in states else "missing"
    matches = {}
    for row in entries:
        if row["agent"] != "dsh" or not row["cwd"] or client_path(row["cwd"]) != path:
            continue
        native = row["nativeId"] or row["key"]
        session = sha256(("dsh\0" + native).encode()).hexdigest()[:32]
        updated = millis(row["modifiedAt"])
        if session in matches and (matches[session]["updated"] or 0) >= (updated or 0):
            continue
        parent_id = row.get("parentId")
        parent = (sha256(("dsh\0"+parent_id).encode()).hexdigest()[:32]
                  if isinstance(parent_id, str) and parent_id else None)
        matches[session] = dict(session=session, parent=parent, agent="dsh", model=row.get("headerModel"),
                                name=row.get("headerTitle"), created=millis(row["startedAt"]),
                                updated=updated, size=row["bytes"], via="cwd",
                                kind="linked" if row.get("parentId") else "session")
    # Keep evidence of a parent while hiding IDs outside this project.
    for record in matches.values():
        if record["parent"] not in matches or record["parent"] == record["session"]:
            record["parent"] = None
    return dict(state=state, rows=sorted(matches.values(), key=lambda r:r["session"]))


def project_sessions(data, coverage):
    external = data.get("dshIndex", {})
    coverage.update(project=data["project"], dsh=external.get("state","missing"),
                    ambiguous_sessions=data.get("ambiguous_sessions", 0))
    for row in data["sessions"]:
        review = row.get("review") or {}
        known = review.get("status") in ("observed", "partial")
        tools = review.get("tools", [])
        yield dict(row, project=data["project"], session=row["id"], agent="codex",
                   kind="delegated" if row.get("parent") else "session",
                   status=review.get("status"), size=None,
                   calls=sum(t["count"] for t in tools) if known and tools else None,
                   skills=len(review.get("skills", [])) if known else None)
    for row in external.get("rows", []):
        yield dict(row, project=data["project"], status="metadata")
