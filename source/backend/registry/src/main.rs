use agentreflect_registry::{model, Result};
mod backup;
mod raw_config;
mod runtime;
mod store;
mod ui;

use model::{Config, Source, Task};
use serde_json::{json, Value};
use std::{
    env,
    path::{Path, PathBuf},
};

const HELP: &str = "ark [--profile NAME] COMMAND [--json]
  windows-start [--port N] [--no-browser]  launch the Windows portable package
  init [--from-env]              create empty or map five conventional roots
  source discover               inspect default path existence only
  source list | source inspect ID | source register --detected [--dry-run]
  source add ADAPTER [--id ID] [--path ABSOLUTE] [--disabled]
  source set-path ID ABSOLUTE [root|cursor_db|kimi_desktop|kimi_legacy]
  source enable|disable|remove ID
  task contract | task list | task reserve ID SOURCE PLUGIN | task enable|disable|remove ID
  config path|show|validate | config export FILE | config import FILE [--dry-run]
  config set port|boards|datasets VALUE
  profile clone FROM TO
  start APP_DIR [--manage]                  foreground gateway, private state, scans enabled sources
JSON replies by default. No changes to a running gateway. External tasks are reserved only.";

fn apply_options(source: &mut Source, rest: &[&str]) -> Result<()> {
    for pair in rest.chunks(2) {
        match pair {
            ["--id", id] => source.id = id.to_string(),
            ["--path", path] => {
                // A custom root must not also opt into unrelated default locations.
                source.path = path.into();
                source.cursor_db = None;
                source.kimi_desktop = None;
                source.kimi_legacy = None;
            }
            _ => return Err("expected --id ID or --path ABSOLUTE".into()),
        }
    }
    Ok(())
}

fn edit(config: &mut Config, args: &[&str], home: &Path) -> Result<()> {
    match args {
        ["source", "add", adapter, rest @ ..] => {
            let mut source = model::defaults(home)
                .into_iter()
                .find(|s| s.id == *adapter)
                .ok_or("unknown adapter")?;
            if let Some(options) = rest.strip_suffix(&["--disabled"]) {
                source.enabled = false;
                apply_options(&mut source, options)?;
            } else {
                apply_options(&mut source, rest)?;
            }
            config.add(source);
        }
        ["source", "register", "--detected"] => {
            for source in model::defaults(home) {
                if source.detected() && !config.sources.iter().any(|s| s.adapter == source.adapter)
                {
                    config.add(source);
                }
            }
        }
        ["source", "set-path", id, path, rest @ ..] => {
            let s = config
                .sources
                .iter_mut()
                .find(|s| s.id == *id)
                .ok_or("unknown source")?;
            match rest {
                [] | ["root"] => s.path = path.into(),
                ["cursor_db"] => s.cursor_db = Some(path.into()),
                ["kimi_desktop"] => s.kimi_desktop = Some(path.into()),
                ["kimi_legacy"] => s.kimi_legacy = Some(path.into()),
                _ => return Err("unknown source field".into()),
            }
        }
        ["source", op, id] => {
            let s = config
                .sources
                .iter_mut()
                .find(|s| s.id == *id)
                .ok_or("unknown source")?;
            match *op {
                "enable" => s.enabled = true,
                "disable" => s.enabled = false,
                "remove" => {
                    config.sources.retain(|s| s.id != *id);
                    config.tasks.retain(|t| t.source != *id);
                }
                _ => return Err("unknown source operation".into()),
            }
        }
        ["task", "reserve", id, source, plugin] => config.tasks.push(Task {
            id: id.to_string(),
            source: source.to_string(),
            enabled: false,
            external: Some(plugin.to_string()),
        }),
        ["task", op, id] => {
            let task = config
                .tasks
                .iter_mut()
                .find(|t| t.id == *id)
                .ok_or("unknown task")?;
            match *op {
                "enable" => task.enabled = true,
                "disable" => task.enabled = false,
                "remove" => config.tasks.retain(|t| t.id != *id),
                _ => return Err("unknown task operation".into()),
            }
        }
        ["config", "set", "port", port] => config.port = port.parse()?,
        ["config", "set", "boards", path] => config.boards = Some(path.into()),
        ["config", "set", "datasets", path] => config.datasets = Some(path.into()),
        _ => return Err("unknown operation, see ark --help".into()),
    }
    Ok(())
}

fn run(args: &[&str]) -> Result<Value> {
    if args == ["source-ui"] {
        return ui::handle();
    }
    #[cfg(windows)]
    let home = PathBuf::from(env::var_os("USERPROFILE").ok_or("USERPROFILE required")?);
    #[cfg(not(windows))]
    let home = PathBuf::from(env::var_os("HOME").ok_or("HOME required")?);
    let (name, args) = match args {
        ["--profile", name, rest @ ..] => (*name, rest),
        _ => ("default", args),
    };
    let args = args.strip_suffix(&["--json"]).unwrap_or(args);
    if args == ["task", "contract"] {
        return Ok(model::external_contract());
    }
    if args == ["source", "discover"] {
        let sources: Vec<Source> = model::defaults(&home)
            .into_iter()
            .filter(Source::detected)
            .collect();
        return Ok(json!({"detected":sources,"check":"path_exists_only"}));
    }
    let filename = "agentreflect.toml";
    if let ["profile", "clone", from, to] = args {
        let original = store::profile(&home, from)?;
        let target = store::profile(&home, to)?;
        let _lock = store::lock(&target, "config.lock")?;
        let mut config = store::load(&original.join(filename))?;
        config.port = 0;
        store::save(&target.join(filename), &config, false)?;
        return Ok(json!({"profile":to,"copied":"config_only","port":0}));
    }
    let dir = store::profile(&home, name)?;
    let path = dir.join(filename);
    #[cfg(windows)]
    if let Some(options) = args.strip_prefix(&["windows-start"]) {
        let _instance = store::lock(&dir, "instance.lock")?;
        let config = {
            let _lock = store::lock(&dir, "config.lock")?;
            if !path.try_exists()? {
                store::save(&path, &Config::empty(), false)?;
            }
            store::load(&path)?
        };
        let exe = env::current_exe()?;
        let root = exe.ancestors().nth(3).ok_or("invalid portable directory")?;
        runtime::start_windows(&dir, &config, root, options)?;
        return Ok(json!({"stopped":true}));
    }
    if args.is_empty() {
        let executable = env::current_exe()?;
        let app = executable.parent().ok_or("missing app directory")?;
        if !runtime::portable(app) {
            return Err("use ark start APP_DIR or --help".into());
        }
        let _instance = store::lock(&dir, "instance.lock")?;
        let config = {
            let _lock = store::lock(&dir, "config.lock")?;
            if !path.try_exists()? {
                store::save(&path, &Config::empty(), false)?;
            }
            store::load(&path)?
        };
        runtime::start(&dir, &config, app, true)?;
        return Ok(json!({"stopped":true}));
    }
    if args == ["config", "path"] {
        return Ok(json!({"path":path}));
    }
    if let ["start", app] | ["start", app, "--manage"] = args {
        let _instance = store::lock(&dir, "instance.lock")?;
        runtime::start(&dir, &store::load(&path)?, Path::new(app), args.len() == 3)?;
        return Ok(json!({"stopped":true}));
    }
    let _lock = store::lock(&dir, "config.lock")?;
    let dry = args.ends_with(&["--dry-run"]);
    let args = if dry { &args[..args.len() - 1] } else { args };
    let mut config = match args {
        ["init"] => Config::empty(),
        ["init", "--from-env"] => {
            let mut c = Config::empty();
            for s in model::defaults(&home) {
                c.add(s);
            }
            c
        }
        ["config", "import", file] => store::load(Path::new(file))?,
        _ => store::load(&path)?,
    };
    match args {
        ["init"] | ["init", "--from-env"] | ["config", "import", _] => {}
        ["config", "show"] => return Ok(serde_json::to_value(config)?),
        ["config", "validate"] => {
            return Ok(
                json!({"valid":true,"active_roots":config.active()?,"state":runtime::state(&dir,&config)?}),
            )
        }
        ["config", "export", file] => {
            if !dry {
                store::save(Path::new(file), &config, false)?;
            }
            return Ok(json!({"path":file,"saved":!dry}));
        }
        ["source", "inspect", id] => {
            let s = config
                .sources
                .iter()
                .find(|s| s.id == *id)
                .ok_or("unknown source")?;
            let tasks: Vec<_> = config
                .tasks
                .iter()
                .filter(|task| task.source == s.id)
                .collect();
            let active = s.enabled && tasks.iter().any(|task| task.enabled);
            let roots: Vec<_> = s
                .roots()
                .into_iter()
                .map(|(key, path)| {
                    let status = match path.symlink_metadata() {
                        Ok(meta) if meta.is_symlink() => "link",
                        Ok(meta)
                            if (key == "CURSOR_STATE_DB" && meta.is_file())
                                || (key != "CURSOR_STATE_DB" && meta.is_dir()) =>
                        {
                            "present"
                        }
                        Ok(_) => "wrong_type",
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "missing",
                        Err(_) => "unavailable",
                    };
                    json!({"key":key,"path":path,"status":status})
                })
                .collect();
            return Ok(
                json!({"source":s,"tasks":tasks,"active":active,"roots":roots,"check":"metadata_only"}),
            );
        }
        ["source", "list"] => {
            return Ok(json!({"sources":config.sources,"active_roots":config.active()?}))
        }
        ["task", "list"] => return Ok(json!({"tasks":config.tasks})),
        _ => edit(&mut config, args, &home)?,
    }
    let report = json!({"profile":name,"path":path,"saved":!dry,"active_roots":config.active()?,"config":config});
    if !dry {
        let _idle = store::lock(&dir, "instance.lock")?;
        store::save(&path, &config, !args.starts_with(&["init"]))?;
    }
    Ok(report)
}

fn main() {
    let args: Vec<_> = env::args().skip(1).collect();
    let portable = args.is_empty()
        && env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|dir| runtime::portable(dir)))
            .unwrap_or(false);
    if (args.is_empty() && !portable) || args == ["--help"] {
        println!("{HELP}");
        return;
    }
    match run(&args.iter().map(String::as_str).collect::<Vec<_>>()) {
        Ok(reply) => println!("{reply}"),
        Err(err) => {
            eprintln!("{}", json!({"error":err.to_string()}));
            std::process::exit(1)
        }
    }
}
