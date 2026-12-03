//! Port of tracker/tests/test_classification_status.py.

mod support;

use serde_json::{json, Value};
use std::sync::Arc;
use support::{request, Target};
use trackerd::capture_policy::CapturePolicy;
use trackerd::classification_status::classification_status;
use trackerd::py::PyErr;
use trackerd::service::classify_pending_with;
use trackerd::store::{ContextStore, Decision, Observation};
use trackerd::web::{start_dashboard, Listen, WebConfig};

const START: &str = "2026-11-01T00:00:00Z";
const END: &str = "2026-11-02T00:00:00Z";

fn add(store: &mut ContextStore, title: &str, foreground: &str) -> i64 {
    store
        .add_observation(&Observation {
            timestamp: "2026-11-01T12:00:00Z".into(),
            duration: 15.0,
            app: "kate".into(),
            title: title.into(),
            ocr_text: "evidence".into(),
            screenshot: "frame.webp".into(),
            image_hash: title.into(),
            foreground_ocr_text: foreground.into(),
            ..Default::default()
        })
        .unwrap()
}

fn status(database: &std::path::Path) -> Value {
    classification_status(database, START, END).unwrap()
}

fn dashboard(root: &std::path::Path, database: &std::path::Path) -> trackerd::web::Dashboard {
    start_dashboard(
        WebConfig {
            database: database.to_path_buf(),
            screen_root: root.to_path_buf(),
            asset_root: trackerd::config::asset_root(),
            activitywatch_base: "http://127.0.0.1:9".into(),
            dictation_database: None,
            policy: Arc::new(CapturePolicy::new(&root.join("capture-policy.json")).unwrap()),
        },
        Listen::Tcp(0),
    )
    .unwrap()
}

#[test]
fn test_failure_is_durable_private_and_clears_on_success_without_changing_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "work.py", "");
    let row = store.pending(1).unwrap().remove(0)["id"].as_i64().unwrap();
    store.record_classification_failure(&[row], &PyErr::new("RuntimeError", "secret provider response")).unwrap();
    store.record_classification_failure(&[row], &PyErr::new("TimeoutError", "secret URL")).unwrap();
    let mut reopened = ContextStore::open(&database).unwrap();
    let current = status(&database);
    assert_eq!((current["pending"].clone(), current["failed"].clone(), current["failedAttempts"].clone()), (json!(1), json!(1), json!(2)));
    assert_eq!(current["failureCountAvailable"], json!(true));
    assert!(trackerd::py::truthy(&current["failureTrackingSince"]));
    let failure: Vec<String> = reopened
        .connection
        .query_row("SELECT * FROM classification_failures", [], |r| {
            Ok((0..6).map(|i| r.get::<_, Option<rusqlite::types::Value>>(i).unwrap()).map(|v| format!("{v:?}")).collect())
        })
        .unwrap();
    let code: String = reopened.connection.query_row("SELECT error_code FROM classification_failures", [], |r| r.get(0)).unwrap();
    assert_eq!(code, "TimeoutError");
    assert!(!failure.join(" ").contains("secret"));
    reopened
        .mark_classified(row, &Decision { category: vec!["Work".into()], category_confidence: 0.9, same_task: false, same_task_confidence: 0.0 }, "decider")
        .unwrap();
    let current = status(&database);
    assert_eq!((current["classified"].clone(), current["failed"].clone(), current["failedAttempts"].clone()), (json!(1), json!(0), json!(2)));
    assert_eq!(reopened.latest_classified().unwrap().unwrap()["ocr_text"], json!("evidence"));
}

#[test]
fn test_abstention_is_not_a_failure_and_invalid_bounds_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "work.py", "");
    let row = store.pending(1).unwrap().remove(0)["id"].as_i64().unwrap();
    store
        .mark_classified(row, &Decision { category: vec!["Unclassified".into()], category_confidence: 0.1, same_task: false, same_task_confidence: 0.0 }, "decider")
        .unwrap();
    let current = status(&database);
    assert_eq!((current["abstained"].clone(), current["failed"].clone(), current["pending"].clone()), (json!(1), json!(0), json!(0)));
    assert_eq!(classification_status(&database, END, START).unwrap_err().kind, "ValueError");
    assert_eq!(classification_status(&database, START, "2027-11-01T00:00:00Z").unwrap_err().kind, "ValueError");
}

#[test]
fn test_foreground_request_exception_records_the_failed_observation() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "work.py", "focused task");
    let error = classify_pending_with(&mut store, &json!([{"name": ["Work"]}]), 2000, &mut |_| Err(PyErr::new("TimeoutError", ""))).unwrap_err();
    assert_eq!(error.kind, "TimeoutError");
    assert_eq!(status(&database)["failed"], json!(1));
}

#[test]
fn test_batched_request_exception_records_its_pending_rows_only() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "first.py", "");
    add(&mut store, "second.py", "");
    let error = classify_pending_with(&mut store, &json!([{"name": ["Work"]}]), 2000, &mut |_| Err(PyErr::new("ConnectionError", ""))).unwrap_err();
    assert_eq!(error.kind, "ConnectionError");
    assert_eq!(status(&database)["failed"], json!(2));
}

#[test]
fn test_malformed_model_answer_is_recorded_as_a_failure_not_an_abstention() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "work.py", "");
    let error = classify_pending_with(&mut store, &json!([{"name": ["Work"]}]), 2000, &mut |_| Ok(json!({"answers": {}}))).unwrap_err();
    assert_eq!(error.kind, "ValueError");
    let current = status(&database);
    assert_eq!((current["failed"].clone(), current["abstained"].clone(), current["pending"].clone()), (json!(1), json!(0), json!(1)));
}

#[test]
fn test_read_only_classification_endpoint_reports_the_store() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "work.py", "");
    let row = store.pending(1).unwrap().remove(0)["id"].as_i64().unwrap();
    store.record_classification_failure(&[row], &PyErr::value("")).unwrap();
    let server = dashboard(dir.path(), &database);
    let (code, _, body) = request(Target::Tcp(server.port.unwrap()), "GET", &format!("/api/classification?start={START}&end={END}"), None);
    assert_eq!(code, 200);
    assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["failed"], json!(1));
}

#[test]
fn test_repeated_failures_back_off_then_an_explicit_retry_reopens_them() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "work.py", "");
    let row = store.pending_for_classification(10).unwrap().remove(0)["id"].as_i64().unwrap();
    store.record_classification_failure_at(&[row], "ConnectionError", "2026-11-01T12:00:00Z").unwrap();
    assert!(store.pending_for_classification_at(10, "2026-11-01T12:00:30Z").unwrap().is_empty());
    let ids: Vec<Value> = store.pending_for_classification_at(10, "2026-11-01T12:05:00Z").unwrap().into_iter().map(|r| r["id"].clone()).collect();
    assert_eq!(ids, vec![json!(row)]);
    for _ in 0..4 {
        store.record_classification_failure_at(&[row], "ConnectionError", "2026-11-01T12:06:00Z").unwrap();
    }
    assert!(store.pending_for_classification_at(10, "2026-11-30T12:00:00Z").unwrap().is_empty());
    assert_eq!(store.clear_classification_failures(START, END).unwrap(), 1);
    let ids: Vec<Value> = store.pending_for_classification(10).unwrap().into_iter().map(|r| r["id"].clone()).collect();
    assert_eq!(ids, vec![json!(row)]);
}

#[test]
fn test_retry_endpoint_clears_recorded_failures() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    add(&mut store, "work.py", "");
    let row = store.pending(1).unwrap().remove(0)["id"].as_i64().unwrap();
    store.record_classification_failure(&[row], &PyErr::value("")).unwrap();
    let server = dashboard(dir.path(), &database);
    let body = json!({"start": START, "end": END}).to_string();
    let (code, _, response) = request(Target::Tcp(server.port.unwrap()), "POST", "/api/classification/retry", Some(body.as_bytes()));
    let payload: Value = serde_json::from_slice(&response).unwrap();
    assert_eq!(code, 200);
    assert_eq!((payload["cleared"].clone(), payload["failed"].clone()), (json!(1), json!(0)));
}
