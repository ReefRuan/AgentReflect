// Local management gateway: the launcher selects the profile and the browser
// can only add or update a source. No arbitrary CLI dispatch or script fields.
use crate::{
    model::{self, Config, Source},
    store, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    List {},
    Landing {},
    Register {
        revision: String,
    },
    #[serde(rename = "read_raw")]
    ReadRaw {
        revision: String,
    },
    #[serde(rename = "save_raw")]
    SaveRaw {
        revision: String,
        text: String,
    },
    Apply {
        revision: String,
    },
    Backups {},
    Backup {
        revision: String,
        source: String,
        key: String,
    },
    Restore {
        revision: String,
        id: String,
    },
    Discover {},
    Add {
        revision: String,
        source: Source,
    },
    Update {
        revision: String,
        source: Source,
    },
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

// Preserve original bytes (including comments), with one copy per revision.
fn preserve(dir: &Path, raw: &[u8]) -> Result<PathBuf> {
    let history = dir.join("source-history");
    store::private_dir(&history)?;
    let file = history.join(format!("{}.toml", digest(raw)));
    if file.try_exists()? {
        if file.is_symlink() || fs::read(&file)? != raw {
            return Err("invalid history".into());
        }
    } else {
        store::write(&file, raw, false)?;
    }
    Ok(file)
}

pub fn attach(cmd: &mut Command, dir: &Path, config: &Config) -> Result<()> {
    let path = dir.join("agentreflect.toml");
    let (current, raw) = store::snapshot(&path)?;
    if serde_json::to_vec(&current)? != serde_json::to_vec(config)? {
        return Err("profile changed during startup".into());
    }
    let home = PathBuf::from(
        env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok_or("missing home")?,
    );
    cmd.env("AR_UI_BINARY", env::current_exe()?)
        .env("AR_UI_PROFILE", dir)
        .env("AR_UI_RUNNING", preserve(dir, &raw)?)
        .env(
            "AR_UI_DEFAULTS",
            serde_json::to_string(&model::defaults(&home))?,
        );
    Ok(())
}

fn describe(source: &Source) -> Value {
    let paths: Vec<_> = source
        .roots()
        .iter()
        .map(|(key, path)| {
            let expected_file = *key == "CURSOR_STATE_DB";
            let status = match path.symlink_metadata() {
                Ok(meta) if meta.is_symlink() => "link",
                Ok(meta) if expected_file && meta.is_file() => "present",
                Ok(meta) if !expected_file && meta.is_dir() => "present",
                Ok(_) => "wrong_type",
                Err(err) if err.kind() == io::ErrorKind::NotFound => "missing",
                Err(_) => "unavailable",
            };
            json!({"key":key,"status":status,"path":path})
        })
        .collect();
    json!({"source":source,"paths":paths})
}

fn active(config: &Config, s: &Source) -> bool {
    s.enabled
        && config
            .tasks
            .iter()
            .any(|t| t.source == s.id && t.enabled && t.external.is_none())
}

fn revision(raw: &[u8]) -> Result<String> {
    let mut hash = Sha256::new();
    hash.update(env::var("AR_UI_SESSION")?);
    hash.update(raw);
    Ok(format!("{:x}", hash.finalize()))
}

pub fn handle() -> Result<Value> {
    let dir = PathBuf::from(env::var_os("AR_UI_PROFILE").ok_or("management not enabled")?);
    let running = store::load(Path::new(&env::var("AR_UI_RUNNING")?))?;
    let mut bytes = Vec::new();
    const MAX_BODY: usize = 6 * store::LIMIT as usize + 1024;
    io::stdin()
        .take((MAX_BODY + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BODY {
        return Err("oversized request".into());
    }
    let request: Request = serde_json::from_slice(&bytes)?;
    if bytes.len() > 32768 && !matches!(request, Request::SaveRaw { .. }) {
        return Err("oversized request".into());
    }
    let _lock = store::lock(&dir, "config.lock")?;
    let path = dir.join("agentreflect.toml");
    let (mut config, raw) = store::snapshot(&path)?;
    let mut rev = revision(&raw)?;
    let mut candidates = Vec::new();
    let mut added = Vec::new();
    let mut conflicts = Vec::new();
    let add = matches!(request, Request::Add { .. });
    match request {
        Request::List {} => {}
        Request::Landing {} => {
            return Ok(json!({"no_active_sources":running.active()?.is_empty()}));
        }
        Request::Register { revision } => {
            if revision != rev {
                return Ok(json!({"error":"stale"}));
            }
            let defaults: Vec<Source> = serde_json::from_str(&env::var("AR_UI_DEFAULTS")?)?;
            let mut text = String::from_utf8(raw.clone())?;
            for source in defaults {
                // Never replace a custom root or re-enable a deliberately disabled client.
                if config.sources.iter().any(|s| s.adapter == source.adapter) {
                    continue;
                }
                let paths = describe(&source);
                if !paths["paths"].as_array().is_some_and(|items| {
                    items.iter().any(|p| p["status"] == "present")
                        && items
                            .iter()
                            .all(|p| p["status"] == "present" || p["status"] == "missing")
                }) {
                    continue;
                }
                if config.sources.iter().any(|s| s.id == source.id)
                    || config.tasks.iter().any(|t| t.id == source.id)
                {
                    conflicts.push(source.id);
                    continue;
                }
                added.push(source.id.clone());
                let index = config.sources.len();
                config.add(source);
                config.active()?;
                text = crate::raw_config::patch(text.as_bytes(), &config, index, true)?;
            }
            // Validate the whole batch in memory before publishing one revision.
            if !added.is_empty() {
                if text.len() as u64 > store::LIMIT {
                    return Ok(json!({"error":"too_large"}));
                }
                if store::snapshot(&path)?.1 != raw {
                    return Ok(json!({"error":"stale"}));
                }
                preserve(&dir, &raw)?;
                store::write(&path, text.as_bytes(), true)?;
                rev = self::revision(text.as_bytes())?;
            }
        }
        Request::ReadRaw { revision } => {
            if revision != rev {
                return Ok(json!({"error":"stale"}));
            }
            return Ok(json!({"text":std::str::from_utf8(&raw)?,"revision":rev}));
        }
        Request::SaveRaw { revision, text } => {
            if revision != rev {
                return Ok(json!({"error":"stale"}));
            }
            if text.len() as u64 > store::LIMIT {
                return Ok(json!({"error":"too_large"}));
            }
            let proposed: Config = match toml::from_str(&text) {
                Ok(value) => value,
                Err(err) => {
                    let line = err.span().map(|span| {
                        1 + text.as_bytes()[..span.start]
                            .iter()
                            .filter(|&&b| b == b'\n')
                            .count()
                    });
                    return Ok(json!({"error":"toml","line":line}));
                }
            };
            if !crate::raw_config::allowed(&mut config, &proposed)? {
                return Ok(json!({"error":"restricted"}));
            }
            if let Err(err) = proposed.active() {
                let error = if err.to_string().starts_with("only one active") {
                    "conflict"
                } else {
                    "invalid"
                };
                return Ok(json!({"error":error}));
            }
            if store::snapshot(&path)?.1 != raw {
                return Ok(json!({"error":"stale"}));
            }
            preserve(&dir, &raw)?;
            store::write(&path, text.as_bytes(), true)?;
            rev = self::revision(text.as_bytes())?;
            config = proposed;
        }
        Request::Apply { revision } => {
            if revision != rev {
                return Ok(json!({"error":"stale"}));
            }
            if config.port != running.port
                || config.boards != running.boards
                || config.datasets != running.datasets
            {
                return Ok(json!({"error":"restart_required"}));
            }
            let Ok(_backup) = store::lock(&dir, "backup.lock") else {
                return Ok(json!({"error":"backup_busy"}));
            };
            preserve(&dir, &raw)?;
            return Ok(
                json!({"reload":serde_json::to_vec(&config)?!=serde_json::to_vec(&running)?,
                "target":digest(&raw)}),
            );
        }
        Request::Backups {} => {
            drop(_lock);
            return crate::backup::list(&dir);
        }
        Request::Backup {
            revision: ref expected,
            ..
        }
        | Request::Restore {
            revision: ref expected,
            ..
        } => {
            if expected != &rev {
                return Ok(json!({"error":"stale"}));
            }
            drop(_lock);
            let Ok(_job) = store::lock(&dir, "backup.lock") else {
                return Ok(json!({"error":"backup_busy"}));
            };
            let result = match request {
                Request::Backup { source, key, .. } => {
                    let row = config
                        .sources
                        .iter()
                        .find(|s| s.id == source)
                        .ok_or("unknown source")?;
                    crate::backup::capture(&dir, row, &key)
                }
                Request::Restore { id, .. } => crate::backup::restore(&dir, &id),
                _ => unreachable!(),
            };
            return Ok(match result {
                Ok(value) => value,
                Err(err) => match err.to_string().as_str() {
                    reason @ ("database_busy" | "overlap" | "changed" | "corrupt" | "invalid") => {
                        json!({"error":reason})
                    }
                    _ => json!({"error":"copy_failed"}),
                },
            });
        }
        Request::Discover {} => {
            let defaults: Vec<Source> = serde_json::from_str(&env::var("AR_UI_DEFAULTS")?)?;
            candidates = defaults
                .iter()
                .filter(|s| s.detected())
                .map(describe)
                .collect();
        }
        Request::Add { revision, source } | Request::Update { revision, source } => {
            if revision != rev {
                return Ok(json!({"error":"stale"}));
            }
            let index = config
                .sources
                .iter()
                .position(|s| s.id == source.id)
                .unwrap_or(config.sources.len());
            let current = config.sources.get_mut(index);
            match (add, current) {
                (true, None) => config.add(source),
                (false, Some(row)) if row.adapter == source.adapter => *row = source,
                _ => return Ok(json!({"error":"identity"})),
            }
            if let Err(err) = config.active() {
                let error = if err.to_string().starts_with("only one active") {
                    "conflict"
                } else {
                    "invalid"
                };
                return Ok(json!({"error":error}));
            }
            if store::snapshot(&path)?.1 != raw {
                return Ok(json!({"error":"stale"}));
            }
            preserve(&dir, &raw)?;
            let text = crate::raw_config::patch(&raw, &config, index, add)?;
            if text.len() as u64 > store::LIMIT {
                return Ok(json!({"error":"too_large"}));
            }
            store::write(&path, text.as_bytes(), true)?;
            rev = self::revision(text.as_bytes())?;
        }
    }
    let mut rows = Vec::new();
    for s in &config.sources {
        let mut row = describe(s);
        let old = running.sources.iter().find(|old| old.id == s.id);
        row["running"] = json!(old.is_some_and(|o| active(&running, o)));
        row["previous"] = json!(old);
        row["pending"] = json!(
            serde_json::to_value(old)? != serde_json::to_value(s)?
                || old.is_some_and(|o| active(&running, o) != active(&config, s))
        );
        row["task_enabled"] = json!(config
            .tasks
            .iter()
            .any(|t| t.source == s.id && t.enabled && t.external.is_none()));
        rows.push(row);
    }
    Ok(
        json!({"profile":dir.file_name().and_then(|v|v.to_str()),"revision":rev,"rows":rows,
        "running_config":Path::new(&env::var("AR_UI_RUNNING")?).file_stem().and_then(|s|s.to_str()),"directory_backups":true,"backup_root":dir.join("backups"),"added":added,"conflicts":conflicts,"candidates":candidates,"changes_state":running.active()?!=config.active()?}),
    )
}
