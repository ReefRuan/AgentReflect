"""Read-only handoff from declared tasks and matching writer fingerprints."""

def predecessors(tasks, task):
    """Latest evidence per prerequisite. Live overview only, never historical playback."""
    result = []
    for key in task.get("after", []):
        prior = tasks.get(key)
        if prior:
            event = next((e for e in reversed(prior["events"]) if e.get("evidence")), None)
            result.append(dict(id=key, title=prior["title"], rev=event["rev"] if event else 0,
                               evidence=event["evidence"] if event else None, log=prior["log"]))
    return result


def project_handoff(data, snapshot, session=None):
    if not data.get("local") or not data.get("project"):
        return None
    rows = {s["id"]: s for s in data["sessions"]}
    tasks = {t["id"]: t for t in snapshot["tasks"]}
    matches = {}
    for key, task in tasks.items():
        for event in task["events"]:
            ref = event.get("writerRef") or ""
            if len(ref) == 64 and ref[:32] in rows:
                matches.setdefault(key, []).append((ref[:32], event))

    # A matching source only tells us where a command was recorded.
    # Include unstarted successors as follow-up work, never as session writes.
    related = {key for key, pairs in matches.items() if any(s == session for s, _ in pairs)}
    result = []
    recent = {}
    for key, task in tasks.items():
        follow = session and key not in related and related.intersection(task["after"])
        if session and key not in related and not follow:
            continue
        for sid, event in matches.get(key, []):
            if sid not in recent or recent[sid]["time"] <= event["time"]:
                recent[sid] = dict(time=event["time"], id=key, title=task["title"],
                                   rev=event["rev"], action=event["action"])
        latest = next((e for e in reversed(task["events"]) if e.get("evidence")), None)
        card = {k:task[k] for k in ("id","title","state","stage","owner","rev","log","issue","needs","waits","next")}
        card.update(relation="follow" if follow else "writer" if session else "project",
                    prior=predecessors(tasks, task),
                    evidence=latest["evidence"] if latest else None,
                    evidenceRev=latest["rev"] if latest else None,
                    time=task["events"][-1]["time"] if task["events"] else None,
                    artifacts=task["artifactStatus"],
                    writers=list(dict.fromkeys(s for s, _ in matches.get(key, []))),
                    recorded=[e["rev"] for s,e in matches.get(key, []) if s==session])
        result.append(card)
    result.sort(key=lambda c:c["time"] or "", reverse=True)
    result.sort(key=lambda c:["ready","working","blocked","waiting","done"].index(c["state"]))
    return dict(tasks=result, recent=recent if not session else {}, observedAt=snapshot["observedAt"])
