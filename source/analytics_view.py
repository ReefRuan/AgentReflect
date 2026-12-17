"""Read-only local history. Only day buckets and source totals cross the HTTP boundary."""
from collections import Counter
from contextlib import closing
from codex_index import PYTHON_INDEX, IndexUnavailable
from datetime import datetime, timedelta, timezone
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import threading
from time import time

from local_clients import kimi_summary, workbuddy_summary, client_files
from history_vault import discover, reader
from catalog import SourceUnavailable, nested_files, records
from sources import time_value, usage_observation, unsigned
import token_speed

ZONE = timezone(timedelta(hours=8))

_FILE_KINDS = (
    (".zst", "compressed"),
    (".zstd", "compressed"),
    (".jsonl", "log"),
    (".log", "log"),
    (".sqlite", "sqlite"),
    (".sqlite3", "sqlite"),
    (".vscdb", "sqlite"),
    (".db", "sqlite"),
    (".json", "text"),
    (".md", "text"),
    (".txt", "text"),
)


def _file_kind(name):
    lower = name.lower() if isinstance(name, str) else ""
    if lower.endswith((".db-wal", ".vscdb-wal")):
        return "sqlite"
    return next((kind for suffix, kind in _FILE_KINDS if lower.endswith(suffix)), "other")


def _file_ref(identity):
    raw = ("pd-managed-file\0cursor\0" + identity).encode("utf-8", "surrogatepass")
    return hashlib.blake2s(raw, digest_size=12).hexdigest()


def _add_file(index, group, identity, name, stat, shared=False):
    if index is None:
        return
    index["files"].append({
        "group": group,
        "ref": _file_ref(identity),
        "kind": _file_kind(name),
        "bytes": stat.st_size,
        "modified": time_value(stat.st_mtime),
        "archived": False,
        "shared": bool(shared),
    })


class Totals:
    def __init__(self, agent):
        self.agent = agent
        self.days = {}
        self.size = None
        self.partial = False
        self.storage = Counter()

    def account(self, kind, size):
        self.size = (self.size or 0) + size
        self.storage[kind] += size

    def add(self, started, tokens):
        stamp = time_value(started)
        key = datetime.fromisoformat(stamp).astimezone(ZONE).date().isoformat() if stamp else ""
        row = self.days.setdefault(key, dict(day=key, sessions=0, known=0, tokens=None))
        row["sessions"] += 1
        if tokens is not None:
            row["known"] += 1
            row["tokens"] = (row["tokens"] or 0) + tokens

    def result(self):
        state = "missing" if self.size is None else "ready"
        if self.partial or (self.days and self.size is None):
            state = "partial" if self.days or self.size is not None else "unavailable"
        return dict(id=self.agent, state=state, bytes=self.size, storage=dict(self.storage), days=list(self.days.values()))


@lru_cache(maxsize=4096)
def file_usage(agent, path, version):
    quality = Counter()
    total = started = uid = None
    for _, record, _ in records(path, quality):
        if agent == "codex" and record.get("type") == "session_meta" and not uid:
            meta = record.get("payload") or {}
            uid = meta.get("id")
            started = meta.get("timestamp") or record.get("timestamp")
        value = (usage_observation(agent, record) or {}).get("total")
        if value:
            # Match TEST-DSV1-002 and SessionReport: keep the last reported snapshot.
            total = value
        elif agent == "dsh" and record.get("type") == "assistant/message":
            quality["usage"] += 1
    return uid, started, total, bool(quality)


def codex_summary(home, reader=PYTHON_INDEX):
    summary, _ = _codex_history(home, reader)
    return summary


def _codex_history(home, reader):
    engine = None
    out = Totals("codex")
    sessions = {}
    db_path = home / "state_5.sqlite"
    if db_path.is_file():
        try:
            sessions, out.partial = reader.history(db_path)
            engine = reader.engine
        except sqlite3.Error:
            out.partial = True
    indexed = set(sessions)
    for root in (home / "sessions", home / "archived_sessions"):
        if not root.is_dir():
            continue
        out.size = out.size or 0
        try:
            for path in nested_files(root, "rollout-*"):
                try:
                    stat = path.stat()
                    out.account("log" if path.suffix == ".jsonl" else "compressed", stat.st_size)
                    # A .jsonl and .jsonl.zst can coexist. Count both files but one thread.
                    if path.name.split(".jsonl")[0][-36:] in indexed:
                        continue
                    uid, started, total, incomplete = file_usage("codex", path, (stat.st_mtime_ns,stat.st_size))
                    if not uid:
                        out.partial = True
                        continue
                    if uid not in indexed and (uid not in sessions or (total or 0) > (sessions[uid][1] or 0)):
                        sessions[uid] = (started, total)
                    out.partial |= incomplete
                except (SourceUnavailable, OSError, ValueError, TypeError, AttributeError):
                    out.partial = True
        except OSError:
            out.partial = True
    for started, total in sessions.values():
        out.add(started, total)
    return out.result(), engine


def dsh_summary(entries, coverage, project_totals=None):
    out = Totals("dsh")
    sources = [s for s in coverage if s["agent"] == "dsh" and s["state"] != "missing"]
    if not sources:
        return out.result()
    out.size = 0
    out.partial = any(s["state"] == "partial" for s in sources)
    unique = {}
    for row in entries:
        if row["agent"] != "dsh":
            continue
        out.account("log" if row["path"].suffix == ".jsonl" else "compressed", row["bytes"])
        uid = row["nativeId"] or row["key"]
        if uid not in unique or row["version"][1] > unique[uid]["version"][1]:
            unique[uid] = row
    for uid, row in unique.items():
        try:
            _, _, total, incomplete = file_usage("dsh", row["path"], row["version"])
            out.partial |= incomplete
        except (SourceUnavailable, OSError, ValueError, TypeError):
            total = None
            out.partial = True
        if project_totals is not None:
            project_totals[uid] = (row, total)
        out.add(row["startedAt"], total)
    return out.result()


def cursor_ide(db, out, sessions):
    db.execute("BEGIN")
    for uid, started, size in db.execute("SELECT composerId,createdAt,length(cast(value as blob)) FROM composerHeaders"):
        sessions[uid] = [started, None]
        out.account("ide", size or 0)
    # Include archived composer metadata, even if the UI no longer lists a header.
    for key, started, size in db.execute("""
        SELECT substr(key,14), CASE WHEN json_valid(value) THEN json_extract(value,'$.createdAt') END,
               length(cast(value as blob)) FROM cursorDiskKV WHERE key GLOB 'composerData:*'"""):
        sessions.setdefault(key, [started, None])
        out.account("ide", size or 0)
    # Local bubble counters are often all-zero placeholders. Context size is not usage.
    for key, size, valid, inp, output in db.execute("""
        SELECT substr(key,10),length(cast(value as blob)), json_valid(value),
          CASE WHEN json_valid(value) THEN CASE WHEN json_type(value,'$.tokenCount.inputTokens')='integer' THEN json_extract(value,'$.tokenCount.inputTokens') END END,
          CASE WHEN json_valid(value) THEN CASE WHEN json_type(value,'$.tokenCount.outputTokens')='integer' THEN json_extract(value,'$.tokenCount.outputTokens') END END
        FROM cursorDiskKV WHERE key GLOB 'bubbleId:*'"""):
        out.account("ide", size or 0)
        if not valid or (inp is None) != (output is None):
            out.partial = True
        if unsigned(inp) is None or unsigned(output) is None or not inp + output:
            continue
        uid = key.split(":", 1)[0]
        if uid in sessions:
            sessions[uid][1] = (sessions[uid][1] or 0) + inp + output
        else:
            out.partial = True


def cursor_summary(db_path, chats, index=None):
    if index is not None:
        index.clear()
        index.update(files=[], components={"ide": None, "cli": None, "acp": None})
    out = Totals("cursor")
    sessions = {}
    if db_path.is_symlink():
        out.partial = True
    elif db_path.is_file():
        # SQLite cannot open some closed WAL-mode databases read-only without sidecars.
        wal = db_path.with_name(db_path.name + "-wal")
        try:
            stat = db_path.stat()
        except OSError:
            stat = None
        if stat is not None:
            if index is not None:
                index["components"]["ide"] = True
            _add_file(index, "ide", "ide/shared", db_path.name, stat, shared=True)
            if wal.is_file() and not wal.is_symlink():
                try:
                    _add_file(index, "ide", "ide/shared-wal", wal.name, wal.stat(), shared=True)
                except OSError:
                    pass
        try:
            with closing(reader(db_path)) as db:
                out.size = 0
                cursor_ide(db, out, sessions)
        except (OSError, sqlite3.Error, ValueError):
            out.partial = True
            if not sessions and not out.storage:
                out.size = None
    if chats.is_dir():
        if index is not None:
            index["components"]["cli"] = True
        for path in client_files(chats, "*/*/meta.json", out):
            try:
                if path.is_symlink():
                    continue
                stat = path.stat()
                if stat.st_size > 1048576:
                    out.partial = True
                    continue
                meta = json.loads(path.read_bytes())
                if not isinstance(meta, dict) or not meta.get("hasConversation"):
                    continue
                sessions.setdefault(path.parent.name, [meta.get("createdAtMs"), None])
                relative = path.relative_to(chats).parent.as_posix()
                for name in ("meta.json", "store.db", "store.db-wal"):
                    f = path.with_name(name)
                    if f.is_file() and not f.is_symlink():
                        fstat = f.stat()
                        out.account("cli", fstat.st_size)
                        _add_file(index, "cli", "cli/" + relative + "/" + name, name, fstat)
            except (OSError, ValueError, RecursionError):
                out.partial = True
    acp = dict(databases=0,metadataOnly=0,unreadable=0,undated=0)
    try:
        found = discover("cursor","acp",chats.parent/"acp-sessions")
        if found is not None and index is not None:
            index["components"]["acp"] = True
        files, _ = found or ({},set())
        folders = {path.parent for path in files.values()}
        for key, path in files.items():
            stat = path.stat()
            out.account("acp",stat.st_size)
            _add_file(index, "acp", key, path.name, stat)
        for folder in folders:
            path = folder/"store.db"
            if path not in files.values():
                acp["metadataOnly"] += 1
                continue
            try:
                wal = folder/"store.db-wal"
                if wal.is_file() and not wal.is_symlink():
                    wstat = wal.stat()
                    out.account("acp",wstat.st_size)
                    _add_file(index, "acp", "acp/" + folder.name + "/store.db-wal", wal.name, wstat)
                with closing(reader(path)) as db:
                    if not db.execute("SELECT 1 FROM blobs LIMIT 1").fetchone():
                        acp["unreadable"] += 1
                        continue
                acp["databases"] += 1
                started = None
                meta = folder/"meta.json"
                if meta in files.values() and meta.stat().st_size <= 1048576:
                    try:
                        started = json.loads(meta.read_bytes()).get("createdAtMs")
                    except (ValueError,AttributeError):
                        out.partial = True
                if folder.name not in sessions:
                    if not time_value(started):
                        acp["undated"] += 1
                    sessions[folder.name] = (started,None)
            except (sqlite3.Error,OSError,ValueError):
                acp["unreadable"] += 1
        out.partial |= bool(acp["unreadable"])
    except OSError:
        out.partial = True
    for started, total in sessions.values():
        out.add(started, total)
    return dict(out.result(), acp=acp)


class History:
    def __init__(self, catalog, codex_home, db_path, chats, reader=PYTHON_INDEX, local_home=None):
        self.local_home = Path.home() if local_home is None else local_home
        # Only the Rust profile launcher supplies these overrides. Legacy startup
        # and explicit fixture homes keep the original discovery behavior.
        home = self.local_home
        roots = os.environ if local_home is None and os.getenv("AR_PROFILE_ROOTS") == "1" else {}
        desktop = home / "Library/Application Support/kimi-desktop/daimon-share/daimon/runtime/kimi-code/home"
        self.workbuddy = Path(roots.get("AR_WORKBUDDY_HOME", home / ".workbuddy"))
        self.kimi = (Path(roots.get("AR_KIMI_HOME", home / ".kimi-code")),
                     Path(roots.get("AR_KIMI_DESKTOP", desktop)),
                     Path(roots.get("AR_KIMI_LEGACY", home / ".kimi")))
        self.reader = reader
        self.index_failed = False
        self.index_engine = None
        self.codex_home = codex_home
        self.catalog = catalog
        self.cursor = (db_path, chats)
        self.snapshot = None
        self.file_index = None
        self.lock = threading.Lock()

    def refresh(self):
        with self.catalog.lock:
            entries = tuple(self.catalog.entries.values())
            coverage = self.catalog.coverage
            stamp = self.catalog.observed_at
        if not stamp:
            return
        cursor_index = {}
        try:
            codex, engine = _codex_history(self.codex_home, self.reader)
        except IndexUnavailable:
            with self.lock:
                self.index_failed = True
            raise
        from project_usage import dsh_index
        totals = {}
        dsh = dsh_summary(entries, coverage, totals)
        cached, ambiguous = dsh_index(entries, totals)
        state = "partial" if ambiguous or dsh["state"] in ("partial","unavailable") else dsh["state"]
        sources = [codex, dsh]
        sources.append(cursor_summary(*self.cursor, cursor_index))
        for source in (workbuddy_summary(self.workbuddy, Totals),
                       kimi_summary(*self.kimi, Totals)):
            if source["state"] != "missing":
                sources.append(source)
        now = int(time()*1000)
        speeds = token_speed.collect(entries, now)
        for source in sources:
            if source["id"] in speeds:
                source["outputRate"] = token_speed.aggregate(speeds[source["id"]].values())
        with self.lock:
            self.output_rates = speeds
            self.project_usage = state, cached
            self.index_engine = engine
            self.index_failed = False
            self.file_index = {"cursor": cursor_index}
            self.snapshot = dict(sources=sources, updated=int(time()*1000), catalogAt=stamp)

    def run(self, stop):
        while not stop.is_set():
            try:
                self.refresh()
            except Exception as exc:
                print("History scan failed:", type(exc).__name__, flush=True)
            stop.wait(30 if self.snapshot else 1)
