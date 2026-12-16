"""Build one authorized projection. No later operation sees an unfiltered object."""

from collections import defaultdict
from pathlib import Path

import project_view
from workstations import dsh_index

from . import tasks
from .boards import configured, external_table, project_table


def summary(kind, ref, title, project, subtitle, updated=None, **fields):
    return dict(
        type=kind,
        ref=ref,
        title=title,
        project=project,
        subtitle=subtitle,
        updated=updated,
        capabilities=["describe"],
        **fields,
    )


class Index:
    def __init__(self, request, grants, preview):
        self.request = request
        self.grants = grants
        self.preview = preview
        self.objects = {}
        self.relations = defaultdict(dict)
        self.recipes = {}
        self.project_tables = {}
        self.can_messages = set()
        self.dsh_roots = {}
        self.partial = False
        if preview and not grants:
            return
        for ref, (title, subtitle, recipe) in configured(request.server).items():
            if self.allowed(ref):
                self.recipes[ref] = recipe
                self.add_board(ref, title, None, subtitle)
        if (
            self.allowed(tasks.BOARD)
            and getattr(request.server, "catalog", None) is not None
        ):
            self.add_board(
                tasks.BOARD,
                "工单修订与验证记录",
                None,
                "本仓库全部已登记工单 · 含证据与产物路径",
            )
        self.add_projects()

    def allowed(self, ref):
        return not self.preview or ref in self.grants

    def connect(self, left, right, forward, reverse):
        self.relations[left][right] = forward
        self.relations[right][left] = reverse

    def add_board(self, ref, title, project, subtitle):
        board = summary("board", ref, title, project, subtitle)
        board["capabilities"].append("query_board")
        self.objects[ref] = board
        if project:
            self.connect("project." + project, ref, "board", "project")

    def add_projects(self):
        server = self.request.server
        reader = self.request.index
        home = server.codex_home
        if not (home / "state_5.sqlite").is_file():
            self.partial = True
            return
        include_archive = not self.preview or any(ref.endswith(".archive") for ref in self.grants)
        if include_archive:
            inclusive = project_view.directory(home, reader=reader, archived=True)
        directory = project_view.directory(home, reader=reader)
        self.partial = not self.preview and bool(directory.get("ambiguous_sessions"))
        projects, _, _ = reader.directory(home)
        roots = {project_view.key(row["id"]): row["path"] for row in projects}
        # Compute archive ownership once for the request, including active
        # parents. Only archived rows can then enter an archive board.
        archived_rows = {}
        if include_archive:
            archived_rows = {
                p["id"]: [row for row in p["rows"] if row["archived"]]
                for p in inclusive["projects"]
            }
        for project in directory["projects"]:
            pid = project["id"]
            project_ref = "project." + pid
            title = project["name"] or "未命名项目"
            root = roots[pid]
            label = (Path(root).name if root else "本机") + " · " + pid[:8]
            known = {"directory": "会话目录", "usage": "累计用量"}
            # Archived ownership can also be inferred from cwd. Always offer
            # a separate opt-in scope, even when the table is currently empty.
            known["archive"] = "已归档会话"
            if root and getattr(server, "catalog", None):
                known["dsh"] = "DSH 会话目录"
            for kind, board_title in known.items():
                ref = "board." + pid + "." + kind
                if not self.allowed(ref):
                    continue
                self.objects[project_ref] = summary(
                    "project", project_ref, title, pid, label
                )
                self.add_board(ref, title + " · " + board_title, pid, label)
                if kind in ("directory", "archive", "dsh"):
                    self.can_messages.add(ref)
                rows = project["rows"]
                if kind == "archive":
                    rows = archived_rows.get(pid, [])
                if kind == "dsh":
                    self.dsh_roots[pid] = root
                    info = dsh_index(server.catalog, root)
                    rows = [
                        dict(r, id=r["session"], archived=False) for r in info["rows"]
                    ]
                    if info["state"] != "ready":
                        self.objects[ref]["coverage"] = "partial"
                self.project_tables[ref] = (kind, rows)
                if kind != "usage":
                    self.add_sessions(ref, project_ref, project, rows, kind)

    def add_sessions(self, board, project_ref, project, rows, kind):
        pid = project["id"]
        agent = "DSH" if kind == "dsh" else "Codex"
        prefix = "session." + pid + "."
        ids = {r["id"] for r in rows}
        for row in rows:
            ref = prefix + row["id"]
            subtitle = f"{agent} · {project['name']} · {pid[:8]}"
            if row["archived"]:
                subtitle += " · 已归档"
            obj = summary(
                "session",
                ref,
                row["name"] or "未命名会话",
                pid,
                subtitle,
                row["updated"],
                session=row["id"],
                agent=agent,
                model=row["model"],
                archived=row["archived"],
                created=row["created"],
            )
            if kind == "directory" and not self.preview:
                obj["capabilities"].append("compare")
            if board in self.can_messages and (not self.preview or self.grants[board]):
                obj["capabilities"].append("messages")
            self.objects[ref] = obj
            self.connect(project_ref, ref, "session", "project")
            self.connect(board, ref, "session", "board")
            if row["parent"] in ids and row["parent"] != row["id"]:
                self.connect(prefix + row["parent"], ref, "child", "parent")

    def historical_names(self):
        # Never use an old title to reveal a directory without a history grant.
        eligible = {
            o["session"]: o
            for o in self.objects.values()
            if o.get("agent") == "Codex" and "messages" in o["capabilities"]
        }
        if not eligible:
            return {}
        home = self.request.server.codex_home
        path = home / "session_index.jsonl"
        try:
            if not path.is_file() or path.stat().st_size > 16 * 1024 * 1024:
                self.partial = True
                return {}
        except OSError:
            self.partial = True
            return {}
        _, threads, _ = self.request.index.directory(
            home, archived=any(o["archived"] for o in eligible.values())
        )
        targets = {}
        for thread in threads:
            obj = eligible.get(project_view.key(thread["id"]))
            if obj:
                targets[thread["id"]] = obj["title"]
        histories = project_view._name_histories(home, targets)
        self.partial |= any(rows is None for rows in histories.values())
        return {project_view.key(uid): rows or [] for uid, rows in histories.items()}

    def table(self, ref):
        if ref == tasks.BOARD:
            if ref not in self.objects:
                raise KeyError
            return tasks.table()
        if ref in self.recipes:
            return external_table(self.request, self.recipes[ref])
        kind, rows = self.project_tables[ref]
        fields, data, partial = project_table(kind, rows, self.request)
        return fields, data, partial or self.objects[ref].get("coverage") == "partial"
