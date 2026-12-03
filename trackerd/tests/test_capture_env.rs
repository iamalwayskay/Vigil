//! The capture helper starts when the service environment holds a
//! non-UTF-8 value, and receives that value unchanged (Python passes
//! os.environ through). Own test binary: it changes the process environment.

use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use trackerd::service::KWinCaptureProcess;

#[test]
fn test_capture_helper_starts_with_non_utf8_environment() {
    let dir = tempfile::tempdir().unwrap();
    let dump = dir.path().join("dump");
    let helper = dir.path().join("helper");
    std::fs::write(
        &helper,
        format!(
            "#!/bin/sh\nprintf '%s' \"$VIGIL_TEST_RAW\" > {}\nwhile IFS= read -r line; do echo ok; done\n",
            dump.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    // Only this test runs in this binary, so no other thread reads the environment.
    std::env::set_var("VIGIL_TEST_RAW", OsStr::from_bytes(b"caf\xe9-\xff"));
    let process = KWinCaptureProcess::new(helper.display().to_string());
    process.capture("workspace", Path::new("/tmp/desktop.png")).unwrap();
    process.close();
    assert_eq!(std::fs::read(&dump).unwrap(), b"caf\xe9-\xff");
}
