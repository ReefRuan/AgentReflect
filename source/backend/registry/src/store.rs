use crate::{
    model::{identifier, Config},
    Result,
};
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};

#[cfg(windows)]
pub fn private_dir(path: &Path) -> Result<()> {
    win_local::private_dir(path)?;
    Ok(())
}

pub(crate) const LIMIT: u64 = 256 * 1024;

#[cfg(unix)]
pub fn private_dir(path: &Path) -> Result<()> {
    if !path.is_absolute() {
        return Err("absolute profile directory required".into());
    }
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() || meta.mode() & 0o077 != 0 {
        return Err("profile directory must be private (0700) and not a link".into());
    }
    Ok(())
}

pub fn profile(home: &Path, name: &str) -> Result<PathBuf> {
    identifier(name)?;
    let root = env::var_os("ARK_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".agentreflect"));
    private_dir(&root)?;
    let dir = root.join(name);
    private_dir(&dir)?;
    Ok(dir)
}

pub fn lock(dir: &Path, name: &str) -> Result<File> {
    let path = dir.join(name);
    if path.is_symlink() {
        return Err("unsafe lock file".into());
    }
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    #[cfg(windows)]
    if path.try_exists()? {
        win_local::plain(&path)?;
    }
    let file = options
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    file.try_lock().map_err(|_| "profile busy")?;
    Ok(file)
}

pub fn load(path: &Path) -> Result<Config> {
    Ok(snapshot(path)?.0)
}

// Revisions and backups must identify the exact bytes that passed validation.
pub fn snapshot(path: &Path) -> Result<(Config, Vec<u8>)> {
    let meta = path.symlink_metadata()?;
    #[cfg(unix)]
    let single = meta.nlink() == 1;
    #[cfg(windows)]
    let single = {
        win_local::plain(path)?;
        win_local::info(&File::open(path)?)?.nNumberOfLinks == 1
    };
    if !meta.is_file() || !single || meta.len() > LIMIT {
        return Err("expected single regular file up to 256 KiB".into());
    }
    let mut text = String::new();
    File::open(path)?
        .take(LIMIT + 1)
        .read_to_string(&mut text)?;
    if text.len() as u64 > LIMIT {
        return Err("oversized config".into());
    }
    let config: Config =
        toml::from_str(&text).map_err(|_| "invalid TOML or unknown config field")?;
    config.active()?;
    Ok((config, text.into_bytes()))
}

// A new export must never clobber an unrelated file. Replacements are limited
// to the locked, private profile and become visible only after fsync.
pub fn save(path: &Path, config: &Config, replace: bool) -> Result<()> {
    config.active()?;
    let text = toml::to_string_pretty(config)?;
    if text.len() as u64 > LIMIT {
        return Err("oversized config".into());
    }
    write(path, text.as_bytes(), replace)
}

pub fn write(path: &Path, bytes: &[u8], replace: bool) -> Result<()> {
    let folder = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temp = folder.join(format!(".ark-{}.tmp", std::process::id()));
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.write(true).create_new(true).open(&temp)?;
    let result = (|| -> Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        if replace {
            fs::rename(&temp, path)?;
        } else {
            fs::hard_link(&temp, path)?;
            fs::remove_file(&temp)?;
        }
        #[cfg(unix)]
        File::open(folder)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
