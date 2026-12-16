"""Run the local Dashboard and expose its read API."""

import argparse
import json
import os
import re
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from catalog import Catalog, EvidenceChanged, ReadBudget, SourceUnavailable
from observation import board_payload, board_runtime, query_scope
from sources import connectors, time_value
from library import Library, default_path
from runtime import observe_runtime
from reflections import Reflections

WEB = Path(__file__).with_name("web")
ASSETS = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/style.css": ("style.css", "text/css")}


def bounded(raw, default, low, high):
    return min(high, max(low, int(raw if raw is not None else default)))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, code, data, mime="application/json"):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=True, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def allowed(self):
        port = self.server.server_port
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        return host in allowed and (not origin or origin == f"http://{host}") and self.headers.get("Sec-Fetch-Site") != "cross-site"

    def do_GET(self):
        if not self.allowed():
            return self.reply(403, {"error": "仅支持本机同源访问"})
        target = urlsplit(self.path)
        if target.path in ASSETS:
            name, mime = ASSETS[target.path]
            return self.reply(200, (WEB / name).read_bytes(), mime)
        catalog = self.server.catalog
        query = parse_qs(target.query, keep_blank_values=True, max_num_fields=32) if target.query.count("&") < 32 else {}
        arg = lambda key: query[key][0] if key in query else None
        try:
            if target.path == "/api/status":
                return self.reply(200, catalog.status())
            if target.path == "/api/agent-board":
                scope = query_scope(arg)
                runtime = observe_runtime(catalog.connectors)
                if arg("runtimeOnly") == "1":
                    return self.reply(200, {"runtime": board_runtime(runtime, scope)})
                return self.reply(200, board_payload(
                    catalog, scope, runtime,
                    ReadBudget(64 * 1024 * 1024, 5), ReadBudget(64 * 1024 * 1024, 5),
                    bounded(arg("offset"), 0, 0, 1000000), bounded(arg("limit"), 32, 1, 100),
                    arg("stats") == "1"))
            if target.path == "/api/reflections":
                return self.reply(200, self.server.reflections.list_items(
                    arg("target"), bounded(arg("offset"), 0, 0, 1000000)))
            if run := re.fullmatch(r"/api/reflections/([a-f0-9]{32})", target.path):
                return self.reply(200, self.server.reflections.inspect(run[1]))
            if target.path == "/api/runtime":
                return self.reply(200, observe_runtime(catalog.connectors))
            if target.path == "/api/library":
                return self.reply(200, catalog.library_status())
            if target.path == "/api/sessions":
                rows = catalog.sessions(arg("agent"), arg("workspace"), arg("day"), arg("record"))
                offset = bounded(arg("offset"), 0, 0, 1000000)
                limit = bounded(arg("limit"), 60, 1, 160)
                groups = {}
                for row in catalog.sessions(arg("agent"), day=arg("day"), record_state=arg("record")):
                    path = row["cwd"] or ""
                    groups[path] = groups.get(path, 0) + 1
                return self.reply(200, {"rows": [catalog.public(r) for r in rows[offset:offset + limit]],
                                        "total": len(rows), "next": offset + limit if offset + limit < len(rows) else None,
                                        "workspaces": sorted(groups.items(), key=lambda item: (-item[1], item[0]))})
            if target.path == "/api/analysis-sample":
                return self.reply(200, catalog.analysis_sample(arg("agent"), arg("workspace"), arg("day")))
            if target.path == "/api/overview":
                return self.reply(200, catalog.overview(arg("agent"), arg("workspace"), arg("day")))
            if target.path == "/api/search":
                term = (arg("q") or "").strip()
                if not term or len(term) > 512:
                    raise ValueError("请输入 1 到 512 字的检索词")
                return self.reply(200, catalog.search(term, arg("agent"), arg("workspace"), arg("day")))
            match = re.fullmatch(r"/api/sessions/([0-9a-f]{32})(?:/(events|evidence|analysis|handoff|report))?", target.path)
            if not match:
                raise KeyError(target.path)
            key, section = match.groups()
            row = catalog.row(key)
            if not section:
                return self.reply(200, {"session": catalog.public(row), "relations": catalog.relationships(row)})
            if section == "report":
                return self.reply(200, catalog.report(row))
            if section == "evidence":
                return self.reply(200, catalog.evidence(row, bounded(arg("line"), 1, 1, 10**9), arg("stamp"),
                                                        bounded(arg("offset"), 0, 0, 10**9),
                                                        bounded(arg("length"), 8000, 1, 20000)))
            start, end = time_value(arg("start")), time_value(arg("end"))
            if (arg("start") and not start) or (arg("end") and not end) or (start and end and start > end):
                raise ValueError("时间区间无效")
            if section == "events":
                return self.reply(200, catalog.feed(row, bounded(arg("after"), 0, 0, 10**9),
                                                    bounded(arg("limit"), 70, 1, 150), start, end,
                                                    (arg("word") or "")[:512], (arg("kinds") or "").split(",") if arg("kinds") else None))
            if section == "handoff":
                return self.reply(200, catalog.handoff(row, start, end))
            return self.reply(200, catalog.analysis(row, start, end))
        except KeyError:
            return self.reply(404, {"error": "记录已不在当前来源目录"})
        except ValueError as exc:
            return self.reply(400, {"error": str(exc)})
        except EvidenceChanged:
            return self.reply(409, {"error": "原始行已变化，请重新打开会话后再引用"})
        except (OSError, SourceUnavailable, sqlite3.Error) as exc:
            return self.reply(503, {"error": str(exc)})

    def do_POST(self):
        if not self.allowed() or self.headers.get("X-Project-Dashboard") != "local":
            return self.reply(403, {"error": "仅支持本机工作台发起操作"})
        catalog = self.server.catalog
        try:
            if self.path == "/api/scan":
                return self.reply(202, {"started": catalog.start_scan()})
            if self.path == "/api/library/rebuild":
                return self.reply(202, {"started": catalog.start_library()})
            if self.path in ("/api/reflections/lookup", "/api/reflections/favorite", "/api/reflections/save-run", "/api/reflections/run"):
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 196608:
                    raise ValueError("反射请求大小无效")
                payload = json.loads(self.rfile.read(length))
                if not isinstance(payload, dict):
                    raise ValueError("反射请求无效")
                spec = payload.get("target")
                reflection = self.server.reflections
                if self.path.endswith("/lookup"):
                    return self.reply(200, reflection.lookup(spec))
                if self.path.endswith("/favorite"):
                    return self.reply(200, reflection.favorite(spec, payload.get("enabled") is True))
                if self.path.endswith("/save-run"):
                    run = payload.get("run")
                    if not isinstance(run, str) or not re.fullmatch(r"[a-f0-9]{32}", run):
                        raise ValueError("反射记录标识无效")
                    return self.reply(200, reflection.favorite_run(run, payload.get("enabled") is True))
                return self.reply(202, reflection.enqueue(spec, payload.get("repeat") is True))
            if self.path == "/api/library/policy":
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 8192:
                    raise ValueError("策略请求大小无效")
                policy = json.loads(self.rfile.read(length))
                fields = ("agent", "scope", "preservation", "retrieval")
                if not isinstance(policy, dict) or any(not isinstance(policy.get(field), str) for field in fields):
                    raise ValueError("请提供来源、目录、保留和检索策略")
                catalog.set_policy(*(policy[field] for field in fields))
                return self.reply(202, catalog.library_status())
            return self.reply(404, {"error": "未知操作"})
        except (ValueError, UnicodeError) as exc:
            return self.reply(400, {"error": str(exc)})
        except (OSError, sqlite3.Error) as exc:
            return self.reply(503, {"error": str(exc)})


def main():
    parser = argparse.ArgumentParser(description="Agent Reflect local workbench")
    parser.add_argument("--port", type=int, default=8837)
    parser.add_argument("--codex-home", type=Path, default=Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")))
    parser.add_argument("--dsh-home", type=Path, default=Path(os.environ.get("DSH_HOME", Path.home() / ".dsh")))
    parser.add_argument("--data-dir", type=Path, default=default_path())
    args = parser.parse_args()
    catalog = Catalog(connectors(args.codex_home.expanduser(), args.dsh_home.expanduser()),
                      Library(args.data_dir.expanduser()))
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.catalog = catalog
        server.reflections = Reflections(args.data_dir.expanduser(), catalog)
        stop = threading.Event()

        def watch():
            while not stop.wait(25):
                catalog.start_scan()
                if catalog.library.path.is_file():
                    catalog.start_library()

        catalog.start_scan()
        threading.Thread(target=watch, name="agentreflect-watch", daemon=True).start()
        print(f"Agent Reflect → http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            stop.set()
            server.reflections.stop.set()
            server.reflections.wakeup.set()


if __name__ == "__main__":
    main()
