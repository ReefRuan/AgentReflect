use super::*;
use crate::{connection, facts, is_compressed, parse_payload, MAX_LINE_BYTES};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::time::Duration;

mod transport;

const QUEUE_VERSION: i64 = 101;

fn queue(path: &str, write: bool) -> Result<Connection> {
    let flags = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let conn = Connection::open_with_flags(path, flags)?;
    if conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? != QUEUE_VERSION {
        return Err("not a worker queue".into());
    }
    Ok(conn)
}

fn initialize(db: &str, device: &str) -> Result<Connection> {
    let mut conn = connection(Path::new(db))?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? {
        0 if !tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master)", [], |r| {
            r.get::<_, bool>(0)
        })? =>
        {
            tx.execute_batch(
                "
                CREATE TABLE identity(device TEXT PRIMARY KEY);
                CREATE TABLE streams(
                    stream TEXT PRIMARY KEY, project TEXT NOT NULL, source TEXT NOT NULL,
                    origin TEXT UNIQUE NOT NULL, staged INTEGER NOT NULL, acked INTEGER NOT NULL,
                    prefix TEXT NOT NULL, previous TEXT NOT NULL
                );
                CREATE TABLE outbox(
                    id INTEGER PRIMARY KEY, stream TEXT NOT NULL, first INTEGER NOT NULL,
                    last INTEGER NOT NULL, digest TEXT UNIQUE NOT NULL, payload BLOB NOT NULL,
                    UNIQUE(stream,first)
                );",
            )?;
            tx.pragma_update(None, "user_version", QUEUE_VERSION)?;
            tx.execute("INSERT INTO identity VALUES(?)", [device])?;
        }
        QUEUE_VERSION => {
            if tx.query_row("SELECT device FROM identity", [], |r| r.get::<_, String>(0))? != device
            {
                return Err("queue belongs to another device".into());
            }
        }
        _ => return Err("use a dedicated worker queue, separate from the Master database".into()),
    }
    tx.commit()?;
    Ok(conn)
}

struct PendingRange {
    acked: i64,
    staged: i64,
}

// Before appending or starting a delivery, verify that the unacknowledged
// range is covered exactly once. Read metadata only, under one snapshot.
// Individual payloads are still checked at send and ACK time.
fn pending_range(db: &Connection, stream: &str) -> Result<PendingRange> {
    let (staged, acked, previous): (i64, i64, String) = db.query_row(
        "SELECT staged,acked,previous FROM streams WHERE stream=?",
        [stream],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    if !(0..=staged).contains(&acked)
        || staged == i64::MAX
        || (staged == 0 && !previous.is_empty())
        || (staged > 0 && !digest(&previous))
    {
        return Err("invalid queue checkpoint".into());
    }
    let mut ranges =
        db.prepare("SELECT first,last,digest FROM outbox WHERE stream=? ORDER BY first")?;
    let mut rows = ranges.query([stream])?;
    let mut through = acked;
    while let Some(row) = rows.next()? {
        let first: i64 = row.get(0)?;
        let last: i64 = row.get(1)?;
        if first != through + 1
            || last < first
            || last > staged
            || last - first >= ROWS as i64
            || (last == staged && row.get::<_, String>(2)? != previous)
        {
            return Err("inconsistent pending range".into());
        }
        through = last;
    }
    if through != staged {
        return Err("missing pending range".into());
    }
    Ok(PendingRange { acked, staged })
}

// Each stage checks the source prefix, retaining only a hash chain, one input
// line and the next batch in memory. No raw JSON or path enters the queue.
pub(super) fn stage(
    db: &str,
    device: &str,
    project: &str,
    source: &str,
    file: &str,
    limit: i64,
) -> Result<Value> {
    let agent = scope(device, project, source)?;
    let path = Path::new(file);
    if limit <= 0 || is_compressed(path) || !path.is_file() {
        return Err("expected a regular uncompressed JSONL file and positive queue limit".into());
    }
    let file = File::open(path)?;
    let meta = file.metadata()?;
    let mut reader = BufReader::new(file.take(meta.len()));
    let origin = sha256_hex(path.canonicalize()?.as_os_str().as_encoded_bytes());
    let mut conn = initialize(db, device)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut used: i64 = tx.query_row(
        "SELECT coalesce(sum(length(payload)),0) FROM outbox",
        [],
        |r| r.get(0),
    )?;
    let mut line = Vec::new();
    let mut prefix = String::new();
    let mut seq = 0;
    let mut staged = 0;
    let mut checkpoint = String::new();
    let mut batch = Batch {
        version: VERSION,
        extractor: EXTRACTOR_VERSION,
        device: device.into(),
        project: project.into(),
        source: source.into(),
        stream: String::new(),
        first: 1,
        previous: String::new(),
        rows: Vec::new(),
    };
    let mut full = false;
    let mut added = 0;
    loop {
        line.clear();
        reader
            .by_ref()
            .take(MAX_LINE_BYTES as u64 + 2)
            .read_until(b'\n', &mut line)?;
        let complete = line.ends_with(b"\n");
        if !complete && line.len() > MAX_LINE_BYTES {
            return Err("line too long, checkpoint unchanged".into());
        }
        if complete {
            seq += 1;
            let parsed = parse_payload(agent, &line, path)?;
            let record = &parsed.lines[0];
            if seq == 1 {
                let id = parsed
                    .identity
                    .as_deref()
                    .ok_or("first line must identify the session")?;
                batch.stream = sha256_hex(format!("{device}\0{source}\0{id}").as_bytes());
                let inserted = tx.execute(
                    "INSERT OR IGNORE INTO streams VALUES(?,?,?,?,0,0,'','')",
                    params![batch.stream, project, source, origin],
                )?;
                if inserted == 0 {
                    (staged, checkpoint, batch.previous) = tx
                        .query_row(
                            "SELECT staged,prefix,previous FROM streams
                         WHERE stream=? AND project=? AND source=? AND origin=?",
                            params![batch.stream, project, source, origin],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()?
                        .ok_or("source path, session or project changed")?;
                    pending_range(&tx, &batch.stream)?;
                    batch.first = staged + 1;
                }
            } else if parsed.identity.is_some() {
                return Err("second session header, start a separate stream".into());
            }
            prefix = sha256_hex(format!("{prefix}{}", record.hash).as_bytes());
            if seq <= staged {
                if seq == staged && prefix != checkpoint {
                    return Err("source prefix was rewritten".into());
                }
                continue;
            }
            let fact = match record.raw {
                Some(raw) => facts::extract(source, &serde_json::from_str(raw)?),
                None => facts::Fact {
                    phase: "invalid",
                    ..Default::default()
                },
            };
            batch.rows.push(Observation {
                hash: record.hash.clone(),
                phase: fact.phase.into(),
                time_ms: fact.time_ms,
                tool: fact.tool,
                call_id: fact
                    .call_id
                    .map(|id| sha256_hex(format!("{}\0{id}", batch.stream).as_bytes())),
                outcome: fact.outcome.map(str::to_owned),
            });
        }
        if !batch.rows.is_empty() && (batch.rows.len() == ROWS || !complete) {
            batch.validate()?;
            let envelope = Envelope {
                digest: batch.fingerprint()?,
                batch,
            };
            let bytes = serde_json::to_vec(&envelope)?;
            if bytes.len() + 1 > MAX_WIRE {
                return Err("batch exceeds wire limit".into());
            }
            batch = envelope.batch;
            if bytes.len() as i64 > limit - used {
                full = true;
                break;
            }
            tx.execute(
                "INSERT INTO outbox(stream,first,last,digest,payload) VALUES(?,?,?,?,?)",
                params![batch.stream, batch.first, seq, envelope.digest, bytes],
            )?;
            tx.execute(
                "UPDATE streams SET staged=?,prefix=?,previous=? WHERE stream=?",
                params![seq, prefix, envelope.digest, batch.stream],
            )?;
            batch.previous = envelope.digest;
            batch.first = seq + 1;
            added += batch.rows.len();
            used += bytes.len() as i64;
            batch.rows.clear();
        }
        if !complete {
            break;
        }
    }
    if seq == 0 || seq < staged {
        return Err("no complete session header or truncated history".into());
    }
    let after = path.metadata()?;
    if meta.len() != after.len() || meta.modified()? != after.modified()? {
        return Err("input changed during scan, retry".into());
    }
    tx.commit()?;
    Ok(json!({"stream":batch.stream,"added":added,"pending_bytes":used,"paused":full}))
}

// Sending and acknowledging must check the same bytes and cursor bounds.
// During ACK the caller holds the write transaction across this read and delete.
fn pending(conn: &Connection, stream: Option<&str>) -> Result<Option<Envelope>> {
    let Some((payload, key, id, first, last)) = conn
        .query_row(
            "SELECT o.payload,o.digest,o.stream,o.first,o.last FROM outbox o
             WHERE (?1 IS NULL OR o.stream=?1) ORDER BY o.id LIMIT 1",
            [stream],
            |r| {
                Ok((
                    r.get::<_, Vec<u8>>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    let envelope: Envelope = serde_json::from_slice(&payload)?;
    let batch = &envelope.batch;
    batch.validate()?;
    let valid_scope: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM streams JOIN identity ON identity.device=?
          WHERE stream=? AND project=? AND source=? AND acked=? AND staged>=?)",
        params![
            batch.device,
            id,
            batch.project,
            batch.source,
            batch.first - 1,
            last
        ],
        |r| r.get(0),
    )?;
    if !valid_scope
        || batch.stream != id
        || batch.first != first
        || batch.first + batch.rows.len() as i64 - 1 != last
        || envelope.digest != key
        || batch.fingerprint()? != key
    {
        return Err("damaged pending batch".into());
    }
    Ok(Some(envelope))
}

pub(super) fn send(db: &str, stream: Option<&str>) -> Result<()> {
    let envelope = pending(&queue(db, false)?, stream)?.ok_or("no pending batch")?;
    println!("{}", serde_json::to_string(&envelope)?);
    Ok(())
}

// The process and its arguments come from the operator only. No shell expansion.
// Wait for both a successful exit and a receipt for exactly this batch.
pub(super) fn push(
    db: &str,
    stream: &str,
    program: &str,
    args: &[&str],
    timeout_ms: u64,
) -> Result<Value> {
    if !(1..=3_600_000).contains(&timeout_ms) {
        return Err("timeout must be 1..3600000 ms per batch".into());
    }
    let mut conn = queue(db, false)?;
    let tx = conn.transaction()?;
    let PendingRange { mut acked, staged } = pending_range(&tx, stream)?;
    tx.commit()?;
    let mut batches = 0;
    while acked < staged {
        // A concurrent sender may have advanced the head. Never substitute
        // later work for a batch another process has already acknowledged.
        let tx = conn.transaction()?;
        let batch = pending(&tx, Some(stream))?.ok_or("missing pending batch")?;
        tx.commit()?;
        let last = batch.batch.first + batch.batch.rows.len() as i64 - 1;
        if batch.batch.first != acked + 1 || last > staged {
            return Err("pending range changed, check status and retry".into());
        }
        let receipt = transport::exchange(
            program,
            args,
            serde_json::to_vec(&batch)?,
            Duration::from_millis(timeout_ms),
        )?;
        if receipt.committed != batch.digest {
            return Err("receipt mismatch, batch retained".into());
        }
        ack(db, receipt)?;
        acked = last;
        batches += 1;
    }
    Ok(json!({"committed_batches":batches}))
}

pub(super) fn ack(db: &str, receipt: Receipt) -> Result<Value> {
    if receipt.version != VERSION || !digest(&receipt.committed) {
        return Err("invalid receipt".into());
    }
    let mut conn = queue(db, true)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (stream, first, last): (String, i64, i64) = tx
        .query_row(
            "SELECT stream,first,last FROM outbox WHERE digest=?",
            [&receipt.committed],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or("unknown or already consumed receipt")?;
    let current = pending(&tx, Some(&stream))?.ok_or("missing pending batch")?;
    if current.digest != receipt.committed {
        return Err("out of order receipt".into());
    }
    if tx.execute(
        "UPDATE streams SET acked=? WHERE stream=? AND acked=?",
        params![last, stream, first - 1],
    )? != 1
        || tx.execute("DELETE FROM outbox WHERE digest=?", [receipt.committed])? != 1
    {
        return Err("out of order receipt".into());
    }
    tx.commit()?;
    Ok(json!({"stream":stream,"acked":last}))
}

pub(super) fn status(db: &str) -> Result<Value> {
    let conn = queue(db, false)?;
    let mut stmt = conn.prepare(
        "SELECT s.stream,s.source,s.project,s.staged,s.acked,count(o.id),
            coalesce(sum(length(o.payload)),0) FROM streams s LEFT JOIN outbox o USING(stream)
            GROUP BY s.stream ORDER BY s.stream",
    )?;
    let rows=stmt.query_map([],|r|Ok(json!({
        "stream":r.get::<_,String>(0)?, "source":r.get::<_,String>(1)?, "project":r.get::<_,String>(2)?,
        "staged":r.get::<_,i64>(3)?, "acked":r.get::<_,i64>(4)?, "pending_batches":r.get::<_,i64>(5)?,
        "pending_bytes":r.get::<_,i64>(6)?
    })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"role":"worker","streams":rows}))
}
