//! `proc::run` keeps `subprocess.run(timeout=...)` semantics.

use std::time::{Duration, Instant};
use trackerd::proc;

#[test]
fn test_run_times_out_when_a_grandchild_keeps_stdout_open() {
    // The child exits at once; the backgrounded sleeper inherits stdout and
    // holds the pipe. Python's subprocess.run raises TimeoutExpired here.
    let argv: Vec<String> = ["sh", "-c", "sleep 3 & exit 0"].iter().map(|s| s.to_string()).collect();
    let started = Instant::now();
    let error = proc::run(&argv, Duration::from_millis(300), None).err().expect("timeout");
    assert_eq!(error.kind, "TimeoutExpired");
    assert!(started.elapsed() < Duration::from_secs(2), "run waited {:?}", started.elapsed());
}

#[test]
fn test_run_returns_output_of_a_child_that_exits_normally() {
    let argv: Vec<String> = ["sh", "-c", "printf hello"].iter().map(|s| s.to_string()).collect();
    let completed = proc::run(&argv, Duration::from_secs(5), None).unwrap();
    assert_eq!(completed.code, Some(0));
    assert_eq!(completed.stdout, b"hello");
}
