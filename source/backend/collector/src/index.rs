// Derived facts are independent of retaining event bodies. The event key stays
// stable across archive upgrades. id orders this database only, not event time.
use crate::facts::{extract, Fact};
use rusqlite::{Connection, Statement};
use serde_json::Value;

// Bump when the same validated log line would yield different facts.
// This is independent of the SQLite schema version and read snapshot.
pub(super) const EXTRACTOR_VERSION: i64 = 1;

pub(super) fn install(db: &Connection) -> rusqlite::Result<()> {
    let existing: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='event_facts')",
        [],
        |row| row.get(0),
    )?;
    db.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS event_facts(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source TEXT NOT NULL, session_id TEXT NOT NULL, seq INTEGER NOT NULL,
            phase TEXT NOT NULL, tool TEXT, call_id TEXT, outcome TEXT, time_ms INTEGER,
            extractor_version INTEGER NOT NULL DEFAULT 0,
            UNIQUE(source,session_id,seq)
        );
        CREATE INDEX IF NOT EXISTS facts_session ON event_facts(source,session_id,id);
        CREATE INDEX IF NOT EXISTS facts_tool ON event_facts(tool,id);
        CREATE INDEX IF NOT EXISTS facts_time ON event_facts(time_ms,id);
        CREATE INDEX IF NOT EXISTS facts_pair ON event_facts(source,session_id,call_id,phase,seq)
            WHERE call_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS dataset_revision(
            id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL
        );
        INSERT OR IGNORE INTO dataset_revision VALUES(1,lower(hex(randomblob(16))));
        CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project,source,session_id);
        CREATE INDEX IF NOT EXISTS sessions_path ON sessions(source,path);
    ",
    )?;
    let has_version: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('event_facts') WHERE name='extractor_version')",
        [], |r| r.get(0),
    )?;
    if !has_version {
        db.execute_batch(
            "ALTER TABLE event_facts ADD COLUMN extractor_version INTEGER NOT NULL DEFAULT 0",
        )?;
    }
    // Advance the opaque revision in the same transaction as every change
    // visible through facts. Rollbacks leave existing readers' tokens valid.
    for table in ["sessions", "event_facts"] {
        for op in ["INSERT", "UPDATE", "DELETE"] {
            db.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS revision_{table}_{op}
                 AFTER {op} ON {table} BEGIN
                    UPDATE dataset_revision SET token=lower(hex(randomblob(16))) WHERE id=1;
                 END;"
            ))?;
        }
    }
    if !existing {
        // Recreating a dropped empty table also invalidates prior page cursors.
        db.execute(
            "UPDATE dataset_revision SET token=lower(hex(randomblob(16))) WHERE id=1",
            [],
        )?;
        // Migrate archived streams without opening any client files. Legacy
        // reference-only rows require a verified replay before attribution.
        let mut query =
            db.prepare("SELECT source,session_id,seq,body FROM events ORDER BY rowid")?;
        let mut rows = query.query([])?;
        let mut insert = statement(db, 1)?;
        while let Some(row) = rows.next()? {
            let source: String = row.get(0)?;
            let session: String = row.get(1)?;
            let body: Option<String> = row.get(3)?;
            bind(
                &mut insert,
                0,
                &source,
                &session,
                row.get(2)?,
                body.as_deref(),
                "unindexed",
            )?;
            let changed = insert.raw_execute()?;
            if changed != 1 {
                return Err(rusqlite::Error::StatementChangedRows(changed));
            }
        }
    }
    Ok(())
}

const COLUMNS: usize = 8;
const MAX_BATCH: usize = 64;
const MAX_PAYLOAD: usize = 1024 * 1024;

fn statement(db: &Connection, n: usize) -> rusqlite::Result<Statement<'_>> {
    let tuples = vec![format!("(?,?,?,?,?,?,?,?,{EXTRACTOR_VERSION})"); n].join(",");
    db.prepare(&format!(
        "INSERT INTO event_facts(source,session_id,seq,phase,tool,call_id,outcome,time_ms,extractor_version)
        VALUES {tuples}
        ON CONFLICT(source,session_id,seq) DO UPDATE SET
        phase=excluded.phase,tool=excluded.tool,call_id=excluded.call_id,
        outcome=excluded.outcome,time_ms=excluded.time_ms,
        extractor_version=excluded.extractor_version"
    ))
}

// A row-level trigger makes SQLite create a statement journal. Bound that
// overhead by batching parameter sets, while allowing a large row to stand alone.
pub(super) fn write_lines(
    db: &Connection,
    source: &str,
    session: &str,
    lines: &[super::ParsedLine<'_>],
    indices: &[usize],
) -> rusqlite::Result<()> {
    let mut remaining = indices;
    let mut batch = if indices.len() >= MAX_BATCH {
        Some(statement(db, MAX_BATCH)?)
    } else {
        None
    };
    while !remaining.is_empty() {
        let mut size = 0;
        let mut n = 0;
        for &pos in remaining.iter().take(MAX_BATCH) {
            let bytes = lines[pos].raw.map_or(0, str::len);
            if n != 0 && size + bytes > MAX_PAYLOAD {
                break;
            }
            n += 1;
            size += bytes;
        }
        let mut small;
        let stmt = match batch.as_mut() {
            Some(stmt) if n == MAX_BATCH => stmt,
            _ => {
                small = statement(db, n)?;
                &mut small
            }
        };
        for (i, &pos) in remaining[..n].iter().enumerate() {
            let line = &lines[pos];
            bind(
                stmt,
                i * COLUMNS,
                source,
                session,
                line.seq,
                line.raw,
                "invalid",
            )?;
        }
        let changed = stmt.raw_execute()?;
        if changed != n {
            return Err(rusqlite::Error::StatementChangedRows(changed));
        }
        remaining = &remaining[n..];
    }
    Ok(())
}

fn bind(
    stmt: &mut Statement<'_>,
    base: usize,
    source: &str,
    session: &str,
    seq: i64,
    raw: Option<&str>,
    absent: &'static str,
) -> rusqlite::Result<()> {
    let fact = match raw {
        Some(line) => match serde_json::from_str::<Value>(line) {
            Ok(record) => extract(source, &record),
            Err(_) => Fact {
                phase: "invalid",
                ..Fact::default()
            },
        },
        None => Fact {
            phase: absent,
            ..Fact::default()
        },
    };
    stmt.raw_bind_parameter(base + 1, source)?;
    stmt.raw_bind_parameter(base + 2, session)?;
    stmt.raw_bind_parameter(base + 3, seq)?;
    stmt.raw_bind_parameter(base + 4, fact.phase)?;
    stmt.raw_bind_parameter(base + 5, fact.tool)?;
    stmt.raw_bind_parameter(base + 6, fact.call_id)?;
    stmt.raw_bind_parameter(base + 7, fact.outcome)?;
    stmt.raw_bind_parameter(base + 8, fact.time_ms)
}
