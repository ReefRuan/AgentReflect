"""Read the shared reflection scope via local HTTP or an on-demand index."""

import argparse
import json
import os
import sys
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from types import SimpleNamespace


def local_source(args):
    from apollo_server import load_boards
    from codex_index import DEFAULT_MASTER, PYTHON_INDEX, RustIndex
    from dataset_service import load_definitions
    from library import default_path
    from reflection.policy import Policy

    return SimpleNamespace(
        reflection_policy=Policy(default_path() / "reflection-sharing.json"),
        codex_home=Path(os.getenv("CODEX_HOME", Path.home() / ".codex"))
        .expanduser()
        .absolute(),
        codex_index=RustIndex() if DEFAULT_MASTER.is_file() else PYTHON_INDEX,
        definitions=load_definitions(args.datasets),
        reflection_config=lambda: load_boards(args.boards),
    )


def reader(args):
    if args.local:
        from reflection.service import execute

        server = local_source(args)

        def call(body):
            return execute(server, body, agent=True)

        return call

    def call(body):
        # Never follow redirects or forward a private search to a proxy.
        connection = HTTPConnection("127.0.0.1", args.port, timeout=40)
        try:
            connection.request(
                "POST",
                "/api/v1/reflection/agent",
                json.dumps(body),
                {"Content-Type": "application/json"},
            )
            response = connection.getresponse()
            return response.status, json.load(response)
        except (ValueError, OSError, HTTPException):
            return 503, {
                "error": "本机反射服务不可用。可用 --local 读取已共享的本机索引。"
            }
        finally:
            connection.close()

    return call


def main():
    parser = argparse.ArgumentParser(description="""Read the shared reflection scope via local HTTP or an on-demand index.""")
    parser.add_argument("--port", type=int, default=8840)
    parser.add_argument(
        "--local", action="store_true", help="不启动网关，只读本机已开放范围"
    )
    parser.add_argument("--boards", type=Path, help="离线模式的看板配置")
    parser.add_argument("--datasets", type=Path, help="离线模式的命名数据集配置")
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("mcp", help="仅在标准输入输出提供 MCP 工具")
    for action in (
        "search",
        "search_messages",
        "read_task",
        "describe",
        "query_board",
        "messages",
        "read",
    ):
        sub = commands.add_parser(action)
        if action == "search_messages":
            sub.add_argument("query")
            sub.add_argument("--project")
            sub.add_argument("--role", choices=["user", "assistant"])
        elif action == "search":
            sub.add_argument("query", nargs="?", default="")
            sub.add_argument("--type", choices=["all", "project", "session", "board"])
        else:
            sub.add_argument("ref")
        if action == "messages":
            sub.add_argument("--query")
            sub.add_argument("--role", choices=["user", "assistant"])
        sub.add_argument("--offset", type=int)
        sub.add_argument("--snapshot-id")
        if action != "read":
            sub.add_argument("--limit", type=int)
    args = parser.parse_args()
    if not args.local and (args.boards or args.datasets):
        parser.error("配置路径只适用于 --local")
    if not 1 <= args.port <= 65535:
        parser.error("invalid port")
    try:
        call = reader(args)
        if args.action == "mcp":
            from reflection.mcp_stdio import serve

            serve(call)
            return 0
        body = {
            k: v
            for k, v in vars(args).items()
            if v is not None and k not in ("port", "local", "boards", "datasets")
        }
        status, result = call(body)
        print(
            json.dumps(result, ensure_ascii=True),
            file=sys.stdout if status == 200 else sys.stderr,
        )
        return 0 if status == 200 else 1
    except ImportError:
        parser.error("MCP 需要 Python 3.11+ 与 mcp==1.30.0")
    except (OSError, ValueError):
        parser.error("本机配置不可用")


if __name__ == "__main__":
    raise SystemExit(main())
