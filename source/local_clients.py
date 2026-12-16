"""Optional local history readers. Cache file aggregates only, never message bodies."""
from collections import Counter
from contextlib import closing
from functools import lru_cache
import json
import sqlite3

from catalog import records
from sources import mapping, time_value, unsigned


def client_files(root, pattern, out):
    """Only follow known paths within the configured client directory."""
    try:
        if root.is_symlink():
            out.partial = True
            return
        for path in sorted(root.glob(pattern)):
            if path.is_symlink() or any((root / p).is_symlink() for p in path.relative_to(root).parents):
                out.partial = True
                continue
            if path.is_file():
                yield path
    except OSError:
        out.partial = True


def _sum(usage, fields):
    values = [unsigned(mapping(usage).get(key)) for key in fields]
    return sum(v for v in values if v is not None) if any(v is not None for v in values) else None


def _request(kind, event):
    # Context sizes and nested loop events are not additional model requests.
    tag = event.get("type")
    if kind == "workbuddy" and tag in ("message", "function_call"):
        provider = mapping(event.get("providerData"))
        return provider.get("messageId"), unsigned(mapping(provider.get("usage")).get("totalTokens"))
    if kind == "kimi" and tag == "usage.record" and event.get("usageScope") in ("turn", "session"):
        return event.get("requestId"), _sum(event.get("usage"), (
            "inputOther", "output", "inputCacheRead", "inputCacheCreation"))
    message = mapping(event.get("message"))
    if kind == "legacy" and message.get("type") == "StatusUpdate":
        payload = mapping(message.get("payload"))
        return payload.get("message_id"), _sum(payload.get("token_usage"), (
            "input_other", "output", "input_cache_read", "input_cache_creation"))
    return None, None


@lru_cache(maxsize=4096)
def _scan(kind, path, version):
    quality = Counter()
    first = tokens = None
    seen = {}
    active = False
    for _, event, _ in records(path, quality):
        if first is None:
            first = time_value(event.get("timestamp", event.get("time")))
        if event.get("type") in ("context.append_message", "agent.message.appended", "message"):
            active = True
        if kind == "legacy" and mapping(event.get("message")).get("type") in ("UserMessage", "AssistantMessage"):
            active = True
        key, count = _request(kind, event)
        if count is None:
            continue
        if type(key) in (str, int) and key != "":
            if key in seen:
                if seen[key] != count:
                    quality["conflicting_usage"] += 1
                continue
            seen[key] = count
        tokens = (tokens or 0) + count
    return first, tokens, active or tokens is not None, bool(quality)


def _log(out, kind, path):
    if path is not None:
        try:
            stat = path.stat()
            version = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
            first, tokens, active, partial = _scan(kind, path, version)
            after = path.stat()
            if version != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                out.partial = True
                return None, None, False
            out.account("log", stat.st_size)
            out.partial |= partial
            return first, tokens, active
        except OSError:
            out.partial = True
    return None, None, False


def workbuddy_summary(home, Totals):
    out = Totals("workbuddy")
    sessions = None
    if any((home / ("workbuddy.db" + suffix)).is_symlink() for suffix in ("", "-wal", "-shm")):
        out.partial = True
        return out.result()
    for db in client_files(home, "workbuddy.db", out):
        try:
            with closing(sqlite3.connect(db.absolute().as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
                sessions = {str(key): stamp for key, stamp in conn.execute(
                    "SELECT id, created_at FROM sessions WHERE deleted_at IS NULL OR deleted_at=0")}
            out.account("sqlite", db.stat().st_size)
        except (OSError, sqlite3.Error):
            # A locked or unreadable index cannot reliably exclude soft-deleted records.
            out.partial = True
            return out.result()
    logs = {}
    for path in client_files(home, "projects/*/*.jsonl", out):
        if path.stem in logs:
            # A basename collision cannot establish project ownership.
            out.partial = True
            logs[path.stem] = None
        else:
            logs[path.stem] = path
    indexed = sessions is not None
    if not indexed and logs:
        out.partial = True
        sessions = dict.fromkeys(logs)
    for key, stamp in (sessions or {}).items():
        if logs.get(key) is None:
            out.partial = True
        first, tokens, active = _log(out, "workbuddy", logs.get(key))
        if indexed or active:
            out.add(time_value(stamp) or first, tokens)
    return out.result()


def _state(out, path):
    try:
        with path.open("rb") as stream:
            raw = stream.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError
        out.account("text", len(raw))
        old = mapping(data.get("custom")).get("kimi_cli_session_id")
        return time_value(data.get("createdAt")), old if isinstance(old, str) else None
    except (OSError, ValueError, RecursionError):
        out.partial = True
        return None, None


def kimi_summary(code, desktop, legacy, Totals):
    out = Totals("kimi")
    sessions = {}
    for path in client_files(legacy, "sessions/*/*/wire.jsonl", out):
        first, tokens, active = _log(out, "legacy", path)
        if active:
            sessions[path.parent.name] = first, tokens

    for root in (code, desktop):
        for path in client_files(root, "sessions/*/*/state.json", out):
            first, old = _state(out, path)
            key = old or path.parent.name
            tokens = None
            active = False
            for wire in client_files(path.parent, "agents/*/wire.jsonl", out):
                stamp, count, used = _log(out, "kimi", wire)
                active |= used
                first = first or stamp
                if count is not None:
                    tokens = (tokens or 0) + count
            if active:
                # The migrated copy and the original represent one session.
                prior_time, prior_tokens = sessions.get(key, (None, None))
                sessions[key] = first or prior_time, tokens if tokens is not None else prior_tokens
    for first, tokens in sessions.values():
        out.add(first, tokens)
    return out.result()
