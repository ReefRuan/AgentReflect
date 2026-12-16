"""Translate source records without exposing opaque model or account metadata."""

import hashlib
import json
import re
from datetime import datetime, timezone


def mapping(value):
    return value if isinstance(value, dict) else {}


def time_value(value):
    try:
        if isinstance(value, str):
            result = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if result.tzinfo is None:
                return None
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            result = datetime.fromtimestamp(value / (1000 if abs(value) > 10**11 else 1), timezone.utc)
        else:
            return None
        return result.astimezone(timezone.utc).isoformat(timespec="milliseconds")
    except (ValueError, OSError, OverflowError):
        return None


def body_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(part for item in value if (part := body_text(item)))
    if isinstance(value, dict):
        for name in ("text", "output_text", "input_text", "content"):
            if name in value and (part := body_text(value[name])):
                return part
    return ""


def payload_text(value):
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")) if value is not None else ""


def clean_title(value):
    return re.sub(r"\s+", " ", value).strip()[:180]


def codex_event(record):
    kind = record.get("type")
    payload = mapping(record.get("payload"))
    item = payload.get("type")
    if kind == "response_item":
        if item == "message" and payload.get("role") in ("user", "assistant"):
            body = body_text(payload.get("content"))
            if body.startswith(("# AGENTS.md instructions", "<environment_context>", "<permissions instructions>")):
                return "context", "已记录的工作环境或项目指令", body, None
            if body.startswith("<user_shell_command>"):
                return "context", "用户执行的命令记录", body, None
            return payload["role"], None, body, None
        if item in ("function_call", "custom_tool_call", "local_shell_call"):
            value = payload.get("arguments", payload.get("input", payload.get("action")))
            return "tool_input", payload.get("name") or ("shell" if item == "local_shell_call" else None), payload_text(value), payload.get("call_id")
        if item in ("function_call_output", "custom_tool_call_output"):
            return "tool_output", payload.get("name"), payload_text(payload.get("output")), payload.get("call_id")
        if item == "message" and payload.get("role") in ("system", "developer"):
            return "context", "来源记录的 " + payload["role"] + " 消息", body_text(payload.get("content")), None
        if item == "additional_tools":
            return "context", "工具定义记录", payload_text(payload.get("tools")), None
        if item == "reasoning":
            return "reasoning", None, body_text(payload.get("summary")), None
    if kind == "turn_context":
        return "context", "轮次配置", payload_text({key: payload[key] for key in ("model", "cwd", "turn_id", "effort") if key in payload}), None
    if kind == "event_msg" and item == "token_count":
        usage = usage_observation("codex", record)
        if usage:
            return "usage", "累计用量", payload_text(usage), None
    if kind == "compacted":
        return "compaction", None, body_text(payload.get("message")), None
    if kind == "event_msg" and item in ("task_started", "turn_started", "task_complete", "turn_complete", "turn_aborted", "error"):
        names = {"task_started": "任务开始", "turn_started": "轮次开始", "task_complete": "任务完成",
                 "turn_complete": "轮次结束", "turn_aborted": "轮次中断", "error": "错误"}
        return "milestone", names[item], body_text(payload.get("message")), None
    return None


def dsh_event(record):
    kind = record.get("type")
    data = mapping(record.get("data"))
    msg = mapping(data.get("message"))
    if kind in ("user/message", "assistant/message"):
        return kind.split("/")[0], None, body_text(msg.get("content", data.get("content"))), None
    if kind == "system/message":
        body = body_text(msg.get("content", data.get("content")))
        return "context", "来源记录的系统消息", body, None
    if kind == "tool/call":
        return "tool_input", data.get("name"), payload_text(data.get("arguments", data.get("input"))), data.get("callId")
    if kind == "tool/result":
        content = data.get("output", msg.get("content", data.get("message", data.get("error"))))
        return "tool_output", data.get("name") or msg.get("name"), body_text(content) or payload_text(content), data.get("callId") or msg.get("toolCallId")
    if kind in ("turn/start", "turn/end", "turn/error", "session/end"):
        names = {"turn/start": "轮次开始", "turn/end": "轮次结束", "turn/error": "轮次错误", "session/end": "会话结束"}
        return "milestone", names[kind], body_text(data.get("message")), None
    return None


def unsigned(value):
    return value if type(value) is int and value >= 0 else None


def usage_observation(agent, record):
    payload = mapping(record.get("payload"))
    data = mapping(record.get("data"))
    if agent == "codex" and record.get("type") == "event_msg" and payload.get("type") == "token_count":
        raw = mapping(mapping(payload.get("info")).get("total_token_usage"))
        keys = ("input_tokens", "cached_input_tokens", "output_tokens", "total_tokens")
    elif agent == "dsh" and record.get("type") == "assistant/message":
        raw = mapping(data.get("usage"))
        keys = ("inputTokens", "cacheReadTokens", "outputTokens", "totalTokens")
    else:
        return None
    input_tokens, cached, output, total = (unsigned(raw.get(key)) for key in keys)
    if not any(value is not None for value in (input_tokens, cached, output, total)):
        return None
    if agent == "dsh" and input_tokens is not None:
        input_tokens = input_tokens + cached if cached is not None else None
    return {"input": input_tokens, "cached": cached, "output": output, "total": total}


def model_observation(agent, record):
    if agent == "codex" and record.get("type") == "turn_context":
        model = mapping(record.get("payload")).get("model")
    elif agent == "dsh" and record.get("type") == "assistant/message":
        data = mapping(record.get("data"))
        model = data.get("model") or mapping(data.get("message")).get("model")
    else:
        return None
    return model if isinstance(model, str) and model else None


def event_outcome(agent, record):
    payload = mapping(record.get("payload"))
    data = mapping(record.get("data"))
    if agent == "dsh" and record.get("type") == "tool/result":
        if "error" in data:
            return "failed" if data["error"] else "ok"
        flag = mapping(data.get("message")).get("isError")
        return ("failed" if flag else "ok") if isinstance(flag, bool) else None
    if agent == "codex" and payload.get("type") == "error" and record.get("type") == "event_msg":
        return "failed"
    if agent == "dsh" and record.get("type") == "turn/error":
        return "failed"
    return None


class Connector:
    def __init__(self, agent, name, sources, event, executables):
        self.agent = agent
        self.name = name
        self.sources = sources
        self.event = event
        self.executables = executables

    def header(self, record):
        if self.agent == "codex" and record.get("type") == "session_meta":
            data = mapping(record.get("payload"))
            parent = data.get("parent_thread_id")
            source = mapping(data.get("source"))
            if not parent:
                parent = mapping(mapping(source.get("subagent")).get("thread_spawn")).get("parent_thread_id")
            return data.get("id") or data.get("session_id"), data.get("cwd"), time_value(data.get("timestamp") or record.get("timestamp")), parent
        if self.agent == "dsh" and record.get("type") == "session":
            data = mapping(record.get("data"))
            return record.get("id") or data.get("id"), record.get("cwd") or data.get("cwd"), time_value(record.get("createdAt") or record.get("time")), record.get("parentSession") or data.get("parentSession")
        return None

    def title(self, record):
        if self.agent == "dsh" and record.get("type") == "session/title":
            value = mapping(record.get("data")).get("title")
            return clean_title(value) if isinstance(value, str) else ""
        event = self.event(record)
        return clean_title(event[2]) if event and event[0] == "user" else ""

    def normalized(self, line, record, raw):
        result = self.event(record)
        if not result:
            return None
        kind, label, body, call_id = result
        return {
            "line": line, "kind": kind, "label": label if isinstance(label, str) else None,
            "text": body, "callId": call_id if isinstance(call_id, str) else None,
            "time": time_value(record.get("timestamp", record.get("time"))),
            "usage": usage_observation(self.agent, record),
            "model": model_observation(self.agent, record),
            "outcome": event_outcome(self.agent, record),
            "stamp": hashlib.blake2s(raw, digest_size=12).hexdigest()
        }


def connectors(codex_home, dsh_home):
    return (
        Connector("codex", "Codex", (
            ("sessions", codex_home / "sessions", "rollout-*.jsonl"),
            ("archive", codex_home / "archived_sessions", "rollout-*"),
        ), codex_event, ("codex", "Codex")),
        Connector("dsh", "DeepSeek Harness", (
            ("sessions", dsh_home / "sessions", "session.v4.jsonl*"),
        ), dsh_event, ("dsh", "deepseek-harness")),
    )
