// Opt-in JSONL checkpoints. A checkpoint is a cache, not authority for
// overwriting history. Every uncertain resume goes through build_plan again.
use super::{
    build_plan, execute_plan, no_complete_lines, parse_payload, sha256_hex, unavailable,
    EventInsert, IngestOutcome, IngestReport, ParsedPayload, Plan, Source,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::fs::{self, File, Metadata};
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::os::unix::fs::{FileExt, MetadataExt};
use std::path::Path;

const WINDOW: u64 = 4096;
const ATTEMPTS: usize = 4;

// SQLite REPLACE can skip a DELETE trigger. Detect replacement of a
// committed row on INSERT too. Fresh sequential inserts perform one indexed
// lookup but do not write the checkpoint table until the whole plan succeeds.
pub(super) fn install(db: &mut Connection) -> Result<(), String> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin append schema: {e}"))?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS append_offsets (
        source TEXT NOT NULL, session_id TEXT NOT NULL, file_id TEXT NOT NULL,
        byte_offset INTEGER NOT NULL, last_seq INTEGER NOT NULL, archive INTEGER NOT NULL,
        head_hash TEXT NOT NULL, tail_hash TEXT NOT NULL, revision TEXT NOT NULL,
        seal TEXT NOT NULL, PRIMARY KEY(source,session_id)
    );",
    )
    .map_err(|e| format!("create append offsets: {e}"))?;
    for table in ["sessions", "events", "event_facts"] {
        for op in ["UPDATE", "DELETE", "INSERT"] {
            let name = format!("invalidate_append_{table}_{op}");
            let exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?)",
                    [&name],
                    |r| r.get(0),
                )
                .map_err(|e| format!("inspect append schema: {e}"))?;
            if !exists {
                // A table may have been rebuilt while this mode was off.
                let row = if op == "INSERT" { "NEW" } else { "OLD" };
                let guard = match (op, table) {
                    ("INSERT", "sessions") => "",
                    ("INSERT", _) => " AND last_seq >= NEW.seq",
                    _ => "",
                };
                tx.execute_batch(&format!("DELETE FROM append_offsets;
                    CREATE TRIGGER {name} AFTER {op} ON {table}
                    BEGIN
                        DELETE FROM append_offsets WHERE source={row}.source AND session_id={row}.session_id{guard};
                    END;")).map_err(|e|format!("install append invalidation: {e}"))?;
            }
        }
    }
    tx.commit()
        .map_err(|e| format!("commit append schema: {e}"))
}

#[derive(PartialEq)]
struct Checkpoint {
    session: String,
    file_id: String,
    offset: u64,
    seq: i64,
    archive: bool,
    head: String,
    tail: String,
    revision: String,
    seal: String,
    bad: i64,
    project: Option<String>,
}

impl Checkpoint {
    // Catch stale or accidentally edited metadata. This is not authentication.
    fn checksum(&self, source: Source, path: &str) -> String {
        sha256_hex(
            serde_json::json!([
                1,
                crate::index::EXTRACTOR_VERSION,
                source.as_str(),
                path,
                self.session,
                self.file_id,
                self.offset,
                self.seq,
                self.archive,
                self.head,
                self.tail,
                self.revision,
                self.bad,
                self.project
            ])
            .to_string()
            .as_bytes(),
        )
    }

    fn load(db: &Connection, source: Source, path: &str) -> Result<Option<Self>, String> {
        let value = db
            .query_row(
                "SELECT s.session_id,c.file_id,c.byte_offset,c.last_seq,c.archive,c.head_hash,
                    c.tail_hash,c.revision,c.seal,s.bad_lines,s.project
             FROM sessions s JOIN append_offsets c USING(source,session_id)
             WHERE s.source=?1 AND s.path=?2 AND s.available=1
               AND NOT EXISTS(SELECT 1 FROM sessions other WHERE other.source=s.source
                   AND other.path=s.path AND other.session_id<>s.session_id)
               AND c.byte_offset>=c.last_seq AND c.last_seq>0 AND s.bad_lines>=0
               AND c.last_seq=(SELECT max(seq) FROM events
                   WHERE source=c.source AND session_id=c.session_id)
               AND c.last_seq=(SELECT max(seq) FROM event_facts
                   WHERE source=c.source AND session_id=c.session_id)",
                params![source.as_str(), path],
                |r| {
                    Ok(Self {
                        session: r.get(0)?,
                        file_id: r.get(1)?,
                        offset: r.get::<_, i64>(2)? as u64,
                        seq: r.get(3)?,
                        archive: r.get(4)?,
                        head: r.get(5)?,
                        tail: r.get(6)?,
                        revision: r.get(7)?,
                        seal: r.get(8)?,
                        bad: r.get(9)?,
                        project: r.get(10)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("load append offset: {e}"))?;
        Ok(value.filter(|cp| cp.seal == cp.checksum(source, path)))
    }

    fn save(mut self, db: &Connection, source: Source, path: &str) -> Result<(), String> {
        self.revision = db
            .query_row("SELECT token FROM dataset_revision WHERE id=1", [], |r| {
                r.get(0)
            })
            .map_err(|e| format!("read committed revision: {e}"))?;
        let count = db
            .execute(
                "INSERT OR REPLACE INTO append_offsets
                    (source,session_id,file_id,byte_offset,last_seq,archive,head_hash,tail_hash,revision,seal)
                 VALUES(?,?,?,?,?,?,?,?,?,?)",
                params![
                    source.as_str(),
                    self.session,
                    self.file_id,
                    self.offset as i64,
                    self.seq,
                    self.archive,
                    self.head,
                    self.tail,
                    self.revision,
                    self.checksum(source, path)
                ],
            )
            .map_err(|e| format!("save append offset: {e}"))?;
        if count != 1 {
            return Err("append offset was not saved".into());
        }
        Ok(())
    }
}

fn file_id(meta: &Metadata) -> String {
    format!("{}:{}", meta.dev(), meta.ino())
}

fn window(file: &File, start: u64, len: u64) -> Result<String, String> {
    let mut bytes = vec![0; len as usize];
    file.read_exact_at(&mut bytes, start)
        .map_err(|e| format!("verify append boundary: {e}"))?;
    Ok(sha256_hex(&bytes))
}

fn boundaries(file: &File, offset: u64) -> Result<(String, String), String> {
    let n = WINDOW.min(offset);
    Ok((window(file, 0, n)?, window(file, offset - n, n)?))
}

fn stable(old: &Metadata, path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|new| {
        new.dev() == old.dev()
            && new.ino() == old.ino()
            && (new.len() > old.len()
                || (new.len() == old.len()
                    && new.mtime() == old.mtime()
                    && new.mtime_nsec() == old.mtime_nsec()
                    && new.ctime() == old.ctime()
                    && new.ctime_nsec() == old.ctime_nsec()))
    })
}

fn suffix_plan(cp: &Checkpoint, parsed: &mut ParsedPayload<'_>) -> Result<Plan, String> {
    if parsed.identity.as_ref().is_some_and(|id| id != &cp.session) {
        return Err("refusing conflicting session ids in append".into());
    }
    let new_bad = parsed.bad_line_numbers.len() as i64;
    for line in &mut parsed.lines {
        line.seq += cp.seq;
    }
    for seq in &mut parsed.bad_line_numbers {
        *seq += cp.seq;
    }
    // Strict parsing uses the first project header in the complete file.
    if cp.project.is_some() {
        parsed.project = cp.project.clone();
    }
    Ok(Plan {
        bad_lines: cp
            .bad
            .checked_add(new_bad)
            .ok_or("bad line counter overflow")?,
        session_insert: false,
        session_update: new_bad > 0 || cp.project != parsed.project,
        index_lines: (0..parsed.lines.len()).collect(),
        event_inserts: parsed
            .lines
            .iter()
            .map(|line| EventInsert::new(line, cp.archive))
            .collect(),
        event_updates: Vec::new(),
    })
}

pub(super) fn ingest(
    db: &mut Connection,
    source: Source,
    path: &Path,
    archive: bool,
) -> Result<IngestReport, String> {
    let text = path
        .to_str()
        .ok_or("append-only requires a UTF-8 file path")?;
    for _ in 0..ATTEMPTS {
        match fs::metadata(path) {
            Ok(m) if !m.is_file() => return Err("append-only requires a regular file".into()),
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::PermissionDenied) => {
                return unavailable(db, source, text)
            }
            Err(e) => return Err(format!("stat append file: {e}")),
            _ => {}
        }
        let mut handle = match File::open(path) {
            Ok(file) => file,
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::PermissionDenied) => {
                return unavailable(db, source, text)
            }
            Err(e) => return Err(format!("open append file: {e}")),
        };
        let meta = handle
            .metadata()
            .map_err(|e| format!("stat open file: {e}"))?;
        if !meta.is_file() || meta.len() > i64::MAX as u64 {
            return Err("append-only requires a regular file within SQLite offset range".into());
        }
        let saved = Checkpoint::load(db, source, text)?;
        let resume = match &saved {
            Some(cp)
                if cp.file_id == file_id(&meta)
                    && cp.archive == archive
                    && meta.len() >= cp.offset =>
            {
                let (head, tail) = boundaries(&handle, cp.offset)?;
                (head == cp.head && tail == cp.tail).then_some(cp)
            }
            _ => None,
        };
        let start = resume.map_or(0, |c| c.offset);
        let mut bytes = Vec::new();
        handle
            .seek(SeekFrom::Start(start))
            .map_err(|e| format!("seek append file: {e}"))?;
        Read::by_ref(&mut handle)
            .take(meta.len() - start)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("read append data: {e}"))?;
        if bytes.len() as u64 != meta.len() - start || !stable(&meta, path) {
            continue;
        }
        let Some(end) = bytes.iter().rposition(|&b| b == b'\n') else {
            if let Some(cp) = resume {
                return Ok(IngestReport {
                    outcome: IngestOutcome::Ingested {
                        session_id: cp.session.clone(),
                        events: 0,
                    },
                    bad_lines: 0,
                    bad_line_numbers: vec![],
                });
            }
            // Let strict mode distinguish a new partial file from truncation.
            return no_complete_lines(db, source, path);
        };
        let offset = start + end as u64 + 1;
        // Capture exactly the complete prefix seen in this read. More bytes
        // arriving during the transaction belong to the next poll.
        let (head, tail) = if start == 0 {
            let n = WINDOW.min(offset) as usize;
            (
                sha256_hex(&bytes[..n]),
                sha256_hex(&bytes[end + 1 - n..=end]),
            )
        } else {
            boundaries(&handle, offset)?
        };
        let mut parsed = parse_payload(source, &bytes[..=end], path)?;
        // Do not advance over a racing writer's newer checkpoint or changed
        // source. All inserts and checkpoint writes commit or roll back together.
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("begin append transaction: {e}"))?;
        if !stable(&meta, path) || Checkpoint::load(&tx, source, text)? != saved {
            continue;
        }
        let (session, plan) = if let Some(cp) = resume {
            (cp.session.clone(), suffix_plan(cp, &mut parsed)?)
        } else {
            let id = parsed
                .identity
                .clone()
                .ok_or("missing native session id in append baseline")?;
            let plan = build_plan(&tx, source, text, &id, &parsed, archive)?;
            (id, plan)
        };
        execute_plan(&tx, source, text, &session, &parsed, &plan)?;
        if !stable(&meta, path) {
            continue;
        }
        let (actual_head, actual_tail) = boundaries(&handle, offset)?;
        if actual_head != head || actual_tail != tail {
            continue;
        }
        if let Some(cp) = resume {
            let (old_head, old_tail) = boundaries(&handle, cp.offset)?;
            if old_head != cp.head || old_tail != cp.tail {
                continue;
            }
        }
        let last = parsed
            .lines
            .last()
            .ok_or("missing complete append record")?;
        let cp = Checkpoint {
            session: session.clone(),
            file_id: file_id(&meta),
            offset,
            seq: last.seq,
            archive,
            head,
            tail,
            bad: plan.bad_lines,
            project: parsed.project,
            revision: String::new(),
            seal: String::new(),
        };
        cp.save(&tx, source, text)?;
        tx.commit()
            .map_err(|e| format!("commit append transaction: {e}"))?;
        return Ok(IngestReport {
            outcome: IngestOutcome::Ingested {
                session_id: session,
                events: plan.event_inserts.len(),
            },
            bad_lines: parsed.bad_line_numbers.len(),
            bad_line_numbers: parsed.bad_line_numbers,
        });
    }
    Err("append input or checkpoint changed repeatedly; retry when stable".into())
}
