use agentreflect_master::codex_index::{self, Projection};
use agentreflect_master::{serve_with_recover, ReadRequest};
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::Duration;
#[cfg(windows)]
use uds_windows::UnixStream;

const CLIENT_IO_TIMEOUT: Duration = Duration::from_secs(30);

fn usage() -> &'static str {
    "Usage: agentreflect-master --db PATH [--project PROJECT] [--source codex|dsh --session ID]\n\
       agentreflect-master --db PATH --codex-index directory|usage|archived|history\n\
       agentreflect-master --connect SOCKET [--project PROJECT] [--source codex|dsh --session ID]\n\
       agentreflect-master --db PATH --serve SOCKET [--recover-stale]\n\
       Query options: (--facts [--after ID] | --rollup tools|activity|sessions) [--tool NAME] [--since-ms INCLUSIVE] [--until-ms EXCLUSIVE] \
       [--limit 1..500] [--snapshot current|TOKEN]"
}

enum Command {
    Help,
    Codex {
        db: PathBuf,
        projection: Projection,
    },
    Query {
        db: Option<PathBuf>,
        connect: Option<PathBuf>,
        request: Box<ReadRequest>,
        wire: Value,
    },
    Serve {
        db: PathBuf,
        socket: PathBuf,
        recover_stale: bool,
    },
}

fn parse_args() -> Result<Command, String> {
    let mut args = std::env::args().skip(1);
    let mut db = None;
    let mut projection = None;
    let mut connect = None;
    let mut serve_socket = None;
    let mut recover_stale = false;
    let mut fields = serde_json::Map::new();

    while let Some(arg) = args.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) => (flag, Some(value.to_string())),
            None => (arg.as_str(), None),
        };
        let mut value = |name: &str| -> Result<String, String> {
            match inline.clone() {
                Some(value) => Ok(value),
                None => args
                    .next()
                    .ok_or_else(|| format!("missing value for {name}")),
            }
        };
        match flag {
            "-h" | "--help" => {
                if inline.is_some() {
                    return Err(format!("{flag} does not take a value"));
                }
                return Ok(Command::Help);
            }
            "--codex-index" if projection.is_none() => projection = Some(value(flag)?.parse()?),
            "--db" if db.is_none() => db = Some(PathBuf::from(value("--db")?)),
            "--connect" => connect = Some(PathBuf::from(value("--connect")?)),
            "--serve" => serve_socket = Some(PathBuf::from(value("--serve")?)),
            "--recover-stale" => {
                if inline.is_some() {
                    return Err("--recover-stale does not take a value".to_string());
                }
                recover_stale = true;
            }
            "--facts" => {
                if inline.is_some() {
                    return Err("--facts does not take a value".to_string());
                }
                fields.insert("facts".into(), Value::Bool(true));
            }
            "--project" | "--source" | "--session" | "--tool" | "--rollup" | "--snapshot" => {
                fields.insert(flag[2..].into(), Value::String(value(flag)?));
            }
            "--since-ms" | "--until-ms" | "--after" | "--limit" => {
                let number = value(flag)?
                    .parse::<i64>()
                    .map_err(|_| format!("{flag} must be an integer"))?;
                fields.insert(flag[2..].replace('-', "_"), number.into());
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }

    if let Some(projection) = projection {
        if serve_socket.is_some() || connect.is_some() || recover_stale || !fields.is_empty() {
            return Err("--codex-index only accepts --db".into());
        }
        let db = db.ok_or_else(|| "--codex-index requires --db".to_string())?;
        return Ok(Command::Codex { db, projection });
    }
    if let Some(socket) = serve_socket {
        if connect.is_some() {
            return Err("--serve cannot be combined with --connect".to_string());
        }
        if !fields.is_empty() {
            return Err("--serve cannot be combined with query options".to_string());
        }
        let db = db.ok_or_else(|| "--serve requires --db".to_string())?;
        return Ok(Command::Serve {
            db,
            socket,
            recover_stale,
        });
    }

    if recover_stale {
        return Err("--recover-stale requires --serve".to_string());
    }
    if db.is_some() && connect.is_some() {
        return Err("--db and --connect cannot be used together".to_string());
    }
    if db.is_none() && connect.is_none() {
        return Err("missing --db or --connect".to_string());
    }
    let wire = Value::Object(fields);
    let request = Box::new(ReadRequest::parse(wire.clone())?);
    Ok(Command::Query {
        db,
        connect,
        request,
        wire,
    })
}

fn print_pretty(payload: &Value) -> Result<(), String> {
    let text =
        serde_json::to_string_pretty(payload).map_err(|err| format!("encode response: {err}"))?;
    let mut stdout = std::io::stdout().lock();
    stdout
        .write_all(text.as_bytes())
        .and_then(|_| stdout.write_all(b"\n"))
        .and_then(|_| stdout.flush())
        .map_err(|err| format!("write stdout: {err}"))
}

fn connect_request(socket: &Path, wire: &Value) -> Result<Value, String> {
    let mut line = serde_json::to_string(wire).map_err(|err| format!("encode request: {err}"))?;
    line.push('\n');

    let mut stream = UnixStream::connect(socket)
        .map_err(|err| format!("connect {}: {err}", socket.display()))?;
    stream
        .set_read_timeout(Some(CLIENT_IO_TIMEOUT))
        .map_err(|err| format!("set read timeout: {err}"))?;
    stream
        .set_write_timeout(Some(CLIENT_IO_TIMEOUT))
        .map_err(|err| format!("set write timeout: {err}"))?;
    stream
        .write_all(line.as_bytes())
        .and_then(|_| stream.flush())
        .map_err(|err| format!("write request: {err}"))?;

    let mut reader = BufReader::new(stream);
    let mut response = String::new();
    reader
        .read_line(&mut response)
        .map_err(|err| format!("read response: {err}"))?;
    if response.trim().is_empty() {
        return Err("server closed without a response".to_string());
    }
    let payload: Value = serde_json::from_str(response.trim_end())
        .map_err(|err| format!("invalid response JSON: {err}"))?;
    if let Some(message) = payload.get("error").and_then(Value::as_str) {
        return Err(message.to_string());
    }
    Ok(payload)
}

fn run() -> i32 {
    let command = match parse_args() {
        Ok(command) => command,
        Err(err) => {
            eprintln!("master: {err}\n{}", usage());
            return 2;
        }
    };
    match command {
        Command::Codex { db, projection } => {
            match codex_index::write(&db, projection, std::io::stdout().lock()) {
                Ok(()) => 0,
                Err(err) => {
                    eprintln!("master: {err}");
                    1
                }
            }
        }
        Command::Help => {
            println!("{}", usage());
            0
        }
        Command::Serve {
            db,
            socket,
            recover_stale,
        } => match serve_with_recover(&db, &socket, recover_stale) {
            Ok(()) => 0,
            Err(err) => {
                eprintln!("master: {err}");
                1
            }
        },
        Command::Query {
            db,
            connect,
            request,
            wire,
        } => {
            let result: Result<Value, String> = match (db, connect) {
                (Some(db), None) => request.execute(&db).map_err(|err| err.message()),
                (None, Some(socket)) => connect_request(&socket, &wire),
                _ => Err("exactly one of --db or --connect is required".to_string()),
            };
            match result {
                Ok(payload) => match print_pretty(&payload) {
                    Ok(()) => 0,
                    Err(err) => {
                        eprintln!("master: {err}");
                        1
                    }
                },
                Err(err) => {
                    eprintln!("master: {err}");
                    1
                }
            }
        }
    }
}

fn main() {
    std::process::exit(run());
}
