"""Optional local preservation and a rebuildable, source-versioned search projection."""

import hashlib
import json
import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

FILTER_BYTES = 16384
PROJECTION_VERSION = 2
DEFAULT_POLICY = {"preservation": "reference", "retrieval": "scan"}


def encode(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":"))


def source_version(row):
    return encode(row["version"])


def grams(value):
    folded = value.casefold()
    return {folded[i:i + 3] for i in range(len(folded) - 2)}


def positions(gram):
    digest = hashlib.blake2s(gram.encode("utf-8", "surrogatepass"), digest_size=8).digest()
    for offset in (0, 2, 4, 6):
        yield int.from_bytes(digest[offset:offset + 2], "little") % (FILTER_BYTES * 8)


class Projection:
    def __init__(self):
        self.bits = bytearray(FILTER_BYTES)
        self.seen = set()
        self.saturated = False

    def add(self, event):
        if self.saturated:
            return
        for value in (event["text"], event["label"] or ""):
            if len(value) > 1000000:
                self.saturated = True
                return
            for gram in grams(value) - self.seen:
                self.seen.add(gram)
                for bit in positions(gram):
                    self.bits[bit // 8] |= 1 << (bit % 8)
                if len(self.seen) >= 24000:
                    self.saturated = True
                    return

    def result(self):
        return None if self.saturated else bytes(self.bits)


def possible(bits, required):
    return bits is None or all(bits[bit // 8] & (1 << (bit % 8)) for bit in required)


class Library:
    def __init__(self, root):
        self.root = root
        self.path = root / "library.sqlite"
        if self.path.is_file():
            self.initialize()

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=12)) as db, db:
            db.execute("PRAGMA secure_delete = ON")
            yield db

    def initialize(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600)
        os.close(fd)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS policies (
                    agent TEXT NOT NULL, scope TEXT NOT NULL, preservation TEXT NOT NULL,
                    retrieval TEXT NOT NULL, revision INTEGER NOT NULL,
                    PRIMARY KEY (agent, scope)
                );
                CREATE TABLE IF NOT EXISTS copies (
                    id TEXT PRIMARY KEY, agent TEXT NOT NULL, scope TEXT NOT NULL,
                    version TEXT NOT NULL, info TEXT NOT NULL, quality TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS events (
                    id TEXT NOT NULL, line INTEGER NOT NULL, data TEXT NOT NULL,
                    PRIMARY KEY (id, line)
                );
                CREATE TABLE IF NOT EXISTS projections (
                    id TEXT PRIMARY KEY, agent TEXT NOT NULL, scope TEXT NOT NULL,
                    version TEXT NOT NULL, format INTEGER NOT NULL, bits BLOB
                );
            """)

    def snapshot(self):
        if not self.path.is_file():
            return {}, {}, {}
        with self.connect() as db:
            db.execute("BEGIN")
            policies = {(agent, scope): {"preservation": preservation, "retrieval": retrieval, "revision": revision}
                        for agent, scope, preservation, retrieval, revision in db.execute("SELECT * FROM policies")}
            copies = {key: {"version": version, "info": json.loads(info), "quality": json.loads(quality)}
                      for key, version, info, quality in db.execute("SELECT id, version, info, quality FROM copies")}
            versions = dict(db.execute("SELECT id, version FROM projections WHERE format=?", (PROJECTION_VERSION,)))
        return policies, copies, versions

    def set_policy(self, agent, scope, preservation, retrieval):
        self.initialize()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            previous = db.execute("SELECT revision FROM policies WHERE agent=? AND scope=?", (agent, scope)).fetchone()
            revision = (previous[0] if previous else 0) + 1
            db.execute("INSERT OR REPLACE INTO policies VALUES (?,?,?,?,?)",
                       (agent, scope, preservation, retrieval, revision))
            if preservation == "reference":
                db.execute("DELETE FROM events WHERE id IN (SELECT id FROM copies WHERE agent=? AND scope=?)", (agent, scope))
                db.execute("DELETE FROM copies WHERE agent=? AND scope=?", (agent, scope))
            if retrieval == "scan":
                db.execute("DELETE FROM projections WHERE agent=? AND scope=?", (agent, scope))

    def save(self, row, policy, public, saved, quality, projection):
        key, agent, scope = row["key"], row["agent"], row["scope"]
        version = source_version(row)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT revision FROM policies WHERE agent=? AND scope=?", (agent, scope)).fetchone()
            if current != (policy["revision"],):
                return
            if saved is not None:
                db.execute("DELETE FROM events WHERE id=?", (key,))
                db.executemany("INSERT INTO events VALUES (?,?,?)", ((key, e["line"], encode(e)) for e in saved))
                db.execute("INSERT OR REPLACE INTO copies VALUES (?,?,?,?,?,?)",
                           (key, agent, scope, version, encode(public), encode(quality)))
            if projection is not None:
                db.execute("INSERT OR REPLACE INTO projections VALUES (?,?,?,?,?,?)",
                           (key, agent, scope, version, PROJECTION_VERSION, projection.result()))

    @contextmanager
    def search_view(self, query):
        if len(query.casefold()) < 3 or not self.path.is_file():
            yield lambda row: True
            return
        required = {bit for gram in grams(query) for bit in positions(gram)}
        with self.connect() as db:
            def may_match(row):
                result = db.execute("SELECT bits FROM projections WHERE id=? AND version=? AND format=?",
                                    (row["key"], source_version(row), PROJECTION_VERSION)).fetchone()
                return result is None or possible(result[0], required)
            yield may_match

    def archived_events(self, key, quality):
        with self.connect() as db:
            db.execute("BEGIN")
            summary = db.execute("SELECT quality FROM copies WHERE id=?", (key,)).fetchone()
            if summary is None:
                raise KeyError(key)
            quality.update(json.loads(summary[0]))
            for (data,) in db.execute("SELECT data FROM events WHERE id=? ORDER BY line", (key,)):
                yield json.loads(data)


def default_path():
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "projectdashboard" / "codex-v2"
