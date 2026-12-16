"""Bounded text messages for one publicly listed Codex session. No raw log export."""
import json
import project_view

CHUNK_BYTES = 1 << 20
MAX_READ_BYTES = 1 << 30
MAX_TEXT_CHARS = 2_000_000
MAX_MESSAGES = 20_000
ROLES = {"UserMessage": "user", "AgentMessage": "assistant"}
ITEM = b"item_completed"
USER = b"UserMessage"
AGENT = b"AgentMessage"
OVERLAP = 64


def _time(value):
    if value is None:
        return None, False
    if not isinstance(value, str):
        return None, True
    parsed = project_view._history_time(value)
    if parsed is None:
        return None, True
    return parsed[1], False


def _markers(raw):
    return ITEM in raw and (USER in raw or AGENT in raw)


def _message(event, line, remaining):
    if not isinstance(event, dict) or event.get("type") != "event_msg":
        return None, 0, False
    payload = event.get("payload")
    if not isinstance(payload, dict) or payload.get("type") != "item_completed":
        return None, 0, False
    item = payload.get("item")
    if not isinstance(item, dict):
        return None, 0, True
    kind = item.get("type")
    if not isinstance(kind, str):
        return None, 0, True
    role = ROLES.get(kind)
    if role is None:
        return None, 0, False
    content = item.get("content")
    if not isinstance(content, list):
        return None, 0, True
    parts, damaged = [], False
    for block in content:
        if not isinstance(block, dict) or block.get("type") not in ("text", "Text"):
            continue
        text = block.get("text")
        if isinstance(text, str):
            parts.append(text)
        else:
            damaged = True
    text = "".join(parts)
    if not text:
        return None, 0, damaged
    if len(text) > remaining:
        text = text[:remaining]
        damaged = True
    if not text:
        return None, 0, True
    stamp, bad_stamp = _time(event.get("timestamp"))
    damaged = damaged or bad_stamp
    return dict(line=line, time=stamp, role=role, text=text), len(text), damaged


def _authorized_path(home, reader, project, session, archived):
    listing = project_view.query(home, project=project, archived=archived, reader=reader)
    if listing.get("project") != project:
        raise KeyError("project")
    if not any(row.get("id") == session for row in listing.get("sessions", [])):
        raise KeyError("session")
    _, threads, _ = reader.directory(home, archived)
    thread = next((row for row in threads
                   if project_view.key(row["id"]) == session), None)
    if thread is None:
        raise KeyError("session")
    path = project_view._evidence_path(home, thread)
    if path is None:
        raise OSError("session messages unavailable")
    return path


def usage_timeline(home, reader, project, session, archived=False):
    path = _authorized_path(home, reader, project, session, archived)
    core = getattr(getattr(reader, "reader", reader), "core", None)
    if core is None:
        return {"state": "unsupported"}
    return core.usage_timeline(path)


def query(home, reader, project, session, archived=False, *, scan_bytes=MAX_READ_BYTES):
    path = _authorized_path(home, reader, project, session, archived)
    core = getattr(getattr(reader, "reader", reader), "core", None)
    if core is None or path.suffix in (".zst", ".zstd"):
        # Byte offsets into a compressed file cannot address decoded messages.
        messages, partial = read_path(path, scan_bytes=scan_bytes)
    else:
        result = core.messages(path, session, min(scan_bytes, MAX_READ_BYTES))
        messages, partial = result["messages"], result["partial"]
        for message in messages:
            message["time"], invalid = _time(message["time"])
            partial |= invalid
    return dict(project=project, session=session, messages=messages, partial=partial)


def read_path(path, *, scan_bytes=MAX_READ_BYTES):
    messages, total, partial = [], 0, False
    try:
        from catalog import transcript_stream
        with transcript_stream(path) as stream:
            consumed, line = 0, 0
            while True:
                left = min(scan_bytes, MAX_READ_BYTES) - consumed
                size = min(CHUNK_BYTES, left + 1)
                raw = stream.readline(size)
                if not raw:
                    break
                line += 1
                if len(raw) > left:
                    partial = True
                    break
                consumed += len(raw)

                if not raw.endswith(b"\n") and len(raw) == CHUNK_BYTES:
                    # Discard an overlong line chunk by chunk, remembering only
                    # whether it looked like a message we had to skip.
                    has_item = ITEM in raw
                    has_role = USER in raw or AGENT in raw
                    tail = raw[-OVERLAP:]
                    exhausted = False
                    while not raw.endswith(b"\n"):
                        left = min(scan_bytes, MAX_READ_BYTES) - consumed
                        size = min(CHUNK_BYTES, left + 1)
                        raw = stream.readline(size)
                        if not raw:
                            break
                        if len(raw) > left:
                            partial = True
                            exhausted = True
                            break
                        consumed += len(raw)
                        window = tail + raw
                        has_item = has_item or ITEM in window
                        has_role = has_role or USER in window or AGENT in window
                        tail = window[-OVERLAP:]
                    if exhausted:
                        break
                    if has_item and has_role:
                        partial = True
                    continue

                if line == 1 and raw.startswith(b"\xef\xbb\xbf"):
                    raw = raw[3:]
                if not _markers(raw):
                    continue
                try:
                    event = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, ValueError, RecursionError):
                    partial = True
                    continue
                message, used, damaged = _message(event, line, MAX_TEXT_CHARS - total)
                partial = partial or damaged
                if message is not None:
                    if len(messages) >= MAX_MESSAGES:
                        partial = True
                        break
                    messages.append(message)
                    total += used
                if total >= MAX_TEXT_CHARS and damaged:
                    break
    except OSError:
        raise OSError("session messages unavailable") from None
    return messages, partial
