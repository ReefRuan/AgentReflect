"""Read only the two public conversational roles from a single DSH log."""

from collections import Counter
from hashlib import sha256
from pathlib import Path
from local_storage import client_path

from catalog import ReadBudget, SourceUnavailable, records
from session_messages import MAX_MESSAGES, MAX_TEXT_CHARS
from sources import dsh_event, time_value

from .policy import Changed


def dsh_messages(catalog, root, session, *, scan_bytes=256 * 1024 * 1024):
    with catalog.lock:
        matches = []
        for row in catalog.entries.values():
            if (
                row["agent"] != "dsh"
                or not row["cwd"]
                or client_path(row["cwd"]) != client_path(root)
            ):
                continue
            native = row["nativeId"] or row["key"]
            if sha256(("dsh\0" + native).encode()).hexdigest()[:32] == session:
                matches.append(row)
    # A mirrored native id can name multiple divergent sources. Do not guess.
    if len(matches) != 1:
        raise OSError
    source = matches[0]
    path = Path(source["path"])
    if path.is_symlink() or not path.is_file():
        raise OSError
    budget = ReadBudget(scan_bytes, 12)
    quality = Counter()
    items = []
    remaining = MAX_TEXT_CHARS
    verified = False
    try:
        stream = records(path, quality, budget)
        try:
            for line, record, _ in stream:
                header = source["connector"].header(record)
                if header:
                    if (
                        verified
                        or header[0] != source["nativeId"]
                        or header[1] != source["cwd"]
                    ):
                        raise Changed
                    verified = True
                if not verified or record.get("type") not in (
                    "user/message",
                    "assistant/message",
                ):
                    continue
                role, _, text, _ = dsh_event(record)
                if not text:
                    continue
                if len(items) >= MAX_MESSAGES or len(text) > remaining:
                    quality["truncated"] += 1
                    break
                items.append(
                    {
                        "line": line,
                        "role": role,
                        "text": text,
                        "time": time_value(record.get("timestamp", record.get("time"))),
                    }
                )
                remaining -= len(text)
        finally:
            stream.close()
    except SourceUnavailable:
        raise OSError from None
    if not verified:
        raise Changed
    return {"messages": items, "partial": bool(quality) or budget.exhausted}
