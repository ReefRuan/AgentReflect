use agentreflect_collector::{open_db, run_with_mode, Source, MAX_WATCH, MIN_WATCH, WATCH_ERROR};
use std::path::PathBuf;
use std::time::Duration;

struct Args {
    db: PathBuf,
    source: Source,
    file: PathBuf,
    archive: bool,
    append_only: bool,
    watch: Option<Duration>,
}

fn usage() -> &'static str {
    "Usage: agentreflect-collector --db PATH --source codex|dsh --file PATH [--archive] [--watch SECONDS] [--append-only]\n\
     --watch accepts 0.001 to 2147483647 seconds.\n\
     --append-only requires an immutable JSONL prefix. Only the ends of the old prefix are checked. Compressed files use strict replay."
}

fn watch_interval(text: &str) -> Result<Duration, String> {
    let seconds = text.parse::<f64>().map_err(|_| WATCH_ERROR.to_owned())?;
    if !(MIN_WATCH.as_secs_f64()..=MAX_WATCH.as_secs_f64()).contains(&seconds) {
        return Err(WATCH_ERROR.into());
    }
    Duration::try_from_secs_f64(seconds).map_err(|_| WATCH_ERROR.to_owned())
}

fn parse_args() -> Result<Option<Args>, String> {
    let mut args = std::env::args().skip(1);
    let mut db = None;
    let mut source = None;
    let mut file = None;
    let mut archive = false;
    let mut append_only = false;
    let mut watch = None;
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
                println!("{}", usage());
                return Ok(None);
            }
            "--db" => db = Some(PathBuf::from(value("--db")?)),
            "--source" => {
                source = Some(Source::parse(&value("--source")?)?);
            }
            "--file" => file = Some(PathBuf::from(value("--file")?)),
            "--append-only" => {
                if inline.is_some() {
                    return Err("--append-only does not take a value".into());
                }
                append_only = true;
            }
            "--archive" => {
                if inline.is_some() {
                    return Err("--archive does not take a value".to_string());
                }
                archive = true;
            }
            "--watch" => {
                watch = Some(watch_interval(&value("--watch")?)?);
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(Some(Args {
        db: db.ok_or_else(|| "missing --db".to_string())?,
        source: source.ok_or_else(|| "missing --source".to_string())?,
        file: file.ok_or_else(|| "missing --file".to_string())?,
        archive,
        append_only,
        watch,
    }))
}

fn main() {
    let args = match parse_args() {
        Ok(Some(args)) => args,
        Ok(None) => return,
        Err(err) => {
            eprintln!("agentreflect-collector: {err}\n{}", usage());
            std::process::exit(2);
        }
    };
    let result = open_db(&args.db).and_then(|conn| {
        run_with_mode(
            conn,
            args.source,
            args.file,
            args.archive,
            args.watch,
            args.append_only,
        )
    });
    if let Err(err) = result {
        eprintln!("agentreflect-collector: {err}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watch_interval_cannot_spin_or_panic() {
        for value in [
            "NaN",
            "inf",
            "-inf",
            "-1",
            "0",
            "1e-10",
            "0.00099999999",
            "2147483648",
            "1e300",
            "bad",
        ] {
            assert!(watch_interval(value).is_err(), "{value}");
        }
        assert_eq!(watch_interval("0.001").unwrap(), MIN_WATCH);
        assert_eq!(watch_interval("0.05").unwrap(), Duration::from_millis(50));
        assert_eq!(watch_interval("2147483647").unwrap(), MAX_WATCH);
    }
}
