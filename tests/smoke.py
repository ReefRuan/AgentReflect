"""Launch the built product with synthetic inputs in a fresh home."""
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
from tempfile import TemporaryDirectory
import time
from urllib.request import build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "source"
ARK = APP / "backend/registry/target/release/ark"


def cycle(home, env):
    http = build_opener(ProxyHandler({}))
    proc = subprocess.Popen([ARK, "start", APP, "--manage"], env=env, cwd=home,
                            start_new_session=True, stdout=subprocess.PIPE, text=True)
    try:
        if not select.select([proc.stdout], [], [], 20)[0]:
            raise TimeoutError("gateway startup")
        match = re.search(r"http://127[.]0[.]0[.]1:[0-9]+", proc.stdout.readline())
        if not match:
            raise RuntimeError("missing loopback URL")
        origin = match.group()
        with http.open(origin + "/apollo.html", timeout=5) as page:
            if page.status != 200 or b"<html" not in page.read():
                raise RuntimeError("dashboard unavailable")
        for _ in range(50):
            with http.open(origin + "/api/analytics", timeout=5) as response:
                data = json.load(response)
            if data and sum(day["tokens"] or 0 for s in data["sources"] for day in s["days"]) == 37:
                return
            time.sleep(.2)
        raise RuntimeError("unexpected analytics")
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGINT)
        try:
            code = proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            raise
        if code not in (0, -signal.SIGINT):
            raise RuntimeError(f"gateway exit {code}")


def main():
    with TemporaryDirectory() as tmp:
        home = Path(tmp).resolve()
        env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "ARK_HOME": str(home / "profiles")}
        root = home / ".workbuddy"
        sample = root / "projects/demo/record.jsonl"
        sample.parent.mkdir(parents=True)
        original = (ROOT / "examples/workbuddy.jsonl").read_bytes()
        sample.write_bytes(original)
        for args in (["init"], ["source", "add", "workbuddy", "--path", root]):
            subprocess.run([ARK, *args], env=env, cwd=home, timeout=15,
                           check=True, stdout=subprocess.DEVNULL)
        config = home / "profiles/default/agentreflect.toml"
        before = config.read_bytes()
        for _ in range(2):
            cycle(home, env)
            if config.read_bytes() != before or sample.read_bytes() != original:
                raise RuntimeError("input changed")
    print("Dashboard OK, 37 tokens twice, inputs unchanged")


if __name__ == "__main__":
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    main()
