"""Project and session navigation from local Codex metadata. No transcript export."""
from collections import Counter, defaultdict, deque
from codex_index import PYTHON_INDEX
from datetime import datetime, timezone
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re
import threading
import wait_intervals
from local_storage import client_path

REPO = Path(__file__).resolve().parents[2]
SKILL = re.compile(r"/([\w.-]{1,96})/SKILL\.md$")
READ = re.compile(r"""(?:^|;|&&|\|\||\r?\n)\s*(?:cat|head|tail|sed)\s+[^;|&\n]{0,300}?/([\w.-]{1,96})/SKILL\.md(?=[\s"';|&]|$)""")
NAME = re.compile(r"^name:\s*['\"]?([\w.-]{1,96})['\"]?\s*$", re.M)
COMMAND = re.compile(r"\s*(?:cat|head|tail|sed)\s+")
DOCUMENTS = frozenset((
    "AGENTS.md", "PRODUCT.md", "FIRST-RELEASE-PLAN.md", "FRONTEND-HANDOFF.md",
    "GLOSSARY.md", "coordination.md", "0001-product-mainline.md",
    "NEXT-AGENT-OPEN-EXPLORATION.md", "scope-design.md",
))
SCAN = 4096
NAME_HISTORY_COUNT = 20
NAME_HISTORY_LENGTH = 200
ISO_TIME = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})"
    r"(?:\.(\d{1,9}))?(Z|z|[+-]\d{2}:?\d{2})?$")
MENTION = re.compile(
    r"(?<![\w.-])("
    + "|".join(re.escape(name) for name in sorted(DOCUMENTS, key=len, reverse=True))
    + r")(?![\w.-])"
)


def key(uid):
    return sha256(("codex\0" + uid).encode()).hexdigest()[:32]


def _segments(text):
    """Yield command segments split only on unquoted shell separators."""
    start = i = 0
    quote = None
    escaped = False
    while i < len(text):
        char = text[i]
        if escaped:
            escaped = False
            i += 1
            continue
        if char == "\\" and quote != "'":
            escaped = True
            i += 1
            continue
        if quote:
            if char == quote:
                quote = None
            i += 1
            continue
        if char in "'\"":
            quote = char
            i += 1
            continue
        if char == "#" and (i == 0 or text[i - 1].isspace() or text[i - 1] in ";|&"):
            yield text[start:i]
            newline = text.find("\n", i)
            if newline == -1:
                return
            i = newline + 1
            start = i
            continue
        if char in "\r\n":
            yield text[start:i]
            if char == "\r" and i + 1 < len(text) and text[i + 1] == "\n":
                i += 1
            i += 1
            start = i
            continue
        if char == ";" or (char in "&|" and i + 1 < len(text) and text[i + 1] == char):
            yield text[start:i]
            i += 2
            start = i
            continue
        i += 1
    yield text[start:]


def _words(text):
    """Yield (offset, unquoted word) pairs for a single shell segment."""
    word, start, quote, i = [], None, None, 0
    while i < len(text):
        char = text[i]
        if quote == "'":
            if char == "'":
                quote = None
            else:
                word.append(char)
            i += 1
            continue
        if quote == '"':
            if char == '"':
                quote = None
                i += 1
            elif char == "\\" and i + 1 < len(text) and text[i + 1] in '"\\$`\n':
                if text[i + 1] != "\n":
                    word.append(text[i + 1])
                i += 2
            else:
                word.append(char)
                i += 1
            continue
        if char in " \t\r\n":
            if start is not None:
                yield start, "".join(word)
                word, start = [], None
            i += 1
            continue
        if start is None:
            start = i
        if char in "'\"":
            quote = char
            i += 1
        elif char == "\\" and i + 1 < len(text):
            if text[i + 1] != "\n":
                word.append(text[i + 1])
            i += 2
        else:
            word.append(char)
            i += 1
    if start is not None:
        yield start, "".join(word)


def _skill_reads(text):
    # The shell tokenizer only removes characters. Even escaped SKILL.md
    # must contain each of these literal letters before tokenization.
    if not all(ch in text for ch in "SKIL.md"):
        return
    for segment in _segments(text):
        command = COMMAND.match(segment)
        if not command:
            continue
        for offset, word in _words(segment[command.end():]):
            if offset > 300:
                break
            match = SKILL.search(word)
            if match:
                yield match[1]


def read_skills(item):
    for cmd in item.get("parsed_cmd") or []:
        if cmd.get("type") == "read":
            match = SKILL.search(cmd.get("path") or "")
            if match:
                yield match[1]
        elif cmd.get("type") == "unknown":
            # For compound commands also require corresponding front matter in stdout.
            candidates = list(_skill_reads((cmd.get("cmd") or "")[:4096]))
            if candidates:
                names = set(NAME.findall((item.get("aggregated_output") or "")[:131072]))
                yield from (s for s in candidates if s in names)


def read_documents(item):
    for cmd in item.get("parsed_cmd") or []:
        if cmd.get("type") != "read":
            continue
        path = cmd.get("path")
        if not isinstance(path, str):
            continue
        name = path.replace("\\", "/").rsplit("/", 1)[-1]
        if name in DOCUMENTS:
            yield name


def mention_documents(item):
    for cmd in item.get("parsed_cmd") or []:
        if cmd.get("type") != "unknown":
            continue
        text = cmd.get("cmd")
        if isinstance(text, str):
            yield from MENTION.findall(text[:SCAN])


def empty_context():
    return dict(turns=0, completed=0, events=[], truncated=False)


# The cache alone allows duplicate concurrent misses when preview and review
# open the same large rollout. Serialize just those reads with bounded locks.
_OBSERVE_LOCKS = tuple(threading.Lock() for _ in range(128))
_RECORD_KIND = re.compile(
    rb'^\s*\{\s*(?:"timestamp"\s*:\s*"[^"\\]*"\s*,\s*)?'
    rb'(?:"ordinal"\s*:\s*\d+\s*,\s*)?"type"\s*:\s*"([a-z_]+)"\s*,'
    rb'(?:\s*"payload"\s*:\s*\{\s*"type"\s*:\s*"([a-z_]+)")?'
)
_REVIEW_EVENTS = {b"item_completed", b"item_started", b"task_started", b"task_complete",
                  b"collab_waiting_begin", b"collab_waiting_end"}
_FUNCTION_EVENTS = {b"function_call", b"function_call_output"}


@lru_cache(maxsize=512)
def observe(path, size, mtime):
    skills, tools, failures = {}, Counter(), Counter()
    timeline = deque(maxlen=100)
    events = deque(maxlen=100)
    waits = wait_intervals.Collector()
    turns = completed = event_count = timeline_count = 0
    partial = False
    from catalog import transcript_stream
    with transcript_stream(path) as stream:
        for line, raw in enumerate(stream, 1):
            # Avoid searching large message bodies and compaction copies for
            # tool names. Unrecognized layouts follow the original parser.
            if len(raw) > 4096:
                match = _RECORD_KIND.match(raw, 0, 256)
                if match:
                    kind, subtype = match.groups()
                    if kind not in (b"event_msg", b"response_item"):
                        continue
                    relevant = _REVIEW_EVENTS if kind == b"event_msg" else _FUNCTION_EVENTS
                    if subtype and subtype not in relevant:
                        continue
            if not (b'"item_completed"' in raw or b'"item_started"' in raw
                    or b'"task_started"' in raw or b'"task_complete"' in raw
                    or b'"collab_waiting_begin"' in raw or b'"collab_waiting_end"' in raw
                    or b'"function_call"' in raw or b'"function_call_output"' in raw):
                continue
            try:
                event = json.loads(raw)
                etype = event["type"]
                if etype == "response_item":
                    payload = event.get("payload")
                    if isinstance(payload, dict):
                        waits.function(payload, event.get("timestamp"), line)
                    continue
                if etype != "event_msg":
                    continue
                payload = event["payload"]
                ptype = payload["type"]
                stamp = event.get("timestamp")
                # Some importers use short relative time labels. Reject nested
                # data or oversized values instead of passing them to clients.
                if stamp is not None and not (isinstance(stamp, str) and len(stamp) <= 64):
                    stamp = None
                    partial = True
                if ptype == "item_started":
                    waits.item(payload, stamp, line, True)
                    continue
                if ptype == "item_completed":
                    waits.item(payload, stamp, line, False)
                elif ptype == "collab_waiting_begin":
                    waits.collab(payload, stamp, line, True)
                    continue
                elif ptype == "collab_waiting_end":
                    waits.collab(payload, stamp, line, False)
                    continue
                if ptype == "task_started":
                    turns += 1
                    event_count += 1
                    events.append(dict(kind="start", time=stamp, line=line))
                    continue
                if ptype == "task_complete":
                    completed += 1
                    event_count += 1
                    events.append(dict(kind="end", time=stamp, line=line))
                    continue
                if ptype != "item_completed":
                    continue
                item = payload["item"]
                kind = item["type"]
                if kind == "CommandExecution":
                    tool = "Shell"
                elif kind == "McpToolCall":
                    tool = "MCP · " + item["server"] + " / " + item["tool"]
                elif kind == "FileChange":
                    tool = "文件变更"
                else:
                    continue
                tools[tool] += 1
                failed = item.get("status") == "failed" or item.get("exit_code") not in (None, 0)
                reads = []
                if failed:
                    failures[tool] += 1
                elif kind == "CommandExecution" and item.get("exit_code") == 0 and item.get("status") == "completed":
                    reads = sorted(set(read_skills(item)))
                    for name in reads:
                        skill = skills.setdefault(name, dict(name=name, reads=0))
                        skill.update(time=stamp, line=line, reads=skill["reads"] + 1)
                    documents = sorted(set(read_documents(item)))
                    for name in documents:
                        event_count += 1
                        events.append(dict(kind="document", time=stamp,
                                           line=line, name=name))
                    for name in sorted(set(mention_documents(item)) - set(documents)):
                        event_count += 1
                        events.append(dict(kind="mention", time=stamp,
                                           line=line, name=name))
                timeline_count += 1
                timeline.append(dict(time=stamp, line=line, name=tool,
                                     failed=failed, skills=reads))
            except (TypeError, KeyError, ValueError, AttributeError):
                partial = True
    observed_waits = waits.result()
    return dict(timeline=list(timeline), timeline_count=timeline_count,
                timeline_dropped=timeline_count-len(timeline),
                evidence_missing=sum(tools.values())-timeline_count, status="partial" if partial else ("observed" if tools or observed_waits["total"] else "unknown"),
                skills=sorted(skills.values(), key=lambda s: s["name"]),
                tools=[dict(name=n, count=c, failed=failures[n]) for n, c in tools.most_common()],
                wait_intervals=observed_waits["rows"],
                wait_dropped=observed_waits["dropped"],
                wait_unmatched=observed_waits["unmatched"],
                context=dict(turns=turns, completed=completed, events=list(events),
                             truncated=event_count > 100))


def _thread_archived(thread):
    try:
        return bool(thread["archived"])
    except (KeyError, IndexError, TypeError):
        return False


def _evidence_path(home, thread):
    try:
        raw = client_path(thread["rollout_path"])
        if not raw.is_absolute() or ".." in raw.parts:
            return None
        base = Path(home)
        names = (("sessions", "archived_sessions") if _thread_archived(thread)
                 else ("sessions",))
        bases = {base, base.resolve()}
        for name in names:
            if not any(raw.is_relative_to(option / name) for option in bases):
                continue
            root = (base / name).resolve()
            if not root.is_relative_to(base.resolve()):
                continue
            candidates = [raw]
            if raw.suffix == ".jsonl":
                candidates.extend(Path(str(raw) + suffix) for suffix in (".zst", ".zstd"))
            for candidate in candidates:
                if not candidate.name.endswith((".jsonl", ".jsonl.zst", ".jsonl.zstd")):
                    continue
                resolved = candidate.resolve()
                if resolved.is_relative_to(root) and resolved.is_file():
                    return resolved
    except (OSError, RuntimeError, TypeError, ValueError):
        pass
    return None


def evidence(home, thread):
    path = _evidence_path(home, thread)
    if path is not None:
        try:
            with _OBSERVE_LOCKS[hash(path) % len(_OBSERVE_LOCKS)]:
                stat = path.stat()
                return observe(path, stat.st_size, stat.st_mtime_ns)
        except (OSError, RuntimeError, TypeError):
            pass
    return dict(status="unavailable", skills=[], tools=[], context=empty_context(),
                wait_intervals=[], wait_dropped=0, wait_unmatched=0)


def _history_time(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or len(text) > 64:
        return None
    match = ISO_TIME.match(text)
    if match:
        date, clock, fraction, zone = match.groups()
        zone = "+00:00" if not zone or zone in ("Z", "z") else zone
        if len(zone) == 5:
            zone = zone[:3] + ":" + zone[3:]
        micros = (fraction or "")[:6].ljust(6, "0")
        normalized = f"{date}T{clock}" + (f".{micros}" if fraction else "") + zone
    else:
        normalized = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        parsed = datetime.fromisoformat(normalized)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc), text
    except (ValueError, OverflowError):
        return None


def _name_histories(home, targets):
    """Read session_index.jsonl once for selected main threads only."""
    if not targets:
        return {}
    unavailable = {uid: None for uid in targets}
    try:
        base = Path(home).resolve()
        path = (base / "session_index.jsonl").resolve()
        if not path.is_relative_to(base) or not path.is_file():
            return unavailable
        records = {uid: [] for uid in targets}
        with path.open("rb") as stream:
            for line_number, raw in enumerate(stream, 1):
                if line_number == 1 and raw.startswith(b"\xef\xbb\xbf"):
                    raw = raw[3:]
                if not raw.strip():
                    continue
                try:
                    record = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, ValueError):
                    continue
                if not isinstance(record, dict):
                    continue
                uid = record.get("id")
                if not isinstance(uid, str) or uid not in records:
                    continue
                name = record.get("thread_name")
                if not isinstance(name, str):
                    continue
                name = name.strip()
                if not name:
                    continue
                parsed = _history_time(record.get("updated_at"))
                if parsed is None:
                    continue
                when, display_time = parsed
                records[uid].append((when, line_number,
                                     name[:NAME_HISTORY_LENGTH], display_time))
    except (OSError, RuntimeError, ValueError):
        return unavailable
    result = {}
    for uid, row_name in targets.items():
        entries = sorted(records[uid], key=lambda item: (item[0], item[1]), reverse=True)
        collapsed = []
        for when, line_number, name, display_time in entries:
            if not collapsed or collapsed[-1][0] != name:
                collapsed.append((name, display_time))
        current = row_name[:NAME_HISTORY_LENGTH] if isinstance(row_name, str) else ""
        if collapsed and collapsed[0][0] == current:
            collapsed = collapsed[1:]
        result[uid] = [dict(name=name, time=display_time)
                       for name, display_time in collapsed[:NAME_HISTORY_COUNT]]
    return result


def directory(home, repo=REPO, *, reader=PYTHON_INDEX, archived=False):
    """All visible project rows from one SQLite read transaction, without reading evidence."""
    return _read(home, repo=repo, directory_only=True, reader=reader, archived=archived)


def query(home, project=None, session=None, review=False, repo=REPO, delegated=False, names=False, archived=False, external=None, *, reader=PYTHON_INDEX):
    return _read(home, project, session, review, repo, delegated, names, archived, external=external, reader=reader)


def _read(home, project=None, session=None, review=False, repo=REPO, delegated=False,
          names=False, archived=False, directory_only=False, external=None, *, reader):
    projects, threads, edges = reader.directory(home, archived)
    if session and not archived and not any(key(t["id"]) == session for t in threads):
        included = reader.directory(home, archived=True)
        if any(key(t["id"]) == session and bool(t["archived"]) for t in included[1]):
            projects, threads, edges = included
            archived = True
    roots = sorted(((client_path(p["path"]), p["id"]) for p in projects if p["path"]),
                   key=lambda pair: len(pair[0].parts), reverse=True)
    local = next((pid for path, pid in roots if path == repo), None)
    chosen = next((p for p in projects if (key(p["id"]) == project if project else p["id"] == local)), None)
    if project and not chosen:
        raise KeyError("project")
    by_id = {t["id"]: t for t in threads}
    scope = getattr(reader, "ownership", {}).get((home, archived))
    if scope is not None:
        children = scope["children"]
        groups = defaultdict(list, {pid: [by_id[uid] for uid in ids] for pid, ids in scope["groups"].items()})
        owners = scope["conflicts"]
        conflicts = set(owners)
    else:
        children, groups = defaultdict(list), defaultdict(list)
        for parent, child in edges:
            if child in by_id and by_id[child]["thread_source"] == "subagent":
                children[parent].append(child)
        inferred = {}
        for t in threads:
            if t["thread_source"] not in ("user", "agent_created_thread", None):
                continue
            pid = t["project_id"]
            if not pid:
                cwd = t["cwd"] or "."
                if cwd not in inferred:
                    location = client_path(cwd)
                    inferred[cwd] = next((project_id for path, project_id in roots
                                          if location.is_relative_to(path)), None)
                pid = inferred[cwd]
            if pid:
                groups[pid].append(t)
        # A child without an explicit project can be reachable from multiple
        # roots. Detect conflicting ownership before opening any session log.
        owners = defaultdict(set)
        for pid, roots_in_project in groups.items():
            queue = [row["id"] for row in roots_in_project if row["id"] in children]
            while queue:
                uid = queue.pop()
                if pid in owners[uid] or by_id[uid]["project_id"] not in (None, "", pid):
                    continue
                owners[uid].add(pid)
                queue.extend(children[uid])
        conflicts = {uid for uid, ids in owners.items() if len(ids) > 1}
    listing = [dict(id=key(p["id"]), name=p["name"], count=len(groups[p["id"]])) for p in projects]
    def project_rows(chosen):
        rows = []
        origins = {}
        selected = chosen["id"] if chosen else None
        seen = set()
        # Iterative pre-order handles deep delegation without consuming the
        # Python stack. Push in reverse to preserve the old sibling order.
        pending = [(t, None, False) for t in reversed(groups[selected])]
        while pending:
            t, parent, in_scope = pending.pop()
            uid = t["id"]
            if uid in seen or uid in conflicts or (t["project_id"] and t["project_id"] != selected):
                continue
            seen.add(uid)
            name = (t["agent_nickname"] or t["agent_role"] or "子 Agent") if parent else (t["name"] or "未命名对话")
            row = dict(id=key(uid), parent=parent, name=name, model=t["model"], pinned=bool(t["is_pinned"]),
                       updated=t["updated"], created=t["created"], archived=bool(t["archived"]),
                       outside=bool(parent and chosen["path"] and
                                    not client_path(t["cwd"] or ".").is_relative_to(client_path(chosen["path"]))),
                       via="spawn" if parent else ("project" if t["project_id"] else "cwd"))
            if names:
                origins[row["id"]] = uid
            rows.append(row)
            in_scope = session == row["id"] or (delegated and in_scope)
            if (review and not session) or in_scope:
                observed = evidence(home, t)
                omit = {"timeline", "context"}
                if session != row["id"]:
                    omit.update(("timeline_count", "timeline_dropped", "evidence_missing"))
                row["review"] = {k:v for k,v in observed.items() if k not in omit}
                if session == row["id"]:
                    row["timeline"] = observed.get("timeline", [])
                    row["context"] = observed.get("context") or empty_context()
            if uid not in children:
                continue
            def child_order(child):
                row = by_id[child]
                return (row["created"] is None, row["created"] or 0, -(row["updated"] or 0), child)
            for child in sorted(children[uid], key=child_order, reverse=True):
                pending.append((by_id[child], row["id"], in_scope))
        return rows, origins

    if directory_only:
        return {"ambiguous_sessions": len(conflicts), "projects": [dict(item, local=p["id"] == local, rows=project_rows(p)[0])
                             for item, p in zip(listing, projects)]}
    selected = chosen["id"] if chosen else None
    rows, origins = project_rows(chosen)
    if session and not any(r["id"] == session for r in rows):
        raise KeyError("session")
    if names:
        targets = {origins[row["id"]]: row["name"] for row in rows if row["parent"] is None}
        histories = _name_histories(home, targets)
        for row in rows:
            if row["parent"] is None:
                row["nameHistory"] = histories[origins[row["id"]]]
    skills = {s["name"] for r in rows for s in r.get("review", {}).get("skills", [])}
    extras = {"dshIndex": external(chosen["path"] if chosen else None)} if external else {}
    return dict(**extras, ambiguous_sessions=sum(selected in owners[u] for u in conflicts),
                projects=listing, project=key(selected) if selected else None, local=bool(selected and selected == local),
                sessions=rows, skillCount=len(skills) if review or session else None)
