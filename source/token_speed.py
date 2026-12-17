"""Completed-turn and assistant-message output throughput. No messages, paths or native IDs in responses."""
import json
from collections import Counter
from functools import lru_cache
from hashlib import sha256

from catalog import MAX_RECORD, ReadBudget, SourceUnavailable, records
from sources import mapping, time_value, unsigned
from workstations import millis

DAY = 86_400_000


def turns(agent, events):
    """Emit (completion ms, output tokens, elapsed ms) for complete, paired turns."""
    active = previous = None
    seen = set()
    for event in events:
        tag = event.get("type")
        if agent == "codex":
            if tag != "event_msg":
                continue
            p = mapping(event.get("payload"))
            tag, uid = p.get("type"), p.get("turn_id")
            if tag in ("task_started", "turn_started"):
                active, start = uid, millis(time_value(event.get("timestamp")))
                output, valid = 0, True
            elif tag == "token_count":
                info = mapping(p.get("info"))
                total = unsigned(mapping(info.get("total_token_usage")).get("output_tokens"))
                if total is None:
                    continue
                if active:
                    if previous is None:
                        # First observation may include inherited usage from a fork.
                        last = unsigned(mapping(info.get("last_token_usage")).get("output_tokens"))
                        if last == total:
                            output += total
                        elif last is not None and last <= total:
                            output += last
                        else:
                            valid = False
                    elif total < previous:
                        valid = False
                    else:
                        output += total - previous
                previous = total
            elif tag in ("turn_aborted", "error"):
                active = None
            elif tag in ("task_complete", "turn_complete") and active:
                end = millis(time_value(event.get("timestamp")))
                elapsed = unsigned(p.get("duration_ms"))
                if elapsed is None and end and start:
                    elapsed = end - start
                if (valid and uid == active and isinstance(uid, str) and uid not in seen
                        and not p.get("error") and output and elapsed and elapsed > 0 and end):
                    seen.add(uid)
                    yield end, output, elapsed
                active = None
        elif agent == "dsh":
            d = mapping(event.get("data"))
            uid = d.get("turn")
            if tag == "turn/start":
                active, start = uid, millis(time_value(event.get("time")))
                steps, valid = {}, True
            elif active is not None and uid == active:
                if tag == "assistant/message":
                    step = d.get("step")
                    value = unsigned(mapping(d.get("usage")).get("outputTokens"))
                    if type(step) is not int or value is None or steps.get(step, value) != value:
                        valid = False
                    else:
                        steps[step] = value
                elif tag in ("turn/error", "turn/end"):
                    end = millis(time_value(event.get("time")))
                    if (tag == "turn/end" and mapping(d.get("reason")).get("kind") == "completed"
                            and valid and start and end and end > start and sum(steps.values())
                            and type(uid) is int and uid not in seen):
                        seen.add(uid)
                        yield end, sum(steps.values()), end-start
                    active = None


def observed_messages(events, samples):
    """Collect timed text alongside turns in one pass, without retaining content."""
    seen = set()
    for event in events:
        yield event
        if event.get("type") != "event_msg":
            continue
        p = mapping(event.get("payload"))
        if p.get("type") != "item_completed":
            continue
        item = mapping(p.get("item"))
        if item.get("type") != "AgentMessage":
            continue
        uid = item.get("id")
        start = unsigned(p.get("started_at_ms"))
        end = unsigned(p.get("completed_at_ms"))
        n = unsigned(p.get("content_token_count"))
        # Buffered or near-instant deliveries are unreliable for timing.
        if (isinstance(uid, str) and uid and uid not in seen and n
                and start and end and end - start >= 1000):
            seen.add(uid)
            samples.append((end, n, end - start))


MAX_SCAN = 256 * 1024 * 1024


def recent_events(path, budget, quality):
    # Skip the cut line. A turn already running at the boundary has no start
    # and is ignored by turns(). Only complete events can contribute.
    with path.open("rb") as stream:
        stream.seek(-MAX_SCAN, 2)
        while True:
            cut = stream.readline(65536)
            if not cut or not budget.read(len(cut)):
                return
            if cut.endswith(b"\n"):
                break
        while raw := stream.readline(MAX_RECORD + 1):
            if not budget.read(len(raw)):
                return
            if len(raw) > MAX_RECORD:
                # Compaction snapshots can exceed the record limit. They
                # contain nested copies, never fresh timing observations.
                if b'"type":"compacted"' not in raw[:128].split(b'"payload"')[0]:
                    quality["oversized"] += 1
                    return
                while not raw.endswith(b"\n"):
                    raw = stream.readline(65536)
                    if not raw or not budget.read(len(raw)):
                        return
                continue
            if b'"event_msg"' not in raw:
                continue
            try:
                event = json.loads(raw)
            except (ValueError, RecursionError):
                quality["invalid"] += 1
                return
            if isinstance(event, dict):
                yield event


@lru_cache(maxsize=512)
def scan(agent, path, version):
    quality = Counter()
    budget = ReadBudget(MAX_SCAN, 8)
    events = (row for _, row, _ in records(path, quality, budget))
    messages = []
    if agent == "codex":
        if path.suffix == ".jsonl" and version[0] > MAX_SCAN:
            events = recent_events(path, budget, quality)
        events = observed_messages(events, messages)
    samples = tuple(turns(agent, events))
    return (samples, tuple(messages)) if not budget.exhausted and not quality else ((), ())


def aggregate(values):
    out = Counter()
    for value in values:
        if value:
            out.update(value)
    return dict(out) if out["turns"] or out["messages"] else None


def collect(entries, now):
    latest = {}
    for r in entries:
        agent, uid = r.get("agent"), r.get("nativeId")
        if agent == "dsh" and not uid:
            uid = r.get("key")  # Match workstations.dsh_index for headers without an ID.
        if agent not in ("codex", "dsh") or not isinstance(uid, str) or not uid or r.get("forkId"):
            continue
        version = r.get("version")
        if not version or version[1]//1_000_000 < now-DAY:
            continue
        key = sha256((agent+"\0"+uid).encode()).hexdigest()[:32]
        if key not in latest or latest[key]["version"][1] < version[1]:
            latest[key] = r
    by_agent = {"codex": {}, "dsh": {}}
    for key, r in latest.items():
        try:
            samples, messages = scan(r["agent"], r["path"], tuple(r["version"]))
        except (SourceUnavailable, OSError, ValueError, TypeError, OverflowError):
            continue
        rate = aggregate((
            aggregate(dict(output=n, elapsedMs=ms, turns=1)
                      for end, n, ms in samples if now-DAY < end <= now),
            aggregate(dict(textOutput=n, textMs=ms, messages=1)
                      for end, n, ms in messages if now-DAY < end <= now),
        ))
        if rate:
            if r["agent"] == "codex" and r["path"].suffix == ".jsonl" and r["version"][0] > MAX_SCAN:
                rate["tailOnly"] = 1
            by_agent[r["agent"]][key] = rate
    return by_agent
