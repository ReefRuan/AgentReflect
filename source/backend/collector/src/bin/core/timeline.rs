//! Bounded, read-only observations from a caller-authorized Codex rollout.
//! A cumulative checkpoint alone never proves when its tokens were spent.
use super::{messages::identity, Result};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read};

const MAX_BYTES: u64 = 128 << 20;
const MAX_LINE: u64 = 1 << 20;
const MAX_EVENTS: usize = 20_000;
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

fn tokens(usage: &Value) -> Option<u64> {
    usage["total_tokens"]
        .as_u64()
        .filter(|n| *n <= MAX_SAFE_INTEGER)
}

pub(super) fn read() -> Result<Value> {
    let file = super::source_handle()?;
    let before = identity(&file)?;
    let mut input = BufReader::new(&file);
    let compressed = input.fill_buf()?.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]);
    let source: Box<dyn Read + '_> = if compressed {
        Box::new(zstd::stream::read::Decoder::with_buffer(input)?)
    } else {
        Box::new(input)
    };
    let mut reader = BufReader::new(source.take(MAX_BYTES));
    let mut buffer = Vec::new();
    let mut events = Vec::new();
    let mut previous: Option<(u64, Option<i64>)> = None;
    let mut watermark = None;
    let mut issues = 0;
    let mut line = 0;
    let mut truncated = !compressed && before.1 > MAX_BYTES;
    loop {
        buffer.clear();
        if reader
            .by_ref()
            .take(MAX_LINE)
            .read_until(b'\n', &mut buffer)?
            == 0
        {
            break;
        }
        line += 1;
        if !buffer.ends_with(b"\n") && buffer.len() == MAX_LINE as usize {
            // Large tool outputs are common. Skip the rest without growing the
            // buffer or assuming there was no checkpoint inside the gap.
            issues += 1;
            previous = None;
            loop {
                buffer.clear();
                if reader
                    .by_ref()
                    .take(MAX_LINE)
                    .read_until(b'\n', &mut buffer)?
                    == 0
                {
                    truncated = true;
                    break;
                }
                if buffer.ends_with(b"\n") {
                    break;
                }
            }
            continue;
        }
        if !buffer.ends_with(b"\n") {
            // Never accept a prefix, including a partially appended last line.
            truncated = true;
            break;
        }
        let Ok(record) = serde_json::from_slice::<Value>(&buffer) else {
            issues += 1;
            previous = None;
            continue;
        };
        let payload = &record["payload"];
        if record["type"] != "event_msg" || payload["type"] != "token_count" {
            continue;
        }
        if events.len() == MAX_EVENTS {
            truncated = true;
            break;
        }
        let info = &payload["info"];
        let total = tokens(&info["total_token_usage"]);
        let last = tokens(&info["last_token_usage"]);
        let time = agentreflect_collector::event_time_ms(&record["timestamp"])
            .filter(|ms| (0..253_402_272_000_000).contains(ms));
        let regressed = time.is_some() && time < watermark;
        watermark = watermark.max(time);
        let boundary = time.filter(|_| !regressed);
        let delta = previous.and_then(|(base, _)| total?.checked_sub(base));
        let kind = match (total, previous, delta) {
            (None, _, _) => "missing_total",
            (_, None, _) => "baseline",
            (_, _, None) => "reset",
            (_, _, Some(0)) => "unchanged",
            _ => "increase",
        };
        if total.is_none() || time.is_none() || regressed || kind == "reset" {
            issues += 1;
        }
        events.push(json!({"line":line, "time_ms":time, "total":total,
            "last_tokens":last, "delta":delta, "kind":kind,
            "time_regressed":regressed, "from_ms":previous.and_then(|(_,t)| t)}));
        previous = total.map(|n| (n, boundary));
    }
    if compressed && reader.get_ref().limit() == 0 {
        truncated = true;
    }
    if identity(&file)? != before {
        return Err("source changed while reading usage".into());
    }
    let state = if truncated || issues > 0 {
        "partial"
    } else if events.is_empty() {
        "missing"
    } else if !events.iter().any(|e| e["delta"].is_number()) {
        "baseline_only"
    } else {
        "ready"
    };
    Ok(
        json!({"state":state, "truncated":truncated, "issues":issues,
        "latest_total":events.iter().rev().find_map(|e| e["total"].as_u64()),"events":events}),
    )
}
