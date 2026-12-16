"""Local adapters for two fixed Codex index reads. No HTTP-selected paths or SQL."""
from contextlib import closing
import json
import sqlite3
from tempfile import TemporaryDirectory
import subprocess

from master_source import DEFAULT_MASTER
from local_storage import native_env
from sources import unsigned


def creation_ms(columns):
    alternatives = []
    for col, scale in [("created_at_ms", 1), ("created_at", 1000)]:
        if col in columns:
            # Treat zero, sentinels and out-of-range epochs as missing.
            alternatives.append(f"WHEN typeof({col}) IN ('integer','real') AND {col} > 0 "
                                f"AND {col} < {253402272000000 // scale} THEN CAST({col} * {scale} AS INTEGER)")
    return "CASE " + " ".join(alternatives) + " END" if alternatives else "NULL"


class PythonIndex:
    engine = "python"

    def directory(self, home, archived=False):
        db = home / "state_5.sqlite"
        with closing(sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute("BEGIN")
            projects = list(conn.execute("""
                SELECT p.id,p.name,r.path FROM projects p LEFT JOIN project_roots r
                ON p.id=r.project_id AND r.position=0 ORDER BY p.position,p.name"""))
            columns = {c["name"] for c in conn.execute("PRAGMA table_info(threads)")}
            # Spawn edges have no timestamp. Use child creation as the closest observed event.
            created = creation_ms(columns)
            has_archived = "archived" in columns
            archived_column = "coalesce(archived,0)" if has_archived else "0"
            scope = "" if archived or not has_archived else " WHERE coalesce(archived,0)=0"
            threads = list(conn.execute(f"""
                SELECT id,project_id,cwd,name,model,agent_nickname,agent_role,thread_source,
                  rollout_path,is_pinned,coalesce(recency_at_ms,updated_at*1000) as updated,{created} as created,
                  {archived_column} as archived
                FROM threads{scope} ORDER BY is_pinned DESC,updated DESC,id"""))
            edges = list(conn.execute("SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges"))
        return projects, threads, edges

    def history(self, db_path):
        with closing(sqlite3.connect(db_path.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
            db.execute("BEGIN")
            columns = {r[1] for r in db.execute("PRAGMA table_info(threads)")}
            created = creation_ms(columns)
            used = "tokens_used" if "tokens_used" in columns else "NULL"
            rows = db.execute(f"SELECT id,({created}) / 1000.0,{used} FROM threads")
            return ({uid: (started, unsigned(amount) or None) for uid, started, amount in rows},
                    created == "NULL" or used == "NULL")


PYTHON_INDEX = PythonIndex()


class IndexUnavailable(OSError):
    """Safe to handle at the dataset boundary without exposing local paths."""


class RustIndex:
    engine = "rust"

    def __init__(self, binary=DEFAULT_MASTER, *, core=None):
        self.core = core
        self.binary = binary

    def _read(self, db, projection):
        try:
            # A timeout kills the child before Rust destructors can remove a
            # clean WAL copy. The parent owns this directory until wait() returns.
            with TemporaryDirectory(prefix="agentreflect-index-") as scratch:
                result = subprocess.run(
                    [self.binary, "--db", db, "--codex-index", projection],
                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    check=True, timeout=10, env={**native_env(), "TMPDIR": scratch, "TEMP": scratch, "TMP": scratch},
                )
            response = json.loads(result.stdout)
        except (OSError, subprocess.SubprocessError, ValueError, RecursionError):
            raise IndexUnavailable("Codex index read failed") from None
        if (not isinstance(response, dict) or type(response.get("version")) is not int
                or response["version"] != 1 or response.get("projection") != projection
                or not isinstance(response.get("data"), dict)):
            raise IndexUnavailable("Incompatible Codex index protocol")
        return response["data"]

    def directory(self, home, archived=False, *, include_usage=False, with_metadata=False):
        projection = "archived" if archived else "usage" if include_usage else "directory"
        data = self._read(home / "state_5.sqlite", projection)
        if not all(isinstance(data.get(key), list) for key in ("projects", "threads", "edges")):
            raise IndexUnavailable("Invalid Codex directory")
        if with_metadata:
            return data
        return data["projects"], data["threads"], data["edges"]

    def history(self, db_path):
        return self.decode_history(self._read(db_path, "history"))

    @staticmethod
    def decode_history(data):
        if type(data.get("partial")) is not bool or not isinstance(data.get("sessions"), list):
            raise IndexUnavailable("Invalid Codex history")
        sessions = {}
        try:
            for row in data["sessions"]:
                ms = row["created_ms"]
                sessions[row["id"]] = (ms / 1000 if ms is not None else None, row["tokens"])
        except (KeyError, TypeError, OverflowError):
            raise IndexUnavailable("Invalid Codex usage") from None
        return sessions, data["partial"]


class RequestIndex:
    """Share a projection across panels in one batch. Never retain rows between requests."""

    def __init__(self, reader):
        self.reader = reader
        self.engine = reader.engine
        self._directories = {}
        self.ownership = {}
        self.usage = None
        self.usage_revision = None

    def prepare_usage(self, home):
        from project_view import key
        if self.usage is not None:
            return
        if isinstance(self.reader, RustIndex):
            if self.reader.core is not None:
                self.usage_revision = self.reader.core.usage_revision()
            data = self._native(home, False, "usage")
            amounts, _ = self.reader.decode_history(data.get("usage", {}))
        else:
            amounts, _ = self.reader.history(home / "state_5.sqlite")
        self.usage = {key(uid): amount for uid, (_, amount) in amounts.items()}

    def _native(self, home, archived, projection):
        data = self.reader.directory(home, archived, include_usage=projection == "usage", with_metadata=True)
        self._directories[home, archived] = data["projects"], data["threads"], data["edges"]
        if "ownership" in data:
            self.ownership[home, archived] = data["ownership"]
        if archived and "active_ownership" in data and (home, False) not in self._directories:
            # Both scopes came from one read transaction; archive membership
            # must be filtered before resolving ambiguous parent relationships.
            active = [t for t in data["threads"] if not t["archived"]]
            self._directories[home, False] = data["projects"], active, data["edges"]
            self.ownership[home, False] = data["active_ownership"]
        return data

    def directory(self, home, archived=False):
        key = (home, archived)
        if key not in self._directories:
            if isinstance(self.reader, RustIndex):
                self._native(home, archived, "archived" if archived else "directory")
            else:
                self._directories[key] = self.reader.directory(home, archived)
        return self._directories[key]
