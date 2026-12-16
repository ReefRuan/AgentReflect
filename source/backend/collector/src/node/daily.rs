// Device-local daily observations have no message bodies or project IDs.
// Use a dedicated database so an absent scope can never grant write access.
use super::{input, label, sha256_hex, Result, MAX_WIRE};
use crate::connection;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

const SCHEMA: i64 = 102;
const MAX_DAYS: usize = 10_000;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Counts {
    sessions: i64,
    known: i64,
    tokens: Option<i64>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct DailySnapshot {
    version: u32,
    device: String,
    agent: String,
    revision: i64,
    state: String,
    #[serde(deserialize_with = "read_days")]
    days: BTreeMap<String, Counts>,
}

// The source supplies an array. A map would silently collapse duplicate dates.
fn read_days<'de, D: serde::Deserializer<'de>>(
    reader: D,
) -> std::result::Result<BTreeMap<String, Counts>, D::Error> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Row {
        day: String,
        sessions: i64,
        known: i64,
        tokens: Option<i64>,
    }
    let mut days = BTreeMap::new();
    for Row {
        day,
        sessions,
        known,
        tokens,
    } in Vec::<Row>::deserialize(reader)?
    {
        if days
            .insert(
                day,
                Counts {
                    sessions,
                    known,
                    tokens,
                },
            )
            .is_some()
        {
            return Err(serde::de::Error::custom("duplicate creation day"));
        }
    }
    Ok(days)
}

fn check_scope(device: &str, agent: &str) -> Result<()> {
    if !label(device) || !matches!(agent, "codex" | "dsh" | "cursor" | "workbuddy" | "kimi") {
        return Err("invalid device or history source".into());
    }
    Ok(())
}

fn require_schema(db: &Connection) -> Result<()> {
    if db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? != SCHEMA {
        return Err("expected a daily history database".into());
    }
    Ok(())
}

pub(super) fn permit(path: &str, device: &str, agent: &str, allow: bool) -> Result<Value> {
    check_scope(device, agent)?;
    let mut db = if allow {
        connection(Path::new(path))?
    } else {
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?
    };
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let empty: bool = tx.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM sqlite_master)
         AND (SELECT user_version FROM pragma_user_version)=0",
        [],
        |row| row.get(0),
    )?;
    if allow && empty {
        tx.execute_batch("CREATE TABLE scopes(device TEXT,agent TEXT,allowed INTEGER NOT NULL,
          revision INTEGER NOT NULL DEFAULT 0,digest TEXT,PRIMARY KEY(device,agent));
          CREATE TABLE days(device TEXT,agent TEXT,day TEXT,sessions INTEGER,known INTEGER,tokens INTEGER,
          PRIMARY KEY(device,agent,day));
          CREATE TABLE changes(id INTEGER PRIMARY KEY AUTOINCREMENT,device TEXT,agent TEXT,
          revision INTEGER,day TEXT,operation TEXT,sessions INTEGER,known INTEGER,tokens INTEGER);
          CREATE INDEX scoped_changes ON changes(device,agent,id);")?;
        tx.pragma_update(None, "user_version", SCHEMA)?;
    }
    require_schema(&tx)?;
    tx.execute(
        "INSERT INTO scopes(device,agent,allowed) VALUES(?,?,?)
        ON CONFLICT(device,agent) DO UPDATE SET allowed=excluded.allowed",
        params![device, agent, allow],
    )?;
    tx.commit()?;
    Ok(json!({"device":device,"agent":agent,"allowed":allow}))
}

fn validate(db: &Connection, input: &DailySnapshot, device: &str, agent: &str) -> Result<()> {
    if input.version != 1
        || input.device != device
        || input.agent != agent
        || input.revision < 1
        || input.state != "ready"
        || input.days.len() > MAX_DAYS
    {
        return Err("expected a complete, scoped version 1 snapshot".into());
    }
    let mut valid = db.prepare("SELECT length(?1)=10 AND date(?1,'+0 days') IS ?1")?;
    for (day, row) in &input.days {
        // Empty key is the original unknown creation day, never today's date.
        if (!day.is_empty() && !valid.query_row([day], |r| r.get::<_, bool>(0))?)
            || row.sessions < 1
            || !(0..=row.sessions).contains(&row.known)
            || row.tokens.is_some() != (row.known > 0)
            || row.tokens.is_some_and(|n| n < 0)
        {
            return Err("invalid creation day or counts".into());
        }
    }
    Ok(())
}

fn head(db: &Connection, device: &str, agent: &str) -> Result<(i64, Option<String>)> {
    let (revision, committed): (i64, Option<String>) = db
        .query_row(
            "SELECT revision,digest FROM scopes WHERE device=? AND agent=? AND allowed=1",
            [device, agent],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or("daily scope not enabled")?;
    match (revision, committed.as_deref()) {
        (0, None) => Ok((revision, committed)),
        (1.., Some(hash)) if super::digest(hash) => Ok((revision, committed)),
        _ => Err("invalid daily revision or digest".into()),
    }
}

impl DailySnapshot {
    // The v1 receipt hashes sorted day keys, not the incoming array order.
    fn fingerprint(&self) -> Result<String> {
        Ok(sha256_hex(&serde_json::to_vec(self)?))
    }
}

// Call under the same transaction as the subsequent diff or cursor read.
// An absent row in a damaged baseline could otherwise hide a real deletion.
fn verified_days(
    db: &Connection,
    device: &str,
    agent: &str,
    revision: i64,
    digest: Option<&str>,
) -> Result<BTreeMap<String, Counts>> {
    let days = db
        .prepare("SELECT day,sessions,known,tokens FROM days WHERE device=? AND agent=? LIMIT ?")?
        .query_map(params![device, agent, (MAX_DAYS + 1) as i64], |r| {
            Ok((
                r.get::<_, String>(0)?,
                Counts {
                    sessions: r.get(1)?,
                    known: r.get(2)?,
                    tokens: r.get(3)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
    let snapshot = DailySnapshot {
        version: 1,
        device: device.into(),
        agent: agent.into(),
        revision,
        state: "ready".into(),
        days,
    };
    match (revision, digest) {
        (0, None) if snapshot.days.is_empty() => {}
        (1.., Some(expected))
            if snapshot.days.len() <= MAX_DAYS && snapshot.fingerprint()? == expected => {}
        _ => return Err("committed daily snapshot mismatch".into()),
    }
    Ok(snapshot.days)
}

pub(super) fn baseline(path: &str, device: &str, agent: &str) -> Result<Value> {
    check_scope(device, agent)?;
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = db.transaction()?;
    require_schema(&tx)?;
    let (revision, digest) = head(&tx, device, agent)?;
    let days = verified_days(&tx, device, agent, revision, digest.as_deref())?;
    let after: i64 = tx.query_row(
        "SELECT COALESCE(MAX(id), 0) FROM changes WHERE device=? AND agent=?",
        [device, agent],
        |row| row.get(0),
    )?;
    let state = if revision == 0 { "missing" } else { "ready" };
    let rows: Vec<_> = days
        .into_iter()
        .map(|(day, row)| {
            json!({
                "day":day, "sessions":row.sessions, "known":row.known, "tokens":row.tokens
            })
        })
        .collect();
    Ok(
        json!({"version":1,"device":device,"agent":agent,"state":state,
               "revision":revision,"committed":digest,
              "after":after,"days":rows}),
    )
}

pub(super) fn sync(path: &str, device: &str, agent: &str) -> Result<Value> {
    check_scope(device, agent)?;
    let data: DailySnapshot = input(MAX_WIRE)?;
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    validate(&db, &data, device, agent)?;
    let hash = data.fingerprint()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    require_schema(&tx)?;
    let (prior, previous) = head(&tx, device, agent)?;
    let receipt = json!({"revision":data.revision,"committed":hash});
    let replay = data.revision == prior && previous.as_ref() == Some(&hash);
    if !replay && prior.checked_add(1) != Some(data.revision) {
        return Err("revision conflict or gap".into());
    }
    let mut old = verified_days(&tx, device, agent, prior, previous.as_deref())?;
    if replay {
        return Ok(receipt);
    }
    for (day, row) in &data.days {
        let before = old.remove(day);
        if before.as_ref() == Some(row) {
            continue;
        }
        let op = if before.is_some() { "update" } else { "insert" };
        tx.execute(
            "INSERT OR REPLACE INTO days VALUES(?,?,?,?,?,?)",
            params![device, agent, day, row.sessions, row.known, row.tokens],
        )?;
        tx.execute(
            "INSERT INTO changes VALUES(NULL,?,?,?,?,?,?,?,?)",
            params![
                device,
                agent,
                data.revision,
                day,
                op,
                row.sessions,
                row.known,
                row.tokens
            ],
        )?;
    }
    for day in old.keys() {
        tx.execute(
            "DELETE FROM days WHERE device=? AND agent=? AND day=?",
            [device, agent, day],
        )?;
        tx.execute(
            "INSERT INTO changes VALUES(NULL,?,?,?,?,'delete',NULL,NULL,NULL)",
            params![device, agent, data.revision, day],
        )?;
    }
    tx.execute(
        "UPDATE scopes SET revision=?,digest=? WHERE device=? AND agent=?",
        params![data.revision, hash, device, agent],
    )?;
    tx.commit()?;
    Ok(receipt)
}

pub(super) fn changes(path: &str, device: &str, agent: &str, after: i64) -> Result<Value> {
    check_scope(device, agent)?;
    if after < 0 {
        return Err("invalid change cursor".into());
    }
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = db.transaction()?;
    require_schema(&tx)?;
    let (revision, digest) = head(&tx, device, agent)?;
    if after != 0
        && !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM changes WHERE device=? AND agent=? AND id=?)",
            params![device, agent, after],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err("cursor outside this stream".into());
    }
    let mut items = tx
        .prepare(
            "SELECT id,revision,day,operation,sessions,known,tokens FROM changes
        WHERE device=? AND agent=? AND id>? ORDER BY id LIMIT 257",
        )?
        .query_map(params![device, agent, after], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?,"revision":r.get::<_,i64>(1)?,"day":r.get::<_,String>(2)?,
                "op":r.get::<_,String>(3)?,"sessions":r.get::<_,Option<i64>>(4)?,
                "known":r.get::<_,Option<i64>>(5)?,"tokens":r.get::<_,Option<i64>>(6)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = items.len() > 256;
    items.truncate(256);
    let cursor = items
        .last()
        .and_then(|item| item["id"].as_i64())
        .unwrap_or(after);
    Ok(json!({"revision":revision,"committed":digest,"after":cursor,"more":more,"items":items}))
}
