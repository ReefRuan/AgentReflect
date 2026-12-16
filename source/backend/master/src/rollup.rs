// SQL is composed solely from these closed dimensions and predicates. All
// arguments from CLI or socket clients are bound, never copied into SQL.
use super::{
    facts::{FactFilter, NORMALIZED_MS},
    QueryRequest, SCHEMA_VERSION,
};
use rusqlite::{params_from_iter, Connection, Row, ToSql};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug)]
pub(super) enum Rollup {
    Tools,
    Activity,
    Sessions,
}

// A result may have no name. Resolve only a unique, ordered pair in the
// *entire* session, even when the current time window contains just the end.
// Stop after three matches so a reused call ID cannot produce quadratic work.
const RESOLVE: &str = "
    CASE WHEN f.phase='result' AND f.tool IS NULL AND f.call_id IS NOT NULL THEN (
        SELECT CASE WHEN count(*)=2 AND count(*) FILTER(WHERE phase='result')=1
                    AND count(*) FILTER(WHERE phase='call' AND seq<f.seq)=1
               THEN max(tool) FILTER(WHERE phase='call') END
        FROM (
            SELECT p.phase,p.seq,p.tool FROM event_facts p INDEXED BY facts_pair
            WHERE p.source=f.source AND p.session_id=f.session_id AND p.call_id=f.call_id
              AND p.call_id IS NOT NULL AND p.phase IN ('call','result')
            LIMIT 3
        )
    ) ELSE f.tool END";

// Older index files lack facts_pair. Group once instead of running one full
// session scan per anonymous result. Never create indexes on a read request.
const LEGACY_JOIN: &str = "
    LEFT JOIN (
        SELECT source,session_id,call_id,max(tool) FILTER(WHERE phase='call') AS call_tool
        FROM event_facts
        WHERE phase IN ('call','result') AND call_id IS NOT NULL
        GROUP BY source,session_id,call_id
        HAVING count(*)=2 AND min(seq) FILTER(WHERE phase='call') <
                              min(seq) FILTER(WHERE phase='result')
    ) AS pair ON f.phase='result' AND pair.source=f.source AND pair.session_id=f.session_id
        AND pair.call_id=f.call_id";

const COUNTS: &[&str] = &[
    "events",
    "calls",
    "results",
    "failed",
    "ok",
    "unknown",
    "missing_time",
    "invalid",
    "unindexed",
];
const AGGREGATES: &str = "
    count(*) AS events,
    count(*) FILTER(WHERE phase='call') AS calls,
    count(*) FILTER(WHERE phase='result') AS results,
    count(*) FILTER(WHERE phase='result' AND outcome='failed') AS failed,
    count(*) FILTER(WHERE phase='result' AND outcome='ok') AS ok,
    count(*) FILTER(WHERE phase='result' AND (outcome IS NULL OR outcome NOT IN ('ok','failed'))) AS unknown,
    count(*) FILTER(WHERE time_ms IS NULL) AS missing_time,
    count(*) FILTER(WHERE phase='invalid') AS invalid,
    count(*) FILTER(WHERE phase='unindexed') AS unindexed,
    min(time_ms) AS first_ms,max(time_ms) AS last_ms";

fn metrics(row: Option<&Row<'_>>, prefix: &str) -> rusqlite::Result<Value> {
    let mut data = json!({});
    for &name in COUNTS {
        data[name] = row
            .map(|r| r.get::<_, i64>(format!("{prefix}{name}").as_str()))
            .transpose()?
            .unwrap_or(0)
            .into();
    }
    for name in ["first_ms", "last_ms"] {
        data[name] = row
            .map(|r| r.get::<_, Option<i64>>(format!("{prefix}{name}").as_str()))
            .transpose()?
            .flatten()
            .into();
    }
    Ok(data)
}

impl Rollup {
    pub(super) fn parse(value: Value) -> Result<Self, String> {
        match value.as_str() {
            Some("tools") => Ok(Self::Tools),
            Some("activity") => Ok(Self::Activity),
            Some("sessions") => Ok(Self::Sessions),
            _ => Err("rollup must be tools, activity or sessions".into()),
        }
    }

    pub(super) fn query(
        self,
        db: &Connection,
        scope: &QueryRequest,
        filter: &FactFilter,
    ) -> rusqlite::Result<Value> {
        let (name, dimension, order) = match self {
            Self::Tools => (
                "tools",
                "source,effective_tool",
                "calls DESC,results DESC,source,effective_tool",
            ),
            Self::Activity => ("activity", "source,day", "day DESC,source"),
            Self::Sessions => (
                "sessions",
                "source,session_id,project,available",
                "last_ms DESC,source,session_id",
            ),
        };
        let (label, join) = if matches!(self, Self::Tools) || filter.tool.is_some() {
            let indexed: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index'
                    AND name='facts_pair' AND tbl_name='event_facts')",
                [],
                |r| r.get(0),
            )?;
            if indexed {
                (RESOLVE, "")
            } else {
                ("coalesce(f.tool,pair.call_tool)", LEGACY_JOIN)
            }
        } else {
            ("f.tool", "")
        };
        let mut sql = format!(
            "WITH scoped AS (
            SELECT f.source,f.session_id,s.project,s.available,f.phase,
                   {NORMALIZED_MS} AS time_ms,f.outcome,{label} AS effective_tool
            FROM event_facts f JOIN sessions s USING(source,session_id)
            {join} WHERE 1"
        );
        let mut values: Vec<&dyn ToSql> = vec![];
        filter.predicates(scope, &mut sql, &mut values);
        if matches!(self, Self::Tools) {
            sql.push_str(" AND f.phase IN ('call','result')");
        }
        sql.push_str("), grouped AS (SELECT ");
        if matches!(self, Self::Activity) {
            sql.push_str("source,date(time_ms / 1000.0, 'unixepoch') AS day");
        } else {
            sql.push_str(dimension);
        }
        sql.push(',');
        sql.push_str(AGGREGATES);
        sql.push_str(" FROM scoped");
        if let Some(tool) = &filter.tool {
            sql.push_str(" WHERE effective_tool=?");
            values.push(tool);
        }
        // Report totals across all matching groups even when only a bounded
        // top slice is returned to the dashboard.
        // SQLite otherwise favors a full facts_session scan, trying to order
        // groups by source even when a small time range has its own index.
        // Unary + preserves the source value but removes that ordering hint.
        let grouping = if filter.time_bounded() && scope.session.is_none() {
            format!("+{dimension}")
        } else {
            dimension.to_owned()
        };
        sql.push_str(&format!(
            " GROUP BY {grouping})
            SELECT *,count(*) OVER () AS groups_total,
            min(first_ms) OVER () AS total_first_ms,max(last_ms) OVER () AS total_last_ms"
        ));
        for metric in COUNTS {
            sql.push_str(&format!(",sum({metric}) OVER () AS total_{metric}"));
        }
        sql.push_str(&format!(" FROM grouped ORDER BY {order} LIMIT ?"));
        values.push(&filter.limit);
        let mut stmt = db.prepare(&sql)?;
        let mut cursor = stmt.query(params_from_iter(values))?;
        let mut groups = 0i64;
        let mut coverage = metrics(None, "")?;
        let mut rows = Vec::new();
        while let Some(row) = cursor.next()? {
            if rows.is_empty() {
                coverage = metrics(Some(row), "total_")?;
                groups = row.get("groups_total")?;
            }
            let mut data = metrics(Some(row), "")?;
            data["source"] = row.get::<_, String>("source")?.into();
            match self {
                Self::Tools => {
                    data["tool"] = row.get::<_, Option<String>>("effective_tool")?.into()
                }
                Self::Activity => data["day"] = row.get::<_, Option<String>>("day")?.into(),
                Self::Sessions => {
                    data["session_id"] = row.get::<_, String>("session_id")?.into();
                    data["project"] = row.get::<_, Option<String>>("project")?.into();
                    data["available"] = row
                        .get::<_, Option<bool>>("available")?
                        .unwrap_or(false)
                        .into();
                }
            }
            rows.push(data);
        }
        coverage["groups"] = groups.into();
        coverage["time_filter_excludes_missing"] = filter.time_bounded().into();
        Ok(
            json!({"schema_version":SCHEMA_VERSION,"rollup":name,"rows":rows,
                   "coverage":coverage,"truncated":groups>filter.limit}),
        )
    }
}
