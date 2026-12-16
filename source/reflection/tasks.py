"""A separate board of recorded task revisions. Never follow artifact paths."""

import team_view
from catalog import SourceUnavailable
from dataset_service import digest

BOARD = "board.task_history"


def table():
    try:
        snapshot = team_view.load_snapshot()
    except SourceUnavailable:
        raise OSError from None
    columns = ("task", "rev", "time", "actor", "action", "stage", "evidence")
    rows = []
    for task in snapshot["tasks"]:
        for event in task["events"]:
            record = {k: event.get(k) for k in columns}
            artifacts = event.get("artifacts") or {}
            record.update(artifacts=sorted(artifacts), artifact_hashes=artifacts)
            record["ref"] = "revision." + digest(record)
            rows.append(record)
    rows.sort(key=lambda r: (r["time"], r["task"], r["rev"]), reverse=True)
    fields = [
        {
            "name": k,
            "type": {
                "rev": "integer",
                "artifacts": "array",
                "artifact_hashes": "object",
            }.get(k, "string"),
        }
        for k in ("ref", *columns, "artifacts", "artifact_hashes")
    ]
    return fields, rows, False
