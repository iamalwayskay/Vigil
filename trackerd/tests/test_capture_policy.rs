//! Port of tracker/tests/test_capture_policy.py (the socket API test is in
//! test_web.rs, which owns the server).

use serde_json::json;
use std::os::unix::fs::PermissionsExt;
use trackerd::capture_policy::CapturePolicy;
use trackerd::store::{ContextStore, Observation};

#[test]
fn test_default_retains_current_capture_and_no_file_is_created() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("capture.json");
    let policy = CapturePolicy::new(&path).unwrap();
    let applied = policy.apply();
    assert_eq!(serde_json::Value::Object(applied.raw), json!({"mode": "running", "screen": true, "input": true}));
    assert!(!path.exists());
}

#[test]
fn test_change_is_pending_until_cycle_boundary_and_persists() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("capture.json");
    let policy = CapturePolicy::new(&path).unwrap();
    let result = policy.update(&json!({"mode": "paused", "screen": false, "input": true})).unwrap();
    assert_eq!(result["pending"], json!(true));
    assert_eq!(result["applied"]["screen"], json!(true));
    assert_eq!(policy.apply().mode, "paused");
    assert_eq!(policy.snapshot()["pending"], json!(false));
    assert_eq!(CapturePolicy::new(&path).unwrap().snapshot()["screen"], json!(false));
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
}

#[test]
fn test_rejects_unknown_sources_and_wrong_boolean_without_write() {
    let dir = tempfile::tempdir().unwrap();
    for (index, value) in [
        json!({"mode": "running", "screen": 1, "input": true}),
        json!({"mode": "running", "screen": true, "input": true, "network": false}),
        json!({"mode": "bogus", "screen": true, "input": true}),
    ]
    .iter()
    .enumerate()
    {
        let path = dir.path().join(format!("policy-{index}.json"));
        let policy = CapturePolicy::new(&path).unwrap();
        assert_eq!(policy.update(value).unwrap_err().kind, "ValueError");
        assert!(!path.exists());
    }
}

#[test]
fn test_input_permission_boundary_does_not_merge_unknown_counts_as_zero() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let common = Observation { duration: 15.0, app: "editor".into(), title: "Project".into(), ..Default::default() };
    let first = store
        .add_observation(&Observation { timestamp: "2026-11-01T00:00:00Z".into(), input_available: true, input_keys: 3, ..common.clone() })
        .unwrap();
    let second = store
        .add_observation(&Observation { timestamp: "2026-11-01T00:00:15Z".into(), input_available: false, ..common })
        .unwrap();
    assert_ne!(first, second);
    let available: i64 = store.connection.query_row("SELECT input_available FROM observations WHERE id=?", [second], |r| r.get(0)).unwrap();
    assert_eq!(available, 0);
}
