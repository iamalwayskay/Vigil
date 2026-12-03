//! Port of tracker/tests/test_reconcile.py.

use serde_json::{json, Value};
use trackerd::reconcile::{import_recovery_candidates, media_recovery_candidates, recovery_candidates, Candidate};
use trackerd::store::ContextStore;

fn arr(value: Value) -> Vec<Value> {
    value.as_array().unwrap().clone()
}

#[test]
fn test_historical_media_recovery_uses_only_explicit_foreground_media_during_afk() {
    let events = arr(json!([
        {"id": 1, "timestamp": "2026-07-01T00:00:00Z", "duration": 120, "data": {"app": "firefox", "title": "A Film - YouTube — Firefox"}},
        {"id": 2, "timestamp": "2026-07-01T00:02:00Z", "duration": 120, "data": {"app": "firefox", "title": "Project docs — Firefox"}},
        {"id": 3, "timestamp": "2026-07-01T00:04:00Z", "duration": 120, "data": {"app": "spotify", "title": "Spotify"}},
    ]));
    let afk = arr(json!([
        {"timestamp": "2026-07-01T00:00:00Z", "duration": 360, "data": {"status": "afk"}},
        {"timestamp": "2026-07-01T00:01:30Z", "duration": 30, "data": {"status": "afk", "source": "activitywatch-context", "reason": "screen-lock"}},
    ]));
    let rows = media_recovery_candidates(&events, &afk, 1_782_864_000_000, 1_782_864_360_000).unwrap();
    let pairs: Vec<(f64, String)> = rows.iter().map(|row| (row.duration, row.title.clone())).collect();
    assert_eq!(pairs, vec![(90.0, "A Film - YouTube — Firefox".to_string())]);
}

#[test]
fn test_only_active_window_events_without_nearby_context_are_recovered() {
    let start = 1_782_864_000_000;
    let events = arr(json!([
        {"id": 1, "timestamp": "2026-07-01T00:00:00Z", "duration": 30, "data": {"app": "kate", "title": "covered.py"}},
        {"id": 2, "timestamp": "2026-07-01T00:02:00Z", "duration": 30, "data": {"app": "firefox", "title": "Project docs"}},
        {"id": 3, "timestamp": "2026-07-01T00:06:00Z", "duration": 30, "data": {"app": "firefox", "title": "Idle page"}},
    ]));
    let afk = arr(json!([
        {"timestamp": "2026-07-01T00:00:00Z", "duration": 300, "data": {"status": "not-afk"}},
        {"timestamp": "2026-07-01T00:05:00Z", "duration": 300, "data": {"status": "afk"}},
    ]));
    let contexts = arr(json!([{"timestamp": "2026-07-01T00:00:15Z", "duration": 15, "app": "kate", "title": "covered.py"}]));
    let candidates = recovery_candidates(&events, &afk, &contexts, start, start + 600_000).unwrap();
    assert_eq!(candidates.len(), 1);
    assert_eq!(candidates[0].app, "firefox");
    assert_eq!(candidates[0].title, "Project docs");
    assert_eq!(candidates[0].duration, 30.0);
    assert_eq!(candidates[0].source_key, "activitywatch-window:2");
}

#[test]
fn test_recovery_import_is_idempotent_and_marks_missing_visual_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let candidates = vec![Candidate {
        timestamp: "2026-07-01T00:02:00Z".into(),
        duration: 30.0,
        app: "firefox".into(),
        title: "Project docs".into(),
        source_key: "activitywatch-window:2".into(),
        media: None,
    }];
    assert_eq!(import_recovery_candidates(&mut store, &candidates).unwrap(), 1);
    assert_eq!(import_recovery_candidates(&mut store, &candidates).unwrap(), 0);
    let rows = store.pending(10).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["capture_source"], json!("activitywatch-recovery"));
    assert_eq!(rows[0]["screenshot"], json!(""));
    assert_eq!(rows[0]["ocr_text"], json!(""));
}

#[test]
fn test_already_recovered_activitywatch_event_is_not_reimported() {
    let start = 1_782_864_000_000;
    let events = arr(json!([{"id": 22, "timestamp": "2026-07-01T00:02:00Z", "duration": 30, "data": {"app": "firefox", "title": "Project docs"}}]));
    let afk = arr(json!([{"timestamp": "2026-07-01T00:00:00Z", "duration": 300, "data": {"status": "not-afk"}}]));
    let contexts = arr(json!([{"timestamp": "2026-07-01T00:10:00Z", "duration": 30, "app": "firefox",
        "title": "Project docs", "source_key": "activitywatch-window:21,22,23"}]));
    assert!(recovery_candidates(&events, &afk, &contexts, start, start + 600_000).unwrap().is_empty());
}
