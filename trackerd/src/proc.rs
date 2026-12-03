//! `subprocess.run(..., capture_output=True, timeout=...)` equivalents.
//!
//! Output is drained on a reader thread while the parent waits, so a child
//! that writes more than a pipe buffer (OCR JSON) cannot stall until the
//! timeout. On timeout the child is killed and reaped, as CPython does.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::py::{PyErr, PyResult};

pub struct Completed {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
}

/// Run `argv`, capturing stdout (stderr discarded), within `timeout`.
/// Launch failures are OSError subclasses; expiry is `TimeoutExpired`.
pub fn run<S: AsRef<OsStr>>(argv: &[S], timeout: Duration, env: Option<&BTreeMap<String, String>>) -> PyResult<Completed> {
    let (program, arguments) = argv.split_first().ok_or_else(|| PyErr::value("empty command"))?;
    let program = program.as_ref();
    let expired = || {
        PyErr::new(
            "TimeoutExpired",
            format!("Command '{}' timed out after {} seconds", program.to_string_lossy(), timeout.as_secs_f64()),
        )
    };
    let mut command = Command::new(program);
    command.args(arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    if let Some(env) = env {
        command.env_clear().envs(env);
    }
    let mut child = command.spawn().map_err(PyErr::from)?;
    let mut stdout = child.stdout.take().expect("piped stdout");
    let reader = std::thread::Builder::new()
        .name("subprocess-stdout".into())
        .stack_size(64 * 1024)
        .spawn(move || {
            let mut buffer = Vec::new();
            let _ = stdout.read_to_end(&mut buffer);
            buffer
        })
        .map_err(PyErr::from)?;
    let deadline = Instant::now() + timeout;
    // A short sleep-poll on the child is cheap here: the tracker runs at
    // most a few probes per 15 s cycle and each ends within milliseconds.
    let mut pause = Duration::from_millis(2);
    let status = loop {
        match child.try_wait().map_err(PyErr::from)? {
            Some(status) => break Some(status),
            None if Instant::now() >= deadline => break None,
            None => {
                std::thread::sleep(pause.min(deadline.saturating_duration_since(Instant::now())));
                pause = (pause * 2).min(Duration::from_millis(50));
            }
        }
    };
    match status {
        Some(status) => {
            // A grandchild may still hold the pipe after the child exits.
            // CPython's communicate() keeps the same deadline and raises
            // TimeoutExpired; the detached reader ends with the pipe.
            let mut pause = Duration::from_millis(2);
            while !reader.is_finished() {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    drop(reader);
                    return Err(expired());
                }
                std::thread::sleep(pause.min(remaining));
                pause = (pause * 2).min(Duration::from_millis(50));
            }
            let stdout = reader.join().unwrap_or_default();
            Ok(Completed { code: status.code(), stdout })
        }
        None => {
            // Like CPython, do not wait for EOF after the kill: a grandchild
            // may still hold the pipe. The reader thread ends with the pipe.
            let _ = child.kill();
            let _ = child.wait();
            drop(reader);
            Err(expired())
        }
    }
}

/// `subprocess.run(command, check=True, capture_output=True, text=True,
/// timeout=...).stdout` (non-zero exit raises CalledProcessError).
pub fn check_output<S: AsRef<OsStr>>(argv: &[S], timeout: Duration) -> PyResult<String> {
    let completed = run(argv, timeout, None)?;
    if completed.code != Some(0) {
        return Err(PyErr::new("CalledProcessError", format!("Command returned non-zero exit status {:?}", completed.code)));
    }
    Ok(String::from_utf8_lossy(&completed.stdout).into_owned())
}

/// True for subprocess.SubprocessError subclasses.
pub fn is_subprocess_error(error: &PyErr) -> bool {
    matches!(error.kind, "SubprocessError" | "TimeoutExpired" | "CalledProcessError")
}
