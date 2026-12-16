"""Query the running local Dashboard from a shell or another Agent."""

import argparse
import json
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener


def compact(data, session=None):
    """Put a bounded handoff before counts. Drop the inventory, conversation keys and raw events."""
    def shorten(value):
        return value if not value or len(value) <= 320 else value[:319] + "…"

    handoff = data.get("handoff") or {}
    tasks = handoff.get("tasks", [])
    head = None
    if tasks:
        t = tasks[0]
        head = {k: t[k] for k in ("id", "title", "state", "stage", "rev", "owner", "relation", "issue")}
        head.update(next=shorten(t["next"]) or ("核对交付记录" if t["state"] == "done" else "核对工单验收条件与写入范围"),
                    evidence=shorten(t["evidence"]), evidenceRev=t["evidenceRev"],
                    prior=[dict(id=p["id"], rev=p["rev"], evidence=shorten(p["evidence"])) for p in t["prior"][:2]],
                    priorCount=len(t["prior"]), check="python3 scripts/team.py show "+t["id"])
    rows = [r for r in data["sessions"] if "review" in r]
    agents = [r for r in rows if r["parent"] and r["id"] != session]
    selected = next((r for r in rows if r["id"] == session), None)
    project = next((p["name"] for p in data["projects"] if p["id"] == data["project"]), None)
    return dict(task=head, tasksInScope=len(tasks), project=project,
                session=selected["name"] if selected else None,
                scope=dict(sources=len(rows), delegated=len(agents),
                           outside=sum(r["outside"] for r in agents),
                           incomplete=sum(r["review"]["status"]!="observed" for r in rows),
                           skillCount=data["skillCount"]),
                observedAt=handoff.get("observedAt"), error=data.get("handoffError"),
                note="工单写入来源可能代录。覆盖仅限有记录的来源，未知不等于未工作。")


def main():
    parser = argparse.ArgumentParser(description="Read local Agent records from Agent Reflect")
    parser.add_argument("--port", type=int, default=None)
    commands = parser.add_subparsers(dest="command", required=True)
    projects = commands.add_parser("projects")
    projects.add_argument("--project")
    projects.add_argument("--session")
    projects.add_argument("--brief", action="store_true", help="只显示优先工单、交接依据与观测范围")
    projects.add_argument("--handoff", action="store_const", const=1)
    projects.add_argument("--delegated", action="store_const", const=1)
    projects.add_argument("--review", action="store_const", const=1)
    projects.add_argument("--archived", action="store_const", const=1)
    team = commands.add_parser("team")
    team.add_argument("--task")
    team.add_argument("--rev", type=int)
    team.add_argument("--source")
    for name in ("status", "runtime", "library"):
        commands.add_parser(name)
    for name in ("sessions", "search"):
        command = commands.add_parser(name)
        for scope in ("agent", "workspace", "day"):
            command.add_argument("--" + scope)
        if name == "search":
            command.add_argument("q")
        else:
            command.add_argument("--offset", type=int)
            command.add_argument("--limit", type=int)
    for name in ("session", "events", "evidence", "handoff"):
        command = commands.add_parser(name)
        command.add_argument("session")
        if name == "events":
            command.add_argument("--after", type=int)
            command.add_argument("--limit", type=int)
            command.add_argument("--start")
            command.add_argument("--end")
            command.add_argument("--word")
        if name == "handoff":
            command.add_argument("--start")
            command.add_argument("--end")
        if name == "evidence":
            command.add_argument("line", type=int)
            command.add_argument("--stamp", required=True, help="Original event fingerprint from search or events")
            command.add_argument("--offset", type=int)
            command.add_argument("--length", type=int)
    args = vars(parser.parse_args())
    port, command = args.pop("port"), args.pop("command")
    if port is None:
        port = 8840 if command in ("team", "projects") else 8837
    brief = args.pop("brief", False)
    if brief:
        args["handoff"] = 1
        if not args["session"]:
            args["review"] = 1
    key = None if command == "projects" else args.pop("session", None)
    if key and (len(key) != 32 or any(letter not in "0123456789abcdef" for letter in key)):
        parser.error("invalid session source key")
    path = ("sessions/" + key + ("" if command == "session" else "/" + command)) if key else command
    query = urlencode({k: v for k, v in args.items() if v is not None})
    url = f"http://127.0.0.1:{port}/api/{path}" + (f"?{query}" if query else "")
    opener = build_opener(ProxyHandler({}))
    try:
        with opener.open(url, timeout=45) as response:
            data = json.load(response)
            if brief:
                data = compact(data, args["session"])
            print(json.dumps(data, ensure_ascii=False, indent=2 if brief else None))
        return 0
    except HTTPError as error:
        print(error.read().decode("utf-8", "replace"), file=sys.stderr)
    except (URLError, OSError) as error:
        print(f"Agent Reflect: {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
