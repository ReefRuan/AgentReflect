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
    if os.name == "nt":
        try:
            result = _windows_instances(taken)
        except OSError:
            return {**common, "state": "unavailable", "instances": [], "method": "Toolhelp"}
        return {**common, "state": "observed", "instances": result, "method": "Toolhelp"}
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


def _windows_instances(taken):
    """Only report a known executable when its token belongs to the current user."""
    import ctypes as c
    from ctypes import wintypes as w
    import time

    class Entry(c.Structure):
        _fields_ = [("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD),
                    ("heap", c.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
                    ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
                    ("exe", w.WCHAR * 260)]

    kernel = c.WinDLL("kernel32", use_last_error=True)
    adv = c.WinDLL("advapi32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
    kernel.OpenProcess.restype = w.HANDLE

    def user(process):
        token = w.HANDLE()
        if not adv.OpenProcessToken(process, 8, c.byref(token)):  # TOKEN_QUERY
            raise c.WinError(c.get_last_error())
        try:
            size = w.DWORD()
            adv.GetTokenInformation(token, 1, None, 0, c.byref(size))
            data = c.create_string_buffer(size.value)
            if not adv.GetTokenInformation(token, 1, data, size, c.byref(size)):
                raise c.WinError(c.get_last_error())
            sid = c.c_void_p.from_buffer(data)
            return c.string_at(sid, adv.GetLengthSid(sid))
        finally:
            kernel.CloseHandle(token)

    owner = user(w.HANDLE(-1))
    names = {name.lower().removesuffix(".exe"): agents for name, agents in taken.items()}
    snapshot = w.HANDLE(kernel.CreateToolhelp32Snapshot(2, 0))
    if snapshot.value == w.HANDLE(-1).value:
        raise c.WinError(c.get_last_error())
    instances = []
    try:
        entry = Entry()
        entry.size = c.sizeof(entry)
        step = kernel.Process32FirstW
        while step(snapshot, c.byref(entry)):
            step = kernel.Process32NextW
            agents = names.get(entry.exe.lower().removesuffix(".exe"))
            if not agents or len(agents) != 1:
                continue
            process = w.HANDLE(kernel.OpenProcess(0x1000, False, entry.pid))
            if not process:
                continue
            try:
                if user(process) != owner:
                    continue
                created, exited, system, cpu = (w.FILETIME() for _ in range(4))
                elapsed = None
                if kernel.GetProcessTimes(process, c.byref(created), c.byref(exited),
                                          c.byref(system), c.byref(cpu)):
                    ticks = (created.dwHighDateTime << 32) | created.dwLowDateTime
                    elapsed = max(0, int(time.time() + 11644473600 - ticks / 10_000_000))
                instances.append(dict(agent=next(iter(agents)), pid=entry.pid, parentPid=entry.parent,
                                      name=entry.exe, cwd=None, elapsedSeconds=elapsed))
            except OSError:
                continue  # A process can exit between enumeration and token inspection.
            finally:
                kernel.CloseHandle(process)
        if c.get_last_error() != 18:  # ERROR_NO_MORE_FILES
            raise c.WinError(c.get_last_error())
    finally:
        kernel.CloseHandle(snapshot)
    return instances
