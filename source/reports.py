"""Build evidence-backed reports from normalized records."""

from collections import Counter
from datetime import datetime


def reference(event):
    return {key: event.get(key) for key in ("line", "stamp", "kind", "time", "label")}


class SessionReport:
    def __init__(self):
        self.usage = None
        self.models = {}
        self.context = []
        self.failures = []
        self.tools = Counter()
        self.repeated = Counter()
        self.previous_call = None
        self.explicit_outcomes = Counter()
        self.first = self.last = None

    def add(self, event):
        kind = event["kind"]
        if stamp := event["time"]:
            self.first = min(self.first, stamp) if self.first else stamp
            self.last = max(self.last, stamp) if self.last else stamp
        if event.get("usage") is not None:
            self.usage = {**event["usage"], "evidence": reference(event)}
        if model := event.get("model"):
            self.models.setdefault(model, reference(event))
        if kind in ("context", "compaction") and len(self.context) < 24:
            self.context.append(reference(event))
        if kind == "tool_output" and event.get("outcome"):
            self.explicit_outcomes[event["outcome"]] += 1
        if event.get("outcome") == "failed" and len(self.failures) < 24:
            self.failures.append(reference(event))
        if kind == "tool_input" and (name := event["label"]):
            self.tools[name] += 1
            current = (name, event["text"])
            if current == self.previous_call:
                self.repeated[name] += 1
            self.previous_call = current

    def result(self):
        duration = None
        if self.last and self.first:
            duration = max(0, round((datetime.fromisoformat(self.last) - datetime.fromisoformat(self.first)).total_seconds()))
        return {"usage": self.usage, "models": self.models, "context": self.context, "failures": self.failures,
                "tools": self.tools.most_common(12), "toolCount": sum(self.tools.values()), "repeated": self.repeated.most_common(12),
                "explicitOutcomes": dict(self.explicit_outcomes), "observedSpan": duration}
