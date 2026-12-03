//! A signal that interrupts the wait for the capture helper's reply does not
//! count as the 10 s timeout (Python's select retries EINTR, PEP 475).
//! Own test binary: it installs a process-wide SIGUSR1 handler.

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use trackerd::service::KWinCaptureProcess;

static HANDLED: AtomicUsize = AtomicUsize::new(0);

extern "C" fn on_signal(_: libc::c_int) {
    HANDLED.fetch_add(1, Ordering::SeqCst);
}

#[test]
fn test_capture_reply_wait_survives_signal_interruption() {
    let dir = tempfile::tempdir().unwrap();
    let starts = dir.path().join("starts");
    let helper = dir.path().join("helper");
    // First reply at once (warm-up), later replies after 1 s.
    std::fs::write(
        &helper,
        format!(
            "#!/bin/sh\necho start >> {}\nfirst=1\nwhile IFS= read -r line; do [ $first = 1 ] || sleep 1; first=0; echo ok; done\n",
            starts.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    // SAFETY: plain sigaction without SA_RESTART; the handler only bumps an atomic.
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = on_signal as extern "C" fn(libc::c_int) as usize;
        action.sa_flags = 0;
        libc::sigemptyset(&mut action.sa_mask);
        assert_eq!(libc::sigaction(libc::SIGUSR1, &action, std::ptr::null_mut()), 0);
    }
    let process = KWinCaptureProcess::new(helper.display().to_string());
    process.capture("workspace", Path::new("/tmp/one.png")).unwrap();
    let target = unsafe { libc::pthread_self() } as usize;
    let sender = std::thread::spawn(move || {
        for _ in 0..3 {
            std::thread::sleep(Duration::from_millis(200));
            // SAFETY: the target thread outlives this sender (joined below).
            unsafe { libc::pthread_kill(target as libc::pthread_t, libc::SIGUSR1) };
        }
    });
    let result = process.capture("workspace", Path::new("/tmp/two.png"));
    sender.join().unwrap();
    process.close();
    assert!(HANDLED.load(Ordering::SeqCst) >= 1, "no signal reached the waiting thread");
    assert!(result.is_ok(), "{:?}", result.err().map(|e| (e.kind, e.msg)));
    assert_eq!(std::fs::read_to_string(&starts).unwrap(), "start\n");
}
