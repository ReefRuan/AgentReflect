"""Machine catalog, source-backed evidence and bounded local queries."""

import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timezone
from fnmatch import fnmatchcase
from pathlib import Path

from sources import time_value
from library import DEFAULT_POLICY, Projection, source_version
from reports import SessionReport

CHUNK = 512 * 1024
MAX_RECORD = 16 * 1024 * 1024
TEXT_LIMIT = 360
SEARCH_BYTES = 96 * 1024 * 1024
SEARCH_SECONDS = 7
STOP_WORDS = set(("the and for this with from that have will are not use you tool want before into also then "
                  "一个 这个 那个 我们 你们 可以 需要 以及 然后 还是 这个问题").split())
WORDS = re.compile(r"[A-Za-z][A-Za-z0-9_/-]{2,}|[\u3400-\u9fff]+")


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class SourceUnavailable(Exception):
    pass


class EvidenceChanged(Exception):
    pass


class ReadBudget:
    def __init__(self, size, seconds):
        self.remaining = size
        self.deadline = time.monotonic() + seconds
        self.exhausted = False

    def read(self, size):
        self.remaining -= size
        if self.remaining < 0 or time.monotonic() > self.deadline:
            self.exhausted = True
            return False
        return True


@contextmanager
def open_source(path):
    if path.suffix not in (".zst", ".zstd"):
        with path.open("rb") as stream:
            yield stream, None
        return
    if os.name == "nt":
        from local_storage import native_program, native_env
        binary = native_program("collector", "agentreflect-core")
        with path.open("rb") as source:
            proc = subprocess.Popen([binary, "decode-zstd"], stdin=source, env=native_env(),
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    else:
        zstd = shutil.which("zstd")
        if not zstd:
            raise SourceUnavailable("未找到 zstd，无法打开压缩会话")
        proc = subprocess.Popen([zstd, "-qdc", "--", str(path)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        with proc.stdout as stream:
            yield stream, proc
    finally:
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


@contextmanager
def transcript_stream(path):
    """Support bounded early exits while reporting a corrupt archive at EOF."""
    try:
        with open_source(path) as (stream, decoder):
            yield stream
            if decoder is not None and not stream.peek(1) and decoder.wait() != 0:
                raise OSError("invalid compressed transcript")
    except SourceUnavailable as exc:
        raise OSError("transcript decoder unavailable") from exc


def records(path, quality, budget=None):
    with open_source(path) as (stream, decompressor):
        line = 0
        while raw := stream.readline(MAX_RECORD + 1):
            line += 1
            if budget and not budget.read(len(raw)):
                return
            if len(raw) > MAX_RECORD:
                quality["oversized"] += 1
                while not raw.endswith(b"\n") and (raw := stream.readline(CHUNK)):
                    if budget and not budget.read(len(raw)):
                        return
                continue
            if not raw.strip():
                continue
            try:
                value = json.loads(raw)
                if not isinstance(value, dict):
                    raise ValueError
            except (ValueError, UnicodeError, RecursionError):
                quality["invalid"] += 1
                continue
            yield line, value, raw
        if decompressor is not None and decompressor.wait() != 0:
            raise SourceUnavailable("压缩文件未能完整解码")


def raise_scan_error(exc):
    raise exc


def nested_files(root, pattern):
    if not root.is_dir():
        return
    for folder, _, names in os.walk(root, onerror=raise_scan_error):
        for name in names:
            path = Path(folder, name)
            if fnmatchcase(name, pattern) and not path.is_symlink() and path.suffix in (".jsonl", ".zst", ".zstd"):
                yield path


def session_key(agent, scope, relative):
    return hashlib.blake2s(f"{agent}\0{scope}\0{relative}".encode(), digest_size=16).hexdigest()


def add_words(tally, body):
    for match in WORDS.finditer(body):
        word = match.group().lower()
        if word in STOP_WORDS:
            continue
        if "\u3400" <= word[0] <= "\u9fff":
            for i in range(len(word) - 1):
                part = word[i:i + 2]
                if part not in STOP_WORDS:
                    tally[part] += 1
        else:
            tally[word] += 1


class Catalog:
    def __init__(self, connectors, library):
        self.library = library
        self.board_reports = {}
        self.jobs = {"running": False, "done": 0, "total": 0, "failed": 0, "error": None}
        self.connectors = connectors
        self.entries = {}
        self.coverage = []
        self.observed_at = None
        self.scanning = False
        self.lock = threading.Lock()

    def start_scan(self):
        with self.lock:
            if self.scanning:
                return False
            self.scanning = True
        threading.Thread(target=self.scan, name="agentreflect-catalog", daemon=True).start()
        return True

    def scan(self):
        try:
            entries, coverage = {}, []
            for connector in self.connectors:
                for scope, root, pattern in connector.sources:
                    source = {"agent": connector.agent, "scope": scope, "root": str(root),
                              "files": 0, "read": 0, "unavailable": 0, "state": "ready" if root.is_dir() else "missing"}
                    coverage.append(source)
                    if source["state"] == "missing":
                        continue
                    try:
                        for path in nested_files(root, pattern):
                            source["files"] += 1
                            rel = path.relative_to(root).as_posix()
                            key = session_key(connector.agent, scope, rel)
                            try:
                                stat = path.stat()
                                fingerprint = (stat.st_size, stat.st_mtime_ns, stat.st_ino, stat.st_dev)
                                previous = self.entries.get(key)
                                if previous and previous["version"] == fingerprint:
                                    row = previous
                                else:
                                    row = self.describe(connector, path, rel, scope, key, stat, fingerprint)
                                entries[key] = row
                                source["read"] += 1
                            except (OSError, SourceUnavailable):
                                source["unavailable"] += 1
                    except OSError:
                        source["state"] = "partial"
                    if source["unavailable"]:
                        source["state"] = "partial"
            with self.lock:
                self.entries = entries
                self.coverage = coverage
                self.observed_at = utc_now()
        finally:
            with self.lock:
                self.scanning = False

    @staticmethod
    def describe(connector, path, relative, scope, key, stat, fingerprint):
        native = cwd = started = parent = title = fork = None
        quality = Counter()
        budget = ReadBudget(2 * 1024 * 1024, 2)
        data = records(path, quality, budget)
        header_title = header_model = None
        has_header = False
        try:
            for line, record, _ in data:
                if (header := connector.header(record)) and not has_header:
                    native, cwd, started, parent = header
                    if connector.agent == "codex":
                        fork = record["payload"].get("forked_from_id")
                    has_header = True
                if connector.agent == "dsh":
                    payload = record.get("data")
                    if record.get("type") == "request/context" and isinstance(payload, dict):
                        model = payload.get("model")
                        if isinstance(model, str) and len(model) <= 100:
                            header_model = model
                    if record.get("type") == "session/title":
                        header_title = connector.title(record)
                if candidate := connector.title(record):
                    if not title or record.get("type") == "session/title":
                        title = candidate
                if line >= 96 or (connector.agent == "codex" and title and has_header):
                    break
        finally:
            data.close()
        if not has_header:
            raise SourceUnavailable("未读到会话头")
        return {
            "key": key, "agent": connector.agent, "scope": scope, "file": relative, "path": path,
            "connector": connector, "version": fingerprint,
            "nativeId": native if isinstance(native, str) else None,
            "cwd": cwd if isinstance(cwd, str) else None, "startedAt": started,
            "forkId": fork if isinstance(fork, str) else None,
            "parentId": parent if isinstance(parent, str) else None,
            **({"headerModel": header_model, "headerTitle": header_title} if connector.agent == "dsh" else {}),
            "title": title or (path.parent.name if connector.agent == "dsh" else path.name),
            "modifiedAt": time_value(stat.st_mtime), "bytes": stat.st_size,
            "state": "unknown", "stateReason": "本地会话记录未提供进程信号",
        }

    @staticmethod
    def public(row):
        return {k: v for k, v in row.items() if k not in ("connector", "path", "version", "copyQuality", "headerTitle", "headerModel")}

    def status(self):
        with self.lock:
            entries, coverage, scanning, observed_at = self.entries, self.coverage, self.scanning, self.observed_at
        agents = []
        for connector in self.connectors:
            rows = [r for r in entries.values() if r["agent"] == connector.agent]
            latest = max((r["modifiedAt"] for r in rows if r["modifiedAt"]), default=None)
            agents.append({"id": connector.agent, "name": connector.name, "sessions": len(rows),
                           "workspaces": len({r["cwd"] for r in rows if r["cwd"]}),
                           "latest": latest})
        return {"agents": agents, "coverage": coverage, "scanning": scanning, "observedAt": observed_at}

    def report(self, row, budget=None):
        tally = SessionReport()
        quality = Counter()
        budget = budget or ReadBudget(64 * 1024 * 1024, 8)
        reader = self.events(row, quality, budget)
        try:
            for event in reader:
                tally.add(event)
        finally:
            reader.close()
        return {**tally.result(), "partial": budget.exhausted or bool(quality), "coverage": dict(quality)}

    def board_report(self, row, budget):
        key = row["key"], row["version"], row.get("availability")
        with self.lock:
            cached = self.board_reports.get(key)
        if cached is not None:
            return cached
        if budget.exhausted or time.monotonic() > budget.deadline:
            return None
        before = self.projection_current(row)
        if not before:
            return None
        try:
            single = ReadBudget(min(budget.remaining, 24 * 1024 * 1024),
                                min(2, max(0, budget.deadline - time.monotonic())))
            available = single.remaining
            report = self.report(row, single)
            budget.read(available - single.remaining)
        except (OSError, SourceUnavailable, KeyError):
            return None
        if (single.exhausted and (available < 24 * 1024 * 1024 or time.monotonic() >= budget.deadline)
                or not self.projection_current(row)):
            return None
        with self.lock:
            self.board_reports[key] = report
            if len(self.board_reports) > 2048:
                self.board_reports.pop(next(iter(self.board_reports)))
        return report

    def analysis_sample(self, agent=None, workspace=None, day=None):
        rows = self.sessions(agent, workspace, day)
        budget = ReadBudget(64 * 1024 * 1024, 7)
        reports, unreadable = [], 0
        topics = {}
        for row in rows[:24]:
            if budget.exhausted or time.monotonic() > budget.deadline:
                break
            try:
                report = self.report(row, budget)
            except (OSError, SourceUnavailable, KeyError):
                unreadable += 1
                continue
            reports.append({"session": self.public(row), "report": report})
            title = Counter()
            add_words(title, row["title"])
            for word, _ in title.most_common(12):
                topics.setdefault(word, []).append({"key": row["key"], "title": row["title"]})
        groups = sorted(((word, members) for word, members in topics.items() if len(members) > 1),
                        key=lambda entry: (-len(entry[1]), entry[0]))[:12]
        return {"total": len(rows), "read": len(reports), "unreadable": unreadable, "reports": reports,
                "topics": groups, "partial": len(reports) < len(rows) or any(r["report"]["partial"] for r in reports)}

    def overview(self, agent=None, workspace=None, day=None):
        rows = self.sessions(agent, workspace, day)
        days, workspaces = Counter(), Counter()
        unknown_time = 0
        for row in rows:
            stamp = row["startedAt"]
            if stamp:
                days[stamp[:10]] += 1
            else:
                unknown_time += 1
            workspaces[(row["agent"], row["cwd"] or "")] += 1
        status = self.status()
        return {
            "total": len(rows),
            "archivedOnly": sum(row.get("availability") == "archive" for row in rows),
            "unknownStart": unknown_time,
            "days": sorted(days.items(), reverse=True)[:30],
            "workspaces": [{"agent": agent_id, "workspace": cwd, "count": count}
                           for (agent_id, cwd), count in workspaces.most_common(12)],
            "scanning": status["scanning"],
            "partial": not status["observedAt"] or any(
                item["state"] != "ready" for item in status["coverage"]
                if not agent or item["agent"] == agent),
        }

    def handoff(self, row, start, end):
        quality = Counter()
        budget = ReadBudget(64 * 1024 * 1024, 7)
        counts, tools = Counter(), Counter()
        first_request, latest_answer = None, None
        recent = []
        reader = self.events(row, quality, budget)
        try:
            for event in reader:
                at = event["time"]
                if (start or end) and (not at or (start and at < start) or (end and at > end)):
                    continue
                kind = event["kind"]
                counts[kind] += 1
                if kind == "tool_input" and event["label"]:
                    tools[event["label"]] += 1
                if kind == "user" and first_request is None and event["text"]:
                    first_request = self.preview(event)
                if kind == "assistant" and event["text"]:
                    latest_answer = self.preview(event)
                if kind in ("tool_input", "tool_output", "milestone"):
                    recent.append(self.preview(event))
                    if len(recent) > 8:
                        recent.pop(0)
        finally:
            reader.close()
        return {"session": self.public(row), "range": {"start": start, "end": end},
                "counts": dict(counts), "tools": tools.most_common(8),
                "firstRequest": first_request, "latestAnswer": latest_answer, "recent": recent,
                "partial": budget.exhausted or bool(quality), "coverage": dict(quality)}

    def library_status(self):
        policies, copies, versions = self.library.snapshot()
        with self.lock:
            entries, job = self.entries, dict(self.jobs)
        profiles = []
        for connector in self.connectors:
            for scope, _, _ in connector.sources:
                key = connector.agent, scope
                rows = [r for r in entries.values() if (r["agent"], r["scope"]) == key]
                saved = [c for c in copies.values() if (c["info"]["agent"], c["info"]["scope"]) == key]
                profiles.append({
                    "agent": key[0], "scope": key[1], **policies.get(key, DEFAULT_POLICY),
                    "files": len(rows), "archived": len(saved),
                    "partialArchives": sum(bool(c["quality"]) for c in saved),
                    "offline": sum(c["info"]["key"] not in entries for c in saved),
                    "indexed": sum(versions.get(r["key"]) == source_version(r) for r in rows),
                })
        return {"profiles": profiles, "job": job, "directory": str(self.library.root)}

    def set_policy(self, agent, scope, preservation, retrieval):
        if not any(c.agent == agent and any(s[0] == scope for s in c.sources) for c in self.connectors):
            raise ValueError("未找到此来源")
        if preservation not in ("reference", "archive") or retrieval not in ("scan", "index"):
            raise ValueError("不支持的数据保留或检索策略")
        self.library.set_policy(agent, scope, preservation, retrieval)
        self.start_library()

    def start_library(self):
        with self.lock:
            if self.jobs["running"]:
                return False
            self.jobs = {"running": True, "done": 0, "total": 0, "failed": 0, "error": None}
        threading.Thread(target=self.update_library, name="agentreflect-library", daemon=True).start()
        return True

    def update_library(self):
        try:
            policies, copies, versions = self.library.snapshot()
            with self.lock:
                entries = self.entries
            tasks = []
            for row in entries.values():
                policy = policies.get((row["agent"], row["scope"]), DEFAULT_POLICY)
                key = row["key"]
                version = source_version(row)
                archive = policy["preservation"] == "archive" and copies.get(key, {}).get("version") != version
                index = policy["retrieval"] == "index" and versions.get(key) != version
                if archive or index:
                    tasks.append((row, policy, archive, index))
            tasks.sort(key=lambda task: task[0]["modifiedAt"] or "", reverse=True)
            with self.lock:
                self.jobs["total"] = len(tasks)
            for row, policy, archive, index in tasks:
                quality = Counter()
                budget = ReadBudget(64 * 1024 * 1024, 25)
                saved, projection = [] if archive else None, Projection() if index else None
                try:
                    reader = self.events(row, quality, budget)
                    try:
                        for event in reader:
                            if saved is not None:
                                saved.append(event)
                            if projection is not None:
                                projection.add(event)
                    finally:
                        reader.close()
                    stat = row["path"].stat()
                    if (stat.st_size, stat.st_mtime_ns, stat.st_ino, stat.st_dev) != row["version"]:
                        raise SourceUnavailable("读入期间来源文件发生修改")
                    if budget.exhausted:
                        raise SourceUnavailable("超出单文件归档预算")
                    self.library.save(row, policy, self.public(row), saved, dict(quality),
                                      projection if not quality else None)
                    if quality:
                        with self.lock:
                            self.jobs["failed"] += 1
                except (OSError, SourceUnavailable, ValueError, KeyError, sqlite3.Error):
                    with self.lock:
                        self.jobs["failed"] += 1
                finally:
                    with self.lock:
                        self.jobs["done"] += 1
        except (OSError, sqlite3.Error) as exc:
            with self.lock:
                self.jobs["error"] = str(exc)
        finally:
            with self.lock:
                self.jobs["running"] = False

    @staticmethod
    def archived_row(copy):
        return {**copy["info"], "version": tuple(json.loads(copy["version"])),
                "availability": "archive", "copyQuality": copy["quality"]}

    def sessions(self, agent=None, workspace=None, day=None, record_state=None):
        with self.lock:
            entries = dict(self.entries)
        if self.library.path.is_file():
            _, copies, _ = self.library.snapshot()
            for key, copy in copies.items():
                if key not in entries:
                    entries[key] = self.archived_row(copy)
        return sorted((r for r in entries.values()
                       if (not agent or r["agent"] == agent)
                       and (record_state != "saved" or r.get("availability") == "archive")
                       and (record_state != "source-archive" or r["scope"] == "archive")
                       and (record_state != "source-current" or ("availability" not in r and r["scope"] != "archive"))
                       and (workspace is None or (r["cwd"] or "") == workspace)
                       and (not day or (r["startedAt"] or r["modifiedAt"] or "").startswith(day))),
                      key=lambda r: (r["modifiedAt"] or "", r["key"]), reverse=True)

    def row(self, key):
        live = self.entries.get(key)
        if live is not None:
            return live
        _, copies, _ = self.library.snapshot()
        return self.archived_row(copies[key])

    def relationships(self, row):
        peers = self.sessions(row["agent"])
        native = row["nativeId"]
        def declared(r):
            return r["agent"] != "codex" or "forkId" in r
        parent = row["parentId"] if declared(row) else None
        group = [r for r in peers if r["key"] != row["key"] and native and r["nativeId"] == native]
        children = [r for r in peers if native and declared(r) and r["parentId"] == native and r["key"] != row["key"]]
        parents = [r for r in peers if parent and r["nativeId"] == parent and r["key"] != row["key"]]
        forks = [r for r in peers if native and r.get("forkId") == native]
        base = [r for r in peers if row.get("forkId") and r["nativeId"] == row["forkId"]]
        ambiguous = [r for r in peers if (not declared(row) and row.get("parentId") and r["nativeId"] == row["parentId"])
                     or (native and not declared(r) and r.get("parentId") == native)]
        return {name: [self.public(r) for r in rows[:40]]
                for name, rows in (("sameSession", group), ("children", children), ("parents", parents),
                                   ("forks", forks), ("forkBase", base), ("ambiguous", ambiguous))}

    def events(self, row, quality, budget):
        if row.get("availability") == "archive":
            archived = self.library.archived_events(row["key"], quality)
            try:
                for event in archived:
                    if not budget.read(len(event["text"]) * 4 + 256):
                        return
                    yield event
            finally:
                archived.close()
            return
        path, connector = row["path"], row["connector"]
        calls = {}
        seen = records(path, quality, budget)
        try:
            for line, record, raw in seen:
                event = connector.normalized(line, record, raw)
                if not event:
                    continue
                call_id = event["callId"]
                if event["kind"] == "tool_input" and call_id and event["label"]:
                    if len(calls) < 20000:
                        calls[call_id] = event["label"]
                elif event["kind"] == "tool_output" and call_id and not event["label"]:
                    event["label"] = calls.get(call_id)
                yield event
        finally:
            seen.close()

    @staticmethod
    def preview(event):
        return {**event, "text": event["text"][:TEXT_LIMIT], "length": len(event["text"])}

    def feed(self, row, after, limit, start=None, end=None, word=None, kinds=None):
        quality = Counter()
        budget = ReadBudget(256 * 1024 * 1024, 12)
        found = []
        reader = self.events(row, quality, budget)
        try:
            for event in reader:
                if event["line"] <= after or (kinds and event["kind"] not in kinds):
                    continue
                at = event["time"]
                if (start or end) and (not at or (start and at < start) or (end and at > end)):
                    continue
                if word:
                    haystack = (event["label"] or "") if kinds else event["text"]
                    if (not kinds and event["kind"] not in ("user", "assistant")) or word.casefold() not in haystack.casefold():
                        continue
                found.append(self.preview(event))
                if len(found) > limit:
                    break
        finally:
            reader.close()
        more = len(found) > limit
        items = found[:limit]
        return {"items": items, "next": items[-1]["line"] if more else None,
                "coverage": dict(quality), "partial": budget.exhausted or bool(quality)}

    def evidence(self, row, line, stamp, offset, length):
        budget = ReadBudget(256 * 1024 * 1024, 12)
        reader = self.events(row, Counter(), budget)
        try:
            for event in reader:
                if event["line"] < line:
                    continue
                if event["line"] > line:
                    break
                if stamp and event["stamp"] != stamp:
                    raise EvidenceChanged
                body = event["text"]
                end = offset + length
                return {**event, "text": body[offset:end], "offset": offset,
                        "total": len(body), "next": end if end < len(body) else None}
        finally:
            reader.close()
        if budget.exhausted:
            raise SourceUnavailable("读取达到单次预算，无法确认该位置")
        if stamp:
            raise EvidenceChanged
        raise KeyError(line)

    @staticmethod
    def projection_current(row):
        if row.get("availability") == "archive":
            return True
        try:
            stat = row["path"].stat()
            return (stat.st_size, stat.st_mtime_ns, stat.st_ino, stat.st_dev) == row["version"]
        except OSError:
            return False

    def search(self, query, agent, workspace, day):
        rows = self.sessions(agent, workspace, day)
        budget = ReadBudget(SEARCH_BYTES, SEARCH_SECONDS)
        hits, looked, unavailable, skipped = [], 0, 0, 0
        quality = Counter()
        needle = query.casefold()
        with self.library.search_view(query) as may_match:
            candidates = []
            for row in rows:
                if may_match(row) or not self.projection_current(row):
                    candidates.append(row)
                else:
                    skipped += 1
        for row in candidates:
            if budget.exhausted or time.monotonic() > budget.deadline or len(hits) >= 60:
                break
            reader = self.events(row, quality, budget)
            try:
                for event in reader:
                    body = event["text"]
                    pos = body.casefold().find(needle)
                    if pos == -1 and needle not in (event["label"] or "").casefold():
                        continue
                    start = max(0, pos - 65)
                    hits.append({"session": self.public(row), "event": {**self.preview(event),
                                 "text": body[start:start + 220]}})
                    if len(hits) >= 60:
                        break
                if not budget.exhausted and len(hits) < 60:
                    looked += 1
            except (OSError, SourceUnavailable, KeyError):
                unavailable += 1
            finally:
                reader.close()
        status = self.status()
        partial_sources = any(s["state"] != "ready" for s in status["coverage"] if not agent or s["agent"] == agent)
        return {"hits": hits, "query": query, "coverage": {"total": len(rows), "read": looked,
                "unavailable": unavailable, "indexedExcluded": skipped, "records": dict(quality),
                "scanning": status["scanning"], "sourceGaps": partial_sources,
                "complete": looked + skipped == len(rows) and not unavailable and not quality
                and not status["scanning"] and not partial_sources and bool(status["observedAt"])}}

    def analysis(self, row, start=None, end=None):
        bins, counts, words, actions = Counter(), Counter(), Counter(), Counter()
        timed = []
        quality = Counter()
        budget = ReadBudget(256 * 1024 * 1024, 12)
        read, undated, first, last = 0, 0, None, None
        reader = self.events(row, quality, budget)
        try:
            for event in reader:
                at = event["time"]
                if at:
                    first = min(first, at) if first else at
                    last = max(last, at) if last else at
                else:
                    undated += 1
                if not start and not end:
                    if at:
                        timed.append((at, event["kind"]))
                        if len(timed) >= 150000:
                            budget.exhausted = True
                            break
                    continue
                if not at or (start and at < start) or (end and at > end):
                    continue
                read += 1
                counts[event["kind"]] += 1
                if event["kind"] in ("user", "assistant"):
                    add_words(words, event["text"][:200000])
                if event["kind"] == "tool_input" and event["label"]:
                    actions[event["label"]] += 1
        finally:
            reader.close()
        if first and last and timed:
            begin = datetime.fromisoformat(first).timestamp()
            span = max(0.001, datetime.fromisoformat(last).timestamp() - begin)
            for stamp, _ in timed:
                i = min(71, int((datetime.fromisoformat(stamp).timestamp() - begin) * 72 / span))
                bins[i] += 1
        return {"first": first, "last": last, "bins": [bins[i] for i in range(72)], "read": read,
                "undated": undated, "counts": dict(counts), "words": words.most_common(36), "actions": actions.most_common(20),
                "partial": budget.exhausted or bool(quality), "coverage": dict(quality)}
