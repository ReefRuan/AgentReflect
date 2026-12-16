// A snapshot contains a private payload and a commit record. Restore never uses
// the original path as a destination or accepts a destination from the caller.
use crate::{
    model::{Adapter, Source},
    store, Result,
};
#[cfg(unix)]
use rustix::fs::{openat, statat, AtFlags, Dir, FileType, Mode, OFlags, CWD};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize)]
struct Record {
    id: String,
    source: String,
    adapter: Adapter,
    original: PathBuf,
    created: u64,
    files: u64,
    bytes: u64,
    skipped: u64,
    hash: String,
}
#[derive(Default)]
struct Tree {
    hash: Sha256,
    files: u64,
    bytes: u64,
    skipped: u64,
}

#[cfg(unix)]
use std::os::unix::{
    ffi::OsStrExt,
    fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
};

#[cfg(windows)]
fn mkdir(path: &Path) -> Result<()> {
    win_local::create_dir(path)?;
    Ok(())
}

#[cfg(windows)]
fn open(path: &Path) -> Result<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    // Disallow writes and renames while reading each source. Open reparse
    // points themselves and reject them before reading any content.
    let file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x02000000 | 0x00200000)
        .open(path)?;
    if file.metadata()?.file_attributes() & 0x400 != 0 {
        return Err("invalid".into());
    }
    Ok(file)
}

#[cfg(unix)]
fn mkdir(path: &Path) -> Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)?;
    Ok(())
}

#[cfg(unix)]
fn open(path: &Path) -> Result<File> {
    Ok(openat(
        CWD,
        path,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )?
    .into())
}

// Sort entries and hash name lengths, names, types and sizes before contents.
// Traversal is relative to open directories and never dereferences a child link.
impl Tree {
    fn visit(
        &mut self,
        mut input: File,
        source: &Path,
        output: Option<&Path>,
        depth: usize,
    ) -> Result<()> {
        if depth > 128 {
            return Err("depth".into());
        }
        let meta = input.metadata()?;
        if meta.is_dir() {
            self.hash.update(b"D");
            if let Some(path) = output {
                mkdir(path)?;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                let mut names = fs::read_dir(source)?
                    .map(|r| r.map(|e| e.file_name()))
                    .collect::<std::io::Result<Vec<_>>>()?;
                names.sort();
                for name in names {
                    let path = source.join(&name);
                    let entry = path.symlink_metadata()?;
                    if entry.file_attributes() & 0x400 != 0 || !(entry.is_dir() || entry.is_file())
                    {
                        self.skipped += 1;
                        continue;
                    }
                    let child = open(&path)?;
                    let bytes = name.to_str().ok_or("invalid")?.as_bytes();
                    self.hash.update((bytes.len() as u64).to_le_bytes());
                    self.hash.update(bytes);
                    self.visit(
                        child,
                        &path,
                        output.map(|p| p.join(&name)).as_deref(),
                        depth + 1,
                    )?;
                }
            }
            #[cfg(unix)]
            {
                let mut names = Vec::new();
                for entry in Dir::read_from(&input)? {
                    let entry = entry?;
                    let name = entry.file_name().to_bytes();
                    if name != b"." && name != b".." {
                        names.push(OsStr::from_bytes(name).to_owned());
                    }
                }
                names.sort();
                for name in names {
                    let stat = statat(&input, &name, AtFlags::SYMLINK_NOFOLLOW)?;
                    if !matches!(
                        FileType::from_raw_mode(stat.st_mode),
                        FileType::RegularFile | FileType::Directory
                    ) {
                        self.skipped += 1;
                        continue;
                    }
                    let child: File = openat(
                        &input,
                        &name,
                        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK,
                        Mode::empty(),
                    )?
                    .into();
                    self.hash.update((name.len() as u64).to_le_bytes());
                    self.hash.update(name.as_bytes());
                    self.visit(
                        child,
                        &source.join(&name),
                        output.map(|p| p.join(&name)).as_deref(),
                        depth + 1,
                    )?;
                }
            }
            self.hash.update(b"E");
            #[cfg(unix)]
            if let Some(path) = output {
                File::open(path)?.sync_all()?;
            }
        } else if meta.is_file() {
            self.hash.update(b"F");
            self.hash.update(meta.len().to_le_bytes());
            let mut dest = output
                .map(|p| {
                    let mut options = OpenOptions::new();
                    #[cfg(unix)]
                    options.mode(0o600);
                    options.create_new(true).write(true).open(p)
                })
                .transpose()?;
            let mut buf = vec![0; 128 * 1024];
            let mut remaining = meta.len();
            while remaining > 0 {
                let len = remaining.min(buf.len() as u64) as usize;
                input.read_exact(&mut buf[..len])?;
                if let Some(file) = &mut dest {
                    file.write_all(&buf[..len])?;
                }
                self.hash.update(&buf[..len]);
                remaining -= len as u64;
            }
            if let Some(file) = dest {
                file.sync_all()?;
            }
            self.files += 1;
            self.bytes += meta.len();
        } else {
            return Err("unsupported".into());
        }
        let after = input.metadata()?;
        #[cfg(unix)]
        let changed = meta.ctime_nsec() != after.ctime_nsec() || meta.ctime() != after.ctime();
        #[cfg(windows)]
        let changed = meta.created()? != after.created()?;
        if changed || meta.modified()? != after.modified()? || meta.len() != after.len() {
            return Err("changed".into());
        }
        Ok(())
    }
    fn digest(self) -> String {
        format!("{:x}", self.hash.finalize())
    }
}

fn read_record(dir: &Path) -> Result<Record> {
    store::private_dir(dir)?;
    let file = open(&dir.join("record.json"))?;
    if !file.metadata()?.is_file() {
        return Err("invalid".into());
    }
    let record: Record = serde_json::from_reader(file.take(65536))?;
    if dir.file_name() != Some(OsStr::new(&record.id)) {
        return Err("invalid".into());
    }
    Ok(record)
}
fn base(profile: &Path, name: &str) -> Result<PathBuf> {
    let root = profile.join(name);
    store::private_dir(&root)?;
    Ok(root)
}
pub fn list(profile: &Path) -> Result<Value> {
    let root = base(profile, "backups")?;
    let mut items = vec![];
    let mut damaged = 0;
    for entry in fs::read_dir(&root)? {
        let dir = entry?.path();
        if !dir
            .file_name()
            .is_some_and(|v| v.as_encoded_bytes().starts_with(b"b-"))
        {
            continue;
        }
        match read_record(&dir) {
            Ok(record) => {
                let payload = dir.join("data");
                let mut row = json!(record);
                row["available"] = json!(payload
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_dir() || m.is_file()));
                row["location"] = json!(payload);
                items.push(row);
            }
            Err(_) => damaged += 1,
        }
    }
    items.sort_by_key(|row| std::cmp::Reverse(row["id"].as_str().unwrap_or_default().to_owned()));
    Ok(json!({"items":items,"damaged":damaged,"root":root}))
}

// Only publish a complete directory. A failed copy owns only its staging area.
fn publish(
    root: &Path,
    prefix: &str,
    write: impl FnOnce(&Path, &str) -> Result<()>,
) -> Result<Value> {
    let id = format!(
        "{}-{}",
        prefix,
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
    );
    let staging = root.join(format!(".{id}"));
    let dest = root.join(&id);
    mkdir(&staging)?;
    if let Err(err) = write(&staging, &id).and_then(|_| {
        #[cfg(unix)]
        File::open(&staging)?.sync_all()?;
        if dest.try_exists()? {
            return Err("exists".into());
        }
        fs::rename(&staging, &dest)?;
        Ok(())
    }) {
        let _ = fs::remove_dir_all(staging);
        return Err(err);
    }
    #[cfg(unix)]
    File::open(root)?.sync_all()?;
    Ok(json!({"id":id,"location":dest.join("data")}))
}

// A standalone IDE database is incomplete while SQLite has pending sidecars.
fn ensure_idle_database(path: &Path) -> Result<()> {
    for suffix in ["-wal", "-journal"] {
        let mut sidecar = path.as_os_str().to_owned();
        sidecar.push(suffix);
        match fs::symlink_metadata(sidecar) {
            Ok(meta) if meta.is_file() && meta.len() == 0 => {}
            Ok(_) => return Err("database_busy".into()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }
    }
    Ok(())
}

pub fn capture(profile: &Path, source: &Source, key: &str) -> Result<Value> {
    let path = *source.roots().get(key).ok_or("invalid")?;
    #[cfg(windows)]
    for part in path.ancestors() {
        win_local::plain(part)?;
    }
    let original = path.canonicalize()?;
    let private = profile.canonicalize()?;
    if private.starts_with(&original) || original.starts_with(&private) || path.is_symlink() {
        return Err("overlap".into());
    }
    let database = key == "CURSOR_STATE_DB";
    if database {
        ensure_idle_database(&original)?;
    }
    let input = open(&original)?;
    if (key == "CURSOR_STATE_DB" && !input.metadata()?.is_file())
        || (key != "CURSOR_STATE_DB" && !input.metadata()?.is_dir())
    {
        return Err("invalid".into());
    }
    publish(&base(profile, "backups")?, "b", |stage, id| {
        let mut tree = Tree::default();
        tree.visit(input, &original, Some(&stage.join("data")), 0)?;
        if database {
            ensure_idle_database(&original)?;
        }
        let record = Record {
            id: id.into(),
            source: source.id.clone(),
            adapter: source.adapter,
            original: path.into(),
            created: SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64,
            files: tree.files,
            bytes: tree.bytes,
            skipped: tree.skipped,
            hash: tree.digest(),
        };
        let mut verify = Tree::default();
        verify.visit(open(&stage.join("data"))?, &stage.join("data"), None, 0)?;
        if verify.digest() != record.hash {
            return Err("corrupt".into());
        }
        store::write(
            &stage.join("record.json"),
            &serde_json::to_vec(&record)?,
            false,
        )
    })
}

pub fn restore(profile: &Path, id: &str) -> Result<Value> {
    if !id
        .strip_prefix("b-")
        .is_some_and(|s| !s.is_empty() && s.len() < 32 && s.bytes().all(|c| c.is_ascii_digit()))
    {
        return Err("invalid".into());
    }
    let dir = base(profile, "backups")?.join(id);
    if !dir.is_dir() {
        return Err("invalid".into());
    }
    let record = read_record(&dir)?;
    publish(&base(profile, "restores")?, "r", |stage, _| {
        let mut tree = Tree::default();
        tree.visit(
            open(&dir.join("data"))?,
            &dir.join("data"),
            Some(&stage.join("data")),
            0,
        )?;
        if tree.skipped != 0 || tree.digest() != record.hash {
            return Err("corrupt".into());
        }
        Ok(())
    })
}
