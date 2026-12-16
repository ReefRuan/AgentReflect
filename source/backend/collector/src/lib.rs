#[cfg(unix)]
mod append;
mod facts;

/// Parse a timestamp only when its timezone and units are explicit.
pub fn event_time_ms(value: &serde_json::Value) -> Option<i64> {
    value.as_str()?;
    facts::parse_timestamp(value)
}
mod index;
#[cfg(any(feature = "worker", feature = "receiver"))]
pub mod node;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::fmt::Write as _;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;

// Support subsecond polling while rejecting zero/near-zero sleeps. Use a
// portable signed 32-bit seconds ceiling for platform sleep implementations.
pub const MIN_WATCH: Duration = Duration::from_millis(1);
pub const MAX_WATCH: Duration = Duration::from_secs(i32::MAX as u64);
pub const WATCH_ERROR: &str = "--watch requires 0.001 to 2147483647 seconds";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Codex,
    Dsh,
}

impl Source {
    pub fn parse(text: &str) -> Result<Self, String> {
        match text {
            "codex" => Ok(Self::Codex),
            "dsh" => Ok(Self::Dsh),
            other => Err(format!("unknown source: {other} (expected codex or dsh)")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Dsh => "dsh",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IngestOutcome {
    Unavailable,
    NoContent,
    Ingested { session_id: String, events: usize },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IngestReport {
    pub outcome: IngestOutcome,
    pub bad_lines: usize,
    pub bad_line_numbers: Vec<i64>,
}

// Concurrent initialization can fail with SQLITE_BUSY during the WAL lock
// upgrade even when a busy timeout is set. No transaction or read lock is
// held here; retry only that transient condition, with a bounded deadline.
fn enable_wal(conn: &Connection) -> Result<(), String> {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match conn.execute_batch("PRAGMA journal_mode=WAL;") {
            Ok(()) => return Ok(()),
            Err(err)
                if err.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy)
                    && std::time::Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(err) => return Err(format!("enable WAL: {err}")),
        }
    }
}

fn connection(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder
                .recursive(true)
                .create(parent)
                .map_err(|err| format!("create db dir: {err}"))?;
        }
    }
    // SQLite derives WAL/SHM modes from the database. Restrict new files at
    // creation time, before writing any project names or message bodies.
    #[cfg(unix)]
    if path != Path::new(":memory:") {
        use std::os::unix::fs::OpenOptionsExt;
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
        {
            Ok(_) => (),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
            Err(e) => return Err(format!("create db: {e}")),
        }
    }
    let conn = Connection::open(path).map_err(|err| format!("open db: {err}"))?;
    // Triggered statements need rollback journals. Avoid a temporary file per
    // statement for this dedicated connection. Durable data and WAL are unchanged.
    conn.execute_batch("PRAGMA temp_store=MEMORY;")
        .map_err(|err| format!("configure statement journals: {err}"))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|err| format!("busy_timeout: {err}"))?;
    Ok(conn)
}

pub fn open_db(path: &Path) -> Result<Connection, String> {
    initialize_store(connection(path)?)
}

fn initialize_store(mut conn: Connection) -> Result<Connection, String> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|err| format!("read user_version: {err}"))?;
    match version {
        0 => {
            enable_wal(&conn)?;
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|err| format!("begin schema transaction: {err}"))?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS sessions (
                    source TEXT,
                    session_id TEXT,
                    project TEXT,
                    path TEXT,
                    available INTEGER,
                    bad_lines INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(source, session_id)
                );
                CREATE TABLE IF NOT EXISTS events (
                    source TEXT,
                    session_id TEXT,
                    seq INTEGER,
                    kind TEXT,
                    body TEXT NULL,
                    line_hash TEXT,
                    PRIMARY KEY(source, session_id, seq)
                );
                PRAGMA user_version=1;",
            )
            .map_err(|err| format!("create schema: {err}"))?;
            ensure_columns(&tx)?;
            index::install(&tx).map_err(|err| format!("install facts: {err}"))?;
            tx.commit().map_err(|err| format!("commit schema: {err}"))?;
        }
        1 => {
            enable_wal(&conn)?;
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|err| format!("begin migration transaction: {err}"))?;
            ensure_columns(&tx)?;
            index::install(&tx).map_err(|err| format!("install facts: {err}"))?;
            tx.commit()
                .map_err(|err| format!("commit migration: {err}"))?;
        }
        other => return Err(format!("unsupported database user_version: {other}")),
    }
    Ok(conn)
}

fn ensure_columns(conn: &Connection) -> Result<(), String> {
    if !has_column(conn, "sessions", "bad_lines")? {
        conn.execute(
            "ALTER TABLE sessions ADD COLUMN bad_lines INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|err| format!("migrate sessions.bad_lines: {err}"))?;
    }
    if !has_column(conn, "events", "line_hash")? {
        conn.execute("ALTER TABLE events ADD COLUMN line_hash TEXT", [])
            .map_err(|err| format!("migrate events.line_hash: {err}"))?;
    }
    Ok(())
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|err| format!("inspect {table}: {err}"))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|err| format!("inspect {table}: {err}"))?;
    for name in rows {
        if name.map_err(|err| format!("inspect {table}: {err}"))? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn ingest_once(
    conn: &mut Connection,
    source: Source,
    file: &Path,
    archive: bool,
) -> Result<IngestOutcome, String> {
    ingest_once_report(conn, source, file, archive).map(|report| report.outcome)
}

fn no_complete_lines(
    conn: &Connection,
    source: Source,
    file: &Path,
) -> Result<IngestReport, String> {
    let path_text = file.to_string_lossy();
    let archived_max: Option<i64> = conn
        .query_row(
            "SELECT MAX(e.seq) FROM sessions s
                 LEFT JOIN events e
                   ON e.source=s.source AND e.session_id=s.session_id
                 WHERE s.source=?1 AND s.path=?2",
            params![source.as_str(), &path_text],
            |row| row.get(0),
        )
        .map_err(|err| format!("inspect existing file: {err}"))?;
    if archived_max.unwrap_or(0) > 0 {
        return Err(format!(
            "refusing truncated rewrite of {}: no complete lines remain",
            file.display()
        ));
    }
    Ok(IngestReport {
        outcome: IngestOutcome::NoContent,
        bad_lines: 0,
        bad_line_numbers: Vec::new(),
    })
}

fn unavailable(conn: &mut Connection, source: Source, path: &str) -> Result<IngestReport, String> {
    mark_unavailable(conn, source, path)?;
    Ok(IngestReport {
        outcome: IngestOutcome::Unavailable,
        bad_lines: 0,
        bad_line_numbers: vec![],
    })
}

pub fn ingest_once_report(
    conn: &mut Connection,
    source: Source,
    file: &Path,
    archive: bool,
) -> Result<IngestReport, String> {
    let path_text = file.to_string_lossy().into_owned();
    let raw = match fs::read(file) {
        Ok(data) => data,
        Err(err)
            if matches!(
                err.kind(),
                ErrorKind::NotFound | ErrorKind::PermissionDenied
            ) =>
        {
            return unavailable(conn, source, &path_text);
        }
        Err(err) => return Err(format!("read {}: {err}", file.display())),
    };
    let data = if is_compressed(file) {
        zstd::stream::decode_all(&raw[..])
            .map_err(|err| format!("decompress {}: {err}", file.display()))?
    } else {
        raw
    };
    let parsed = parse_payload(source, &data, file)?;
    if parsed.lines.is_empty() {
        return no_complete_lines(conn, source, file);
    }
    let session_id = parsed.identity.clone().ok_or_else(|| {
        format!(
            "missing native session id in {} (no session header; fallback disabled)",
            file.display()
        )
    })?;

    let bad_lines = parsed.bad_line_numbers.len();
    let bad_line_numbers = parsed.bad_line_numbers.clone();
    // Take a consistent read snapshot. Re-plan only if a concurrent collector
    // committed between releasing it and acquiring the writer lock.
    let version = |db: &Connection| {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("read database generation: {e}"))
    };
    let before = version(conn)?;
    let mut plan = {
        let read = conn
            .transaction()
            .map_err(|e| format!("begin inspection: {e}"))?;
        build_plan(&read, source, &path_text, &session_id, &parsed, archive)?
    };
    if !plan.has_changes() {
        return Ok(IngestReport {
            outcome: IngestOutcome::Ingested {
                session_id,
                events: 0,
            },
            bad_lines,
            bad_line_numbers,
        });
    }
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format!("begin ingest transaction: {e}"))?;
    if before != version(&tx)? {
        plan = build_plan(&tx, source, &path_text, &session_id, &parsed, archive)?;
    }
    if !plan.has_changes() {
        return Ok(IngestReport {
            outcome: IngestOutcome::Ingested {
                session_id,
                events: 0,
            },
            bad_lines,
            bad_line_numbers,
        });
    }
    let inserted = plan.event_inserts.len();
    execute_plan(&tx, source, &path_text, &session_id, &parsed, &plan)?;
    tx.commit().map_err(|err| format!("commit ingest: {err}"))?;
    Ok(IngestReport {
        outcome: IngestOutcome::Ingested {
            session_id,
            events: inserted,
        },
        bad_lines,
        bad_line_numbers,
    })
}

pub fn run(
    conn: Connection,
    source: Source,
    file: PathBuf,
    archive: bool,
    watch: Option<Duration>,
) -> Result<(), String> {
    run_with_mode(conn, source, file, archive, watch, false)
}

/// Append mode requires a single immutable file prefix. The original run()
/// remains a strict replay regardless of any persisted checkpoints.
pub fn run_with_mode(
    mut conn: Connection,
    source: Source,
    file: PathBuf,
    archive: bool,
    watch: Option<Duration>,
    append_only: bool,
) -> Result<(), String> {
    if watch.is_some_and(|interval| !(MIN_WATCH..=MAX_WATCH).contains(&interval)) {
        return Err(WATCH_ERROR.into());
    }
    #[cfg(unix)]
    let poll = if append_only && !is_compressed(&file) {
        append::install(&mut conn)?;
        append::ingest
    } else {
        ingest_once_report
    };
    #[cfg(not(unix))]
    let poll = {
        if append_only {
            return Err("append-only requires Unix file identity".into());
        }
        ingest_once_report
    };
    loop {
        let report = poll(&mut conn, source, &file, archive)?;
        emit_bad_lines(&file, &report);
        match watch {
            Some(interval) => std::thread::sleep(interval),
            None => return Ok(()),
        }
    }
}

fn emit_bad_lines(file: &Path, report: &IngestReport) {
    if report.bad_lines == 0 {
        return;
    }
    let lines = report
        .bad_line_numbers
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(", ");
    eprintln!(
        "agentreflect-collector: {} bad line(s) in {}: line(s) {}",
        report.bad_lines,
        file.display(),
        lines
    );
}

fn mark_unavailable(conn: &mut Connection, source: Source, path: &str) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|err| format!("begin unavailable transaction: {err}"))?;
    tx.execute(
        "UPDATE sessions SET available=0 WHERE source=?1 AND path=?2 AND available<>0",
        params![source.as_str(), path],
    )
    .map_err(|err| format!("mark unavailable: {err}"))?;
    tx.commit()
        .map_err(|err| format!("commit unavailable: {err}"))?;
    Ok(())
}

fn is_compressed(file: &Path) -> bool {
    matches!(
        file.extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("zst" | "zstd")
    )
}

#[derive(Clone, Debug)]
struct ParsedLine<'a> {
    seq: i64,
    kind: String,
    raw: Option<&'a str>,
    hash: String,
    bad: bool,
}

struct ParsedPayload<'a> {
    identity: Option<String>,
    project: Option<String>,
    lines: Vec<ParsedLine<'a>>,
    bad_line_numbers: Vec<i64>,
}

fn parse_payload<'a>(
    source: Source,
    data: &'a [u8],
    file: &Path,
) -> Result<ParsedPayload<'a>, String> {
    let mut identity: Option<String> = None;
    let mut project: Option<String> = None;
    let mut lines = Vec::new();
    let mut bad_line_numbers = Vec::new();
    let mut start = 0usize;
    let mut seq = 0i64;
    for (index, byte) in data.iter().enumerate() {
        if *byte != b'\n' {
            continue;
        }
        seq += 1;
        let mut end = index;
        if end > start && data[end - 1] == b'\r' {
            end -= 1;
        }
        let content = &data[start..end];
        start = index + 1;
        let hash = sha256_hex(content);

        let mut kind: Option<String> = None;
        let mut raw: Option<&'a str> = None;
        let mut bad_kind: Option<&'static str> = None;
        if content.len() > MAX_LINE_BYTES {
            bad_kind = Some("line_too_long");
        } else {
            match std::str::from_utf8(content) {
                Err(_) => bad_kind = Some("invalid_utf8"),
                Ok(text) if text.trim().is_empty() => bad_kind = Some("empty_line"),
                Ok(text) => match serde_json::from_str::<Value>(text) {
                    Err(_) => bad_kind = Some("invalid_json"),
                    Ok(value) => {
                        let record_kind = value
                            .get("type")
                            .and_then(Value::as_str)
                            .filter(|text| !text.is_empty())
                            .unwrap_or("unknown")
                            .to_string();
                        let (header_id, header_project) = header_fields(source, &value);
                        if let Some(id) = header_id {
                            if let Some(existing) = &identity {
                                if existing != &id {
                                    return Err(format!(
                                        "conflicting session ids in {}: {existing:?} vs {id:?}",
                                        file.display()
                                    ));
                                }
                            } else {
                                identity = Some(id);
                            }
                        }
                        if project.is_none() {
                            project = header_project;
                        }
                        kind = Some(record_kind);
                        raw = Some(text);
                    }
                },
            }
        }

        if let Some(bad_kind) = bad_kind {
            bad_line_numbers.push(seq);
            lines.push(ParsedLine {
                seq,
                kind: bad_kind.to_string(),
                raw: None,
                hash,
                bad: true,
            });
        } else {
            lines.push(ParsedLine {
                seq,
                kind: kind.unwrap_or_else(|| "unknown".to_string()),
                raw,
                hash,
                bad: false,
            });
        }
    }
    Ok(ParsedPayload {
        identity,
        project,
        lines,
        bad_line_numbers,
    })
}

fn header_fields(source: Source, value: &Value) -> (Option<String>, Option<String>) {
    match source {
        Source::Codex => {
            if value.get("type").and_then(Value::as_str) != Some("session_meta") {
                return (None, None);
            }
            let Some(payload) = value.get("payload") else {
                return (None, None);
            };
            (
                text_at(payload, "id").or_else(|| text_at(payload, "session_id")),
                text_at(payload, "cwd"),
            )
        }
        Source::Dsh => {
            if value.get("type").and_then(Value::as_str) != Some("session") {
                return (None, None);
            }
            let nested = value.get("data");
            (
                text_at(value, "id")
                    .or_else(|| nested.and_then(|data| text_at(data, "id")))
                    .or_else(|| text_at(value, "session_id"))
                    .or_else(|| nested.and_then(|data| text_at(data, "session_id"))),
                text_at(value, "cwd").or_else(|| nested.and_then(|data| text_at(data, "cwd"))),
            )
        }
    }
}

fn text_at(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

struct SessionRow {
    project: Option<String>,
    path: String,
    available: i64,
    bad_lines: i64,
}

struct ExistingEvent {
    indexed: bool,
    archived: bool,
    kind: String,
    body: Option<String>,
    line_hash: Option<String>,
}

struct EventInsert {
    seq: i64,
    kind: String,
    body: Option<String>,
    hash: String,
}

impl EventInsert {
    fn new(line: &ParsedLine<'_>, archive: bool) -> Self {
        Self {
            seq: line.seq,
            kind: line.kind.clone(),
            body: if archive && !line.bad {
                line.raw.map(str::to_owned)
            } else {
                None
            },
            hash: line.hash.clone(),
        }
    }
}

struct EventUpdate {
    seq: i64,
    kind: Option<String>,
    body: Option<String>,
    hash: String,
}

struct Plan {
    bad_lines: i64,
    index_lines: Vec<usize>,
    session_insert: bool,
    session_update: bool,
    event_inserts: Vec<EventInsert>,
    event_updates: Vec<EventUpdate>,
}

impl Plan {
    fn has_changes(&self) -> bool {
        !self.index_lines.is_empty()
            || self.session_insert
            || self.session_update
            || !self.event_inserts.is_empty()
            || !self.event_updates.is_empty()
    }
}

fn build_plan(
    conn: &Connection,
    source: Source,
    path_text: &str,
    session_id: &str,
    parsed: &ParsedPayload,
    archive: bool,
) -> Result<Plan, String> {
    let existing_session: Option<SessionRow> = conn
        .query_row(
            "SELECT project, path, available, bad_lines FROM sessions
             WHERE source=?1 AND session_id=?2",
            params![source.as_str(), session_id],
            |row| {
                Ok(SessionRow {
                    project: row.get(0)?,
                    path: row.get(1)?,
                    available: row.get(2)?,
                    bad_lines: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|err| format!("inspect session: {err}"))?;
    if let Some(row) = &existing_session {
        if row.path != path_text {
            return Err(format!(
                "refusing duplicate session id {session_id:?} at different path {}; already archived at {}",
                path_text, row.path
            ));
        }
    }
    let path_ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT session_id FROM sessions WHERE source=?1 AND path=?2")
            .map_err(|err| format!("inspect path: {err}"))?;
        let rows = stmt
            .query_map(params![source.as_str(), path_text], |row| row.get(0))
            .map_err(|err| format!("inspect path: {err}"))?;
        rows.collect::<Result<Vec<String>, _>>()
            .map_err(|err| format!("inspect path: {err}"))?
    };
    if let Some(other) = path_ids.iter().find(|id| id.as_str() != session_id) {
        return Err(format!(
            "refusing session id change at {}: archived {other:?}, file has {session_id:?}",
            path_text
        ));
    }

    // Merge ordered database rows and file lines without retaining a second
    // copy of the entire session in a tree.
    let mut stmt = conn
        .prepare(
            "SELECT e.seq, e.kind, CASE WHEN e.line_hash IS NULL THEN e.body END, e.line_hash,
                        COALESCE(f.phase <> 'unindexed' AND f.extractor_version = ?3,0),e.body IS NOT NULL,COALESCE(f.extractor_version,0)
                 FROM events e LEFT JOIN event_facts f USING(source,session_id,seq)
                 WHERE e.source=?1 AND e.session_id=?2 ORDER BY e.seq",
        )
        .map_err(|err| format!("inspect events: {err}"))?;
    let rows = stmt
        .query_map(
            params![source.as_str(), session_id, index::EXTRACTOR_VERSION],
            |row| {
                if row.get::<_, i64>(6)? > index::EXTRACTOR_VERSION {
                    return Err(rusqlite::Error::InvalidQuery);
                }
                Ok((
                    row.get::<_, i64>(0)?,
                    ExistingEvent {
                        indexed: row.get(4)?,
                        archived: row.get(5)?,
                        kind: row.get(1)?,
                        body: row.get(2)?,
                        line_hash: row.get(3)?,
                    },
                ))
            },
        )
        .map_err(|err| format!("inspect events: {err}"))?;
    let mut rows = rows.map(|r| r.map_err(|e| format!("inspect event: {e}")));
    let mut current = rows.next().transpose()?;
    let new_bad = parsed.bad_line_numbers.len() as i64;
    let (session_insert, session_update) = match &existing_session {
        None => (true, false),
        Some(row) => {
            let needs_update = row.available != 1
                || row.bad_lines != new_bad
                || (parsed.project.is_some() && row.project != parsed.project);
            (false, needs_update)
        }
    };

    let mut event_inserts = Vec::new();
    let mut event_updates = Vec::new();
    let mut index_lines = Vec::new();
    for (pos, line) in parsed.lines.iter().enumerate() {
        let seq = line.seq;
        let prior = if current.as_ref().is_some_and(|(n, _)| *n == seq) {
            std::mem::replace(&mut current, rows.next().transpose()?).map(|(_, event)| event)
        } else {
            None
        };
        if !prior.as_ref().is_some_and(|e| e.indexed) {
            index_lines.push(pos);
        }
        match prior {
            None => {
                event_inserts.push(EventInsert::new(line, archive));
            }
            Some(existing) => {
                let matches = match &existing.line_hash {
                    Some(hash) => hash == &line.hash,
                    None => match &existing.body {
                        Some(body) => sha256_hex(body.as_bytes()) == line.hash,
                        None => existing.kind == line.kind,
                    },
                };
                if !matches {
                    return Err(format!(
                        "refusing rewritten history in {path_text}: line {seq} hash mismatch"
                    ));
                }

                let kind_update = (existing.kind != line.kind).then(|| line.kind.clone());
                let body_update = if archive && !line.bad && !existing.archived {
                    line.raw.map(str::to_owned)
                } else {
                    None
                };
                let hash_update = existing.line_hash.as_deref() != Some(line.hash.as_str());
                if kind_update.is_some() || body_update.is_some() || hash_update {
                    event_updates.push(EventUpdate {
                        seq: line.seq,
                        kind: kind_update,
                        body: body_update,
                        hash: line.hash.clone(),
                    });
                }
            }
        }
    }
    if let Some((seq, _)) = current {
        return Err(format!(
            "refusing truncated rewrite of {path_text}: missing archived line {seq}"
        ));
    }
    Ok(Plan {
        bad_lines: new_bad,
        index_lines,
        session_insert,
        session_update,
        event_inserts,
        event_updates,
    })
}

fn execute_plan(
    tx: &rusqlite::Transaction<'_>,
    source: Source,
    path_text: &str,
    session_id: &str,
    parsed: &ParsedPayload,
    plan: &Plan,
) -> Result<(), String> {
    let bad_lines = plan.bad_lines;
    if plan.session_insert {
        let changed = tx
            .execute(
                "INSERT INTO sessions(source, session_id, project, path, available, bad_lines)
             VALUES (?1, ?2, ?3, ?4, 1, ?5)",
                params![
                    source.as_str(),
                    session_id,
                    parsed.project,
                    path_text,
                    bad_lines
                ],
            )
            .map_err(|err| format!("insert session: {err}"))?;
        if changed != 1 {
            return Err("insert session affected an unexpected number of rows".into());
        }
    } else if plan.session_update {
        let changed = tx
            .execute(
                "UPDATE sessions SET available=1, bad_lines=?3, project=COALESCE(?4, project)
             WHERE source=?1 AND session_id=?2",
                params![source.as_str(), session_id, bad_lines, parsed.project],
            )
            .map_err(|err| format!("update session: {err}"))?;
        if changed != 1 {
            return Err("update session affected an unexpected number of rows".into());
        }
    }
    if !plan.event_inserts.is_empty() {
        let mut stmt = tx
            .prepare(
                "INSERT INTO events(source, session_id, seq, kind, body, line_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|err| format!("prepare event insert: {err}"))?;
        for event in &plan.event_inserts {
            let changed = stmt
                .execute(params![
                    source.as_str(),
                    session_id,
                    event.seq,
                    event.kind,
                    event.body,
                    event.hash
                ])
                .map_err(|err| format!("insert event: {err}"))?;
            if changed != 1 {
                return Err("insert event affected an unexpected number of rows".into());
            }
        }
    }
    if !plan.event_updates.is_empty() {
        let mut stmt = tx
            .prepare(
                "UPDATE events
                 SET kind=COALESCE(?1, kind), body=COALESCE(?2, body), line_hash=?3
                 WHERE source=?4 AND session_id=?5 AND seq=?6",
            )
            .map_err(|err| format!("prepare event update: {err}"))?;
        for event in &plan.event_updates {
            let changed = stmt
                .execute(params![
                    event.kind.as_deref(),
                    event.body.as_deref(),
                    event.hash.as_str(),
                    source.as_str(),
                    session_id,
                    event.seq
                ])
                .map_err(|err| format!("update event: {err}"))?;
            if changed != 1 {
                return Err("update event affected an unexpected number of rows".into());
            }
        }
    }
    index::write_lines(
        tx,
        source.as_str(),
        session_id,
        &parsed.lines,
        &plan.index_lines,
    )
    .map_err(|e| format!("index event: {e}"))?;
    Ok(())
}

/// Stable lowercase content digest for event lines and serialized recipes.
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut message = Vec::with_capacity(data.len() + 72);
    message.extend_from_slice(data);
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in message.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut a = state[0];
        let mut b = state[1];
        let mut c = state[2];
        let mut d = state[3];
        let mut e = state[4];
        let mut f = state[5];
        let mut g = state[6];
        let mut h = state[7];
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }
    let mut out = String::with_capacity(64);
    for word in state {
        write!(&mut out, "{word:08x}").unwrap();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "agentreflect-collector-{name}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn codex_lines(id: &str) -> Vec<String> {
        vec![
            format!(
                r#"{{"timestamp":"2026-12-01T10:00:00Z","type":"session_meta","payload":{{"id":"{id}","cwd":"/work/demo"}}}}"#
            ),
            r#"{"timestamp":"2026-12-01T10:00:01Z","type":"event_msg","payload":{"type":"task_started"}}"#.to_string(),
            r#"{"timestamp":"2026-12-01T10:00:02Z","type":"response_item","payload":{"type":"message"}}"#.to_string(),
        ]
    }

    fn dsh_lines(id: &str) -> Vec<String> {
        vec![
            format!(
                r#"{{"type":"session","id":"{id}","cwd":"/work/dsh","createdAt":1795000000000}}"#
            ),
            r#"{"type":"turn/start","time":1795000001000}"#.to_string(),
            r#"{"type":"tool/call","time":1795000002000,"data":{"name":"bash"}}"#.to_string(),
        ]
    }

    fn snapshot_events(conn: &Connection) -> Vec<(i64, String, Option<String>, Option<String>)> {
        conn.prepare("SELECT seq, kind, body, line_hash FROM events ORDER BY seq")
            .unwrap()
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    #[test]
    fn codex_archive_idempotent_append_partial_and_missing() {
        let dir = temp_dir("codex");
        let db = dir.join("collector.sqlite");
        let file =
            dir.join("rollout-2026-12-01T10-00-00-11111111-1111-4111-8111-111111111111.jsonl");
        let line1 = r#"{"timestamp":"2026-12-01T10:00:00Z","type":"session_meta","payload":{"id":"11111111-1111-4111-8111-111111111111","cwd":"/work/demo"}}"#;
        let line2 = r#"{"timestamp":"2026-12-01T10:00:01Z","type":"event_msg","payload":{"type":"task_started"}}"#;
        let partial = r#"{"type":"response_item""#;
        fs::write(&file, format!("{line1}\n{line2}\n{partial}")).unwrap();

        let mut conn = open_db(&db).unwrap();
        let journal: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal.to_lowercase(), "wal");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 1);

        let outcome = ingest_once(&mut conn, Source::Codex, &file, false).unwrap();
        assert_eq!(
            outcome,
            IngestOutcome::Ingested {
                session_id: "11111111-1111-4111-8111-111111111111".to_string(),
                events: 2,
            }
        );
        let (project, path, available, bad_lines): (String, String, i64, i64) = conn
            .query_row(
                "SELECT project, path, available, bad_lines FROM sessions
                 WHERE source='codex' AND session_id='11111111-1111-4111-8111-111111111111'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(project, "/work/demo");
        assert_eq!(path, file.to_string_lossy());
        assert_eq!(available, 1);
        assert_eq!(bad_lines, 0);
        let rows: Vec<(i64, String, Option<String>, Option<String>)> = conn
            .prepare("SELECT seq, kind, body, line_hash FROM events ORDER BY seq")
            .unwrap()
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, 1);
        assert_eq!(rows[0].1, "session_meta");
        assert_eq!(rows[0].2, None);
        assert_eq!(rows[0].3, Some(sha256_hex(line1.as_bytes())));
        assert_eq!(rows[1].0, 2);
        assert_eq!(rows[1].1, "event_msg");
        assert_eq!(rows[1].2, None);

        let archived_report = ingest_once_report(&mut conn, Source::Codex, &file, true).unwrap();
        assert_eq!(
            archived_report.outcome,
            IngestOutcome::Ingested {
                session_id: "11111111-1111-4111-8111-111111111111".to_string(),
                events: 0,
            }
        );
        let archived: Vec<Option<String>> = conn
            .prepare("SELECT body FROM events ORDER BY seq")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(
            archived,
            vec![Some(line1.to_string()), Some(line2.to_string())]
        );
        let observer = Connection::open(&db).unwrap();
        let data_version_before: i64 = observer
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .unwrap();
        let unchanged = ingest_once_report(&mut conn, Source::Codex, &file, true).unwrap();
        assert_eq!(
            unchanged.outcome,
            IngestOutcome::Ingested {
                session_id: "11111111-1111-4111-8111-111111111111".to_string(),
                events: 0,
            }
        );
        let data_version_after: i64 = observer
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(data_version_before, data_version_after);

        ingest_once(&mut conn, Source::Codex, &file, false).unwrap();
        let count: i64 = conn
            .query_row("SELECT count(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 2);
        let kept: Option<String> = conn
            .query_row("SELECT body FROM events WHERE seq=1", [], |row| row.get(0))
            .unwrap();
        assert_eq!(kept, Some(line1.to_string()));

        fs::write(
            &file,
            format!("{line1}\n{line2}\n{partial},\"payload\":{{}}}}\n"),
        )
        .unwrap();
        let appended = ingest_once_report(&mut conn, Source::Codex, &file, false).unwrap();
        assert_eq!(
            appended.outcome,
            IngestOutcome::Ingested {
                session_id: "11111111-1111-4111-8111-111111111111".to_string(),
                events: 1,
            }
        );
        ingest_once(&mut conn, Source::Codex, &file, false).unwrap();
        let count: i64 = conn
            .query_row("SELECT count(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 3);
        let last: (i64, String) = conn
            .query_row(
                "SELECT seq, kind FROM events ORDER BY seq DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(last, (3, "response_item".to_string()));

        fs::remove_file(&file).unwrap();
        assert_eq!(
            ingest_once(&mut conn, Source::Codex, &file, false).unwrap(),
            IngestOutcome::Unavailable
        );
        let available: i64 = conn
            .query_row(
                "SELECT available FROM sessions WHERE source='codex'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(available, 0);
        let count: i64 = conn
            .query_row("SELECT count(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 3);
        drop(observer);
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn dsh_reads_event_identity_and_cwd_and_reports_bad_lines() {
        let dir = temp_dir("dsh");
        let db = dir.join("dsh.sqlite");
        let session_dir = dir.join("session-demo");
        fs::create_dir_all(&session_dir).unwrap();
        let file = session_dir.join("events.jsonl");
        let lines = [
            r#"{"type":"session","id":"dsh-1","cwd":"/work/dsh","createdAt":1795000000000}"#,
            r#"{"type":"turn/start","time":1795000001000}"#,
            "not json",
            r#"{"type":"tool/call","time":1795000002000,"data":{"name":"bash"}}"#,
        ];
        fs::write(&file, format!("{}\n", lines.join("\n"))).unwrap();
        let mut conn = open_db(&db).unwrap();
        let report = ingest_once_report(&mut conn, Source::Dsh, &file, false).unwrap();
        assert_eq!(
            report.outcome,
            IngestOutcome::Ingested {
                session_id: "dsh-1".to_string(),
                events: 4,
            }
        );
        assert_eq!(report.bad_lines, 1);
        assert_eq!(report.bad_line_numbers, vec![3]);
        let (project, available, bad_lines): (String, i64, i64) = conn
            .query_row(
                "SELECT project, available, bad_lines FROM sessions
                 WHERE source='dsh' AND session_id='dsh-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(project, "/work/dsh");
        assert_eq!(available, 1);
        assert_eq!(bad_lines, 1);
        let seqs: Vec<(i64, String, Option<String>)> = conn
            .prepare("SELECT seq, kind, body FROM events ORDER BY seq")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(
            seqs,
            vec![
                (1, "session".to_string(), None),
                (2, "turn/start".to_string(), None),
                (3, "invalid_json".to_string(), None),
                (4, "tool/call".to_string(), None),
            ]
        );
        let unchanged = ingest_once_report(&mut conn, Source::Dsh, &file, false).unwrap();
        assert_eq!(
            unchanged.outcome,
            IngestOutcome::Ingested {
                session_id: "dsh-1".to_string(),
                events: 0,
            }
        );
        assert_eq!(unchanged.bad_lines, 1);
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_native_session_id_is_rejected_without_writes() {
        let dir = temp_dir("no-identity");
        let db = dir.join("collector.sqlite");
        let codex = dir
            .join("nosid-rollout-2026-12-04T10-00-00-66666666-6666-4666-8666-666666666666.jsonl");
        fs::write(&codex, "{\"type\":\"event_msg\",\"payload\":{}}\n").unwrap();
        let session_dir = dir.join("session-abc");
        fs::create_dir_all(&session_dir).unwrap();
        let dsh = session_dir.join("events.jsonl");
        fs::write(&dsh, "{\"type\":\"turn/start\"}\n").unwrap();
        let mut conn = open_db(&db).unwrap();

        let codex_err = ingest_once(&mut conn, Source::Codex, &codex, true).unwrap_err();
        assert!(
            codex_err.contains("missing native session id"),
            "{codex_err}"
        );
        let dsh_err = ingest_once(&mut conn, Source::Dsh, &dsh, true).unwrap_err();
        assert!(dsh_err.contains("missing native session id"), "{dsh_err}");
        let sessions: i64 = conn
            .query_row("SELECT count(*) FROM sessions", [], |row| row.get(0))
            .unwrap();
        let events: i64 = conn
            .query_row("SELECT count(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(sessions, 0);
        assert_eq!(events, 0);
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unknown_database_version_is_rejected() {
        let dir = temp_dir("unknown-version");
        let db = dir.join("future.sqlite");
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch("CREATE TABLE marker(x INTEGER); INSERT INTO marker VALUES (7); PRAGMA user_version=2;")
                .unwrap();
        }
        let err = open_db(&db).unwrap_err();
        assert!(
            err.contains("unsupported database user_version: 2"),
            "{err}"
        );
        let conn = Connection::open(&db).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 2);
        let sessions: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='sessions'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(sessions, 0);
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn conflicts_truncation_rewrite_and_identity_loss_preserve_archive() {
        let dir = temp_dir("conflicts");
        let db = dir.join("collector.sqlite");
        let file = dir.join("session.jsonl");
        let lines = codex_lines("session-conflict");
        fs::write(&file, format!("{}\n", lines.join("\n"))).unwrap();
        let mut conn = open_db(&db).unwrap();
        ingest_once(&mut conn, Source::Codex, &file, true).unwrap();
        let before_events = snapshot_events(&conn);
        let before_session: (String, String, i64, i64, i64) = conn
            .query_row(
                "SELECT source, path, available, bad_lines, (SELECT count(*) FROM events) FROM sessions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(before_events.len(), 3);
        assert!(before_events.iter().all(|row| row.2.is_some()));

        // Same path changing to a different native session id.
        let changed = codex_lines("session-other");
        fs::write(&file, format!("{}\n", changed.join("\n"))).unwrap();
        let err = ingest_once(&mut conn, Source::Codex, &file, true).unwrap_err();
        assert!(err.contains("session id change"), "{err}");
        assert_eq!(snapshot_events(&conn), before_events);

        // Same id present at a different path.
        let other = dir.join("other.jsonl");
        let same_lines = codex_lines("session-conflict");
        fs::write(&other, format!("{}\n", same_lines.join("\n"))).unwrap();
        let err = ingest_once(&mut conn, Source::Codex, &other, true).unwrap_err();
        assert!(err.contains("different path"), "{err}");
        assert_eq!(snapshot_events(&conn), before_events);

        // Truncating previously archived lines.
        fs::write(&file, format!("{}\n{}\n", lines[0], lines[1])).unwrap();
        let err = ingest_once(&mut conn, Source::Codex, &file, true).unwrap_err();
        assert!(err.contains("truncated rewrite"), "{err}");
        assert_eq!(snapshot_events(&conn), before_events);

        // Rewriting an archived historical line in place.
        let mut rewritten = lines.clone();
        rewritten[1] = r#"{"timestamp":"2026-12-01T10:00:01Z","type":"event_msg","payload":{"type":"changed"}}"#.to_string();
        fs::write(&file, format!("{}\n", rewritten.join("\n"))).unwrap();
        let err = ingest_once(&mut conn, Source::Codex, &file, true).unwrap_err();
        assert!(err.contains("line 2 hash mismatch"), "{err}");
        assert_eq!(snapshot_events(&conn), before_events);

        // Removing the session header makes the file identity-less.
        fs::write(&file, format!("{}\n", lines[1])).unwrap();
        let err = ingest_once(&mut conn, Source::Codex, &file, true).unwrap_err();
        assert!(err.contains("missing native session id"), "{err}");
        assert_eq!(snapshot_events(&conn), before_events);
        let after_session: (String, String, i64, i64, i64) = conn
            .query_row(
                "SELECT source, path, available, bad_lines, (SELECT count(*) FROM events) FROM sessions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(after_session, before_session);

        // Append is accepted, only the new line is counted, and old archive stays.
        let mut appended = lines.clone();
        appended.push(
            r#"{"timestamp":"2026-12-01T10:00:03Z","type":"event_msg","payload":{"type":"new"}}"#
                .to_string(),
        );
        fs::write(&file, format!("{}\n", appended.join("\n"))).unwrap();
        let report = ingest_once_report(&mut conn, Source::Codex, &file, true).unwrap();
        assert_eq!(
            report.outcome,
            IngestOutcome::Ingested {
                session_id: "session-conflict".to_string(),
                events: 1,
            }
        );
        let after_append = snapshot_events(&conn);
        assert_eq!(after_append.len(), 4);
        assert_eq!(&after_append[..3], &before_events[..]);
        assert_eq!(after_append[3].0, 4);
        assert_eq!(after_append[3].2.as_deref(), Some(appended[3].as_str()));
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn bad_lines_of_every_kind_occupy_seq_and_are_reported_once() {
        let dir = temp_dir("bad-lines");
        let db = dir.join("collector.sqlite");
        let file = dir.join("events.jsonl");
        let mut bytes = Vec::new();
        bytes.extend_from_slice(
            br#"{"type":"session","id":"dsh-bad","cwd":"/work/dsh","createdAt":1795000000000}"#,
        );
        bytes.push(b'\n');
        bytes.extend_from_slice(b"not json\n");
        bytes.push(b'\n');
        bytes.extend_from_slice(&[0xff, 0xfe, b'\n']);
        bytes.extend_from_slice(br#"{"type":"turn/start","time":1795000001000}"#);
        bytes.push(b'\n');
        fs::write(&file, &bytes).unwrap();
        let mut conn = open_db(&db).unwrap();
        let report = ingest_once_report(&mut conn, Source::Dsh, &file, true).unwrap();
        assert_eq!(
            report.outcome,
            IngestOutcome::Ingested {
                session_id: "dsh-bad".to_string(),
                events: 5,
            }
        );
        assert_eq!(report.bad_lines, 3);
        assert_eq!(report.bad_line_numbers, vec![2, 3, 4]);
        let rows: Vec<(i64, String, Option<String>, Option<String>)> = snapshot_events(&conn);
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0].0, 1);
        assert!(rows[0].2.is_some());
        assert_eq!(
            rows[1],
            (2, "invalid_json".to_string(), None, rows[1].3.clone())
        );
        assert_eq!(
            rows[2],
            (3, "empty_line".to_string(), None, rows[2].3.clone())
        );
        assert_eq!(
            rows[3],
            (4, "invalid_utf8".to_string(), None, rows[3].3.clone())
        );
        assert_eq!(rows[4].0, 5);
        assert!(rows[4].2.is_some());
        assert!(rows.iter().all(|row| row.3.is_some()));
        let bad_lines: i64 = conn
            .query_row(
                "SELECT bad_lines FROM sessions WHERE source='dsh' AND session_id='dsh-bad'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(bad_lines, 3);
        let unchanged = ingest_once_report(&mut conn, Source::Dsh, &file, true).unwrap();
        assert_eq!(
            unchanged.outcome,
            IngestOutcome::Ingested {
                session_id: "dsh-bad".to_string(),
                events: 0,
            }
        );
        assert_eq!(unchanged.bad_lines, 3);
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn dsh_zstd_and_zst_sources_decode_and_corrupt_preserves_archive() {
        for (ext, id) in [("zstd", "dsh-zstd"), ("zst", "dsh-zst")] {
            let dir = temp_dir(ext);
            let db = dir.join("collector.sqlite");
            let file = dir.join(format!("session.v4.jsonl.{ext}"));
            let raw_lines = dsh_lines(id);
            let raw = format!("{}\n", raw_lines.join("\n"));
            let encoded = zstd::stream::encode_all(raw.as_bytes(), 3).unwrap();
            fs::write(&file, &encoded).unwrap();
            let mut conn = open_db(&db).unwrap();
            let report = ingest_once_report(&mut conn, Source::Dsh, &file, true).unwrap();
            assert_eq!(
                report.outcome,
                IngestOutcome::Ingested {
                    session_id: id.to_string(),
                    events: 3,
                }
            );
            let before = snapshot_events(&conn);
            assert_eq!(before.len(), 3);
            assert_eq!(before[0].2.as_deref(), Some(raw_lines[0].as_str()));
            let project: String = conn
                .query_row(
                    "SELECT project FROM sessions WHERE source='dsh' AND session_id=?1",
                    params![id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(project, "/work/dsh");

            let corrupted = &encoded[..encoded.len() / 2];
            fs::write(&file, corrupted).unwrap();
            let err = ingest_once(&mut conn, Source::Dsh, &file, true).unwrap_err();
            assert!(err.contains("decompress"), "{err}");
            assert_eq!(snapshot_events(&conn), before);
            drop(conn);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn sha256_matches_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
