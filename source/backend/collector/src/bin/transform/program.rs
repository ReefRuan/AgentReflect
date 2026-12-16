//! A trusted local script, not a sandbox. Only rows cross stdin; the host
//! retains ownership of the output schema, source snapshot and destination.
use super::{Result, MAX_BYTES};
use serde_json::Value;
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(super) fn execute(command: &mut Command, rows: Vec<u8>) -> Result<Vec<Value>> {
    let mut child = command
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut stdin = child.stdin.take().ok_or("stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("stdout unavailable")?;
    let writer = thread::spawn(move || stdin.write_all(&rows));
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        stdout
            .take((MAX_BYTES + 1) as u64)
            .read_to_end(&mut buf)
            .map(|_| buf)
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err("producer failed".into());
            }
            if reader.is_finished() && writer.is_finished() {
                break;
            }
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("producer timeout".into());
        }
        thread::sleep(Duration::from_millis(10));
    }
    writer.join().map_err(|_| "producer input failed")??;
    let output = reader.join().map_err(|_| "producer output failed")??;
    if output.len() > MAX_BYTES {
        return Err("producer output too large".into());
    }
    Ok(serde_json::from_slice(&output)?)
}
