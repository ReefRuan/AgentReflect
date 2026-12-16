use crate::{model::Config, store, Result};
use sha2::{Digest, Sha256};
use std::{
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

// Bind the core, sharing policy and vault to the same source selection.
// Changing ports or adding a dormant task should not invalidate that state.
pub fn state(dir: &Path, config: &Config) -> Result<PathBuf> {
    let key = serde_json::to_vec(&config.active()?)?;
    Ok(dir.join(format!("state-{:x}", Sha256::digest(key))))
}

pub fn portable(root: &Path) -> bool {
    root.join("app").is_dir()
        || (root.join("runtime").is_dir() && root.join("apollo_server.py").is_file())
}

fn bundled_file(root: &Path, file: &Path) -> bool {
    file.is_file()
        && !file.is_symlink()
        && file
            .canonicalize()
            .is_ok_and(|actual| actual == file && actual.starts_with(root))
}

fn interpreter(app: &Path) -> Result<PathBuf> {
    let packaged = app.join("app").try_exists()?;
    let root = app.join(if packaged { "app/python" } else { "runtime" });
    if cfg!(unix) && !packaged && !root.try_exists()? && !root.is_symlink() {
        // Existing developer checkouts have no portable runtime.
        return Ok(PathBuf::from("/usr/bin/python3"));
    }
    let python = root.join(if cfg!(windows) {
        "python.exe"
    } else {
        "bin/python3"
    });
    if !bundled_file(app, &python) {
        return Err("invalid bundled Python runtime".into());
    }
    Ok(python)
}

fn gateway_command(dir: &Path, config: &Config, app: &Path, manage: bool) -> Result<Command> {
    let root_dir = app.canonicalize()?;
    let python = interpreter(&root_dir)?;
    let app = if root_dir.join("app").try_exists()? {
        let server = root_dir.join("app/server");
        if root_dir.join("app").is_symlink() || server.is_symlink() {
            return Err("invalid bundled app directory".into());
        }
        server
    } else {
        root_dir.clone()
    };
    let gateway = app.join("apollo_server.py");
    #[cfg(unix)]
    let core = app.join("backend/collector/target/release/agentreflect-core");
    #[cfg(windows)]
    let core = root_dir.join("app/bin/agentreflect-core.exe");
    #[cfg(windows)]
    for name in [
        "node.exe",
        "agentreflect-master.exe",
        "agentreflect-node.exe",
        "agentreflect-collector.exe",
        "agentreflect-transform.exe",
    ] {
        if !bundled_file(&root_dir, &root_dir.join("app/bin").join(name)) {
            return Err(format!("missing bundled program: {name}").into());
        }
    }
    if !bundled_file(&app, &gateway) || !bundled_file(&root_dir, &core) {
        return Err("expected built Agent Reflect app directory".into());
    }
    let root = state(dir, config)?;
    store::private_dir(&root)?;
    let home = root.join("home");
    let data = root.join("data");
    let tmp = root.join("tmp");
    for path in [&home, &data, &tmp] {
        store::private_dir(path)?;
    }
    let db = root.join("core.sqlite");
    let command = |program: &Path| {
        let mut cmd = Command::new(program);
        cmd.env_clear()
            .current_dir(&app)
            .env("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin")
            .env("HOME", &home)
            .env("XDG_DATA_HOME", &data)
            .env("TMPDIR", &tmp);
        #[cfg(windows)]
        {
            let system = std::env::var_os("SystemRoot").expect("missing Windows system root");
            let bin = root_dir.join("app/bin");
            cmd.env("SystemRoot", &system)
                .env(
                    "PATH",
                    std::env::join_paths([bin, PathBuf::from(system).join("System32")])
                        .expect("invalid PATH"),
                )
                .env("TEMP", &tmp)
                .env("TMP", &tmp)
                .env("USERPROFILE", &home)
                .env("APPDATA", home.join("AppData/Roaming"))
                .env("LOCALAPPDATA", home.join("AppData/Local"));
        }
        cmd
    };
    if !db.try_exists()?
        && !command(&core)
            .arg("init")
            .arg(&db)
            .stdout(Stdio::null())
            .status()?
            .success()
    {
        return Err("could not initialize private core".into());
    }
    let mut cmd = command(&python);
    if python.starts_with(&root_dir) {
        cmd.args(["-E", "-s", "-S", "-X", "utf8"]);
    }
    cmd.envs(config.active()?)
        .env("AR_PROFILE_ROOTS", "1")
        .arg("-B")
        .arg(gateway)
        .args(["--codex-engine", "rust", "--core-db"])
        .arg(db);
    #[cfg(unix)]
    cmd.arg("--port").arg(config.port.to_string());
    for (flag, path) in [
        ("--boards", &config.boards),
        ("--datasets", &config.datasets),
    ] {
        if let Some(path) = path {
            cmd.arg(flag).arg(path);
        }
    }
    if manage {
        crate::ui::attach(&mut cmd, dir, config)?;
    }
    Ok(cmd)
}

// Keep the listening socket and instance lock in the launcher. Only the
// gateway inherits the socket, never an indexer or a source-ui subprocess.
#[cfg(unix)]
pub fn start(dir: &Path, config: &Config, app: &Path, manage: bool) -> Result<()> {
    use rustix::io::{fcntl_setfd, FdFlags};
    use std::os::fd::AsRawFd;
    const APPLY: i32 = 75;
    let mut cmd = gateway_command(dir, config, app, manage)?;
    if !manage {
        if !cmd.status()?.success() {
            return Err("gateway exited unsuccessfully".into());
        }
        return Ok(());
    }
    let listener = TcpListener::bind(("127.0.0.1", config.port))?;
    let mut fallback = None;
    loop {
        cmd.env("AR_LISTEN_FD", listener.as_raw_fd().to_string());
        fcntl_setfd(&listener, FdFlags::empty())?;
        let child = cmd.spawn();
        fcntl_setfd(&listener, FdFlags::CLOEXEC)?;
        let status = child?.wait()?;
        match status.code() {
            Some(0) => return Ok(()),
            Some(APPLY) => {
                let next = store::load(&dir.join("agentreflect.toml")).and_then(|cfg| {
                    if cfg.port != config.port {
                        return Err("port changed".into());
                    }
                    gateway_command(dir, &cfg, app, true)
                });
                match next {
                    Ok(next) => {
                        fallback = Some(cmd);
                        cmd = next;
                    }
                    Err(_) => {
                        fallback = None;
                        cmd.env("AR_APPLY_FAILED", "1");
                    }
                }
            }
            Some(_) if fallback.is_some() => {
                cmd = fallback.take().unwrap();
                cmd.env("AR_APPLY_FAILED", "1");
            }
            _ => return Err("gateway exited unsuccessfully".into()),
        }
    }
}

#[cfg(windows)]
pub fn start(dir: &Path, config: &Config, app: &Path, manage: bool) -> Result<()> {
    if manage {
        return start_windows(dir, config, app, &[]);
    }
    let status = gateway_command(dir, config, app, false)?
        .arg("--port")
        .arg(config.port.to_string())
        .status()?;
    if !status.success() {
        return Err("gateway exited unsuccessfully".into());
    }
    Ok(())
}

// Each gateway binds exclusively. Keep the profile lock and the selected
// port across apply, and restore the previous command on configuration failure.
#[cfg(windows)]
pub fn start_windows(dir: &Path, config: &Config, app: &Path, mut args: &[&str]) -> Result<()> {
    let mut port = config.port;
    let mut browser = true;
    while !args.is_empty() {
        match args {
            ["--port", value, rest @ ..] => {
                port = value.parse()?;
                args = rest;
            }
            ["--no-browser", rest @ ..] => {
                browser = false;
                args = rest;
            }
            _ => return Err("expected --port NUMBER or --no-browser".into()),
        }
    }
    if port == 0 {
        port = TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
    }
    let prepare = |cfg: &Config| -> Result<Command> {
        let mut cmd = gateway_command(dir, cfg, app, true)?;
        cmd.arg("--port")
            .arg(port.to_string())
            .env("AR_WINDOWS_MANAGED", "1");
        Ok(cmd)
    };
    let mut cmd = prepare(config)?;
    let mut fallback = None;
    loop {
        cmd.env("AR_OPEN_BROWSER", if browser { "1" } else { "0" });
        browser = false;
        match cmd.status()?.code() {
            Some(0) => return Ok(()),
            Some(75) => {
                let next = store::load(&dir.join("agentreflect.toml")).and_then(|cfg| {
                    if cfg.port != config.port {
                        return Err("port changed".into());
                    }
                    prepare(&cfg)
                });
                match next {
                    Ok(next) => {
                        fallback = Some(cmd);
                        cmd = next;
                    }
                    Err(_) => {
                        fallback = None;
                        cmd.env("AR_APPLY_FAILED", "1");
                    }
                }
            }
            _ if fallback.is_some() => {
                cmd = fallback.take().unwrap();
                cmd.env("AR_APPLY_FAILED", "1");
            }
            _ => return Err("gateway failed; check port and bundled runtime".into()),
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn bundled_runtime_never_falls_back_if_broken() {
        let app = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("ark-runtime-{}", std::process::id()));
        std::fs::create_dir(&app).unwrap();
        assert_eq!(interpreter(&app).unwrap(), Path::new("/usr/bin/python3"));
        let bin = app.join("runtime/bin");
        std::fs::create_dir_all(&bin).unwrap();
        assert!(interpreter(&app).is_err());
        let python = bin.join("python3");
        symlink("/bin/sh", &python).unwrap();
        assert!(interpreter(&app).is_err());
        assert!(!bundled_file(&app, &python));
        std::fs::remove_file(&python).unwrap();
        std::fs::write(&python, b"fixture").unwrap();
        assert_eq!(interpreter(&app).unwrap(), python);
        std::fs::create_dir(app.join("app")).unwrap();
        assert!(interpreter(&app).is_err());
        std::fs::rename(app.join("runtime"), app.join("app/python")).unwrap();
        assert_eq!(
            interpreter(&app).unwrap(),
            app.join("app/python/bin/python3")
        );
        std::fs::remove_dir_all(app).unwrap();
    }
}
