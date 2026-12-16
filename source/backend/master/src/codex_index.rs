//! Private, one-shot Codex reads. Never register these projections on the event socket.
mod ownership;
use crate::{is_wal_database, open_source_readonly, with_suffix};
use rusqlite::{Connection, Result as SqlResult};
use serde::Serialize;
use std::collections::HashSet;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::str::FromStr;

const INDEX_PROTOCOL_VERSION: u8 = 1;
// At this instant UTC+8 reaches year 10000, outside the history calendar.
const CREATED_MS_EXCLUSIVE_UPPER_BOUND: i64 = 253_402_272_000_000;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Projection {
    /// Active threads only when the client records archive status.
    Directory,
    /// Active directory and cumulative usage from the same transaction.
    Usage,
    /// The full directory, including both active and archived threads.
    Archived,
    /// Session creation times and cumulative usage across both scopes.
    History,
}

impl FromStr for Projection {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "directory" => Ok(Self::Directory),
            "archived" => Ok(Self::Archived),
            "usage" => Ok(Self::Usage),
            "history" => Ok(Self::History),
            _ => Err("expected directory, usage, archived or history".into()),
        }
    }
}

#[derive(Serialize)]
struct Response<T> {
    version: u8,
    projection: Projection,
    data: T,
}

#[derive(Serialize)]
struct Project {
    id: String,
    name: Option<String>,
    path: Option<String>,
}

#[derive(Serialize)]
struct Thread {
    id: String,
    project_id: Option<String>,
    cwd: Option<String>,
    name: Option<String>,
    model: Option<String>,
    agent_nickname: Option<String>,
    agent_role: Option<String>,
    thread_source: Option<String>,
    rollout_path: Option<String>,
    is_pinned: Option<i64>,
    #[serde(rename = "updated")]
    updated_ms: Option<Millis>,
    #[serde(rename = "created")]
    created_ms: Option<i64>,
    archived: i64,
}

// Keep the SQLite numeric representation: fractional seconds can produce
// REAL milliseconds. Converting all values to f64 also changes snapshot hashes.
#[derive(Serialize)]
#[serde(untagged)]
enum Millis {
    Whole(i64),
    Real(f64),
}

impl rusqlite::types::FromSql for Millis {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        use rusqlite::types::{FromSqlError, ValueRef};
        match value {
            ValueRef::Integer(n) => Ok(Self::Whole(n)),
            ValueRef::Real(n) if n.is_finite() => Ok(Self::Real(n)),
            _ => Err(FromSqlError::InvalidType),
        }
    }
}

#[derive(Serialize)]
struct Directory {
    ownership: ownership::Ownership,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_ownership: Option<ownership::Ownership>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<History>,
    projects: Vec<Project>,
    threads: Vec<Thread>,
    // Protocol v1 orders each pair as (parent_thread_id, child_thread_id).
    edges: Vec<(String, String)>,
}

#[derive(Serialize)]
struct SessionUsage {
    id: String,
    created_ms: Option<i64>,
    // Zero is the client default. Keep the session ID even when usage is unknown
    // so the history reader cannot count the same session again from a log.
    #[serde(rename = "tokens")]
    cumulative_tokens: Option<i64>,
}

#[derive(Serialize)]
struct History {
    // Only missing source columns set this flag. Invalid individual values
    // are represented by null on the affected session.
    partial: bool,
    sessions: Vec<SessionUsage>,
}

// Only these two fixed column names can enter SQL. Match the Python reader's
// numeric range before conversion so that sentinel dates cannot win the fallback.
fn creation_ms_sql(columns: &HashSet<String>) -> Option<String> {
    let mut cases = Vec::new();
    for (name, scale) in [("created_at_ms", 1), ("created_at", 1000)] {
        if columns.contains(name) {
            let exclusive_limit = CREATED_MS_EXCLUSIVE_UPPER_BOUND / scale;
            cases.push(format!(
                "WHEN typeof({name}) IN ('integer','real') AND {name} > 0 AND {name} < {exclusive_limit}
                 THEN CAST({name} * {scale} AS INTEGER)"
            ));
        }
    }
    (!cases.is_empty()).then(|| format!("CASE {} END", cases.join(" ")))
}

fn read_history(db: &Connection, columns: &HashSet<String>) -> SqlResult<History> {
    let creation_expression = creation_ms_sql(columns);
    let has_token_column = columns.contains("tokens_used");
    let partial = creation_expression.is_none() || !has_token_column;
    let created_ms_sql = creation_expression.as_deref().unwrap_or("NULL");
    let cumulative_tokens_sql = if has_token_column {
        "CASE WHEN typeof(tokens_used)='integer' AND tokens_used>0 THEN tokens_used END"
    } else {
        "NULL"
    };
    let mut query = db.prepare(&format!(
        "SELECT id, {created_ms_sql}, {cumulative_tokens_sql} FROM threads"
    ))?;
    let sessions = query
        .query_map([], |row| {
            Ok(SessionUsage {
                id: row.get(0)?,
                created_ms: row.get(1)?,
                cumulative_tokens: row.get(2)?,
            })
        })?
        .collect::<SqlResult<_>>()?;
    Ok(History { partial, sessions })
}

fn read_directory(
    db: &Connection,
    columns: &HashSet<String>,
    include_archived: bool,
) -> SqlResult<Directory> {
    let projects: Vec<Project> = db
        .prepare(
            "SELECT p.id, p.name, r.path FROM projects p LEFT JOIN project_roots r
         ON p.id=r.project_id AND r.position=0 ORDER BY p.position,p.name",
        )?
        .query_map([], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                path: row.get(2)?,
            })
        })?
        .collect::<SqlResult<_>>()?;

    let creation_expression = creation_ms_sql(columns);
    let created_ms_sql = creation_expression.as_deref().unwrap_or("NULL");
    let archived_sql = if columns.contains("archived") {
        "coalesce(archived,0)"
    } else {
        "0"
    };
    let archive_filter_sql = if include_archived || !columns.contains("archived") {
        ""
    } else {
        "WHERE coalesce(archived,0)=0"
    };
    let threads: Vec<Thread> = db
        .prepare(&format!(
            "SELECT id,project_id,cwd,name,model,agent_nickname,agent_role,thread_source,
                rollout_path,is_pinned,coalesce(recency_at_ms,updated_at*1000) AS updated,
                {created_ms_sql} AS created,{archived_sql} AS archived
         FROM threads {archive_filter_sql} ORDER BY is_pinned DESC,updated DESC,id"
        ))?
        .query_map([], |row| {
            Ok(Thread {
                id: row.get("id")?,
                project_id: row.get("project_id")?,
                cwd: row.get("cwd")?,
                name: row.get("name")?,
                model: row.get("model")?,
                agent_nickname: row.get("agent_nickname")?,
                agent_role: row.get("agent_role")?,
                thread_source: row.get("thread_source")?,
                rollout_path: row.get("rollout_path")?,
                is_pinned: row.get("is_pinned")?,
                updated_ms: row.get("updated")?,
                created_ms: row.get("created")?,
                archived: row.get("archived")?,
            })
        })?
        .collect::<SqlResult<_>>()?;
    let edges: Vec<(String, String)> = db
        .prepare("SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<SqlResult<_>>()?;
    Ok(Directory {
        ownership: ownership::resolve(&projects, &threads, &edges, include_archived),
        active_ownership: include_archived
            .then(|| ownership::resolve(&projects, &threads, &edges, false)),
        usage: None,
        projects,
        threads,
        edges,
    })
}

fn respond<T: Serialize>(
    output: impl Write,
    projection: Projection,
    data: T,
) -> Result<(), String> {
    let mut writer = BufWriter::new(output);
    serde_json::to_writer(
        &mut writer,
        &Response {
            version: INDEX_PROTOCOL_VERSION,
            projection,
            data,
        },
    )
    .map_err(|_| "cannot encode Codex index")?;
    writer
        .flush()
        .map_err(|_| "cannot flush Codex index".into())
}

/// Write one private v1 projection from a single read transaction.
///
/// The result can contain native IDs and paths. Send it only to a trusted local
/// reader. Commit before writing so a slow pipe cannot hold the WAL snapshot.
///
/// # Errors
/// Returns an error if the database cannot be read consistently, a required
/// column is unavailable, or the output cannot be encoded or flushed.
pub fn write(path: &Path, projection: Projection, output: impl Write) -> Result<(), String> {
    let source = path
        .canonicalize()
        .map_err(|_| "cannot locate Codex index")?;
    if is_wal_database(&source)
        && with_suffix(&source, "-wal").exists() != with_suffix(&source, "-shm").exists()
    {
        return Err("incomplete Codex WAL sidecars".into());
    }
    let mut db = open_source_readonly(&source).map_err(|_| "cannot open Codex index")?;
    let tx = db
        .connection_mut()
        .transaction()
        .map_err(|_| "cannot start Codex read")?;
    let thread_columns = tx
        .prepare("PRAGMA table_info(threads)")
        .and_then(|mut stmt| {
            stmt.query_map([], |row| row.get(1))?
                .collect::<SqlResult<_>>()
        })
        .map_err(|_| "cannot inspect Codex threads")?;
    match projection {
        Projection::History => {
            let history =
                read_history(&tx, &thread_columns).map_err(|_| "cannot read Codex history")?;
            tx.commit().map_err(|_| "cannot finish Codex read")?;
            respond(output, projection, history)
        }
        Projection::Directory | Projection::Usage | Projection::Archived => {
            let include_archived = matches!(projection, Projection::Archived);
            let mut directory = read_directory(&tx, &thread_columns, include_archived)
                .map_err(|_| "cannot read Codex directory")?;
            if matches!(projection, Projection::Usage) {
                directory.usage = Some(
                    read_history(&tx, &thread_columns).map_err(|_| "cannot read Codex usage")?,
                );
            }
            tx.commit().map_err(|_| "cannot finish Codex read")?;
            respond(output, projection, directory)
        }
    }
}
