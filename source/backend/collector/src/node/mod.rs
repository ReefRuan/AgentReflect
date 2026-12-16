// One bounded message per invocation over trusted stdio. No listening socket.
// Digests identify a delivery, they do not authenticate a peer.
#[cfg(feature = "receiver")]
mod daily;
#[cfg(feature = "receiver")]
mod receiver;
#[cfg(feature = "receiver")]
mod replicas;
#[cfg(feature = "worker")]
mod worker;

use crate::{index::EXTRACTOR_VERSION, sha256_hex, Source};
use serde::{Deserialize, Serialize};
use std::io::{self, Read};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const VERSION: u32 = 1;
const ROWS: usize = 256;
const MAX_WIRE: usize = 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    hash: String,
    phase: String,
    time_ms: Option<i64>,
    tool: Option<String>,
    call_id: Option<String>,
    outcome: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    version: u32,
    extractor: i64,
    device: String,
    project: String,
    source: String,
    stream: String,
    first: i64,
    previous: String,
    rows: Vec<Observation>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    digest: String,
    batch: Batch,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    version: u32,
    committed: String,
}

fn label(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn scope(device: &str, project: &str, source: &str) -> Result<Source> {
    if !label(device) || !label(project) {
        return Err(
            "device and project require 1-64 ASCII letters, digits, dots, '-' or '_'".into(),
        );
    }
    Ok(Source::parse(source)?)
}

impl Batch {
    fn validate(&self) -> Result<()> {
        scope(&self.device, &self.project, &self.source)?;
        if self.version != VERSION
            || self.extractor != EXTRACTOR_VERSION
            || !digest(&self.stream)
            || self.first < 1
            || self.rows.is_empty()
            || self.rows.len() > ROWS
            || self.first.checked_add(self.rows.len() as i64).is_none()
            || (if self.first == 1 {
                !self.previous.is_empty()
            } else {
                !digest(&self.previous)
            })
        {
            return Err("incompatible or invalid batch header".into());
        }
        for row in &self.rows {
            if !digest(&row.hash)
                || !matches!(
                    row.phase.as_str(),
                    "user" | "assistant" | "other" | "invalid" | "call" | "result"
                )
                || !matches!(row.outcome.as_deref(), None | Some("ok" | "failed"))
                || row.call_id.as_ref().is_some_and(|id| !digest(id))
                || row.tool.as_ref().is_some_and(|t| {
                    t.is_empty() || t.len() > 256 || t.chars().any(char::is_control)
                })
                || row
                    .time_ms
                    .is_some_and(|t| !(-210_866_760_000_000..=253_402_300_799_999).contains(&t))
            {
                return Err("invalid observation".into());
            }
        }
        Ok(())
    }

    fn fingerprint(&self) -> Result<String> {
        Ok(sha256_hex(&serde_json::to_vec(self)?))
    }
}

fn input<T: serde::de::DeserializeOwned>(limit: usize) -> Result<T> {
    let mut data = vec![];
    io::stdin()
        .take((limit + 1) as u64)
        .read_to_end(&mut data)?;
    if data.len() > limit {
        return Err("message too large".into());
    }
    Ok(serde_json::from_slice(&data)?)
}

pub fn run() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    if let Some(path) = args.get(1) {
        if path.is_empty() || *path == ":memory:" || path.starts_with("file:") {
            return Err("persistent database path required".into());
        }
    }
    let response = match args.as_slice() {
        ["--help"] | ["-h"] => {
            #[cfg(feature = "worker")]
            println!(concat!(
                "Worker: agentreflect-node stage QUEUE DEVICE PROJECT codex|dsh FILE [MAX_PENDING_BYTES]\n",
                "        agentreflect-node status QUEUE\n",
                "        agentreflect-node push QUEUE STREAM [--timeout-ms N] -- RECEIVER [ARGS...] (default 30000 ms per batch)\n",
                "        agentreflect-node send QUEUE [STREAM] > batch\n",
                "        agentreflect-node ack QUEUE < receipt"
            ));
            #[cfg(feature = "receiver")]
            println!(concat!(
                "Master: agentreflect-node receive DB DEVICE PROJECT codex|dsh < batch > receipt\n",
                "        agentreflect-node ledger DB\n",
                "        agentreflect-node compare DB PROJECT codex|dsh LEFT_DEVICE LEFT_STREAM RIGHT_DEVICE RIGHT_STREAM\n",
                "        agentreflect-node daily-allow|daily-revoke|daily-sync|daily-baseline DB DEVICE AGENT\n",
                "        agentreflect-node daily-changes DB DEVICE AGENT AFTER"
            ));
            return Ok(());
        }
        #[cfg(feature = "worker")]
        ["stage", db, d, p, s, file, rest @ ..] if rest.len() <= 1 => {
            let limit = rest
                .first()
                .map(|n| n.parse())
                .transpose()?
                .unwrap_or(32 * 1024 * 1024);
            worker::stage(db, d, p, s, file, limit)?
        }
        #[cfg(feature = "worker")]
        ["status", db] => worker::status(db)?,
        #[cfg(feature = "worker")]
        ["send", db, rest @ ..] if rest.len() <= 1 => {
            return worker::send(db, rest.first().copied())
        }
        #[cfg(feature = "worker")]
        ["push", db, stream, "--", program, arguments @ ..] => {
            worker::push(db, stream, program, arguments, 30_000)?
        }
        #[cfg(feature = "worker")]
        ["push", db, stream, "--timeout-ms", ms, "--", program, arguments @ ..] => {
            let timeout = ms.parse().map_err(|_| "invalid timeout in milliseconds")?;
            worker::push(db, stream, program, arguments, timeout)?
        }
        #[cfg(feature = "worker")]
        ["ack", db] => worker::ack(db, input(1024)?)?,
        #[cfg(feature = "receiver")]
        ["receive", db, d, p, s] => receiver::receive(db, d, p, s, input(MAX_WIRE)?)?,
        #[cfg(feature = "receiver")]
        ["ledger", db] => receiver::ledger(db)?,
        #[cfg(feature = "receiver")]
        ["compare", db, project, source, a, left, b, right] => {
            replicas::compare(db, project, source, (a, left), (b, right))?
        }
        #[cfg(feature = "receiver")]
        [op @ ("daily-allow" | "daily-revoke"), db, d, a] => {
            daily::permit(db, d, a, *op == "daily-allow")?
        }
        #[cfg(feature = "receiver")]
        ["daily-sync", db, d, a] => daily::sync(db, d, a)?,
        #[cfg(feature = "receiver")]
        ["daily-baseline", db, d, a] => daily::baseline(db, d, a)?,
        #[cfg(feature = "receiver")]
        ["daily-changes", db, d, a, after] => daily::changes(db, d, a, after.parse()?)?,
        _ => return Err("unsupported role or command, see agentreflect-node --help".into()),
    };
    println!("{response}");
    Ok(())
}
