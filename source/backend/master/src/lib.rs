pub mod codex_index;
mod facts;
mod rollup;
use rusqlite::{params_from_iter, Connection, ErrorCode, OpenFlags, Row, TransactionBehavior};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fmt;
use std::fs::{self, File, OpenOptions};
#[cfg(unix)]
use std::io;
use std::io::{ErrorKind, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
#[cfg(unix)]
use std::os::unix::io::AsRawFd;
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
#[cfg(windows)]
use uds_windows::{UnixListener, UnixStream};

pub const SCHEMA_VERSION: i64 = 1;
pub const SOURCES: [&str; 2] = ["codex", "dsh"];
pub const MAX_REQUEST_BYTES: usize = 64 * 1024;

const SERVER_IO_TIMEOUT: Duration = Duration::from_secs(2);
const SNAPSHOT_ATTEMPTS: usize = 3;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug)]
pub enum QueryError {
    Invalid(String),
    Open(String),
    Database(String),
}

impl QueryError {
    pub fn message(&self) -> String {
        match self {
            Self::Invalid(message) | Self::Open(message) => message.clone(),
            Self::Database(message) => format!("database query failed: {message}"),
        }
    }
}

impl fmt::Display for QueryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message())
    }
}

impl std::error::Error for QueryError {}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct QueryRequest {
    pub project: Option<String>,
    pub source: Option<String>,
    pub session: Option<String>,
}

impl QueryRequest {
    pub fn validate(&self) -> Result<(), String> {
        if let Some(source) = &self.source {
            validate_source(source)?;
        }
        if self.source.is_some() != self.session.is_some() {
            return Err("source and session must be provided together".to_string());
        }
        Ok(())
    }
}

pub fn validate_source(source: &str) -> Result<(), String> {
    if SOURCES.contains(&source) {
        Ok(())
    } else {
        Err(format!("unknown source: {source} (expected codex or dsh)"))
    }
}

pub fn parse_request_line(line: &[u8]) -> Result<QueryRequest, String> {
    let value: Value =
        serde_json::from_slice(line).map_err(|err| format!("invalid request JSON: {err}"))?;
    let object = value
        .as_object()
        .ok_or_else(|| "request must be a JSON object".to_string())?;
    parse_scope(object)
}

fn parse_scope(object: &serde_json::Map<String, Value>) -> Result<QueryRequest, String> {
    let mut request = QueryRequest::default();
    for (key, value) in object {
        let field = match key.as_str() {
            "project" => &mut request.project,
            "source" => &mut request.source,
            "session" => &mut request.session,
            other => return Err(format!("unknown request field: {other}")),
        };
        let text = value
            .as_str()
            .ok_or_else(|| format!("field \"{key}\" must be a string"))?;
        *field = Some(text.to_string());
    }
    request.validate()?;
    Ok(request)
}

// Keep the existing QueryRequest struct and its public legacy parser intact.
pub struct ReadRequest {
    scope: QueryRequest,
    facts: Option<facts::FactFilter>,
}

impl ReadRequest {
    pub fn parse(mut value: Value) -> Result<Self, String> {
        let fields = value
            .as_object_mut()
            .ok_or_else(|| "request must be a JSON object".to_string())?;
        let facts = facts::FactFilter::take(fields)?;
        let scope = parse_scope(fields)?;
        Ok(Self { scope, facts })
    }

    pub fn execute(&self, db_path: &Path) -> Result<Value, QueryError> {
        execute_read(db_path, &self.scope, self.facts.as_ref())
    }
}

enum OpenFailure {
    WalTransition,
    User(String),
    Sqlite(rusqlite::Error),
}

struct TempDir {
    path: Option<PathBuf>,
}

impl TempDir {
    fn create_private() -> Result<Self, String> {
        let base = std::env::temp_dir();
        for _ in 0..100 {
            let sequence = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let candidate = base.join(format!("ar-db-{}-{}", std::process::id(), sequence));
            #[cfg(unix)]
            let created = fs::DirBuilder::new().mode(0o700).create(&candidate);
            #[cfg(windows)]
            let created = win_local::create_dir(&candidate);
            match created {
                Ok(()) => {
                    #[cfg(unix)]
                    if let Err(err) =
                        fs::set_permissions(&candidate, fs::Permissions::from_mode(0o700))
                    {
                        let _ = fs::remove_dir_all(&candidate);
                        return Err(format!("set snapshot directory permissions: {err}"));
                    }
                    return Ok(Self {
                        path: Some(candidate),
                    });
                }
                Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(format!("create snapshot directory: {err}")),
            }
        }
        Err("create snapshot directory: too many name collisions".to_string())
    }

    fn path(&self) -> &Path {
        self.path.as_deref().expect("temporary directory path")
    }

    fn into_path(mut self) -> PathBuf {
        self.path.take().expect("temporary directory path")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = fs::remove_dir_all(path);
        }
    }
}

pub struct ReadOnlyDb {
    conn: Option<Connection>,
    snapshot_dir: Option<PathBuf>,
}

impl ReadOnlyDb {
    fn new(conn: Connection, snapshot_dir: Option<PathBuf>) -> Self {
        Self {
            conn: Some(conn),
            snapshot_dir,
        }
    }

    fn connection_mut(&mut self) -> &mut Connection {
        self.conn.as_mut().expect("open database connection")
    }
}

impl Drop for ReadOnlyDb {
    fn drop(&mut self) {
        // Close SQLite before removing any private snapshot directory.
        self.conn.take();
        if let Some(directory) = self.snapshot_dir.take() {
            let _ = fs::remove_dir_all(directory);
        }
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut value = path.as_os_str().to_os_string();
    value.push(suffix);
    PathBuf::from(value)
}

fn has_wal_sidecars(path: &Path) -> Result<bool, OpenFailure> {
    for suffix in ["-wal", "-shm"] {
        if with_suffix(path, suffix)
            .try_exists()
            .map_err(|err| OpenFailure::User(format!("inspect WAL sidecar: {err}")))?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn is_wal_database(path: &Path) -> bool {
    let Ok(mut handle) = File::open(path) else {
        return false;
    };
    let mut header = [0u8; 20];
    let mut filled = 0usize;
    while filled < header.len() {
        match handle.read(&mut header[filled..]) {
            Ok(0) => break,
            Ok(count) => filled += count,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    }
    filled == header.len()
        && &header[..16] == b"SQLite format 3\0"
        && header[18] == 2
        && header[19] == 2
}

fn is_cantopen(error: &rusqlite::Error) -> bool {
    if error.sqlite_error_code() == Some(ErrorCode::CannotOpen) {
        return true;
    }
    error
        .to_string()
        .to_ascii_lowercase()
        .contains("unable to open database file")
}

fn open_mode_ro(path: &Path) -> Result<Connection, OpenFailure> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(OpenFailure::Sqlite)?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(OpenFailure::Sqlite)?;
    conn.execute_batch("PRAGMA query_only = ON;")
        .map_err(OpenFailure::Sqlite)?;
    Ok(conn)
}

fn copy_clean_wal_snapshot(source: &Path, snapshot: &Path) -> Result<(), OpenFailure> {
    if has_wal_sidecars(source)? {
        return Err(OpenFailure::WalTransition);
    }
    #[cfg(windows)]
    let guard = {
        use std::os::windows::fs::OpenOptionsExt;
        OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(source)
            .map_err(|_| OpenFailure::WalTransition)?
    };
    let before = fs::metadata(source)
        .map_err(|err| OpenFailure::User(format!("inspect database: {err}")))?;
    // Copy-on-write on supporting filesystems. The caller discards the entire
    // private directory if a writer starts while this file is being copied.
    let copied = fs::copy(source, snapshot)
        .map_err(|err| OpenFailure::User(format!("copy database snapshot: {err}")))?;
    let after = fs::metadata(source)
        .map_err(|err| OpenFailure::User(format!("inspect database: {err}")))?;
    #[cfg(windows)]
    let unchanged = copied == before.len()
        && before.len() == after.len()
        && before.modified().ok() == after.modified().ok()
        && guard.metadata().is_ok();
    #[cfg(unix)]
    let unchanged = copied == before.size()
        && before.dev() == after.dev()
        && before.ino() == after.ino()
        && before.size() == after.size()
        && before.mtime() == after.mtime()
        && before.mtime_nsec() == after.mtime_nsec();
    if !unchanged || has_wal_sidecars(source)? {
        return Err(OpenFailure::WalTransition);
    }
    Ok(())
}

fn open_clean_wal_snapshot(source: &Path) -> Result<ReadOnlyDb, OpenFailure> {
    let temp_dir = TempDir::create_private().map_err(OpenFailure::User)?;
    let snapshot = temp_dir.path().join(
        source
            .file_name()
            .ok_or_else(|| OpenFailure::User("database has no file name".to_string()))?,
    );
    copy_clean_wal_snapshot(source, &snapshot)?;
    // A private empty WAL lets read-only WAL handling build its own SHM index
    // without ever touching sidecars next to the source database.
    let wal = with_suffix(&snapshot, "-wal");
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&wal)
        .map_err(|err| OpenFailure::User(format!("create snapshot WAL: {err}")))?;
    let conn = open_mode_ro(&snapshot)?;
    Ok(ReadOnlyDb::new(conn, Some(temp_dir.into_path())))
}

pub fn open_readonly(db_path: &Path) -> Result<ReadOnlyDb, String> {
    let mut db = open_source_readonly(db_path)?;
    let version: i64 = db
        .connection_mut()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|err| format!("cannot open database read-only: {err}"))?;
    if version != SCHEMA_VERSION {
        return Err(format!(
            "unsupported database version {version}; expected {SCHEMA_VERSION}"
        ));
    }
    Ok(db)
}

fn open_source_readonly(db_path: &Path) -> Result<ReadOnlyDb, String> {
    let metadata = match fs::metadata(db_path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Err(format!("database does not exist: {}", db_path.display()));
        }
        Err(err) => {
            return Err(format!(
                "cannot inspect database {}: {err}",
                db_path.display()
            ));
        }
    };
    if !metadata.is_file() {
        return Err(format!(
            "database is not a regular file: {}",
            db_path.display()
        ));
    }
    let source = fs::canonicalize(db_path)
        .map_err(|err| format!("cannot open database read-only: {err}"))?;

    // Each attempt chooses a fresh strategy. Retrying only the copy would
    // keep ignoring the WAL that just became authoritative.
    for _ in 0..SNAPSHOT_ATTEMPTS {
        match open_current_source(&source) {
            Ok(db) => return Ok(db),
            Err(OpenFailure::WalTransition) => continue,
            Err(OpenFailure::User(message)) => return Err(message),
            Err(OpenFailure::Sqlite(error)) => {
                return Err(format!("cannot open database read-only: {error}"));
            }
        }
    }
    Err("database changed while creating a read-only snapshot; retry when idle".into())
}

fn open_current_source(source: &Path) -> Result<ReadOnlyDb, OpenFailure> {
    // A read-only SQLite handle can create sidecars on a clean WAL database.
    // Never pass a known clean WAL database to SQLite in the source directory.
    if !has_wal_sidecars(source)? && is_wal_database(source) {
        return open_clean_wal_snapshot(source);
    }
    match open_mode_ro(source) {
        Ok(conn) => Ok(ReadOnlyDb::new(conn, None)),
        Err(OpenFailure::Sqlite(error))
            if is_cantopen(&error) && !has_wal_sidecars(source)? && is_wal_database(source) =>
        {
            Err(OpenFailure::WalTransition)
        }
        Err(error) => Err(error),
    }
}

struct SessionRow {
    source: String,
    session_id: String,
    project: Option<String>,
    path: Option<String>,
    available: bool,
    event_count: i64,
    archived_count: i64,
}

fn map_summary_row(row: &Row<'_>) -> rusqlite::Result<SessionRow> {
    let available = row
        .get::<_, Option<i64>>(4)?
        .map(|value| value != 0)
        .unwrap_or(false);
    Ok(SessionRow {
        source: row.get(0)?,
        session_id: row.get(1)?,
        project: row.get(2)?,
        path: row.get(3)?,
        available,
        event_count: row.get(5)?,
        archived_count: row.get(6)?,
    })
}

fn session_summary_json(row: &SessionRow) -> Value {
    json!({
        "source": row.source.clone(),
        "session_id": row.session_id.clone(),
        "project": row.project.clone(),
        "path": row.path.clone(),
        "available": row.available,
        "event_count": row.event_count,
        "archived_count": row.archived_count,
    })
}

fn query_summary(conn: &Connection, project: Option<&str>) -> rusqlite::Result<Value> {
    const SELECT: &str = "
        SELECT s.source, s.session_id, s.project, s.path, s.available,
               COUNT(e.seq) AS event_count,
               COALESCE(SUM(CASE WHEN e.body IS NOT NULL THEN 1 ELSE 0 END), 0)
                   AS archived_count
        FROM sessions AS s
        LEFT JOIN events AS e
          ON e.source = s.source AND e.session_id = s.session_id
    ";
    const GROUP_ORDER: &str = "
        GROUP BY s.source, s.session_id, s.project, s.path, s.available
        ORDER BY s.project, s.source, s.session_id
    ";
    let sql = if project.is_some() {
        format!("{SELECT} WHERE s.project = ? {GROUP_ORDER}")
    } else {
        format!("{SELECT} {GROUP_ORDER}")
    };
    let mut statement = conn.prepare(&sql)?;
    let parameters: Vec<&str> = project.into_iter().collect();
    let rows = statement.query_map(params_from_iter(parameters), map_summary_row)?;

    let mut grouped: BTreeMap<Option<String>, BTreeMap<String, Vec<SessionRow>>> = BTreeMap::new();
    for row in rows {
        let row = row?;
        grouped
            .entry(row.project.clone())
            .or_default()
            .entry(row.source.clone())
            .or_default()
            .push(row);
    }

    let mut project_keys: Vec<Option<String>> = grouped.keys().cloned().collect();
    project_keys.sort_by(|left, right| match (left, right) {
        (Some(left), Some(right)) => left.cmp(right),
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
    });

    let mut projects = Vec::with_capacity(project_keys.len());
    for project_key in project_keys {
        let sources_map = grouped.remove(&project_key).unwrap_or_default();
        let mut sources = Vec::with_capacity(sources_map.len());
        for (source, mut sessions) in sources_map {
            sessions.sort_by(|left, right| left.session_id.cmp(&right.session_id));
            let session_values: Vec<Value> = sessions.iter().map(session_summary_json).collect();
            sources.push(json!({
                "source": source,
                "sessions": session_values,
            }));
        }
        projects.push(json!({
            "project": project_key,
            "sources": sources,
        }));
    }

    Ok(json!({
        "schema_version": SCHEMA_VERSION,
        "projects": projects,
    }))
}

fn query_session(
    conn: &Connection,
    source: &str,
    session_id: &str,
    project: Option<&str>,
) -> rusqlite::Result<Value> {
    const BASE_SELECT: &str = "
        SELECT s.source, s.session_id, s.project, s.path, s.available,
               (SELECT COUNT(*) FROM events AS e
                 WHERE e.source = s.source AND e.session_id = s.session_id)
                   AS event_count,
               (SELECT COUNT(*) FROM events AS e
                 WHERE e.source = s.source AND e.session_id = s.session_id
                   AND e.body IS NOT NULL)
                   AS archived_count
        FROM sessions AS s
        WHERE s.source = ? AND s.session_id = ?
    ";
    let sql = if project.is_some() {
        format!("{BASE_SELECT} AND s.project = ?")
    } else {
        BASE_SELECT.to_string()
    };
    let mut parameters: Vec<&str> = vec![source, session_id];
    if let Some(project) = project {
        parameters.push(project);
    }
    let mut statement = conn.prepare(&sql)?;
    let mut rows = statement.query(params_from_iter(parameters))?;
    let summary = match rows.next()? {
        Some(row) => Some(map_summary_row(row)?),
        None => None,
    };
    drop(rows);
    drop(statement);

    let Some(summary) = summary else {
        return Ok(json!({
            "schema_version": SCHEMA_VERSION,
            "session": Value::Null,
        }));
    };

    let mut event_statement = conn.prepare(
        "SELECT seq, kind, body
         FROM events
         WHERE source = ? AND session_id = ?
         ORDER BY seq",
    )?;
    let event_rows = event_statement.query_map([source, session_id], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
        ))
    })?;
    let mut events = Vec::new();
    for event in event_rows {
        let (seq, kind, body) = event?;
        let archived = body.is_some();
        events.push(json!({
            "seq": seq,
            "kind": kind,
            "archived": archived,
            "body": body,
        }));
    }

    let mut session = session_summary_json(&summary);
    if let Some(object) = session.as_object_mut() {
        object.insert("events".to_string(), Value::Array(events));
    }
    Ok(json!({
        "schema_version": SCHEMA_VERSION,
        "session": session,
    }))
}

pub fn execute_request(db_path: &Path, request: &QueryRequest) -> Result<Value, QueryError> {
    execute_read(db_path, request, None)
}

fn execute_read(
    db_path: &Path,
    request: &QueryRequest,
    facts: Option<&facts::FactFilter>,
) -> Result<Value, QueryError> {
    request.validate().map_err(QueryError::Invalid)?;
    let mut db = open_readonly(db_path).map_err(QueryError::Open)?;
    let connection = db.connection_mut();
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Deferred)
        .map_err(|err| QueryError::Database(err.to_string()))?;
    // The revision pin and data must come from the same SQLite read snapshot.
    let revision = facts
        .and_then(|f| f.snapshot.as_deref())
        .map(|expected| facts::check_revision(&transaction, expected))
        .transpose()?;
    let mut payload = match (facts, &request.source, &request.session) {
        (Some(filter), _, _) => filter.query(&transaction, request),
        (None, Some(source), Some(session)) => {
            query_session(&transaction, source, session, request.project.as_deref())
        }
        _ => query_summary(&transaction, request.project.as_deref()),
    }
    .map_err(|err| QueryError::Database(err.to_string()))?;
    if let Some(token) = revision {
        payload["snapshot"] = Value::String(token);
    }
    transaction
        .commit()
        .map_err(|err| QueryError::Database(err.to_string()))?;
    Ok(payload)
}

#[cfg(unix)]
mod local_socket {
    use super::*;
    fn validate_private_directory(path: &Path, metadata: &fs::Metadata) -> Result<(), String> {
        let mode = metadata.permissions().mode();
        if mode & 0o077 != 0 {
            return Err(format!(
                "socket directory is not private: {} (remove group/other permissions)",
                path.display()
            ));
        }
        if mode & 0o300 != 0o300 {
            return Err(format!(
                "socket directory is not writable and searchable by its owner: {}",
                path.display()
            ));
        }
        if metadata.uid() != current_euid() {
            return Err(format!(
                "socket directory is not owned by the current user: {}",
                path.display()
            ));
        }
        Ok(())
    }

    fn current_euid() -> u32 {
        extern "C" {
            fn geteuid() -> u32;
        }
        // SAFETY: geteuid takes no arguments, has no preconditions, and only reads
        // the process's effective user id.
        unsafe { geteuid() }
    }

    struct DirectoryLock {
        file: File,
    }

    impl DirectoryLock {
        fn acquire(directory: &Path) -> Result<Self, String> {
            let file = File::open(directory).map_err(|err| {
                format!(
                    "cannot open socket directory for locking {}: {err}",
                    directory.display()
                )
            })?;
            loop {
                // SAFETY: flock operates on a valid open file descriptor; the
                // directory handle stays alive in this guard until Drop unlocks it.
                let result = unsafe { flock(file.as_raw_fd(), LOCK_EX) };
                if result == 0 {
                    return Ok(Self { file });
                }
                let err = io::Error::last_os_error();
                if err.kind() != ErrorKind::Interrupted {
                    return Err(format!(
                        "lock socket directory {}: {err}",
                        directory.display()
                    ));
                }
            }
        }
    }

    impl Drop for DirectoryLock {
        fn drop(&mut self) {
            // SAFETY: the descriptor is valid for the lifetime of this guard.
            unsafe {
                flock(self.file.as_raw_fd(), LOCK_UN);
            }
        }
    }

    const LOCK_EX: i32 = 2;
    const LOCK_UN: i32 = 8;

    extern "C" {
        fn flock(fd: i32, operation: i32) -> i32;
    }

    fn recover_stale_socket(socket_path: &Path, metadata: &fs::Metadata) -> Result<(), String> {
        if !metadata.file_type().is_socket() {
            return Err(format!(
                "socket path already exists and is not a stale socket: {}",
                socket_path.display()
            ));
        }
        if metadata.uid() != current_euid() {
            return Err(format!(
                "socket is not owned by the current user: {}",
                socket_path.display()
            ));
        }
        let device = metadata.dev();
        let inode = metadata.ino();
        match UnixStream::connect(socket_path) {
            Ok(stream) => {
                drop(stream);
                return Err(format!(
                    "socket path is active; refusing to recover stale socket: {}",
                    socket_path.display()
                ));
            }
            Err(err) if err.kind() == ErrorKind::ConnectionRefused => {}
            Err(err) => {
                return Err(format!(
                    "cannot verify stale socket {}: {err}",
                    socket_path.display()
                ));
            }
        }
        let current = fs::symlink_metadata(socket_path).map_err(|err| {
            format!(
                "socket path changed during stale recovery {}: {err}",
                socket_path.display()
            )
        })?;
        if !current.file_type().is_socket()
            || current.uid() != current_euid()
            || current.dev() != device
            || current.ino() != inode
        {
            return Err(format!(
                "socket path changed during stale recovery: {}",
                socket_path.display()
            ));
        }
        fs::remove_file(socket_path)
            .map_err(|err| format!("remove stale socket {}: {err}", socket_path.display()))
    }

    pub(super) fn bind_private_socket(
        socket_path: &Path,
        recover_stale: bool,
    ) -> Result<UnixListener, String> {
        let file_name = socket_path
            .file_name()
            .ok_or_else(|| format!("socket path has no file name: {}", socket_path.display()))?;
        if file_name.is_empty() {
            return Err(format!(
                "socket path has no file name: {}",
                socket_path.display()
            ));
        }
        let parent = match socket_path.parent() {
            Some(path) if !path.as_os_str().is_empty() => path,
            _ => Path::new("."),
        };
        let metadata = fs::metadata(parent).map_err(|err| {
            format!(
                "cannot inspect socket directory {}: {err}",
                parent.display()
            )
        })?;
        if !metadata.is_dir() {
            return Err(format!(
                "socket parent is not a directory: {}",
                parent.display()
            ));
        }
        validate_private_directory(parent, &metadata)?;
        let _lock = DirectoryLock::acquire(parent)?;

        let existing = match fs::symlink_metadata(socket_path) {
            Ok(metadata) => Some(metadata),
            Err(err) if err.kind() == ErrorKind::NotFound => None,
            Err(err) => {
                return Err(format!(
                    "cannot inspect socket path {}: {err}",
                    socket_path.display()
                ));
            }
        };
        if let Some(existing) = existing {
            if recover_stale {
                recover_stale_socket(socket_path, &existing)?;
            } else {
                return Err(format!(
                    "socket path already exists: {}",
                    socket_path.display()
                ));
            }
        }

        let listener = UnixListener::bind(socket_path)
            .map_err(|err| format!("bind socket {}: {err}", socket_path.display()))?;
        if let Err(err) = fs::set_permissions(socket_path, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(socket_path);
            return Err(format!(
                "set socket permissions {}: {err}",
                socket_path.display()
            ));
        }
        Ok(listener)
    }
}

#[cfg(unix)]
use local_socket::bind_private_socket;

#[cfg(windows)]
fn bind_private_socket(path: &Path, recover: bool) -> Result<UnixListener, String> {
    let parent = path.parent().ok_or("missing socket folder")?;
    win_local::require_private(parent).map_err(|e| e.to_string())?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(parent.join(".master-bind.lock"))
        .map_err(|e| e.to_string())?;
    lock.try_lock().map_err(|_| "socket directory busy")?;
    if path.symlink_metadata().is_ok() {
        if !recover || !win_local::is_socket(path).map_err(|e| e.to_string())? {
            return Err("refusing to replace existing socket path".into());
        }
        match UnixStream::connect(path) {
            Err(e) if e.kind() == ErrorKind::ConnectionRefused => {
                fs::remove_file(path).map_err(|e| e.to_string())?
            }
            _ => return Err("socket is active or unavailable".into()),
        }
    }
    UnixListener::bind(path).map_err(|e| e.to_string())
}

fn read_request_line(stream: &mut UnixStream, limit: usize) -> Result<Vec<u8>, String> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => {
                if buffer.is_empty() {
                    return Err("empty request".to_string());
                }
                return Ok(buffer);
            }
            Ok(count) => {
                let data = &chunk[..count];
                if let Some(position) = data.iter().position(|byte| *byte == b'\n') {
                    if buffer.len() + position > limit {
                        return Err("request too large".to_string());
                    }
                    buffer.extend_from_slice(&data[..position]);
                    return Ok(buffer);
                }
                if buffer.len() + count > limit {
                    return Err("request too large".to_string());
                }
                buffer.extend_from_slice(data);
            }
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                return Err("request timed out".to_string());
            }
            Err(err) => return Err(format!("read request: {err}")),
        }
    }
}

fn handle_connection(mut stream: UnixStream, db_path: &Path) -> Result<(), String> {
    stream
        .set_read_timeout(Some(SERVER_IO_TIMEOUT))
        .map_err(|err| format!("set read timeout: {err}"))?;
    stream
        .set_write_timeout(Some(SERVER_IO_TIMEOUT))
        .map_err(|err| format!("set write timeout: {err}"))?;

    let response = match read_request_line(&mut stream, MAX_REQUEST_BYTES) {
        Ok(line) => match serde_json::from_slice(&line)
            .map_err(|err| format!("invalid request JSON: {err}"))
            .and_then(ReadRequest::parse)
        {
            Ok(request) => match request.execute(db_path) {
                Ok(payload) => payload,
                Err(err) => json!({"error": err.message()}),
            },
            Err(err) => json!({"error": err}),
        },
        Err(err) => json!({"error": err}),
    };
    let mut line =
        serde_json::to_string(&response).map_err(|err| format!("encode response: {err}"))?;
    line.push('\n');
    stream
        .write_all(line.as_bytes())
        .map_err(|err| format!("write response: {err}"))?;
    stream
        .flush()
        .map_err(|err| format!("flush response: {err}"))?;
    Ok(())
}

pub fn serve(db_path: &Path, socket_path: &Path) -> Result<(), String> {
    serve_with_recover(db_path, socket_path, false)
}

pub fn serve_with_recover(
    db_path: &Path,
    socket_path: &Path,
    recover_stale: bool,
) -> Result<(), String> {
    let listener = bind_private_socket(socket_path, recover_stale)?;
    // Bound concurrent SQLite snapshots when a dashboard mounts many boards
    // in parallel. Remaining connections wait in the socket's accept queue.
    const MAX_READERS: usize = 8;
    std::thread::scope(|scope| {
        for worker in 1..MAX_READERS {
            let spawned = std::thread::Builder::new()
                .name(format!("agentreflect-reader-{worker}"))
                .spawn_scoped(scope, || serve_reader(&listener, db_path));
            if spawned.is_err() {
                break; // The caller remains a reader even under thread pressure.
            }
        }
        serve_reader(&listener, db_path)
    })
}

fn serve_reader(listener: &UnixListener, db_path: &Path) -> ! {
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = handle_connection(stream, db_path);
            }
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => {
                // Keep the daemon alive across transient accept failures.
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}
