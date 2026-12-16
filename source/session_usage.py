"""Per-session token, log size and optional text character statistics."""
from functools import lru_cache
from pathlib import Path
import sqlite3
import project_view
import session_messages

# One branch has the same I/O ceiling as one long transcript.
MAX_SCAN_BYTES = session_messages.MAX_READ_BYTES


def _history(reader, db):
    try:
        index = getattr(reader, "reader", reader)
        result = index.history(db)
        if isinstance(result, tuple):
            result = result[0]
        return result if isinstance(result, dict) else {}
    except (OSError, sqlite3.Error, KeyError, ValueError, TypeError):
        return {}


def _tokens(entry):
    if isinstance(entry, dict):
        value = entry.get("tokens")
    elif isinstance(entry, (tuple, list)) and len(entry) > 1:
        value = entry[1]
    else:
        value = None
    return value if type(value) is int and value >= 0 else None


@lru_cache(maxsize=512)
def _measure(path, size, mtime):
    messages, partial = session_messages.read_path(Path(path))
    if not messages:
        return None, partial
    return sum(len(message["text"]) for message in messages), partial


def attach(home, reader, sessions, archived=False, measure=None):
    home = Path(home)
    selected = None
    if measure is not None:
        root = next((row for row in sessions
                     if isinstance(row, dict) and row.get("id") == measure), None)
        if root is None or root.get("parent") is not None:
            raise KeyError("session")
        children = {}
        for row in sessions:
            if isinstance(row, dict) and row.get("parent") is not None:
                children.setdefault(row["parent"], []).append(row.get("id"))
        selected = set()
        pending = [measure]
        while pending:
            uid = pending.pop()
            if uid in selected:
                continue
            selected.add(uid)
            pending.extend(children.get(uid, ()))

    threads = {}
    try:
        _, rows, _ = reader.directory(home, archived)
        threads = {project_view.key(thread["id"]): thread for thread in rows}
    except (OSError, sqlite3.Error, KeyError, ValueError, TypeError):
        pass
    history = _history(reader, home / "state_5.sqlite")

    scans = {}
    for row in sessions:
        if not isinstance(row, dict):
            continue
        uid = row.get("id")
        thread = threads.get(uid)
        row["tokens"] = _tokens(history.get(thread["id"])) if thread is not None else None
        path = stat = None
        if thread is not None:
            try:
                path = project_view._evidence_path(home, thread)
                if path is not None:
                    stat = path.stat()
            except (OSError, RuntimeError, TypeError, ValueError, KeyError):
                path = stat = None
        row["log_bytes"] = stat.st_size if stat is not None else None
        if selected is not None and uid in selected:
            scans[uid] = (path, stat)

    if selected is not None:
        measured, pending = {}, []
        for uid, (path, stat) in scans.items():
            if path is None or stat is None:
                measured[uid] = (None, False)
            else:
                pending.append((stat.st_size, uid, path, stat.st_mtime_ns))
        pending.sort(key=lambda item: item[0])
        remaining = MAX_SCAN_BYTES
        for size, uid, path, mtime in pending:
            if size > remaining:
                measured[uid] = (None, True)
                continue
            try:
                measured[uid] = _measure(str(path), size, mtime)
            except OSError:
                measured[uid] = (None, False)
            remaining -= size
        for row in sessions:
            if isinstance(row, dict) and row.get("id") in selected:
                row["text_chars"], row["text_partial"] = measured.get(
                    row.get("id"), (None, False))
