"""Process observation is independent of conversation-file discovery."""

import os
import shutil
import subprocess
from pathlib import Path
from datetime import datetime, timezone


def elapsed_seconds(value):
    days, separator, rest = value.partition("-")
    parts = [int(part) for part in (rest if separator else days).split(":")]
    elapsed = 0
    for part in parts:
        elapsed = 60 * elapsed + part
    return elapsed + (86400 * int(days) if separator else 0)


def observe_runtime(connectors):
    taken = {}
    installs = []
    for connector in connectors:
        binaries = set()
        for name in connector.executables:
            taken.setdefault(name, set()).add(connector.agent)
            if path := shutil.which(name):
                binaries.add(path)
        installs.append({"agent": connector.agent, "paths": sorted(binaries)})
    observed_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    common = {"installations": installs, "observedAt": observed_at}
    ps = shutil.which("ps")
    if not ps or not hasattr(os, "getuid"):
        return {**common, "state": "unsupported", "instances": [], "method": None}
    try:
        output = subprocess.run([ps, "-axo", "pid=,ppid=,uid=,etime=,comm="], capture_output=True,
                                timeout=3, text=True, errors="replace", check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return {**common, "state": "unavailable", "instances": [], "method": "ps"}
    instances = []
    for line in output.splitlines():
        parts = line.split(None, 4)
        if len(parts) != 5:
            continue
        pid, parent, uid, elapsed, comm = parts
        if uid != str(os.getuid()):
            continue
        executable = Path(comm).name
        agents = taken.get(executable)
        if not agents or len(agents) != 1:
            continue
        try:
            duration = elapsed_seconds(elapsed)
        except ValueError:
            duration = None
        try:
            cwd = os.readlink(f"/proc/{int(pid)}/cwd")
        except OSError:
            cwd = None
        instances.append({"agent": next(iter(agents)), "pid": int(pid), "parentPid": int(parent),
                          "name": executable, "cwd": cwd, "elapsedSeconds": duration})
    return {**common, "state": "observed", "instances": instances, "method": "ps"}
