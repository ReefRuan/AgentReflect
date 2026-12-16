"""One local sharing profile, disabled until the owner explicitly publishes boards."""

from local_storage import exclusive, is_link, windows_private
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

    @classmethod
    def default(cls):
        """Use the same grant store for the gateway, offline CLI and MCP."""
        from library import default_path

        profile = default_path()
        if os.name == "nt":
            profile = profile / "private"
        return cls(profile / "reflection-sharing.json")

    def load(self):
        if os.name == "nt" and self.path.parent.exists():
            windows_private(self.path.parent)
            if is_link(self.path):
                raise PermissionError("unsafe sharing profile")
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

    def ensure_directory(self):
        if os.name == "nt":
            windows_private(self.path.parent)
        else:
            self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)

    def replace(self, revision, grants):
        self.ensure_directory()
        with exclusive(self.path.with_suffix(".lock")):
            if self.load()[0] != revision:
                raise Changed
            revision = uuid4().hex
            stream = NamedTemporaryFile(dir=self.path.parent, delete=False)
            temp = Path(stream.name)
            try:
                with stream:
                    stream.write(json.dumps(dict(version=1, revision=revision, grants=grants)).encode())
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temp, self.path)
            finally:
                temp.unlink(missing_ok=True)
            return revision
