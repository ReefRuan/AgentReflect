"""Persistent workbench for record-based reflection jobs and saved targets."""

import hashlib
import json
import os
import re
import sqlite3
import threading
import uuid
from contextlib import closing, contextmanager
from urllib.parse import urlsplit

from catalog import ReadBudget, SourceUnavailable, utc_now
from observation import board_payload, board_runtime, query_scope
from runtime import observe_runtime
from sources import time_value

KINDS = {"machine", "board", "sessions", "date", "dates", "processes", "session", "range"}
SCOPE_KEYS = {"agent", "workspace", "day", "dirs", "from", "until", "dateBy", "record", "relation",
              "includeUnknown", "runtimeDirs", "content", "model", "minTokens", "maxTokens", "startedDay"}


def encode(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"))


def target_spec(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("kind"), str) or payload["kind"] not in KINDS:
        raise ValueError("请选择可反射的观测对象")
    kind = payload["kind"]
    title = payload.get("title")
    if not isinstance(title, str) or not title.strip():
        raise ValueError("反射对象需要标题")
    source = payload.get("href") or ""
    if not isinstance(source, str) or len(source) > 65536 or not source.startswith(("#observe", "#session?")):
        raise ValueError("需要本机工作台中的来源链接")
    # The URL is a navigation reference. Execution uses only normalized selectors.
    fragment = urlsplit(source).fragment
    route, _, _ = fragment.partition("?")
    if route not in ("observe", "session"):
        raise ValueError("来源链接无效")
    if kind in ("session", "range"):
        key = payload.get("session")
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{32}", key):
            raise ValueError("会话标识无效")
        selector = {"session": key}
        if kind == "range":
            start, end = time_value(payload.get("start")), time_value(payload.get("end"))
            if not start or not end or start > end:
                raise ValueError("反射时间选区无效")
            selector.update(start=start, end=end)
    else:
        raw_scope = payload.get("scope")
        if not isinstance(raw_scope, dict):
            raise ValueError("缺少观测范围")
        selector = {}
        for name, value in raw_scope.items():
            if name not in SCOPE_KEYS or not isinstance(value, str):
                continue
            if len(value) > 60000:
                raise ValueError("观测范围太长")
            selector[name] = value
        if "workspace" in selector and "dirs" not in selector:
            selector["dirs"] = encode([selector.pop("workspace")])
        if "dirs" in selector:
            dirs = query_scope({**selector, "includeUnknown": ""}.get)["directories"]
            selector["dirs"] = encode(sorted(set(dirs)))
            selector.pop("workspace", None)
            if "" in dirs:
                selector.pop("includeUnknown", None)
        query_scope(selector.get)
    key = hashlib.blake2s(encode([kind, selector]).encode(), digest_size=16).hexdigest()
    return key, {"kind": kind, "title": title[:240], "href": source, "selector": selector}


class Reflections:
    def __init__(self, root, catalog):
        self.path = root / "reflections.sqlite"
        self.catalog = catalog
        self.wakeup = threading.Event()
        self.stop = threading.Event()
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.close(os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600))
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS targets (
                    key TEXT PRIMARY KEY, spec TEXT NOT NULL, favorite INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS runs (
                    id TEXT PRIMARY KEY, target TEXT NOT NULL, created TEXT NOT NULL,
                    started TEXT, finished TEXT, state TEXT NOT NULL, result TEXT, error TEXT
                );
                CREATE TABLE IF NOT EXISTS saved_runs (id TEXT PRIMARY KEY);
                CREATE INDEX IF NOT EXISTS runs_by_target ON runs(target, created DESC);
            """)
            db.execute("UPDATE runs SET state='failed', finished=?, error=? WHERE state='running'",
                       (utc_now(), "服务在执行期间停止。可以重新运行。"))
        threading.Thread(target=self.work, name="agentreflect-reflections", daemon=True).start()

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    @staticmethod
    def public_run(row, include_result=False):
        result = {name: row[name] for name in ("id", "target", "created", "started", "finished", "state", "error")}
        if include_result:
            result["result"] = json.loads(row["result"]) if row["result"] else None
        return result

    @staticmethod
    def public_target(row):
        return {"key": row["key"], **json.loads(row["spec"]), "favorite": bool(row["favorite"])}

    def list_items(self, target=None, offset=0, limit=60):
        with self.connect() as db:
            if target:
                row = db.execute("SELECT * FROM targets WHERE key=?", (target,)).fetchone()
                where, args = "WHERE target=?", (target,)
                favorites, saved_runs = [], []
            else:
                row, where, args = None, "", ()
                favorites = [self.public_target(item) for item in db.execute(
                    "SELECT * FROM targets WHERE favorite=1 ORDER BY rowid DESC")]
                saved_runs = []
                for item in db.execute("SELECT runs.* FROM runs JOIN saved_runs ON runs.id=saved_runs.id ORDER BY saved_runs.rowid DESC"):
                    saved = self.public_run(item)
                    saved["object"] = self.public_target(db.execute("SELECT * FROM targets WHERE key=?", (item["target"],)).fetchone())
                    saved_runs.append(saved)
            runs = db.execute(f"SELECT * FROM runs {where} ORDER BY rowid DESC LIMIT ? OFFSET ?",
                              (*args, limit + 1, offset)).fetchall()
            result = []
            for item in runs[:limit]:
                record = self.public_run(item)
                record["object"] = self.public_target(db.execute("SELECT * FROM targets WHERE key=?", (item["target"],)).fetchone())
                result.append(record)
        return {"target": self.public_target(row) if row else None, "runs": result, "favorites": favorites, "savedRuns": saved_runs,
                "next": offset + limit if len(runs) > limit else None}

    def inspect(self, run):
        with self.connect() as db:
            row = db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
            if not row:
                raise KeyError(run)
            item = self.public_run(row, True)
            item["favorite"] = db.execute("SELECT 1 FROM saved_runs WHERE id=?", (run,)).fetchone() is not None
            item["object"] = self.public_target(db.execute("SELECT * FROM targets WHERE key=?", (row["target"],)).fetchone())
            return item

    def favorite_run(self, run, enabled):
        with self.connect() as db:
            if not db.execute("SELECT 1 FROM runs WHERE id=?", (run,)).fetchone():
                raise ValueError("未找到该次反射")
            if enabled:
                db.execute("INSERT OR IGNORE INTO saved_runs VALUES (?)", (run,))
            else:
                db.execute("DELETE FROM saved_runs WHERE id=?", (run,))
        return self.inspect(run)

    def lookup(self, payload):
        key, spec = target_spec(payload)
        return {"key": key, **self.list_items(key, limit=5)}

    def favorite(self, payload, enabled):
        key, spec = target_spec(payload)
        with self.connect() as db:
            db.execute("INSERT INTO targets VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET favorite=excluded.favorite",
                       (key, encode(spec), int(enabled)))
        return self.list_items(key, limit=5)

    def enqueue(self, payload, repeat=False):
        key, spec = target_spec(payload)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT OR IGNORE INTO targets VALUES (?, ?, 0)", (key, encode(spec)))
            last = db.execute("SELECT * FROM runs WHERE target=? ORDER BY rowid DESC LIMIT 1", (key,)).fetchone()
            if last and (not repeat or last["state"] in ("queued", "running")):
                return {"reused": True, "run": self.public_run(last)}
            run = uuid.uuid4().hex
            db.execute("INSERT INTO runs (id, target, created, state) VALUES (?, ?, ?, 'queued')",
                       (run, key, utc_now()))
            row = db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
        self.wakeup.set()
        return {"reused": False, "run": self.public_run(row)}

    def work(self):
        while not self.stop.is_set():
            self.wakeup.clear()
            try:
                with self.connect() as db:
                    job = db.execute("""SELECT runs.id, targets.spec FROM runs JOIN targets ON runs.target=targets.key
                                        WHERE runs.state='queued' ORDER BY runs.rowid LIMIT 1""").fetchone()
                    if job:
                        db.execute("UPDATE runs SET state='running', started=? WHERE id=?", (utc_now(), job["id"]))
                if not job:
                    self.wakeup.wait(2)
                    continue
                self.complete(job)
            except sqlite3.Error:
                self.wakeup.wait(2)

    def complete(self, job):
        try:
            result = encode(self.reflect(json.loads(job["spec"])))
            state, error = "completed", None
        except (KeyError, OSError, ValueError, SourceUnavailable, sqlite3.Error) as exc:
            result, state, error = None, "failed", str(exc)[:1000] or "来源不可用"
        except Exception as exc:
            result, state, error = None, "failed", "无法生成反射：" + type(exc).__name__
        with self.connect() as db:
            db.execute("UPDATE runs SET state=?, result=?, error=?, finished=? WHERE id=?",
                       (state, result, error, utc_now(), job["id"]))

    def reflect(self, spec):
        kind, selector = spec["kind"], spec["selector"]
        if kind in ("session", "range"):
            row = self.catalog.row(selector["session"])
            return {"kind": kind, **self.catalog.handoff(row, selector.get("start"), selector.get("end"))}
        scope = query_scope(selector.get)
        runtime = observe_runtime(self.catalog.connectors)
        if kind == "processes":
            return {"kind": kind, "agent": scope["agent"], **board_runtime(runtime, scope)}
        if not self.catalog.status()["observedAt"]:
            raise SourceUnavailable("会话目录尚未完成首次扫描，请稍后再运行")
        data = board_payload(self.catalog, scope, runtime, ReadBudget(64 * 1024 * 1024, 5),
                             ReadBudget(64 * 1024 * 1024, 5), 0, 10, True)
        return {"kind": kind, "total": data["total"], "dates": data["dates"], "statistics": data["statistics"],
                "skipped": data["skipped"], "unknownStart": data["unknownStart"], "rows": data["rows"],
                "sourceGaps": [item for item in self.catalog.status()["coverage"] if item["state"] != "ready"
                               and (not scope["agent"] or item["agent"] == scope["agent"])]}
