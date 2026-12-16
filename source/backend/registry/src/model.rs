use crate::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    env,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Adapter {
    Codex,
    Dsh,
    Cursor,
    Workbuddy,
    Kimi,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub id: String,
    pub adapter: Adapter,
    pub path: PathBuf,
    pub enabled: bool,
    pub cursor_db: Option<PathBuf>,
    pub kimi_desktop: Option<PathBuf>,
    pub kimi_legacy: Option<PathBuf>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub source: String,
    pub enabled: bool,
    // v1 reserves a local plugin identifier. It never resolves an executable.
    pub external: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub version: u32,
    pub port: u16,
    pub sources: Vec<Source>,
    pub tasks: Vec<Task>,
    pub boards: Option<PathBuf>,
    pub datasets: Option<PathBuf>,
}

pub fn identifier(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 48
        || !value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b'_'))
    {
        return Err("expected a lowercase id of 1..48 letters, digits, '-' or '_'".into());
    }
    Ok(())
}

fn absolute(path: &Path) -> Result<()> {
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
    {
        return Err("expected local drive path".into());
    }
    if !path.is_absolute()
        || path.parent().is_none()
        || path
            .components()
            .any(|c| c == std::path::Component::ParentDir)
        || path
            .to_str()
            .is_none_or(|s| s.chars().any(char::is_control))
    {
        return Err("expected absolute UTF-8 path without '..' or control characters".into());
    }
    Ok(())
}

pub fn defaults(home: &Path) -> Vec<Source> {
    use Adapter::*;
    #[cfg(windows)]
    let support = env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join("AppData/Roaming"));
    #[cfg(not(windows))]
    let support = home.join("Library/Application Support");
    let resolve = |key: &str, suffix: &str| {
        env::var_os(key)
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(suffix))
    };
    [
        ("codex", Codex, resolve("CODEX_HOME", ".codex")),
        ("dsh", Dsh, resolve("DSH_HOME", ".dsh")),
        ("cursor", Cursor, resolve("CURSOR_HOME", ".cursor")),
        ("workbuddy", Workbuddy, home.join(".workbuddy")),
        ("kimi", Kimi, home.join(".kimi-code")),
    ]
    .into_iter()
    .map(|(id, adapter, path)| Source {
        id: id.into(),
        adapter,
        path,
        enabled: true,
        cursor_db: (adapter == Cursor).then(|| {
            env::var_os("CURSOR_STATE_DB")
                .map(PathBuf::from)
                .unwrap_or_else(|| support.join("Cursor/User/globalStorage/state.vscdb"))
        }),
        kimi_desktop: (adapter == Kimi)
            .then(|| support.join("kimi-desktop/daimon-share/daimon/runtime/kimi-code/home")),
        kimi_legacy: (adapter == Kimi).then(|| home.join(".kimi")),
    })
    .collect()
}

impl Source {
    pub fn roots(&self) -> BTreeMap<&'static str, &Path> {
        let key = match self.adapter {
            Adapter::Codex => "CODEX_HOME",
            Adapter::Dsh => "DSH_HOME",
            Adapter::Cursor => "CURSOR_HOME",
            Adapter::Workbuddy => "AR_WORKBUDDY_HOME",
            Adapter::Kimi => "AR_KIMI_HOME",
        };
        let mut roots = BTreeMap::from([(key, self.path.as_path())]);
        for (key, path) in [
            ("CURSOR_STATE_DB", &self.cursor_db),
            ("AR_KIMI_DESKTOP", &self.kimi_desktop),
            ("AR_KIMI_LEGACY", &self.kimi_legacy),
        ] {
            if let Some(path) = path {
                roots.insert(key, path);
            }
        }
        roots
    }

    pub fn detected(&self) -> bool {
        self.roots().iter().any(|(key, p)| match *key {
            "CURSOR_STATE_DB" => p.is_file(),
            _ => p.is_dir(),
        })
    }
}

impl Config {
    pub fn empty() -> Self {
        Self {
            version: 1,
            port: 0,
            sources: vec![],
            tasks: vec![],
            boards: None,
            datasets: None,
        }
    }
    pub fn add(&mut self, source: Source) {
        self.tasks.push(Task {
            id: source.id.clone(),
            source: source.id.clone(),
            enabled: true,
            external: None,
        });
        self.sources.push(source);
    }

    // Every consumer, including dry-run and startup, resolves the same active set.
    pub fn active(&self) -> Result<BTreeMap<&'static str, &Path>> {
        if self.version != 1 || self.sources.len() > 128 || self.tasks.len() > 256 {
            return Err("unsupported version or config too large".into());
        }
        for p in [&self.boards, &self.datasets].into_iter().flatten() {
            absolute(p)?;
        }
        let mut ids = HashSet::new();
        for s in &self.sources {
            identifier(&s.id)?;
            if !ids.insert(&s.id)
                || (s.cursor_db.is_some() && s.adapter != Adapter::Cursor)
                || ((s.kimi_desktop.is_some() || s.kimi_legacy.is_some())
                    && s.adapter != Adapter::Kimi)
            {
                return Err("duplicate source or inconsistent adapter fields".into());
            }
            for path in s.roots().values() {
                absolute(path)?;
            }
        }
        ids.clear();
        let mut active = BTreeMap::new();
        let mut adapters = HashSet::new();
        for task in &self.tasks {
            identifier(&task.id)?;
            if !ids.insert(&task.id) {
                return Err("duplicate task id".into());
            }
            let source = self
                .sources
                .iter()
                .find(|s| s.id == task.source)
                .ok_or("unknown task source")?;
            if let Some(id) = &task.external {
                identifier(id)?;
                if task.enabled {
                    return Err(
                        "external collection is reserved and cannot be enabled in v1".into(),
                    );
                }
            }
            if source.enabled && task.enabled {
                if !adapters.insert(source.adapter) {
                    return Err("only one active builtin task per adapter".into());
                }
                active.extend(source.roots());
            }
        }
        Ok(active)
    }
}

/// Describes the reserved protocol for future task providers, not a live runner.
pub fn external_contract() -> serde_json::Value {
    serde_json::json!({
        "version":1, "scope":"collection_task", "status":"reserved",
        "execution_supported":false,
        "registration":{"id":"custom","source":"workbuddy","enabled":false,"external":"custom_parser"},
        "proposed_input":["task_id","source_id","authorized_roots","checkpoint","limits"],
        "proposed_output":["records","next_checkpoint","coverage","diagnostics"],
        "checkpoint_owner":"rust_core"
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contract_cannot_activate_a_provider() {
        let registration = external_contract()["registration"].clone();
        let mut task: Task = serde_json::from_value(registration).unwrap();
        let mut config = Config::empty();
        config.add(
            defaults(&std::env::temp_dir().join("fixture"))
                .into_iter()
                .find(|s| s.id == "workbuddy")
                .unwrap(),
        );
        let before = serde_json::to_string(&config.active().unwrap()).unwrap();
        config.tasks.push(task.clone());
        assert_eq!(
            before,
            serde_json::to_string(&config.active().unwrap()).unwrap()
        );
        task.enabled = true;
        config.tasks[1] = task;
        assert!(config.active().is_err());
    }
}
