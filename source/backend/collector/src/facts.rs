use serde_json::Value;

#[derive(Debug, Default)]
pub(crate) struct Fact {
    pub(crate) phase: &'static str,
    pub(crate) tool: Option<String>,
    pub(crate) call_id: Option<String>,
    pub(crate) outcome: Option<&'static str>,
    pub(crate) time_ms: Option<i64>,
}

pub(crate) fn extract(source: &str, record: &serde_json::Value) -> Fact {
    let mut fact = Fact {
        phase: "other",
        ..Fact::default()
    };
    fact.time_ms = record
        .get("timestamp")
        .and_then(parse_timestamp)
        .or_else(|| record.get("ts").and_then(parse_ts))
        .or_else(|| {
            if source != "dsh" {
                return None;
            }
            if record["type"] == "session" {
                if let Some(ms) = record.get("createdAt").and_then(parse_timestamp) {
                    return Some(ms);
                }
            }
            record.get("time").and_then(parse_timestamp)
        });
    match source {
        "codex" => extract_codex(record, &mut fact),
        "dsh" => extract_dsh(record, &mut fact),
        _ => {}
    }
    fact
}

fn extract_codex(record: &Value, fact: &mut Fact) {
    let kind = record.get("type").and_then(Value::as_str);
    let payload = record.get("payload").and_then(Value::as_object);
    if kind == Some("event_msg") {
        if payload
            .and_then(|payload| payload.get("type"))
            .and_then(Value::as_str)
            == Some("error")
        {
            fact.outcome = Some("failed");
        }
        return;
    }
    if kind != Some("response_item") {
        return;
    }
    let Some(payload) = payload else {
        return;
    };
    match payload.get("type").and_then(Value::as_str) {
        Some("message") => match payload.get("role").and_then(Value::as_str) {
            Some("user") => fact.phase = "user",
            Some("assistant") => fact.phase = "assistant",
            _ => {}
        },
        Some(item @ ("function_call" | "custom_tool_call" | "local_shell_call")) => {
            fact.phase = "call";
            fact.tool = codex_tool(payload, item);
            fact.call_id = non_empty_string(payload.get("call_id"));
        }
        Some("function_call_output" | "custom_tool_call_output") => {
            fact.phase = "result";
            fact.tool = non_empty_string(payload.get("name"));
            fact.call_id = non_empty_string(payload.get("call_id"));
        }
        _ => {}
    }
}

fn codex_tool(payload: &serde_json::Map<String, Value>, item: &str) -> Option<String> {
    match payload.get("name") {
        Some(value) if json_truthy(value) => value
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_string),
        _ if item == "local_shell_call" => Some("shell".to_string()),
        _ => None,
    }
}

fn extract_dsh(record: &Value, fact: &mut Fact) {
    let kind = record.get("type").and_then(Value::as_str);
    let data = record.get("data").and_then(Value::as_object);
    match kind {
        Some("user/message") => fact.phase = "user",
        Some("assistant/message") => fact.phase = "assistant",
        Some("tool/call") => {
            fact.phase = "call";
            if let Some(data) = data {
                fact.tool = non_empty_string(data.get("name"));
                fact.call_id = non_empty_string(data.get("callId"));
            }
        }
        Some("tool/result") => {
            fact.phase = "result";
            if let Some(data) = data {
                let message = data.get("message").and_then(Value::as_object);
                fact.tool = py_or(data.get("name"), message.and_then(|m| m.get("name")))
                    .and_then(Value::as_str)
                    .filter(|text| !text.is_empty())
                    .map(str::to_string);
                fact.call_id = py_or(
                    data.get("callId"),
                    message.and_then(|m| m.get("toolCallId")),
                )
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
                .map(str::to_string);
                fact.outcome = if let Some(error) = data.get("error") {
                    Some(if json_truthy(error) { "failed" } else { "ok" })
                } else {
                    message
                        .and_then(|m| m.get("isError"))
                        .and_then(Value::as_bool)
                        .map(|flag| if flag { "failed" } else { "ok" })
                };
            }
        }
        Some("turn/error") => fact.outcome = Some("failed"),
        _ => {}
    }
}

fn non_empty_string(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn json_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().map(|n| n != 0.0).unwrap_or(true),
        Value::String(text) => !text.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(map) => !map.is_empty(),
    }
}

fn py_or<'a>(first: Option<&'a Value>, second: Option<&'a Value>) -> Option<&'a Value> {
    match first {
        Some(value) if json_truthy(value) => Some(value),
        _ => second,
    }
}

// All integer fields are Unix milliseconds, including small values. Do not
// infer seconds from digit count. Match the SQLite unixepoch range used for
// UTC buckets in Master, even after applying a textual timezone offset.
fn sqlite_ms(ms: &i64) -> bool {
    (-210_866_760_000_000..=253_402_300_799_999).contains(ms)
}

pub(crate) fn parse_timestamp(value: &Value) -> Option<i64> {
    match value {
        Value::String(text) => parse_rfc3339_ms(text).filter(sqlite_ms),
        _ => parse_ts(value),
    }
}

fn parse_ts(value: &Value) -> Option<i64> {
    value.as_i64().filter(sqlite_ms)
}

fn parse_rfc3339_ms(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    let year = parse_digits(&bytes[0..4])? as i64;
    if bytes[4] != b'-' {
        return None;
    }
    let month = parse_digits(&bytes[5..7])? as i64;
    if bytes[7] != b'-' {
        return None;
    }
    let day = parse_digits(&bytes[8..10])? as i64;
    if !matches!(bytes[10], b'T' | b't' | b' ') {
        return None;
    }
    let hour = parse_digits(&bytes[11..13])? as i64;
    if bytes[13] != b':' {
        return None;
    }
    let minute = parse_digits(&bytes[14..16])? as i64;
    if bytes[16] != b':' {
        return None;
    }
    let second = parse_digits(&bytes[17..19])? as i64;
    let mut pos = 19;
    let mut millis = 0i64;
    if pos < bytes.len() && bytes[pos] == b'.' {
        pos += 1;
        let start = pos;
        while pos < bytes.len() && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos == start {
            return None;
        }
        let mut scale = 100i64;
        for &digit in bytes[start..pos].iter().take(3) {
            millis += i64::from(digit - b'0') * scale;
            scale /= 10;
        }
    }
    if pos >= bytes.len() {
        return None;
    }
    let offset_ms = match bytes[pos] {
        b'Z' | b'z' => {
            pos += 1;
            0
        }
        sign @ (b'+' | b'-') => {
            if bytes.len() != pos + 6 {
                return None;
            }
            let offset_hour = parse_digits(&bytes[pos + 1..pos + 3])? as i64;
            if bytes[pos + 3] != b':' {
                return None;
            }
            let offset_minute = parse_digits(&bytes[pos + 4..pos + 6])? as i64;
            if offset_hour > 23 || offset_minute > 59 {
                return None;
            }
            pos += 6;
            let sign = if sign == b'+' { 1 } else { -1 };
            sign * ((offset_hour * 60 + offset_minute) * 60 * 1000)
        }
        _ => return None,
    };
    if pos != bytes.len() {
        return None;
    }
    if year == 0
        || !(1..=12).contains(&month)
        || day < 1
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let local_ms = (((days * 24 + hour) * 60 + minute) * 60 + second) * 1000 + millis;
    Some(local_ms - offset_ms)
}

fn parse_digits(bytes: &[u8]) -> Option<u32> {
    let mut value = 0u32;
    for &byte in bytes {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value * 10 + u32::from(byte - b'0');
    }
    Some(value)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => 0,
    }
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn extract_value(source: &str, value: Value) -> Fact {
        extract(source, &value)
    }

    #[test]
    fn codex_tool_calls_and_outputs_map_to_call_and_result() {
        let call = extract_value(
            "codex",
            json!({
                "timestamp": "2026-12-01T10:00:00Z",
                "type": "response_item",
                "payload": {
                    "type": "function_call",
                    "name": "shell",
                    "call_id": "call-1",
                    "arguments": "{\"secret\":\"never read\"}"
                }
            }),
        );
        assert_eq!(call.phase, "call");
        assert_eq!(call.tool.as_deref(), Some("shell"));
        assert_eq!(call.call_id.as_deref(), Some("call-1"));
        assert_eq!(call.outcome, None);
        assert_eq!(call.time_ms, Some(1_796_119_200_000));

        let custom = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {
                    "type": "custom_tool_call",
                    "name": "apply_patch",
                    "call_id": "call-2",
                    "input": "secret patch"
                }
            }),
        );
        assert_eq!(custom.phase, "call");
        assert_eq!(custom.tool.as_deref(), Some("apply_patch"));
        assert_eq!(custom.call_id.as_deref(), Some("call-2"));
        assert_eq!(custom.outcome, None);

        let shell = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {
                    "type": "local_shell_call",
                    "call_id": "call-shell",
                    "action": "secret"
                }
            }),
        );
        assert_eq!(shell.phase, "call");
        assert_eq!(shell.tool.as_deref(), Some("shell"));
        assert_eq!(shell.call_id.as_deref(), Some("call-shell"));

        let output = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {
                    "type": "function_call_output",
                    "call_id": "call-1",
                    "output": "secret output"
                }
            }),
        );
        assert_eq!(output.phase, "result");
        assert_eq!(output.tool, None);
        assert_eq!(output.call_id.as_deref(), Some("call-1"));
        assert_eq!(output.outcome, None);

        let custom_output = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {
                    "type": "custom_tool_call_output",
                    "name": "apply_patch",
                    "call_id": "call-2",
                    "output": "secret output"
                }
            }),
        );
        assert_eq!(custom_output.phase, "result");
        assert_eq!(custom_output.tool.as_deref(), Some("apply_patch"));
        assert_eq!(custom_output.call_id.as_deref(), Some("call-2"));
        assert_eq!(custom_output.outcome, None);
    }

    #[test]
    fn dsh_tool_call_and_result_metadata_and_outcomes_follow_sources_py() {
        let call = extract_value(
            "dsh",
            json!({
                "type": "tool/call",
                "ts": 1_796_119_200_000_i64,
                "data": {
                    "name": "bash",
                    "callId": "dsh-1",
                    "arguments": {"command": "secret"}
                }
            }),
        );
        assert_eq!(call.phase, "call");
        assert_eq!(call.tool.as_deref(), Some("bash"));
        assert_eq!(call.call_id.as_deref(), Some("dsh-1"));
        assert_eq!(call.outcome, None);
        assert_eq!(call.time_ms, Some(1_796_119_200_000));

        let ok_result = extract_value(
            "dsh",
            json!({
                "type": "tool/result",
                "timestamp": 1_796_119_200_100_i64,
                "data": {
                    "name": "bash",
                    "callId": "dsh-1",
                    "error": false,
                    "output": "secret"
                }
            }),
        );
        assert_eq!(ok_result.phase, "result");
        assert_eq!(ok_result.tool.as_deref(), Some("bash"));
        assert_eq!(ok_result.call_id.as_deref(), Some("dsh-1"));
        assert_eq!(ok_result.outcome, Some("ok"));
        assert_eq!(ok_result.time_ms, Some(1_796_119_200_100));

        let failed_error = extract_value(
            "dsh",
            json!({
                "type": "tool/result",
                "data": {"name": "bash", "error": "boom", "callId": "dsh-2"}
            }),
        );
        assert_eq!(failed_error.outcome, Some("failed"));

        let null_error = extract_value(
            "dsh",
            json!({
                "type": "tool/result",
                "data": {"name": "bash", "error": null}
            }),
        );
        assert_eq!(null_error.outcome, Some("ok"));

        let message_failed = extract_value(
            "dsh",
            json!({
                "type": "tool/result",
                "data": {
                    "message": {"name": "read", "toolCallId": "dsh-3", "isError": true},
                    "output": "secret"
                }
            }),
        );
        assert_eq!(message_failed.phase, "result");
        assert_eq!(message_failed.tool.as_deref(), Some("read"));
        assert_eq!(message_failed.call_id.as_deref(), Some("dsh-3"));
        assert_eq!(message_failed.outcome, Some("failed"));

        let message_ok = extract_value(
            "dsh",
            json!({
                "type": "tool/result",
                "data": {"message": {"isError": false}}
            }),
        );
        assert_eq!(message_ok.outcome, Some("ok"));

        let unknown = extract_value(
            "dsh",
            json!({
                "type": "tool/result",
                "data": {"message": {"isError": null}, "output": "secret"}
            }),
        );
        assert_eq!(unknown.phase, "result");
        assert_eq!(unknown.tool, None);
        assert_eq!(unknown.call_id, None);
        assert_eq!(unknown.outcome, None);

        let empty_error =
            extract_value("dsh", json!({"type": "tool/result", "data": {"error": ""}}));
        assert_eq!(empty_error.outcome, Some("ok"));

        let non_bool_flag = extract_value(
            "dsh",
            json!({"type": "tool/result", "data": {"message": {"isError": 1}}}),
        );
        assert_eq!(non_bool_flag.outcome, None);
    }

    #[test]
    fn message_phases_error_events_and_other_records() {
        let codex_user = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {"type": "message", "role": "user", "content": "secret"}
            }),
        );
        assert_eq!(codex_user.phase, "user");
        assert_eq!(codex_user.tool, None);
        assert_eq!(codex_user.outcome, None);

        let codex_assistant = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {"type": "message", "role": "assistant", "content": "secret"}
            }),
        );
        assert_eq!(codex_assistant.phase, "assistant");

        let codex_system = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {"type": "message", "role": "system", "content": "secret"}
            }),
        );
        assert_eq!(codex_system.phase, "other");

        let dsh_user = extract_value(
            "dsh",
            json!({
                "type": "user/message",
                "data": {"message": {"content": "secret"}}
            }),
        );
        assert_eq!(dsh_user.phase, "user");

        let dsh_assistant = extract_value(
            "dsh",
            json!({
                "type": "assistant/message",
                "data": {"message": {"content": "secret"}}
            }),
        );
        assert_eq!(dsh_assistant.phase, "assistant");

        let codex_error = extract_value(
            "codex",
            json!({
                "type": "event_msg",
                "payload": {"type": "error", "message": "secret"}
            }),
        );
        assert_eq!(codex_error.phase, "other");
        assert_eq!(codex_error.outcome, Some("failed"));

        let dsh_turn_error = extract_value(
            "dsh",
            json!({"type": "turn/error", "data": {"message": "secret"}}),
        );
        assert_eq!(dsh_turn_error.phase, "other");
        assert_eq!(dsh_turn_error.outcome, Some("failed"));

        let other_source = extract_value("cursor", json!({"type": "tool/call", "timestamp": 42}));
        assert_eq!(other_source.phase, "other");
        assert_eq!(other_source.tool, None);
        assert_eq!(other_source.time_ms, Some(42));

        let unknown_record = extract_value("dsh", json!({"type": "turn/start", "data": {}}));
        assert_eq!(unknown_record.phase, "other");
        assert_eq!(unknown_record.outcome, None);
    }

    #[test]
    fn malformed_shapes_leave_unknown_fields_empty() {
        let non_object_payload = extract_value(
            "codex",
            json!({"type": "response_item", "payload": "secret"}),
        );
        assert_eq!(non_object_payload.phase, "other");
        assert_eq!(non_object_payload.tool, None);
        assert_eq!(non_object_payload.call_id, None);

        let bad_types = extract_value(
            "codex",
            json!({
                "type": "response_item",
                "payload": {"type": "function_call", "name": 7, "call_id": true}
            }),
        );
        assert_eq!(bad_types.phase, "call");
        assert_eq!(bad_types.tool, None);
        assert_eq!(bad_types.call_id, None);

        let non_object_data =
            extract_value("dsh", json!({"type": "tool/call", "data": ["secret"]}));
        assert_eq!(non_object_data.phase, "call");
        assert_eq!(non_object_data.tool, None);
        assert_eq!(non_object_data.call_id, None);

        let truthy_non_string_name = extract_value(
            "dsh",
            json!({
                "type": "tool/result",
                "data": {"name": 7, "message": {"name": "read", "toolCallId": 9}}
            }),
        );
        assert_eq!(truthy_non_string_name.phase, "result");
        assert_eq!(truthy_non_string_name.tool, None);
        assert_eq!(truthy_non_string_name.call_id, None);
        assert_eq!(truthy_non_string_name.outcome, None);
    }

    #[test]
    fn timestamp_range_and_dsh_header_fallbacks() {
        for ms in [
            i64::MIN,
            -210_866_760_000_001,
            253_402_300_800_000,
            i64::MAX,
        ] {
            assert_eq!(parse_timestamp(&json!(ms)), None);
            assert_eq!(parse_ts(&json!(ms)), None);
        }
        for ms in [
            -210_866_760_000_000_i64,
            -1,
            1_796_119_200,
            253_402_300_799_999,
        ] {
            assert_eq!(parse_timestamp(&json!(ms)), Some(ms));
        }
        assert_eq!(parse_timestamp(&json!("9999-12-31T23:59:59-01:00")), None);
        for header in [
            json!({"type":"session","time":31}),
            json!({"type":"session","createdAt":"bad","time":31}),
            json!({"type":"session","createdAt":i64::MAX,"time":31}),
            json!({"type":"session","createdAt":31,"time":32}),
            json!({"type":"session","timestamp":31,"createdAt":32,"time":33}),
            json!({"type":"session","ts":31,"createdAt":32,"time":33}),
        ] {
            assert_eq!(extract_value("dsh", header).time_ms, Some(31));
        }
        assert_eq!(
            extract_value("codex", json!({"type":"session","time":31})).time_ms,
            None
        );
    }

    #[test]
    fn timestamp_and_ts_parse_only_explicit_time_values() {
        let utc = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "2026-12-01T10:00:00Z"}),
        );
        assert_eq!(utc.time_ms, Some(1_796_119_200_000));

        let offset_plus = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "2026-12-01T18:00:00+08:00"}),
        );
        assert_eq!(offset_plus.time_ms, Some(1_796_119_200_000));

        let offset_minus = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "2026-12-01T04:30:00-05:30"}),
        );
        assert_eq!(offset_minus.time_ms, Some(1_796_119_200_000));

        let fraction = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "2026-12-01T10:00:00.123456Z"}),
        );
        assert_eq!(fraction.time_ms, Some(1_796_119_200_123));

        let integer_timestamp = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": 1_796_119_200_000_i64}),
        );
        assert_eq!(integer_timestamp.time_ms, Some(1_796_119_200_000));

        let ts_fallback = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "bad", "ts": 1_796_119_200_999_i64}),
        );
        assert_eq!(ts_fallback.time_ms, Some(1_796_119_200_999));

        for event in [
            json!({"type":"session","createdAt":"2026-12-01T10:00:00Z"}),
            json!({"type":"tool/call","time":"2026-12-01T10:00:00Z"}),
        ] {
            assert_eq!(extract_value("dsh", event).time_ms, Some(1_796_119_200_000));
        }
        // POSIX milliseconds do not uniquely represent a leap second.
        assert_eq!(parse_timestamp(&json!("2016-12-31T23:59:60Z")), None);
        let no_timezone = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "2026-12-01T10:00:00"}),
        );
        assert_eq!(no_timezone.time_ms, None);

        let invalid_day = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "2026-02-30T10:00:00Z"}),
        );
        assert_eq!(invalid_day.time_ms, None);

        let leap_day = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": "2024-02-29T00:00:00Z"}),
        );
        assert_eq!(leap_day.time_ms, Some(1_709_164_800_000));

        let float_value = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": 1.5, "ts": 1.5}),
        );
        assert_eq!(float_value.time_ms, None);

        let bool_value = extract_value(
            "dsh",
            json!({"type": "user/message", "timestamp": true, "ts": true}),
        );
        assert_eq!(bool_value.time_ms, None);

        let string_ts = extract_value(
            "dsh",
            json!({"type": "user/message", "ts": "2026-12-01T10:00:00Z"}),
        );
        assert_eq!(string_ts.time_ms, None);
    }
}
