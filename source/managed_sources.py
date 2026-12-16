"""Read-only overview of existing managed sources and assets.

Uses stored catalog/history/library metadata, Vault manifest listings and
markers, and Master.enabled. Never scans sources, calls a protection report,
reads Master rows or writes state. Outputs opaque refs and file metadata only.
"""
from collections import Counter
from datetime import datetime, timezone
import hashlib
import re
import board_frames
from master_source import NATIVE
AGENTS = ("codex", "dsh", "cursor")
CURSOR_COMPONENTS = ("ide", "cli", "acp")
FILE_LIMIT = 200
_LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,47}")
_CJK_STATE = re.compile(r"[\u4e00-\u9fff]{1,4}")
_STATES = {"ready": "正常", "ok": "正常", "online": "正常", "partial": "部分", "degraded": "部分", "missing": "缺失",
           "offline": "缺失", "unavailable": "不可用", "error": "异常", "loading": "加载中", "scanning": "扫描中",
           "disabled": "未连接", "enabled": "已启用", "paused": "已暂停"}
_KIND = ((".zst", "compressed"), (".zstd", "compressed"), (".jsonl", "log"), (".log", "log"),
         (".sqlite", "sqlite"), (".sqlite3", "sqlite"), (".db", "sqlite"), (".vscdb", "sqlite"), (".json", "text"), (".md", "text"), (".txt", "text"))
def _int(v): return v if type(v) is int and v >= 0 else None
def _map_state(v): return None if not isinstance(v, str) else _STATES.get(v, v if _CJK_STATE.fullmatch(v) else None)
def _state(v): return _map_state(v) or "未知"
def _iso(v):
    if v is None or isinstance(v, bool): return None
    if isinstance(v, (int, float)):
        try: return datetime.fromtimestamp(v / (1000 if abs(v) > 10**11 else 1), timezone.utc).isoformat(timespec="milliseconds")
        except (OverflowError, OSError, ValueError): return None
    if not isinstance(v, str): return None
    s = v.strip()
    if not s or len(s) > 64: return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s): return s
    try: p = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError: return None
    return p.replace(tzinfo=timezone.utc).isoformat(timespec="milliseconds") if p.tzinfo is None else s
def _time_key(v):
    if not isinstance(v, str): return None
    s = v.strip()
    try: p = datetime.fromisoformat(s if len(s) == 10 else s.replace("Z", "+00:00"))
    except (OverflowError, OSError, ValueError): return None
    if p.tzinfo is None: p = p.replace(tzinfo=timezone.utc)
    return p.timestamp()
def _latest(values):
    found = [(key, text) for text in values if (key := _time_key(text)) is not None]
    return max(found, key=lambda pair: pair[0])[1] if found else None
def _safe_label(v): return v if isinstance(v, str) and _LABEL.fullmatch(v) and ".." not in v else None
def _ref(agent, identity):
    raw = ("pd-managed-file\0" + agent + "\0" + identity).encode("utf-8", "surrogatepass")
    return hashlib.blake2s(raw, digest_size=12).hexdigest()
def _kind(name):
    lower = name.lower() if isinstance(name, str) else ""
    return next((kind for suffix, kind in _KIND if lower.endswith(suffix)), "other")
def _read(obj, fn):
    lock = getattr(obj, "lock", None)
    if lock is None: return fn()
    with lock: return fn()
def overview(server, agent=None, offset=0, search=""):
    """Return the read-only data-management overview for ``server``."""
    if agent == "":
        agent = None
    if agent is not None and agent not in AGENTS:
        raise ValueError("agent")
    if type(offset) is not int or offset < 0:
        raise ValueError("offset")
    if search is None:
        search = ""
    if not isinstance(search, str):
        raise ValueError("search")
    requested_agent = agent
    terms = search.strip().lower().split()
    catalog, history = getattr(server, "catalog", None), getattr(server, "history", None)
    master = getattr(server, "master", None)
    vault = getattr(getattr(server, "protection", None), "vault", None)
    if catalog is not None:
        entries, coverage, catalog_observed_at, scanning = _read(catalog, lambda: (
            list(catalog.entries.values()), list(catalog.coverage), catalog.observed_at, catalog.scanning))
    else: entries, coverage, catalog_observed_at, scanning = [], [], None, None
    coverage = [item for item in coverage if isinstance(item, dict)]
    if history is not None:
        hist_snapshot, hist_index = _read(history, lambda: (
            history.snapshot, getattr(history, "file_index", None)))
    else:
        hist_snapshot, hist_index = None, None
    cursor_index = hist_index.get("cursor") if isinstance(hist_index, dict) else None
    if not isinstance(cursor_index, dict):
        cursor_index = None
    cursor_files = cursor_index.get("files") if cursor_index is not None else None
    if not isinstance(cursor_files, list):
        cursor_files = []
    cursor_components = cursor_index.get("components") if cursor_index is not None else None
    if not isinstance(cursor_components, dict):
        cursor_components = {}
    hist_sources = {}
    for item in (hist_snapshot.get("sources") or []) if isinstance(hist_snapshot, dict) else []:
        source_agent = (item.get("id") or item.get("agent")) if isinstance(item, dict) else None
        if source_agent in AGENTS: hist_sources.setdefault(source_agent, item)
    # Existing Vault metadata only: manifest count, verified markers, auto file.
    protection = {}
    for agent in AGENTS:
        auto = versions = verified = None
        if vault is not None:
            try:
                folder, snaps = vault.directory(agent), vault.versions(agent)
                versions, auto, stamps = len(snaps), (folder / "auto").exists(), []
                for snap in snaps:
                    try:
                        raw = (folder / (snap + ".verified")).read_text().strip()
                        value = _iso(int(raw)) if raw.isdigit() else _iso(raw)
                        if value: stamps.append(value)
                    except (OSError, ValueError): pass
                verified = _latest(stamps)
            except (OSError, ValueError): auto = versions = verified = None
        protection[agent] = (auto, versions, verified)
    library = getattr(catalog, "library", None)
    policies = copies = projections = None
    if library is not None:
        try: policies, copies, projections = library.snapshot()
        except Exception: policies = copies = projections = None
    library_ok = isinstance(policies, dict)
    records, scope_counts, archived_only = {a: {} for a in AGENTS}, Counter(), {a: 0 for a in AGENTS}
    for row in entries:
        if not (isinstance(row, dict) and row.get("agent") in AGENTS and isinstance(row.get("key"), str) and row["key"]): continue
        agent, key, scope = row["agent"], row["key"], row.get("scope")
        if isinstance(scope, str): scope_counts[agent, scope] += 1
        records[agent][key] = {"file": row.get("file") or row.get("path"), "kind": None,
                               "bytes": _int(row.get("bytes")), "modified": _iso(row.get("modifiedAt")),
                               "archived": scope == "archive" or row.get("availability") == "archive",
                               "shared": False}
    for key, copy in (copies or {}).items():
        info = copy.get("info") if isinstance(copy, dict) else None
        if not isinstance(info, dict) or info.get("agent") not in AGENTS: continue
        agent, identity = info["agent"], key if isinstance(key, str) and key else info.get("key")
        if not isinstance(identity, str) or not identity: continue
        record = records[agent].get(identity)
        if record is None:
            archived_only[agent] += 1
            record = records[agent][identity] = {
                "file": info.get("file") or info.get("path"),
                "kind": None,
                "bytes": None,
                "modified": None,
                "archived": True,
                "shared": False,
            }
        record["archived"] = True
        if record["bytes"] is None: record["bytes"] = _int(info.get("bytes"))
        if record["modified"] is None: record["modified"] = _iso(info.get("modifiedAt"))
        record["file"] = record["file"] or info.get("file") or info.get("path")
    for entry in cursor_files:
        if not isinstance(entry, dict):
            continue
        ref = entry.get("ref")
        if not isinstance(ref, str) or not ref:
            continue
        kind = _safe_label(entry.get("kind"))
        records["cursor"][ref] = {
            "file": None,
            "kind": kind,
            "ref": ref,
            "bytes": _int(entry.get("bytes")),
            "modified": _iso(entry.get("modified")),
            "archived": bool(entry.get("archived")),
            "shared": bool(entry.get("shared")),
        }
    coverage_by_agent = {a: [i for i in coverage if i.get("agent") == a] for a in AGENTS}
    cursor_observed = any(value is True for value in cursor_components.values())

    def source_files(agent):
        if agent == "cursor" and cursor_index is not None:
            if cursor_observed or cursor_files or records["cursor"]:
                return len(records["cursor"])
            return None
        values = [_int(item.get("files")) for item in coverage_by_agent[agent]]
        return sum(values) + archived_only[agent] if values and all(v is not None for v in values) else None

    def source_bytes(agent):
        source = hist_sources.get(agent)
        if isinstance(source, dict): return _int(source.get("bytes"))
        rows = [record for record in records[agent].values() if not record.get("shared")]
        if rows and all(r["bytes"] is not None for r in rows): return sum(r["bytes"] for r in rows)
        return 0 if coverage_by_agent[agent] and source_files(agent) == 0 else None
    def source_state(agent):
        source = hist_sources.get(agent)
        mapped = _map_state(source.get("state")) if isinstance(source, dict) else None
        if mapped: return mapped
        items = [v for v in (_map_state(i.get("state")) for i in coverage_by_agent[agent]) if v]
        if items:
            if all(v == "正常" for v in items): return "正常"
            if "正常" in items or "部分" in items: return "部分"
            if "不可用" in items: return "不可用"
            return "缺失" if all(v == "缺失" for v in items) else items[0]
        if scanning is True: return "扫描中"
        return "加载中" if history is not None and hist_snapshot is None else "未知"
    states, totals, byte_totals = ({a: source_state(a) for a in AGENTS}, {a: source_files(a) for a in AGENTS},
                                   {a: source_bytes(a) for a in AGENTS})
    included = [requested_agent] if requested_agent else list(AGENTS)
    files, by_source = [], {}
    for agent in AGENTS:
        total = totals[agent]
        if agent not in included:
            by_source[agent] = {
                "total": total,
                "returned": 0,
                "truncated": False,
                "matched": 0,
                "next_offset": None,
            }
            continue
        ordered = sorted(records[agent].items(), key=lambda pair: (
            0 if _time_key(pair[1]["modified"]) is not None else 1,
            -(_time_key(pair[1]["modified"]) or 0),
            pair[0],
        ))
        matched_rows = []
        for key, record in ordered:
            ref = record.get("ref") or _ref(agent, key)
            kind = record.get("kind") or _kind(record.get("file"))
            if terms:
                haystack = (ref + " " + kind + " " + agent).lower()
                if not all(term in haystack for term in terms):
                    continue
            matched_rows.append((record, ref, kind))
        matched = len(matched_rows)
        page = matched_rows[offset:offset + FILE_LIMIT]
        returned = len(page)
        next_offset = offset + returned if offset + returned < matched else None
        if requested_agent is None and not terms and offset == 0:
            truncated = len(ordered) > FILE_LIMIT or (
                total is not None and total > FILE_LIMIT and returned < total)
        else:
            truncated = matched > FILE_LIMIT
        by_source[agent] = {
            "total": total,
            "returned": returned,
            "truncated": bool(truncated),
            "matched": matched,
            # Compare ordered membership independently of the page and unrelated sources.
            "order_digest": hashlib.sha256(
                "\n".join(ref for _, ref, _ in matched_rows).encode("utf-8")
            ).hexdigest(),
            "next_offset": next_offset,
        }
        for record, ref, kind in page:
            files.append({
                "agent": agent,
                "ref": ref,
                "kind": kind,
                "bytes": record["bytes"],
                "modified": record["modified"],
                "archived": bool(record["archived"]),
                "shared": bool(record.get("shared")),
            })
    files_truncated = any(v["truncated"] for v in by_source.values())
    sources = []
    for agent in AGENTS:
        auto, versions, verified = protection[agent]
        modified = [r["modified"] for r in records[agent].values() if r["modified"]]
        sources.append({"agent": agent, "state": states[agent], "files": totals[agent], "bytes": byte_totals[agent],
                        "auto": auto, "versions": versions, "verified": verified, "latest": _latest(modified)})
    tables, names = [], set()
    def add_table(name, kind, source, state, rows):
        if not (_safe_label(name) and _safe_label(source)) or name in names: return
        names.add(name); tables.append({"name": name, "kind": kind, "source": source, "state": _state(state), "rows": _int(rows)})
    for item in coverage:
        agent, scope = item.get("agent"), item.get("scope")
        if agent in AGENTS and _safe_label(scope):
            rows = scope_counts.get((agent, scope), 0)
            state = item.get("state")
            if not rows and state not in ("ready", "partial"):
                rows = None
            add_table(agent + "_" + scope, "external", agent, state, rows)
    cursor_counts = Counter()
    for entry in cursor_files:
        if isinstance(entry, dict) and entry.get("group") in CURSOR_COMPONENTS:
            cursor_counts[entry["group"]] += 1
    for component in CURSOR_COMPONENTS:
        observed = cursor_components.get(component) is True
        rows = cursor_counts.get(component, 0) if observed else None
        if cursor_index is None or observed:
            state = states["cursor"]
        else:
            state = "缺失"
        add_table("cursor_" + component, "external", "cursor", state, rows)
    def frame_state(source):
        if source != "analytics": return states["codex"] if source in ("directory", "projects") else "未知"
        values = [states[a] for a in hist_sources]
        if not values: return "加载中" if history is not None and hist_snapshot is None else "未知"
        if all(v == "正常" for v in values): return "正常"
        if all(v == "缺失" for v in values): return "缺失"
        if any(v in ("正常", "部分") for v in values): return "部分"
        return "不可用" if any(v == "不可用" for v in values) else "未知"
    for name, spec in board_frames.FRAMES.items():
        source, rows = spec.get("source"), None
        if source == "analytics" and isinstance(hist_snapshot, dict):
            try: rows = len(board_frames.make_frame(name, hist_snapshot)["rows"])
            except Exception: rows = None
        add_table(name, "internal", source, frame_state(source), rows)
    if library is not None:
        state = "正常" if library_ok else "不可用"
        for name, rows in (("library_policies", len(policies or {})), ("library_copies", len(copies or {})),
                           ("library_events", None), ("library_projections", len(projections or {}))):
            add_table(name, "internal", "library", state, rows if library_ok else None)
    try: master_enabled = bool(master.enabled) if master is not None else False
    except Exception: master_enabled = False
    for name in NATIVE:
        add_table(name, "internal", "rust", "已启用" if master_enabled else "未连接", None)
    updated = hist_snapshot.get("updated") if isinstance(hist_snapshot, dict) else None
    catalog_at = hist_snapshot.get("catalogAt") if isinstance(hist_snapshot, dict) else None
    return {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "timeFormat": "ISO 8601（UTC，带毫秒）；仅日期粒度时保留 YYYY-MM-DD",
        "sources": sources, "files": files, "tables": tables, "fileLimit": FILE_LIMIT,
        "filesTruncated": bool(files_truncated), "truncated": bool(files_truncated),
        "truncation": {"files": bool(files_truncated), "limit": FILE_LIMIT, "bySource": by_source,
            "note": "原始文件清单按来源每页最多保留最近 200 份，先按 ref、类型或客户端检索再分页；matched 为检索命中数，next_offset 为下一页偏移。sources[].files 为来源已知文件数（目录覆盖文件、历史文件索引与仅归档副本），不是历史会话数；IDE 共享数据库的体积标为 shared，不计入对话体积。"},
        "observedAt": _iso(catalog_observed_at), "historyUpdatedAt": _iso(updated), "historyCatalogAt": _iso(catalog_at),
        "notes": [
            "仅汇总当前只读 catalog、历史索引、Vault 清单元信息、library 与 Master.enabled 的已有事实，不重新扫描原始文件、不调用保护报告、不读取 Master 行，也不变更归档、索引或扫描状态。",
            "versions 为快照清单数；auto 取自动归档标记；verified 只取最近校验标记时间，未校验的快照不算已验证备份。library 副本和检索投影不等同于已验证备份。",
            "原始文件仅返回不透明 ref、类型、大小、修改时间、归档与 shared 标记，不包含路径、原文件名、原生标识、记录键或正文。"]}
