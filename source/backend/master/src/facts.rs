// Only these typed columns cross the facts API. Bodies stay in the archive.
use super::{rollup::Rollup, QueryError, QueryRequest, SCHEMA_VERSION};
use rusqlite::{params_from_iter, Connection, ToSql};
use serde_json::{json, Map, Value};

// Older indices may contain arbitrary i64 timestamps. Normalize on read,
// without modifying the archive or assuming a ten-digit number means seconds.
// Keep this in sync with collector/src/facts.rs and SQLite's unixepoch range.
pub(super) const NORMALIZED_MS: &str = "CASE WHEN typeof(f.time_ms)='integer'
    AND f.time_ms BETWEEN -210866760000000 AND 253402300799999 THEN f.time_ms END";

pub(super) fn check_revision(db: &Connection, expected: &str) -> Result<String, QueryError> {
    let current: String = db
        .query_row("SELECT token FROM dataset_revision WHERE id=1", [], |row| {
            row.get(0)
        })
        .map_err(|e| QueryError::Database(format!("snapshot unavailable: {e}")))?;
    if !valid_token(&current) {
        return Err(QueryError::Database("invalid dataset revision".into()));
    }
    if expected != "current" && current != expected {
        return Err(QueryError::Invalid("snapshot changed".into()));
    }
    Ok(current)
}

fn valid_token(s: &str) -> bool {
    s.len() == 32
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Clone, Debug)]
pub struct FactFilter {
    pub(super) snapshot: Option<String>,
    rollup: Option<Rollup>,
    pub(super) tool: Option<String>,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
    after: i64,
    pub(super) limit: i64,
}

impl FactFilter {
    // Remove only known keys. The common scope parser rejects any leftovers.
    pub fn take(fields: &mut Map<String, Value>) -> Result<Option<Self>, String> {
        let rollup = match (fields.remove("facts"), fields.remove("rollup")) {
            (None, None) => return Ok(None),
            (Some(Value::Bool(true)), None) => None,
            (None, Some(value)) => Some(Rollup::parse(value)?),
            (Some(_), Some(_)) => return Err("choose facts or rollup".into()),
            _ => return Err("facts must be true".into()),
        };
        if rollup.is_some() && fields.contains_key("after") {
            return Err("after is only supported for facts".into());
        }
        let snapshot = fields
            .remove("snapshot")
            .map(|v| match v {
                Value::String(s) if s == "current" || valid_token(&s) => Ok(s),
                _ => Err("snapshot must be current or a revision token"),
            })
            .transpose()?;
        let tool = fields
            .remove("tool")
            .map(|v| match v {
                Value::String(s) if !s.trim().is_empty() => Ok(s),
                _ => Err("tool must be a non-empty string"),
            })
            .transpose()?;
        let mut number = |key: &str| {
            fields
                .remove(key)
                .map(|v| {
                    v.as_i64()
                        .ok_or_else(|| format!("{key} must be an integer"))
                })
                .transpose()
        };
        let since_ms = number("since_ms")?;
        let until_ms = number("until_ms")?;
        if matches!((since_ms, until_ms), (Some(a), Some(b)) if a >= b) {
            return Err("since_ms must be less than until_ms".into());
        }
        let after = number("after")?.unwrap_or(0);
        if after < 0 {
            return Err("after must be non-negative".into());
        }
        let limit = number("limit")?.unwrap_or(100);
        if !(1..=500).contains(&limit) {
            return Err("limit must be between 1 and 500".into());
        }
        Ok(Some(Self {
            snapshot,
            rollup,
            tool,
            since_ms,
            until_ms,
            after,
            limit,
        }))
    }

    pub(super) fn time_bounded(&self) -> bool {
        self.since_ms.is_some() || self.until_ms.is_some()
    }

    pub(super) fn predicates<'a>(
        &'a self,
        scope: &'a QueryRequest,
        sql: &mut String,
        values: &mut Vec<&'a dyn ToSql>,
    ) {
        if let Some(project) = &scope.project {
            sql.push_str(" AND s.project = ?");
            values.push(project);
        }
        if let (Some(source), Some(session)) = (&scope.source, &scope.session) {
            sql.push_str(" AND f.source = ? AND f.session_id = ?");
            values.push(source);
            values.push(session);
        }
        if self.time_bounded() {
            // Keep the raw range predicates below for the facts_time index.
            sql.push_str(" AND ");
            sql.push_str(NORMALIZED_MS);
            sql.push_str(" IS NOT NULL");
        }
        if let Some(since) = &self.since_ms {
            sql.push_str(" AND f.time_ms >= ?");
            values.push(since);
        }
        if let Some(until) = &self.until_ms {
            sql.push_str(" AND f.time_ms < ?");
            values.push(until);
        }
    }

    pub fn query(&self, db: &Connection, scope: &QueryRequest) -> rusqlite::Result<Value> {
        if let Some(rollup) = self.rollup {
            return rollup.query(db, scope, self);
        }
        // Append fixed predicates so SQLite can seek on the selected indexes.
        let mut sql = format!(
            "SELECT f.id,f.source,f.session_id,f.seq,s.project,s.available,
                    f.phase,f.tool,f.call_id,f.outcome,{NORMALIZED_MS}
             FROM event_facts f JOIN sessions s USING(source,session_id)
             WHERE f.id > ?",
        );
        let mut values: Vec<&dyn ToSql> = vec![&self.after];
        self.predicates(scope, &mut sql, &mut values);
        if let Some(tool) = &self.tool {
            sql.push_str(" AND f.tool = ?");
            values.push(tool);
        }
        sql.push_str(" ORDER BY f.id LIMIT ?");
        let lookahead = self.limit + 1;
        values.push(&lookahead);
        let mut stmt = db.prepare(&sql)?;
        let mut rows = stmt.query(params_from_iter(values))?;
        let mut facts = Vec::new();
        let mut last = None;
        let mut next_after = None;
        while let Some(row) = rows.next()? {
            if facts.len() == self.limit as usize {
                next_after = last;
                break;
            }
            last = Some(row.get::<_, i64>(0)?);
            facts.push(json!({
                "id": last,
                "source": row.get::<_, String>(1)?,
                "session_id": row.get::<_, String>(2)?,
                "seq": row.get::<_, i64>(3)?,
                "project": row.get::<_, Option<String>>(4)?,
                "available": row.get::<_, Option<bool>>(5)?.unwrap_or(false),
                "phase": row.get::<_, String>(6)?,
                "tool": row.get::<_, Option<String>>(7)?,
                "call_id": row.get::<_, Option<String>>(8)?,
                "outcome": row.get::<_, Option<String>>(9)?,
                "time_ms": row.get::<_, Option<i64>>(10)?,
            }));
        }
        Ok(json!({"schema_version": SCHEMA_VERSION, "facts": facts, "next_after": next_after}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unbounded_or_ambiguous_fact_requests() {
        for field in [
            json!({"after":-1}),
            json!({"after":0.5}),
            json!({"limit":0}),
            json!({"limit":501}),
            json!({"limit":"1"}),
            json!({"tool":null}),
            json!({"since_ms":3,"until_ms":3}),
            json!({"until_ms":"12"}),
            json!({"facts":false}),
            json!({"session":"x"}),
            json!({"extra":1}),
        ] {
            let mut value = json!({"facts":true});
            value
                .as_object_mut()
                .unwrap()
                .extend(field.as_object().unwrap().clone());
            assert!(crate::ReadRequest::parse(value.clone()).is_err(), "{value}");
        }
        assert!(crate::ReadRequest::parse(json!({"limit":1})).is_err());
    }
}
