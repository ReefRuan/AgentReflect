//! Only pseudonymous cohorts persist. The temp table dies with the
//! connection. Missing counters stay NULL and never consume a known slot.
use super::Result;
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, Read};

#[derive(Deserialize)]
struct Observation {
    project: String,
    agent: String,
    created_ms: Option<i64>,
    child: bool,
    cumulative_tokens: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    version: u32,
    base_snapshot: String,
    rows: Vec<Observation>,
    partial: bool,
    #[serde(default)]
    loading: bool,
}

pub(super) fn revision(db: &Connection) -> rusqlite::Result<String> {
    db.query_row("SELECT token FROM usage_revision WHERE id=1", [], |row| {
        row.get(0)
    })
}

pub(super) fn sync(db: &mut Connection) -> Result<Value> {
    let mut bytes = Vec::new();
    const LIMIT: u64 = 32 * 1024 * 1024;
    io::stdin().take(LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err("usage batch too large".into());
    }
    let input: Batch = serde_json::from_slice(&bytes)?;
    if input.version != 2 {
        return Err("invalid batch version".into());
    }
    db.execute_batch("CREATE TEMP TABLE incoming(project,agent,day,child,tokens);")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // The source was sampled after reading base_snapshot. Never let an
    // older request overwrite a newer projection, even if totals decrease.
    let current = revision(&tx)?;
    let stale = current != input.base_snapshot;
    {
        let mut insert = tx.prepare("INSERT INTO incoming VALUES(?1,?2,
            CASE WHEN ?3>0 AND ?3<253402272000000 THEN coalesce(date(?3/1000,'unixepoch','+8 hours'),'') ELSE '' END,?4,?5)")?;
        for Observation {
            project,
            agent,
            created_ms: created,
            child,
            cumulative_tokens: tokens,
        } in input.rows
        {
            if project.len() != 32
                || !project.bytes().all(|b| b.is_ascii_hexdigit())
                || !matches!(agent.as_str(), "codex" | "dsh")
                || tokens.is_some_and(|n| n < 0)
            {
                return Err("invalid cohort".into());
            }
            insert.execute(params![project, agent, created, child, tokens])?;
        }
    }
    // Never touch event_facts or its revision. A repeated read should not
    // invalidate independent event cursors or rewrite unchanged cohorts.
    tx.execute_batch("CREATE TEMP TABLE next_usage AS
         SELECT project,agent,day,sum(1-child) AS main,sum(child) AS children,count(tokens) AS known,sum(tokens) AS tokens
         FROM incoming GROUP BY project,agent,day;
         CREATE UNIQUE INDEX temp.next_key ON next_usage(project,agent,day);")?;
    // Even when a cohort still exists, a partial read may have dropped
    // individual sessions. Preserve the last durable view in that case.
    let loses_coverage = input.partial
        && tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM project_usage p
         LEFT JOIN next_usage n USING(project,agent,day)
         WHERE n.project IS NULL OR n.main < p.main OR n.children < p.children
            OR n.known < p.known OR n.tokens < p.tokens)",
            [],
            |row| row.get::<_, bool>(0),
        )?;
    let changed = tx.execute("INSERT INTO project_usage(project,agent,day,main,children,known,tokens)
        SELECT project,agent,day,main,children,known,tokens FROM next_usage WHERE true
        ON CONFLICT(project,agent,day) DO UPDATE SET
        main=excluded.main,children=excluded.children,known=excluded.known,tokens=excluded.tokens
        WHERE (main,children,known,tokens) IS NOT (excluded.main,excluded.children,excluded.known,excluded.tokens)",[])?;
    let removed = tx.execute("DELETE FROM project_usage WHERE NOT EXISTS
        (SELECT 1 FROM next_usage n WHERE (n.project,n.agent,n.day)=(project_usage.project,project_usage.agent,project_usage.day))",[])?;
    tx.execute(
        "UPDATE usage_revision SET token=lower(hex(randomblob(16))),partial=?1
        WHERE id=1 AND (partial!=?1 OR ?2)",
        params![input.partial, changed + removed > 0],
    )?;
    let mut output = read(&tx)?;
    // Incomplete observations must not evict the last known cohorts.
    // A preview is useful to the requesting panel but has no durable cursor.
    if input.loading || stale || loses_coverage {
        tx.rollback()?;
        output["snapshot"] = Value::Null;
        output["persisted"] = json!(false);
        output["reason"] = json!(if stale {
            "stale"
        } else if input.loading {
            "loading"
        } else {
            "partial"
        });
        output["changed"] = json!(0);
        output["removed"] = json!(0);
    } else {
        tx.commit()?;
        output["persisted"] = json!(true);
        output["changed"] = json!(changed);
        output["removed"] = json!(removed);
    }
    Ok(output)
}

pub(super) fn read(db: &Connection) -> Result<Value> {
    let mut q = db.prepare(
        "SELECT project,agent,nullif(day,'') AS day,main,children,known,tokens
         FROM project_usage ORDER BY project,agent,day='',day",
    )?;
    let rows = q
        .query_map([], |row| {
            Ok(json!({
                "project": row.get::<_,String>("project")?,
                "agent": row.get::<_,String>("agent")?,
                "day": row.get::<_,Option<String>>("day")?,
                "main": row.get::<_,i64>("main")?,
                "children": row.get::<_,i64>("children")?,
                "known": row.get::<_,i64>("known")?,
                "tokens": row.get::<_,Option<i64>>("tokens")?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let (token, partial): (String, bool) = db.query_row(
        "SELECT token,partial FROM usage_revision WHERE id=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(
        json!({"snapshot":token,"coverage":{"partial":partial},"total":rows.len(),"next_offset":null,"rows":rows}),
    )
}
