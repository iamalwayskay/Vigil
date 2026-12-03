//! Port of the service-side tests in tracker/tests/test_core.py.

mod support;

use serde_json::json;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use support::MockServer;
use trackerd::service::{capture_frame, open_tracker_store, publish_system_intervals, KWinCaptureProcess};
use trackerd::store::{ContextStore, Observation};

fn fake_helper(dir: &Path) -> (String, std::path::PathBuf, std::path::PathBuf) {
    let requests = dir.join("requests");
    let starts = dir.join("starts");
    let path = dir.join("helper");
    std::fs::write(
        &path,
        format!(
            "#!/bin/sh\necho start >> {}\n[ \"$1\" = serve ] || exit 2\nwhile IFS= read -r line; do printf '%s\\n' \"$line\" >> {}; echo ok; done\n",
            starts.display(),
            requests.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    (path.display().to_string(), requests, starts)
}

#[test]
fn test_kwin_capture_helper_stays_resident_across_requests() {
    let dir = tempfile::tempdir().unwrap();
    let (helper, requests, starts) = fake_helper(dir.path());
    let process = KWinCaptureProcess::new(helper);
    process.capture("workspace", Path::new("/tmp/desktop.png")).unwrap();
    process.capture("active-window", Path::new("/tmp/window.png")).unwrap();
    process.close();
    assert_eq!(std::fs::read_to_string(&starts).unwrap(), "start\n");
    assert_eq!(std::fs::read_to_string(&requests).unwrap(), "workspace\t/tmp/desktop.png\nactive-window\t/tmp/window.png\n");
}

#[test]
fn test_capture_uses_resident_kwin_without_spawning_spectacle() {
    // Both capture kinds go through the one resident helper; nothing else runs.
    let dir = tempfile::tempdir().unwrap();
    let (helper, requests, starts) = fake_helper(dir.path());
    let process = KWinCaptureProcess::new(helper);
    let desktop = dir.path().join("desktop.png");
    let window = dir.path().join("window.png");
    process.capture("workspace", &desktop).unwrap();
    process.capture("active-window", &window).unwrap();
    assert!(process.capture("spectacle", &window).is_err());
    process.close();
    assert_eq!(std::fs::read_to_string(&starts).unwrap().lines().count(), 1);
    assert_eq!(
        std::fs::read_to_string(&requests).unwrap(),
        format!("workspace\t{}\nactive-window\t{}\n", desktop.display(), window.display())
    );
}

#[test]
fn test_failed_desktop_capture_is_non_fatal_and_removes_partial_files() {
    let dir = tempfile::tempdir().unwrap();
    let raw = dir.path().join(".frame.png");
    let converted = dir.path().join("frame.webp");
    assert!(!capture_frame(&raw, &converted, &|_| Ok(())).unwrap());
    assert!(!raw.exists());
    assert!(!converted.exists());
}

#[test]
fn test_system_interval_publishes_an_additive_afk_correction() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    store.add_system_interval("2026-10-20T01:00:00Z", 3600.0, "suspend").unwrap();
    let collector = MockServer::start(support::json_responder("{}"));
    publish_system_intervals(&mut store, &collector.base(), "aw-afk-corrections_host").unwrap();
    let requests = collector.recorded();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "POST");
    assert_eq!(requests[0].path, "/api/0/buckets/aw-afk-corrections_host/events");
    // The body is Python json.dumps of the same list, byte for byte.
    assert_eq!(
        String::from_utf8(requests[0].body.clone()).unwrap(),
        r#"[{"timestamp": "2026-10-20T01:00:00Z", "duration": 3600.0, "data": {"status": "afk", "reason": "suspend", "source": "activitywatch-context"}}]"#
    );
    assert!(store.unpublished_system_intervals(10).unwrap().is_empty());
}

#[test]
fn test_tracker_store_startup_reconciles_missing_screenshot_references() {
    let dir = tempfile::tempdir().unwrap();
    let data_root = dir.path().join("activitywatch-context");
    let screens = data_root.join("screens");
    std::fs::create_dir_all(&screens).unwrap();
    let retained = screens.join("retained.webp");
    std::fs::write(&retained, b"image").unwrap();
    let (missing_id, retained_id) = {
        let mut store = ContextStore::open(&data_root.join("context.sqlite3")).unwrap();
        let common = Observation { duration: 1.0, app: "kate".into(), ocr_text: "kept".into(), ..Default::default() };
        let missing = store
            .add_observation(&Observation {
                timestamp: "2026-10-29T00:00:00Z".into(),
                title: "Missing".into(),
                screenshot: screens.join("missing.webp").display().to_string(),
                image_hash: "missing".into(),
                ..common.clone()
            })
            .unwrap();
        let kept = store
            .add_observation(&Observation {
                timestamp: "2026-10-29T00:01:00Z".into(),
                title: "Retained".into(),
                screenshot: retained.display().to_string(),
                image_hash: "retained".into(),
                ..common
            })
            .unwrap();
        (missing, kept)
    };
    let opened = open_tracker_store(&data_root, 1.0).unwrap();
    let rows = opened.pending(10).unwrap();
    let by_id = |id: i64| rows.iter().find(|row| row["id"] == json!(id)).unwrap()["screenshot"].clone();
    assert_eq!(by_id(missing_id), json!(""));
    assert_eq!(by_id(retained_id), json!(retained.display().to_string()));
}

#[test]
fn test_window_identity_matches_python_data_get() {
    use trackerd::service::window_identity;
    assert_eq!(window_identity(&json!({})).unwrap(), ("unknown".to_string(), String::new()));
    assert_eq!(window_identity(&json!({"data": {}})).unwrap(), ("unknown".to_string(), String::new()));
    assert_eq!(window_identity(&json!({"data": {"app": null, "title": 7}})).unwrap(), ("None".to_string(), "7".to_string()));
    assert_eq!(window_identity(&json!({"data": {"app": "kate", "title": "a.py"}})).unwrap(), ("kate".to_string(), "a.py".to_string()));
    // `window.get("data", {})` returns a present non-dict value, and its
    // `.get` raises AttributeError: Python abandons that cycle.
    for window in [json!({"data": null}), json!({"data": "kate"}), json!({"data": ["kate"]}), json!({"data": 3})] {
        let error = window_identity(&window).err().unwrap_or_else(|| panic!("{window} must raise"));
        assert_eq!(error.kind, "AttributeError", "{window}");
    }
    // A truthy non-dict window has no `.get` either.
    for window in [json!(["data"]), json!("data")] {
        assert_eq!(window_identity(&window).err().map(|e| e.kind), Some("AttributeError"), "{window}");
    }
}

#[test]
fn test_tracker_socket_keeps_a_non_utf8_path_private() {
    use std::os::unix::ffi::OsStrExt;
    use trackerd::service::tracker_listen;
    use trackerd::web::Listen;
    let raw = std::ffi::OsStr::from_bytes(b"/run/user/1000/vigil-\xff/tracker.sock").to_os_string();
    match tracker_listen(Some(raw.clone()), Some("1234".into())) {
        Listen::Unix(path) => assert_eq!(path.as_os_str(), raw.as_os_str()),
        Listen::Tcp(port) => panic!("fell back to TCP {port}"),
    }
    assert!(matches!(tracker_listen(None, None), Listen::Tcp(5600)));
    assert!(matches!(tracker_listen(Some("".into()), Some("1234".into())), Listen::Tcp(1234)));
    for invalid in ["0", "65536", "abc", ""] {
        assert!(matches!(tracker_listen(None, Some(invalid.into())), Listen::Tcp(5600)));
    }
}
