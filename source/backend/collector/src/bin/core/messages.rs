//! An index of candidate byte ranges, never message contents. A file change
//! invalidates the whole prefix. Only the caller can supply an open source.
use super::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

const LINE: usize = 1024 * 1024;
const MAX_MESSAGES: usize = 20_000;
const MAX_CHARS: usize = 2_000_000;
type Span = (u64, u64, usize);

pub(super) fn identity(file: &File) -> Result<(String, u64)> {
    let m = file.metadata()?;
    if !m.is_file() {
        return Err("expected a regular source".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        Ok((
            format!(
                "win-v1:{:?}:{}:{}:{}",
                win_local::id(file)?,
                m.len(),
                m.creation_time(),
                m.last_write_time()
            ),
            m.len(),
        ))
    }
    #[cfg(unix)]
    Ok((
        format!(
            "v2:{}:{}:{}:{}:{}:{}:{}",
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec()
        ),
        m.len(),
    ))
}

fn candidate(raw: &[u8]) -> bool {
    let contains = |needle: &[u8]| raw.windows(needle.len()).any(|v| v == needle);
    contains(b"item_completed") && (contains(b"UserMessage") || contains(b"AgentMessage"))
}

fn scan(file: &mut File, limit: u64, size: u64) -> Result<(Vec<Span>, bool)> {
    let mut input = BufReader::new(file.take(limit));
    let mut buf = Vec::new();
    let mut spans = Vec::new();
    let mut partial = size > limit;
    let (mut pos, mut line) = (0, 0);
    loop {
        buf.clear();
        let mut len = input
            .by_ref()
            .take(LINE as u64)
            .read_until(b'\n', &mut buf)?;
        if len == 0 {
            break;
        }
        line += 1;
        if len == LINE && !buf.ends_with(b"\n") {
            // Skip oversized lines in bounded space, keeping the original line number.
            // Match the Python reader even if a marker spans two chunks.
            let mut has_item = false;
            let mut has_role = false;
            loop {
                let contains = |key: &[u8]| buf.windows(key.len()).any(|w| w == key);
                has_item |= contains(b"item_completed");
                has_role |= contains(b"UserMessage") || contains(b"AgentMessage");
                if buf.ends_with(b"\n") {
                    break;
                }
                buf.drain(..buf.len().saturating_sub(b"item_completed".len() - 1));
                let count = input
                    .by_ref()
                    .take(LINE as u64)
                    .read_until(b'\n', &mut buf)?;
                len += count;
                if count == 0 {
                    break;
                }
            }
            partial |= has_item && has_role;
        } else if !buf.ends_with(b"\n") && partial && pos + len as u64 == limit && limit < size {
            break;
        } else if candidate(&buf) {
            if spans.len() >= MAX_MESSAGES * 2 {
                partial = true;
                break;
            }
            spans.push((line, pos, len));
        }
        pos += len as u64;
    }
    Ok((spans, partial))
}

fn extract(event: &Value, line: u64, remaining: &mut usize, partial: &mut bool) -> Option<Value> {
    let payload = &event["payload"];
    if event["type"] != "event_msg" || payload["type"] != "item_completed" {
        return None;
    }
    let item = &payload["item"];
    let role = match item["type"].as_str() {
        Some("UserMessage") => "user",
        Some("AgentMessage") => "assistant",
        Some(_) => return None,
        None => {
            *partial = true;
            return None;
        }
    };
    let Some(parts) = item["content"].as_array() else {
        *partial = true;
        return None;
    };
    let mut text = String::new();
    for part in parts {
        if !matches!(part["type"].as_str(), Some("text" | "Text")) {
            continue;
        }
        if let Some(value) = part["text"].as_str() {
            text.push_str(value)
        } else {
            *partial = true
        }
    }
    if text.is_empty() {
        return None;
    }
    if let Some((end, _)) = text.char_indices().nth(*remaining) {
        text.truncate(end);
        *partial = true;
    }
    *remaining -= text.chars().count();
    if text.is_empty() {
        return None;
    }
    let stamp = &event["timestamp"];
    let time = stamp.as_str().filter(|s| s.len() <= 256);
    if time.is_none() && !stamp.is_null() {
        *partial = true;
    }
    Some(json!({"line":line,"role":role,"text":text,"time":time}))
}

pub(super) fn read(db: &Connection, session: &str, limit: u64) -> Result<Value> {
    if session.len() != 32
        || !session.bytes().all(|b| b.is_ascii_hexdigit())
        || !(1..=1 << 30).contains(&limit)
    {
        return Err("invalid message request".into());
    }
    let mut file = super::source_handle()?;
    file.seek(SeekFrom::Start(0))?;
    let (tag, size) = identity(&file)?;
    let cached:Option<(String,bool)>=db.query_row(
        "SELECT offsets,partial FROM message_offsets WHERE session=?1 AND scan_bytes=?2 AND fingerprint=?3",
        params![session,limit as i64,tag],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let hit = cached.is_some();
    let (spans, incomplete): (Vec<Span>, bool) = match cached {
        Some((data, partial)) => (serde_json::from_str(&data)?, partial),
        None => scan(&mut file, limit, size)?,
    };
    let mut partial = incomplete;
    let mut messages = Vec::new();
    let mut remaining = MAX_CHARS;
    let mut stream = BufReader::new(file);
    for &(line, pos, len) in &spans {
        if len > LINE || pos.saturating_add(len as u64) > limit {
            return Err("invalid range".into());
        }
        stream.seek(SeekFrom::Start(pos))?;
        let mut raw = vec![0; len];
        stream.read_exact(&mut raw)?;
        let raw = raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&raw);
        let Ok(event) = serde_json::from_slice::<Value>(raw) else {
            partial = true;
            continue;
        };
        if let Some(message) = extract(&event, line, &mut remaining, &mut partial) {
            if messages.len() == MAX_MESSAGES {
                partial = true;
                break;
            }
            messages.push(message);
        }
        if remaining == 0 && partial {
            break;
        }
    }
    if identity(stream.get_ref())?.0 != tag {
        return Err("source changed during read".into());
    }
    if !hit {
        db.execute(
            "INSERT OR REPLACE INTO message_offsets VALUES (?1,?2,?3,?4,?5)",
            params![
                session,
                limit as i64,
                tag,
                serde_json::to_string(&spans)?,
                incomplete
            ],
        )?;
    }
    Ok(json!({"messages":messages,"partial":partial,"cache_hit":hit}))
}
