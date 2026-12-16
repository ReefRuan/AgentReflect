use super::*;
use crate::{connection, initialize_store};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;

// Keep the on-disk v1 identifier compatible with existing Master databases.
pub(super) fn session_key(device: &str, stream: &str) -> String {
    format!("@pd:{device}:{stream}")
}

// Accept one explicit device/project/source tuple on a trusted transport.
// The caller supplies this scope separately, never from the incoming payload.
pub(super) fn receive(
    path: &str,
    device: &str,
    project: &str,
    source: &str,
    envelope: Envelope,
) -> Result<Value> {
    let b = envelope.batch;
    b.validate()?;
    if b.device != device || b.project != project || b.source != source {
        return Err("batch outside allowed scope".into());
    }
    let key = b.fingerprint()?;
    if envelope.digest != key {
        return Err("batch digest mismatch".into());
    }
    let receipt = serde_json::to_value(Receipt {
        version: VERSION,
        committed: key.clone(),
    })?;
    let last = b.first + b.rows.len() as i64 - 1;
    let session = session_key(device, &b.stream);
    let conn = connection(Path::new(path))?;
    // Never implicitly migrate an arbitrary SQLite file supplied as a sink.
    let allowed: bool = conn.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM sqlite_master) OR (
             (SELECT user_version FROM pragma_user_version)=1 AND
             (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN
             ('sessions','events','event_facts','dataset_revision'))=4
         )",
        [],
        |r| r.get(0),
    )?;
    if !allowed {
        return Err("use an empty file or a current Collector database".into());
    }
    let mut conn = initialize_store(conn)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS received_batches(
        device TEXT NOT NULL, source TEXT NOT NULL, stream TEXT NOT NULL, project TEXT NOT NULL,
        first INTEGER NOT NULL, last INTEGER NOT NULL, digest TEXT NOT NULL,
        received_at INTEGER NOT NULL DEFAULT(unixepoch()),
        PRIMARY KEY(device,source,stream,first)
    )",
    )?;
    let keys = params![device, source, b.stream, b.first];
    let prior: Option<String> = tx.query_row(
        "SELECT digest FROM received_batches WHERE device=? AND source=? AND stream=? AND first=?",
        keys, |r| r.get(0),
    ).optional()?;
    if let Some(old) = prior {
        if old != key {
            return Err("conflicting replay".into());
        }
        // A digest alone cannot prove that restored event and fact tables
        // still contain the committed range. Verify at most ROWS indexed pairs.
        verify_replay(&tx, &session, &b, last)?;
        tx.commit()?;
        return Ok(receipt);
    }
    let tail: Option<(i64,String,String)> = tx.query_row(
        "SELECT last,digest,project FROM received_batches WHERE device=? AND source=? AND stream=? ORDER BY first DESC LIMIT 1",
        params![device, source, b.stream], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).optional()?;
    match tail {
        None if b.first == 1 => {
            tx.execute(
                "INSERT INTO sessions(source,session_id,project,path,available,bad_lines)
                        VALUES(?,?,?,NULL,1,0)",
                params![source, session, project],
            )?;
        }
        Some((end, previous, p))
            if end.checked_add(1) == Some(b.first) && previous == b.previous && p == project => {}
        _ => return Err("stream gap, overlap or predecessor mismatch".into()),
    }
    let mut bad = 0;
    {
        let mut event = tx.prepare(
            "INSERT INTO events(source,session_id,seq,kind,body,line_hash)
            VALUES(?,?,?,?,NULL,?)",
        )?;
        let mut fact = tx.prepare(
            "INSERT INTO event_facts(source,session_id,seq,phase,time_ms,tool,call_id,outcome,extractor_version)
            VALUES(?,?,?,?,?,?,?,?,?)",
        )?;
        for (i, row) in b.rows.iter().enumerate() {
            let seq = b.first + i as i64;
            bad += i64::from(row.phase == "invalid");
            if event.execute(params![source, session, seq, row.phase, row.hash])? != 1
                || fact.execute(params![
                    source,
                    session,
                    seq,
                    row.phase,
                    row.time_ms,
                    row.tool,
                    row.call_id,
                    row.outcome,
                    b.extractor
                ])? != 1
            {
                return Err("incomplete event write".into());
            }
        }
    }
    let updated = tx.execute(
        "UPDATE sessions SET bad_lines=bad_lines+?
         WHERE source=? AND session_id=? AND project=? AND path IS NULL",
        params![bad, source, session, project],
    )?;
    let recorded = tx.execute(
        "INSERT INTO received_batches(device,source,stream,project,first,last,digest)
         VALUES(?,?,?,?,?,?,?)",
        params![device, source, b.stream, project, b.first, last, key],
    )?;
    if updated != 1 || recorded != 1 {
        return Err("incomplete stream commit".into());
    }
    tx.commit()?;
    Ok(receipt)
}

pub(super) fn ledger(path: &str) -> Result<Value> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut stmt=conn.prepare("SELECT device,source,project,stream,max(last),count(*),max(received_at)
        FROM received_batches GROUP BY device,source,project,stream ORDER BY device,source,project,stream")?;
    let rows=stmt.query_map([],|r|Ok(json!({
        "device":r.get::<_,String>(0)?, "source":r.get::<_,String>(1)?, "project":r.get::<_,String>(2)?,
        "stream":r.get::<_,String>(3)?, "received":r.get::<_,i64>(4)?, "batches":r.get::<_,i64>(5)?,
        "last_received_unix_s":r.get::<_,i64>(6)?
    })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"role":"master","streams":rows}))
}

fn verify_replay(conn: &Connection, session: &str, batch: &Batch, last: i64) -> Result<()> {
    let intact: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM received_batches r JOIN sessions s
            ON s.source=r.source AND s.project=r.project
          WHERE r.device=? AND r.source=? AND r.stream=? AND r.project=?
            AND r.first=? AND r.last=? AND s.session_id=? AND s.path IS NULL)",
        params![
            batch.device,
            batch.source,
            batch.stream,
            batch.project,
            batch.first,
            last,
            session
        ],
        |row| row.get(0),
    )?;
    if !intact {
        return Err("inconsistent receipt range".into());
    }
    let mut matches = conn.prepare(
        "SELECT EXISTS(SELECT 1 FROM events e JOIN event_facts f USING(source,session_id,seq)
           WHERE e.source=? AND e.session_id=? AND e.seq=? AND e.line_hash=?
             AND e.kind=? AND e.body IS NULL AND f.phase=e.kind AND f.time_ms IS ?
             AND f.tool IS ? AND f.call_id IS ? AND f.outcome IS ? AND f.extractor_version=?)",
    )?;
    for (index, row) in batch.rows.iter().enumerate() {
        let found: bool = matches.query_row(
            params![
                batch.source,
                session,
                batch.first + index as i64,
                row.hash,
                row.phase,
                row.time_ms,
                row.tool,
                row.call_id,
                row.outcome,
                batch.extractor
            ],
            |r| r.get(0),
        )?;
        if !found {
            return Err("committed data mismatch, inspect Master before retry".into());
        }
    }
    Ok(())
}
