"""Same-origin Apollo workspace, prototype assets and read-only organization data."""
import argparse
import json
import mimetypes
import os
import stat
import secrets
import socket
import subprocess
import threading
import dataset_service as datasets
from backend import daily_view, extension_table
from reflection import service as reflection_service
from reflection.policy import Policy
from master_source import DEFAULT_MASTER, Master
from codex_index import PYTHON_INDEX, RustIndex
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from catalog import Catalog
from analytics_view import History
from history_vault import AGENTS, Vault, Protection
from library import Library, default_path
from server import Handler
from sources import connectors

SITE = Path(__file__).resolve().with_name("prototype")
MAX_BOARDS_BYTES = 65536
MAX_BOARDS_ITEMS = 64
REDIRECTS = {
    "/": "/apollo.html?view=home",
    "/index.html": "/apollo.html?view=home",
    "/samples": "/samples/index.html",
    "/samples/": "/samples/index.html",
    "/apollo-focus.html": "/samples/apollo-focus.html",
    "/apollo-survey.html": "/samples/apollo-survey.html",
    "/tones.html": "/samples/tones.html",
}


def load_boards(path):
    if path is None:
        return None
    absolute = Path(os.path.abspath(os.fspath(path)))
    flags = (os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
             | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_CLOEXEC", 0))
    fd = os.open(absolute, flags)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BOARDS_BYTES:
            raise ValueError
        chunks = []
        remaining = MAX_BOARDS_BYTES + 1
        while remaining > 0:
            chunk = os.read(fd, min(remaining, 8192))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        raw = b"".join(chunks)
        if len(raw) > MAX_BOARDS_BYTES:
            raise ValueError
    finally:
        os.close(fd)
    config = datasets.decode(raw)
    if (not isinstance(config, dict) or type(config.get("version")) is not int
            or config.get("version") != 1):
        raise ValueError
    for key in ("datasets", "boards"):
        items = config.get(key)
        if not isinstance(items, list) or len(items) > MAX_BOARDS_ITEMS:
            raise ValueError
    return config


class ManagedScan:
    """Serialize catalog, history and usage reads for a single running profile."""

    def __init__(self, server):
        self.server = server
        self.instance = secrets.token_hex(12)
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.closed = False
        self.requested = 1
        self.completed = 0
        self.results = {}
        self.failed = False
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def request(self):
        with self.lock:
            self.requested += 1
            self.wake.set()
            return self.requested

    def describe(self, payload):
        with self.lock:
            payload["collection"] = dict(instance=self.instance, completed=self.completed,
                                         scanning=self.completed < self.requested, failed=self.failed,
                                         rollback=os.getenv("AR_APPLY_FAILED") == "1")
            for row in payload["rows"]:
                if row["running"] and not row["pending"]:
                    row["collection"] = self.results.get(row["source"]["adapter"])

    def close(self):
        with self.lock:
            self.closed = True
            self.wake.set()
        self.thread.join()

    def run(self):
        while True:
            with self.lock:
                if self.closed:
                    return
                self.wake.clear()
                generation = self.requested
            try:
                results = self.collect()
            except Exception as exc:
                print("Collection failed:", type(exc).__name__, flush=True)
                results = None
            with self.lock:
                self.results = results or {}
                self.failed = results is None
                self.completed = generation
            if not self.wake.wait(30):
                self.request()

    def collect(self):
        server = self.server
        # Catalog.scan reuses unchanged file fingerprints. History deduplicates
        # session identities across all dates, including the undated bucket.
        server.catalog.scan()
        server.history.refresh()
        with server.history.lock:
            snapshot = server.history.snapshot
        if not snapshot:
            raise ValueError("missing history")
        results = {s["id"]: dict(state=s["state"], sessions=sum(d["sessions"] for d in s["days"]))
                   for s in snapshot["sources"]}
        for agent in ("codex", "dsh", "cursor", "workbuddy", "kimi"):
            results.setdefault(agent, dict(state="missing", sessions=None))
        for source in server.catalog.coverage:
            if source["state"] == "partial":
                results[source["agent"]]["state"] = "partial"
        if (server.codex_home / "state_5.sqlite").is_file():
            code, _ = datasets.Request(server).execute({"dataset": "directory", "params": {"include": "project_usage"}})
            if code != 200:
                results["codex"]["state"] = "partial"
        return results


class ApolloServer(ThreadingHTTPServer):
    if os.name == "nt":
        allow_reuse_address = False

        def server_bind(self):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            super().server_bind()

    request_queue_size = 128
    query_limit = 12

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.collector = None
        self.reloading = False
        self.management_lock = threading.Lock()
        self.query_slots = threading.BoundedSemaphore(self.query_limit)
        # Only an opt-in Rust launcher can select the executable and profile.
        self.registry = None
        if os.getenv("AR_UI_BINARY") and os.getenv("AR_PROFILE_ROOTS") == "1":
            self.registry = {key: os.environ[key] for key in
                             ("AR_UI_BINARY", "AR_UI_RUNNING", "AR_UI_DEFAULTS", "AR_UI_PROFILE")}
            if os.name == "nt":
                self.registry["SystemRoot"] = os.environ["SystemRoot"]
            self.registry["AR_UI_SESSION"] = secrets.token_hex(24)
        self.reflection_policy = Policy.default()

    def reflection_config(self):
        return load_boards(getattr(self, "boards", None))


class Apollo(Handler):
    def boards_reply(self):
        try:
            config = load_boards(getattr(self.server, "boards", None))
        except (OSError, ValueError, OverflowError, RecursionError):
            return 500, {"error": "看板配置不可用"}
        return 200, {"schema_version": 1, "config": config}

    def dataset_reply(self, operation):
        if not self.server.query_slots.acquire(timeout=1):
            return self.reply(503, {"error": "查询繁忙，请稍后重试"})
        try:
            self.connection.settimeout(30)
            return self.reply(*operation())
        finally:
            self.server.query_slots.release()

    def reflection_reply(self, body, *, agent, allow_write):
        return self.dataset_reply(lambda: reflection_service.execute(
            self.server, body, agent=agent, allow_write=allow_write))

    def source_registry(self):
        if (not self.allowed() or self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                or self.headers.get("X-AR-Action") != "sources"
                or self.headers.get_content_type() != "application/json"):
            return self.reply(403, {"error": "origin"})
        if not self.server.registry:
            return self.reply(200, {"managed": False})
        if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
            return self.reply(400, {"error": "invalid"})
        try:
            length = int(self.headers["Content-Length"])
            if not 0 < length <= 6 * 256 * 1024 + 1024:
                raise ValueError
            self.connection.settimeout(5)
            body = self.rfile.read(length)
            if len(body) != length:
                raise ValueError
            request = datasets.decode(body)
            if not isinstance(request, dict) or (length > 32768 and request.get("action") != "save_raw"):
                raise ValueError
            if not self.server.management_lock.acquire(timeout=1):
                return self.reply(503, {"error":"busy"})
            try:
                if self.server.reloading:
                    return self.reply(503, {"error":"busy"})
                return self.registry_operation(body, request)
            finally:
                self.server.management_lock.release()
        except (ValueError, OverflowError, RecursionError):
            return self.reply(400, {"error":"invalid"})
        except (OSError, subprocess.TimeoutExpired):
            return self.reply(503, {"error":"busy"})

    def registry_operation(self, body, request):

        if request.get("action") == "apply":
            if not self.server.collector:
                return self.reply(400, {"error":"restart_required"})
            with self.server.protection.lock:
                if self.server.protection.running:
                    return self.reply(409, {"error":"backup_busy"})
            datasets.load_definitions(self.server.definition_path)
        timeout = None if request.get("action") in ("backup", "restore") else 6
        proc = subprocess.run([self.server.registry["AR_UI_BINARY"], "source-ui"],
                              input=body, env=self.server.registry, timeout=timeout,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if proc.returncode:
            return self.reply(400, {"error": "invalid"})
        payload = json.loads(proc.stdout)
        collector = self.server.collector
        if collector and "rows" in payload:
            collector.describe(payload)
        if request.get("action") == "apply" and "error" not in payload:
            if not payload["reload"]:
                return self.reply(202, dict(payload, generation=collector.request()))
            self.server.reloading = True
            try:
                self.reply(202, dict(payload, generation=1))
            finally:
                self.server.shutdown()
            return
        code = 409 if payload.get("error") == "stale" else 400 if "error" in payload else 200
        return self.reply(code, payload)

    def do_POST(self):
        if self.path == "/api/v1/local/sources":
            return self.source_registry()
        if self.path in ("/api/v1/local/drawing", "/api/v1/query", "/api/v1/reflection", "/api/v1/reflection/agent"):
            if not self.allowed() or self.headers.get_content_type() != "application/json":
                return self.reply(403, {"error": "仅支持本机同源 JSON 查询"})
            if (self.headers.get("Transfer-Encoding") or
                    len(self.headers.get_all("Content-Length",[])) != 1):
                return self.reply(400, {"error":"需要请求长度"})
            try:
                length = int(self.headers.get("Content-Length"))
                if not 1 <= length <= 65536:
                    return self.reply(413, {"error":"请求须在 64 KiB 以内"})
                self.connection.settimeout(10)
                body = datasets.decode(self.rfile.read(length))
                if self.path == "/api/v1/local/drawing":
                    if (self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                            or self.headers.get("X-AR-Action") != "drawing"):
                        return self.reply(403, {"error": "仅限本机绘画看板"})
                    import drawing_review
                    return self.dataset_reply(lambda: drawing_review.query(
                        self.server, datasets.Request(self.server).index, body))
                if self.path != "/api/v1/query":
                    agent = self.path.endswith("/agent")
                    local_ui = self.headers.get("Origin") == "http://" + self.headers.get("Host", "")
                    if not agent and not local_ui:
                        return self.reply(403, {"error": "仅限本机同源页面"})
                    return self.reflection_reply(
                        body, agent=agent,
                        allow_write=local_ui and self.headers.get("X-PD-Action") == "reflection")
                return self.dataset_reply(lambda: (200, datasets.Request(self.server).batch(body)))
            except (OSError,ValueError,OverflowError,RecursionError):
                return self.reply(400, {"error":"批量查询无效，请检查 refId 和查询数量"})
        if self.path != "/api/protection":
            return self.reply(405, {"error": "不支持写入"})
        if (not self.allowed() or self.headers.get("Origin") != "http://" + self.headers.get("Host","")
                or self.headers.get("X-PD-Action") != "vault" or self.headers.get_content_type() != "application/json"):
            return self.reply(403, {"error":"仅支持本机同源操作"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 512:
                raise ValueError
            req = json.loads(self.rfile.read(length))
            if not isinstance(req, dict):
                raise ValueError
            accepted = self.server.protection.start(req["agent"],req["action"],req.get("snapshot"))
            return self.reply(202 if accepted else 409, {"accepted":accepted})
        except (KeyError,TypeError,ValueError):
            return self.reply(400, {"error":"操作参数无效"})

    def do_GET(self):
        if not self.allowed():
            return self.reply(403, {"error": "仅支持本机同源访问"})
        url = urlsplit(self.path)
        if url.path == "/api/v1/boards":
            if url.query:
                return self.reply(400, {"error": "看板配置请求无效"})
            return self.reply(*self.boards_reply())
        if (url.path in datasets.LEGACY or url.path == datasets.BASE
                or url.path.startswith(datasets.BASE + "/")):
            return self.dataset_reply(lambda: datasets.handle_get(self.server,url))
        target = REDIRECTS.get(url.path)
        if target is None and url.path == "/apollo.html":
            try:
                params = parse_qs(url.query, keep_blank_values=True, max_num_fields=16)
            except ValueError:
                params = {}
            if params.get("view") == ["overview"]:
                target = "/samples/apollo.html"
            elif (params.get("view") == ["team"] and params.get("panel") == ["atlas"]
                    and params.get("demo") == ["1"]):
                target = "/samples/atlas.html"
        if target is not None:
            self.send_response(302)
            self.send_header("Location", target)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        name = url.path.lstrip("/")
        path = (SITE / name).resolve()
        if not path.is_relative_to(SITE) or path.suffix not in (".html",".js",".css",".woff2",".txt") or not path.is_file():
            return self.reply(404, {"error": "没有该资源"})
        body = path.read_bytes()
        if path == SITE / "apollo.html" and not self.server.registry:
            # Read-only gateways never need the source setup probe on first paint.
            body = body.replace(b"<head>", b'<head><meta name="source-management" content="off">', 1)
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8840)
    parser.add_argument("--codex-engine", choices=("rust", "python", "auto"), default="auto",
                        help="Codex index reader. Auto uses the release agentreflect-master when installed.")
    rust=parser.add_mutually_exclusive_group()
    rust.add_argument("--core-db",type=Path,help="Explicitly initialized private agentreflect-core store (usage, message offsets and Master events)")
    rust.add_argument("--master-db",type=Path,help="Optional Rust facts database (read only)")
    rust.add_argument("--master-socket",type=Path,help="Optional local Rust Master socket")
    parser.add_argument("--daily-view", nargs=4, action="append", default=[],
                        metavar=("ALIAS","DB","DEVICE","AGENT"),
                        help="Expose one authorized creation-day summary locally. Repeat for each scope.")
    parser.add_argument("--extension-table", type=Path, action="append", default=[],
                        help="Opt in to a trusted private JSON table. Repeat for multiple tables.")
    parser.add_argument("--datasets",type=Path,help="Local declarative dataset definitions")
    parser.add_argument("--boards",type=Path,help="Optional local declarative board configuration (read only)")
    parser.add_argument("--drawing-library", type=Path, help="Trusted local drawing.v1 packets by project and session")
    args = parser.parse_args()
    use_rust = args.codex_engine == "rust" or (args.codex_engine == "auto" and DEFAULT_MASTER.is_file())
    if use_rust and not os.access(DEFAULT_MASTER, os.X_OK):
        parser.error("Build agentreflect-master --release or select --codex-engine python")
    core = None
    if args.core_db:
        from backend.native_core import NativeCore
        if not use_rust:
            parser.error("--core-db requires the Rust index")
        try:
            core = NativeCore(args.core_db)
        except OSError:
            parser.error("Check agentreflect-core release binary and private core schema")
    index_reader = RustIndex(core=core) if use_rust else PYTHON_INDEX
    try:
        daily_views = daily_view.register(args.daily_view)
        definitions=datasets.load_definitions(args.datasets)
        extensions=extension_table.register(args.extension_table, datasets.decode)
    except (ValueError, OSError, RecursionError):
        parser.error("无法加载本地数据集配置，请检查路径、字段与表达式。")
    homes = [Path(os.environ.get(var, Path.home() / name)).expanduser()
             for var, name in [("CODEX_HOME",".codex"),("DSH_HOME",".dsh")]]
    listener = os.environ.pop("AR_LISTEN_FD", None)
    inherited = listener is not None and bool(os.environ.get("AR_UI_BINARY"))
    windows = (os.name == "nt" and os.getenv("AR_WINDOWS_MANAGED") == "1"
               and os.getenv("AR_PROFILE_ROOTS") == "1" and bool(os.getenv("AR_UI_BINARY")))
    managed = inherited or windows
    with ApolloServer(("127.0.0.1", args.port), Apollo, bind_and_activate=not inherited) as server:
        if inherited:
            server.socket.close()
            server.socket = socket.socket(fileno=int(listener))
            server.socket.set_inheritable(False)
            server.server_address = server.socket.getsockname()
            server.server_name, server.server_port = server.server_address
            if server.server_name != "127.0.0.1" or server.socket.type != socket.SOCK_STREAM:
                parser.error("Expected a local listener")
        server.definition_path = args.datasets
        server.definitions = definitions
        server.extensions = extensions
        server.daily_views = daily_views
        server.boards = Path(os.path.abspath(args.boards)) if args.boards is not None else None
        server.master = Master(db=args.core_db or args.master_db,socket=args.master_socket)
        server.drawing_library = args.drawing_library
        server.codex_home = homes[0]
        server.codex_index = index_reader
        server.catalog = Catalog(connectors(*homes), Library(default_path()))
        stop = threading.Event()
        server.protection = Protection(Vault())
        scheduler = threading.Thread(target=server.protection.run, args=(stop,), daemon=True)
        scheduler.start()
        cursor_db = Path(os.environ.get("CURSOR_STATE_DB",
            Path.home() / "Library/Application Support/Cursor/User/globalStorage/state.vscdb"))
        chats = Path(os.environ.get("CURSOR_HOME", Path.home() / ".cursor")) / "chats"
        server.history = History(server.catalog, homes[0].absolute(), cursor_db.expanduser().absolute(), chats.expanduser(), reader=index_reader)

        def refresh():
            while not stop.is_set():
                server.catalog.start_scan()
                stop.wait(30)
        if managed:
            server.collector = ManagedScan(server)
        else:
            threading.Thread(target=server.history.run, args=(stop,), daemon=True).start()
            threading.Thread(target=refresh, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/apollo.html?view=home"
        print(f"Agent Reflect → {url}", flush=True)
        if windows and os.getenv("AR_OPEN_BROWSER") == "1":
            def open_browser():
                import http.client
                conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=10)
                try:
                    conn.request("GET", "/apollo.html")
                    response = conn.getresponse()
                    response.read()
                    if response.status == 200:
                        os.startfile(url)
                except (OSError, http.client.HTTPException):
                    print("Open the local URL above in your browser.", flush=True)
                finally:
                    conn.close()
            threading.Thread(target=open_browser, daemon=True).start()
        try:
            server.serve_forever(poll_interval=0.1)
        except KeyboardInterrupt:
            pass
        finally:
            stop.set()

        if server.reloading:
            scheduler.join()
            server.collector.close()
            # Drain accepted work before the launcher replaces this process.
            for _ in range(server.query_limit):
                server.query_slots.acquire()
            while server.protection.running:
                threading.Event().wait(0.1)
            raise SystemExit(75)
