//! Local-only commands. The gateway supplies a deployment-owned database and
//! already authorized inputs. Never expose these commands on the read socket.
mod messages;
mod timeline;
mod usage;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{env, fs, io, path::Path, time::Duration};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// Build both schemas privately. Linking a closed database publishes it once,
// never replacing a concurrent initializer or exposing a half-built schema.
struct StagingDirectory(std::path::PathBuf);
impl Drop for StagingDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn init(path: &Path) -> Result<Value> {
    if path.try_exists()? || path.is_symlink() {
        return Err("init requires a new database".into());
    }
    #[cfg(unix)]
    use std::os::unix::fs::DirBuilderExt;
    let parent = path.parent().ok_or("missing database directory")?;
    #[cfg(windows)]
    win_local::private_dir(parent)?;
    #[cfg(unix)]
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(parent)?;
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    let folder = parent.join(format!(".agentreflect-init-{}-{nonce}", std::process::id()));
    #[cfg(windows)]
    win_local::create_dir(&folder)?;
    #[cfg(unix)]
    fs::DirBuilder::new().mode(0o700).create(&folder)?;
    let stage = StagingDirectory(folder);
    let temporary = stage.0.join("core.sqlite");
    let db = agentreflect_collector::open_db(&temporary)?;
    db.execute_batch(
        "BEGIN IMMEDIATE;
        CREATE TABLE core_schema(version INTEGER PRIMARY KEY CHECK(version=1));
        INSERT INTO core_schema VALUES (1);
        CREATE TABLE usage_revision(
          id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, partial INTEGER NOT NULL
        );
        INSERT INTO usage_revision VALUES(1,lower(hex(randomblob(16))),1);
        CREATE TABLE project_usage(
          project TEXT NOT NULL, agent TEXT NOT NULL, day TEXT NOT NULL,
          main INTEGER NOT NULL, children INTEGER NOT NULL, known INTEGER NOT NULL,
          tokens INTEGER, PRIMARY KEY(project,agent,day)
        ) WITHOUT ROWID;
        CREATE TABLE message_offsets(
          session TEXT NOT NULL, scan_bytes INTEGER NOT NULL, fingerprint TEXT NOT NULL,
          offsets TEXT NOT NULL, partial INTEGER NOT NULL, PRIMARY KEY(session,scan_bytes)
        ) WITHOUT ROWID;
        COMMIT;",
    )?;
    db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    db.close().map_err(|(_, e)| e)?;
    fs::hard_link(&temporary, path)?;
    Ok(json!({"initialized":true}))
}

fn open(path: &Path, write: bool) -> Result<Connection> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(unix)]
    let private = {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o077 == 0
    };
    #[cfg(windows)]
    let private = {
        win_local::require_private(path.parent().ok_or("missing parent")?)?;
        win_local::plain(path)?;
        win_local::info(&fs::File::open(path)?)?.nNumberOfLinks == 1
    };
    if !meta.is_file() || !private {
        return Err("expected private core file".into());
    }
    let flags = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    // /tmp is itself a symlink on macOS. Only resolve the parent.
    let parent = path
        .parent()
        .filter(|s| !s.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let canonical = parent
        .canonicalize()?
        .join(path.file_name().ok_or("invalid path")?);
    let db = Connection::open_with_flags(canonical, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
    let version: i64 = db.query_row("SELECT version FROM core_schema", [], |r| r.get(0))?;
    if version != 1 {
        return Err("unsupported core schema".into());
    }
    Ok(db)
}

fn source_handle() -> io::Result<fs::File> {
    #[cfg(unix)]
    {
        fs::File::open("/dev/stdin")
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsHandle;
        Ok(io::stdin().as_handle().try_clone_to_owned()?.into())
    }
}

fn run() -> Result<Value> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [op, path] if op == "init" => init(Path::new(path)),
        [op, path] if op == "usage-revision" => {
            Ok(json!({"revision":usage::revision(&open(Path::new(path), false)?)?}))
        }
        [op, path] if op == "usage" => {
            let mut db = open(Path::new(path), false)?;
            let tx=db.transaction()?;
            let data=usage::read(&tx)?;
            tx.commit()?;
            Ok(data)
        }
        [op, path] if op == "sync-usage" => usage::sync(&mut open(Path::new(path), true)?),
        [op, path] if op == "usage-timeline" => {
            open(Path::new(path), false)?;
            timeline::read()
        }
        [op, path, session, limit] if op == "messages" => {
            messages::read(&open(Path::new(path), true)?, session, limit.parse()?)
        }
        _ => Err("agentreflect-core init|usage|usage-timeline|usage-revision|sync-usage DB | messages DB SESSION_KEY MAX_BYTES < authorized.jsonl".into()),
    }
}

fn main() {
    // Decode only the file handle supplied by the gateway, never a URL or path.
    #[cfg(windows)]
    if env::args().skip(1).eq(["decode-zstd"]) {
        let result =
            source_handle().and_then(|file| zstd::stream::copy_decode(file, io::stdout().lock()));
        if result.is_err() {
            std::process::exit(1);
        }
        return;
    }
    let result = run().and_then(|data| {
        let mut response = json!({"version":1});
        if let Some(snapshot) = data.get("snapshot").filter(|v| v.is_string()) {
            response["dataset"] = json!("project_usage");
            response["meta"] = json!({"snapshot":snapshot});
        }
        response["data"] = data;
        Ok(serde_json::to_writer(io::stdout().lock(), &response)?)
    });
    if let Err(err) = result {
        eprintln!("agentreflect-core: {err}");
        std::process::exit(1);
    }
}
