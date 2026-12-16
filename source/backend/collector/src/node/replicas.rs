// Compare a pair explicitly selected for this invocation. No persistent
// association, background work or edits to the received observations.
use super::{digest, scope, Batch, Observation, Result, EXTRACTOR_VERSION, ROWS, VERSION};
use rusqlite::{params, Connection, OpenFlags, Statement};
use serde_json::{json, Value};

struct VerifiedStream {
    session: String,
    events: i64,
    messages: i64,
    invalid: i64,
}

pub(super) fn compare(
    path: &str,
    project: &str,
    source: &str,
    left: (&str, &str),
    right: (&str, &str),
) -> Result<Value> {
    if left.0 == right.0 {
        return Err("choose streams from different devices".into());
    }
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = db.transaction()?;
    if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? != 1 {
        return Err("expected a current Master database".into());
    }
    let a = verify(&tx, project, source, left)?;
    let b = verify(&tx, project, source, right)?;

    // Line hashes span headers and non-message events too. Batch boundaries
    // and device-scoped tool call identifiers can differ between replicas.
    let mismatch: Option<i64> = tx.query_row(
        "SELECT min(a.seq) FROM events a JOIN events b USING(source,seq)
         WHERE a.source=? AND a.session_id=? AND b.session_id=?
         AND (a.line_hash<>b.line_hash OR a.kind<>b.kind)",
        params![source, a.session, b.session],
        |r| r.get(0),
    )?;
    let relation = match mismatch {
        Some(_) => "diverged",
        None if a.events < b.events => "left_prefix",
        None if b.events < a.events => "right_prefix",
        None => "equal",
    };
    let invalid = a.invalid.checked_add(b.invalid).ok_or("count overflow")?;
    let messages = a.messages.checked_add(b.messages).ok_or("count overflow")?;
    let logical = (mismatch.is_none() && invalid == 0).then_some(a.messages.max(b.messages));
    Ok(json!({
        "version": VERSION, "relation": relation,
        "left_events": a.events, "right_events": b.events,
        "common_events": mismatch.map_or(a.events.min(b.events), |n| n - 1),
        "first_mismatch": mismatch, "invalid_observations": invalid,
        "message_observations": messages, "logical_messages": logical,
    }))
}

fn verify(
    db: &Connection,
    project: &str,
    source: &str,
    (device, stream): (&str, &str),
) -> Result<VerifiedStream> {
    scope(device, project, source)?;
    if !digest(stream) {
        return Err("invalid stream".into());
    }
    let session = super::receiver::session_key(device, stream);
    let mut result = VerifiedStream {
        session,
        events: 0,
        messages: 0,
        invalid: 0,
    };
    let mut receipts = db.prepare(
        "SELECT first,last,digest,project FROM received_batches
         WHERE device=? AND source=? AND stream=? ORDER BY first",
    )?;
    let mut rows = receipts.query(params![device, source, stream])?;
    let mut read = db.prepare(
        "SELECT e.seq,e.line_hash,e.kind,f.time_ms,f.tool,f.call_id,f.outcome
         FROM events e JOIN event_facts f USING(source,session_id,seq)
         WHERE e.source=? AND e.session_id=? AND e.seq BETWEEN ? AND ?
         AND e.body IS NULL AND e.kind=f.phase AND f.extractor_version=? ORDER BY e.seq",
    )?;
    // Reconstruct at most one bounded wire batch. Comparing the two histories
    // directly could otherwise mistake a damaged tail for a valid prefix.
    let mut batch = Batch {
        version: VERSION,
        extractor: EXTRACTOR_VERSION,
        device: device.into(),
        project: project.into(),
        source: source.into(),
        stream: stream.into(),
        first: 1,
        previous: String::new(),
        rows: Vec::with_capacity(ROWS),
    };
    while let Some(receipt) = rows.next()? {
        let first: i64 = receipt.get(0)?;
        let last: i64 = receipt.get(1)?;
        let committed: String = receipt.get(2)?;
        if receipt.get::<_, String>(3)? != project
            || first != batch.first
            || last < first
            || last - first >= ROWS as i64
            || last == i64::MAX
        {
            return Err("invalid receipt sequence or project".into());
        }
        verify_batch(&mut read, &result.session, &mut batch, last, &committed)?;
        for event in &batch.rows {
            result.messages += i64::from(matches!(event.phase.as_str(), "user" | "assistant"));
            result.invalid += i64::from(event.phase == "invalid");
        }
        result.events = last;
        batch.first = last + 1;
        batch.previous = committed;
    }
    let intact: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE source=?1 AND session_id=?2
            AND project=?3 AND path IS NULL AND available=1 AND bad_lines=?4)
         AND (SELECT count(*) FROM events WHERE source=?1 AND session_id=?2)=?5
         AND (SELECT count(*) FROM event_facts WHERE source=?1 AND session_id=?2)=?5",
        params![
            source,
            result.session,
            project,
            result.invalid,
            result.events
        ],
        |r| r.get(0),
    )?;
    if !intact || result.events == 0 {
        return Err("missing or inconsistent stream".into());
    }
    Ok(result)
}

fn verify_batch(
    read: &mut Statement<'_>,
    session: &str,
    batch: &mut Batch,
    last: i64,
    committed: &str,
) -> Result<()> {
    let first = batch.first;
    batch.rows.clear();
    let mut events = read.query(params![
        batch.source,
        session,
        first,
        last,
        EXTRACTOR_VERSION
    ])?;
    for seq in first..=last {
        let event = events.next()?.ok_or("missing event or fact")?;
        if event.get::<_, i64>(0)? != seq {
            return Err("event gap".into());
        }
        let phase: String = event.get(2)?;
        batch.rows.push(Observation {
            hash: event.get(1)?,
            phase,
            time_ms: event.get(3)?,
            tool: event.get(4)?,
            call_id: event.get(5)?,
            outcome: event.get(6)?,
        });
    }
    batch.validate()?;
    if batch.fingerprint()? != committed {
        return Err("history differs from receipt".into());
    }
    Ok(())
}
