"""One local sharing profile, disabled until the owner explicitly publishes boards."""

import fcntl
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import uuid4


class Changed(Exception):
    pass


class Policy:
    def __init__(self, path):
        self.path = Path(path)

    def load(self):
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            return "initial", {}
        try:
            data = json.loads(raw)
            grants = data["grants"]
            if (
                data["version"] != 1
                or not isinstance(data["revision"], str)
                or not isinstance(grants, dict)
                or not all(type(value) is bool for value in grants.values())
            ):
                raise ValueError
            return data["revision"], grants
        except (KeyError, TypeError, ValueError):
            raise OSError("invalid sharing profile") from None

    def replace(self, revision, grants):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with self.path.with_suffix(".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if self.load()[0] != revision:
                raise Changed
            revision = uuid4().hex
            with NamedTemporaryFile(dir=self.path.parent, delete=False) as stream:
                temp = Path(stream.name)
                try:
                    stream.write(
                        json.dumps(
                            {"version": 1, "revision": revision, "grants": grants}
                        ).encode()
                    )
                    stream.flush()
                    os.fsync(stream.fileno())
                    os.replace(temp, self.path)
                finally:
                    temp.unlink(missing_ok=True)
            return revision
