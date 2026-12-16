// One trusted receiver per batch. The child may fill stdout before consuming
// stdin, so both pipes need to make progress under the same deadline.
use super::super::{Receipt, Result};
use std::io::{self, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

pub(super) fn exchange(
    program: &str,
    args: &[&str],
    payload: Vec<u8>,
    timeout: Duration,
) -> Result<Receipt> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let result = transfer(&mut child, payload, Instant::now() + timeout);
    if result.is_err() {
        // A lost reply does not imply a failed commit. Reap the direct child
        // and let the caller retry the same batch, without waiting on descendants.
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

enum Completion {
    Written,
    Reply(Vec<u8>),
}

fn transfer(child: &mut Child, payload: Vec<u8>, deadline: Instant) -> Result<Receipt> {
    let mut input = child.stdin.take().ok_or("missing receiver stdin")?;
    let output = child.stdout.take().ok_or("missing receiver stdout")?;
    let (writer, events) = mpsc::channel::<io::Result<Completion>>();
    let reader = writer.clone();
    thread::Builder::new().spawn(move || {
        let result = input.write_all(&payload);
        drop(input);
        let _ = writer.send(result.map(|_| Completion::Written));
    })?;
    thread::Builder::new().spawn(move || {
        let mut bytes = Vec::new();
        let result = output.take(1025).read_to_end(&mut bytes);
        let _ = reader.send(result.map(|_| Completion::Reply(bytes)));
    })?;

    let mut written = false;
    let mut reply: Option<Vec<u8>> = None;
    let mut exited = false;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("receiver timed out, check status and retry the pending batch".into());
        }
        if !exited {
            if let Some(status) = child.try_wait()? {
                if !status.success() {
                    return Err("receiver failed, check status and retry the pending batch".into());
                }
                exited = true;
            }
        }
        let interval = remaining.min(Duration::from_millis(5));
        if let (true, Some(bytes)) = (written, &reply) {
            if exited {
                return Ok(serde_json::from_slice(bytes)?);
            }
            thread::sleep(interval);
            continue;
        }
        match events.recv_timeout(interval) {
            Ok(event) => match event? {
                Completion::Written => written = true,
                Completion::Reply(bytes) if bytes.len() > 1024 => {
                    return Err("receipt too large".into())
                }
                Completion::Reply(bytes) => reply = Some(bytes),
            },
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("receiver pipe failed".into()),
        }
    }
}
