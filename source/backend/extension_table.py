"""Opt-in materialized tables. The gateway never imports producer code."""
import json
import os
from pathlib import Path
import re
from local_storage import check_private_file, is_link, windows_private
from tempfile import NamedTemporaryFile

from frame_transform import transform

MAX_BYTES = 2 * 1024 * 1024
MAX_TABLES = 8
IDENTIFIER = re.compile(r"[a-z][a-z0-9_]{0,47}")
SCHEMA = {"version", "name", "producer", "revision", "grain", "fields"}
CONTENT = {"input_snapshot", "generated_ms", "partial", "rows"}


def validate(doc):
    """Validate all rows, even those outside the selected page."""
    if not isinstance(doc, dict) or doc.keys() not in (SCHEMA | CONTENT, SCHEMA | CONTENT | {"recipe_sha256"}):
        raise ValueError
    if "recipe_sha256" in doc:
        digest = doc["recipe_sha256"]
        if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError
    if type(doc["version"]) is not int or doc["version"] != 1:
        raise ValueError
    for key in ("name", "producer", "grain"):
        if not isinstance(doc[key], str) or not IDENTIFIER.fullmatch(doc[key]):
            raise ValueError
    if not re.fullmatch(r"ext_[a-z][a-z0-9_]*", doc["name"]):
        raise ValueError
    for key in ("revision", "generated_ms"):
        if type(doc[key]) is not int or not 0 < doc[key] < 2**53:
            raise ValueError
    if type(doc["partial"]) is not bool or not isinstance(doc["input_snapshot"], str):
        raise ValueError
    if not re.fullmatch(r"[a-f0-9]{32,64}", doc["input_snapshot"]):
        raise ValueError
    transform(doc, {"limit": 1})
    for field in doc["fields"]:
        if field.keys() != {"name", "type"} or not IDENTIFIER.fullmatch(field["name"]):
            raise ValueError
    return {k: doc[k] for k in sorted(SCHEMA)}


def publish(table, path):
    validate(table)
    encoded = json.dumps(table, allow_nan=False, separators=(",", ":")).encode()
    if len(encoded) > MAX_BYTES:
        raise ValueError("extension table exceeds byte limit")
    # Create beside the destination so replace is atomic even across mounts.
    if os.name == "nt":
        windows_private(path.parent)
    stream = NamedTemporaryFile(dir=path.parent, delete=False)
    temp = Path(stream.name)
    try:
        with stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


class Extension:
    """Pin schema at registration. An atomic file replacement refreshes rows only."""

    def __init__(self, path, decode):
        self.path = Path(path).absolute()
        self.decode = decode
        doc = self._load()
        self.schema = validate(doc)
        self.recipe_digest = doc.get("recipe_sha256")

    def _load(self):
        if is_link(self.path):
            raise ValueError("indirect extension file")
        flags = os.O_BINARY if os.name == "nt" else os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(self.path, os.O_RDONLY | flags)
        with os.fdopen(fd, "rb") as stream:
            check_private_file(self.path, fd)
            raw = stream.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError
        return self.decode(raw)

    def describe(self):
        return dict(self.schema, kind="extension", shape="table", source="extension",
                    title=self.schema["name"], enabled=True, params=["snapshot"])

    def read(self):
        try:
            doc = self._load()
            if validate(doc) != self.schema or doc.get("recipe_sha256") != self.recipe_digest:
                raise ValueError
        except (OSError, ValueError, RecursionError, OverflowError):
            raise OSError("Extension table unavailable") from None
        return doc


def register(paths, decode):
    if len(paths) > MAX_TABLES:
        raise ValueError
    tables = {}
    for path in paths:
        table = Extension(path, decode)
        name = table.schema["name"]
        if name in tables:
            raise ValueError
        tables[name] = table
    return tables
