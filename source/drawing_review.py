"""Local UI only. Extract drawing evidence, never evaluate calls or follow logged paths."""
import json
import re
from hashlib import sha256
from pathlib import Path

from catalog import transcript_stream
from project_view import _history_time
from session_messages import _authorized_path

KINDS = {
    "Krita": r"\b(?:krita|paintLine|paintPolygon|painter_\w+)\b|\b(?:fray|hatch|brush)\(",
    "SVG": r"\.svg\b|<svg\b|atelier\s+svg\b|svg[-.]?js",
    "Paint MCP": r"\bpaint_(?:ops|canvas|preview|export)\b",
    "p5.brush": r"p5[.-]brush|\bbrush\.(?:set|stroke|line|fill)\(",
    "Canvas": r"getContext\(['\"]2d|\b(?:lineTo|bezierCurveTo|strokeRect)\(",
    "图像生成": r"image_gen__imagegen|^imagegen\b",
    "Blender": r"\bblender\b|\bbpy\.",
}
PATTERNS = [(label, re.compile(expr, re.I)) for label, expr in KINDS.items()]
BATCH = re.compile(r"""\bsend\(\s*['"]([\w.-]{1,100})['"]""")
MARK = re.compile(r'\b(?:brush|line|fill|paintLine|paintPolygon|hatch|fray|chips|lineTo|bezierCurveTo)\(')
LIMIT = 256 * 1024 * 1024


def scan(path):
    rows, partial, total = [], False, 0
    pending = {}
    with transcript_stream(path) as stream:
        for number, raw in enumerate(stream, 1):
            total += len(raw)
            if total > LIMIT:
                partial = True
                break
            if b'function_call' not in raw and b'custom_tool_call' not in raw:
                continue
            if len(raw) > 4_000_000:
                partial = True
                continue
            try:
                rec = json.loads(raw)
                if rec.get("type") != "response_item":
                    continue
                item = rec["payload"]
                kind, key = item.get("type"), item.get("call_id")
                if not isinstance(key, str) or not 0 < len(key) <= 256:
                    key = None
                stamp = _history_time(rec.get("timestamp"))
                at = stamp[0] if stamp else None
                if kind in ("function_call_output", "custom_tool_call_output"):
                    pair = pending.pop((kind[:-7], key), None)
                    if pair and at and pair[0]:
                        start, row = pair
                        if at >= start:
                            row.update(end=at.isoformat(timespec="milliseconds"), endLine=number)
                        else:
                            partial = True
                    continue
                if kind not in ("custom_tool_call", "function_call"):
                    continue
                if len(rows) >= 10000:
                    partial = True
                    continue
                text = str(item.get("name", "")) + " " + str(item.get("input", item.get("arguments", "")))
                if len(text) > 250000:
                    partial = True
                    text = text[:250000]
                batches = [sha256(x.encode()).hexdigest() for x in BATCH.findall(text)[:16]]
                kinds = [k for k, pattern in PATTERNS if pattern.search(text)]
                name = item.get("name")
                tool = name if isinstance(name, str) and re.fullmatch(r"[\w.:-]{1,120}", name) else "未知工具"
                row = dict(line=number, time=at.isoformat(timespec="milliseconds") if at else None,
                           tool=tool, kinds=kinds, batches=batches, mentions=len(MARK.findall(text)))
                rows.append(row)
                if key:
                    # A duplicate open ID makes both measurements ambiguous.
                    token = (kind, key)
                    if token in pending:
                        pending[token] = None
                        partial = True
                    else:
                        pending[token] = (at, row)
            except (ValueError, TypeError, AttributeError, KeyError, RecursionError):
                partial = True
    return rows, partial


def query(server, reader, params):
    if (not isinstance(params, dict) or set(params) != {"session", "project", "archived"}
            or type(params["archived"]) is not bool
            or any(not isinstance(params[k], str) or not re.fullmatch("[a-f0-9]{32}", params[k])
                   for k in ("project", "session"))):
        return 400, {"error": "项目或会话标识无效"}
    try:
        path = _authorized_path(server.codex_home, reader, **params)
    except (KeyError, OSError, ValueError):
        return 404, {"error": "此项目下的会话不可用"}
    try:
        events, partial = scan(path)
    except (OSError, ValueError, RuntimeError):
        events, partial = [], True
    result = dict(schema=1, allTools=True, events=events, partial=partial, **params)
    # Optional local, explicitly supplied packet directory. No arbitrary path API.
    root = getattr(server, "drawing_library", None)
    if root:
        file = Path(root) / (params["project"] + "-" + params["session"] + ".json")
        try:
            if file.is_file() and not file.is_symlink():
                with file.open("rb") as src:
                    raw = src.read(32 * 1024 * 1024 + 1)
                if len(raw) > 32 * 1024 * 1024:
                    raise ValueError
                pack = json.loads(raw)
                if (not isinstance(pack, dict) or pack.get("schema") != "drawing.v1"
                        or any(pack.get(k) != params[k] for k in ("session", "project"))
                        or not isinstance(pack.get("works"), list)):
                    raise ValueError
                result["works"] = pack["works"]
        except (ValueError, OSError, RecursionError):
            result["packetError"] = True
    return 200, result
