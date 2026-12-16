"""Read approved board outputs only. Never return their upstream datasets or lineage."""

import json
import os
import subprocess
import shutil
from pathlib import Path

from dataset_service import digest
from project_view import key


def configured(server):
    config = server.reflection_config() or {}
    definitions = getattr(server, "definitions", {})
    results = {}
    for spec in config.get("boards", []):
        if not isinstance(spec, dict) or not isinstance(spec.get("title"), str):
            continue
        # A changed recipe needs a new grant, even when the title was reused.
        ref = "board." + digest([config, spec, definitions])
        results[ref] = (spec["title"], "配置看板", (config, spec))
    for name, table in getattr(server, "extensions", {}).items():
        ref = "board." + digest([name, table.schema, str(table.path)])
        results[ref] = (name, "扩展表", name)
    for name, definition in definitions.items():
        ref = "board." + digest([name, definitions])
        results[ref] = (definition["title"], "命名数据集", name)
    return results


def board_root(config, board):
    transforms = {s["name"]: s["from"] for s in config.get("transformations", [])}
    name = board["from"]
    seen = set()
    while name in transforms:
        if name in seen:
            raise ValueError
        seen.add(name)
        name = transforms[name]
    return next(d for d in config["datasets"] if d["name"] == name)


def read_pages(request, definition):
    if definition.get("method") == "materialized":
        return []
    name = definition["dataset"]
    # Raw event datasets and document endpoints can include paths and bodies.
    import board_frames

    if (
        name not in board_frames.FRAMES
        and name not in request.definitions
        and name not in request.extensions
    ):
        raise OSError
    if (
        not hasattr(request.server, "catalog")
        and name in board_frames.FRAMES
        and board_frames.FRAMES[name]["source"]
        not in (
            "projects",
            "directory",
        )
    ):
        # Offline CLI lacks gateway-only sources such as the team catalog.
        raise OSError
    pages = []
    size = 0
    for offset in range(0, 20000, 1000):
        spec = dict(definition.get("transform", {}), offset=offset, limit=1000)
        status, body = request.execute(
            {"dataset": name, "params": definition.get("params", {}), "transform": spec}
        )
        if status != 200 or (
            pages and pages[0]["meta"]["snapshot"] != body["meta"]["snapshot"]
        ):
            raise OSError
        page = {
            "status": status,
            "data": body["data"],
            "meta": {"snapshot": body["meta"]["snapshot"]},
        }
        size += len(json.dumps(page))
        if size > 16 * 1024 * 1024:
            raise OSError
        pages.append(page)
        if page["data"]["next_offset"] is None:
            return pages
    raise OSError


def external_table(request, recipe):
    if isinstance(recipe, str):
        pages = read_pages(request, {"dataset": recipe})
        return (
            pages[0]["data"]["fields"],
            [row for p in pages for row in p["data"]["rows"]],
            bool(pages[0]["data"].get("coverage", {}).get("partial")),
        )
    config, board = recipe
    try:
        root = board_root(config, board)
        pages = read_pages(request, root)
        payload = json.dumps(
            {"config": config, "board": board, "pages": pages}
        ).encode()
        # The same declarative transformation code as the official UI, with no
        # network client, command arguments or executable plugins from config.
        env = {"PATH": os.environ.get("PATH", "")}
        flags = []
        node = "node"
        if os.name == "nt":
            # Windows crypto initialization requires SystemRoot. Node 20 needs
            # an explicit ESM default for the renderer imported from recipe.mjs.
            env["SystemRoot"] = os.environ["SystemRoot"]
            flags.append("--experimental-default-type=module")
            node = shutil.which("node.exe", path=env["PATH"])
            if not node:
                raise FileNotFoundError("Node.js is required for configured boards")
        output = subprocess.run(
            [
                node, *flags,
                "--max-old-space-size=160",
                Path(__file__).with_name("recipe.mjs"),
            ],
            input=payload,
            capture_output=True,
            timeout=10,
            check=True,
            env=env,
        )
        table = json.loads(output.stdout)
        return (
            table["fields"],
            table["rows"],
            not pages or bool(pages[0]["data"].get("coverage", {}).get("partial")),
        )
    except (KeyError, TypeError, ValueError, StopIteration, subprocess.SubprocessError):
        raise OSError("board unavailable") from None


def project_table(kind, rows, request):
    if kind == "usage":
        home = request.server.codex_home
        history, partial = request.index.reader.history(home / "state_5.sqlite")
        tokens = {key(uid): total for uid, (_, total) in history.items()}
        amounts = [tokens.get(row["id"]) for row in rows]
        known = [value for value in amounts if value is not None]
        data = [
            {
                "sessions": len(rows),
                "known": len(known),
                "cumulative_tokens": sum(known) if known else None,
            }
        ]
        fields = [{"name": k, "type": "integer"} for k in data[0]]
        return fields, data, partial or len(known) < len(rows)
    columns = {
        "session": "string",
        "name": "string",
        "parent": "string",
        "model": "string",
        "created": "integer",
        "updated": "number",
        "archived": "boolean",
    }
    fields = [{"name": k, "type": t} for k, t in columns.items()]
    ids = {row["id"] for row in rows}
    data = [
        {
            "session": row["id"],
            "name": row["name"],
            "parent": row["parent"] if row["parent"] in ids else None,
            "model": row["model"],
            "created": row["created"],
            "updated": row["updated"],
            "archived": row["archived"],
        }
        for row in rows
    ]
    return fields, data, False
