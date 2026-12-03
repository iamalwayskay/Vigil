mod support;
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
use trackerd::web;

fn dashboard(root: &Path) -> web::Dashboard {
    web::start_dashboard(web::WebConfig {
        database: root.join("context.sqlite3"), screen_root: root.join("screens"),
        asset_root: trackerd::config::asset_root(), activitywatch_base: "http://127.0.0.1:9".into(),
        dictation_database: None,
        policy: Arc::new(trackerd::capture_policy::CapturePolicy::new(&root.join("policy.json")).unwrap()),
    }, web::Listen::Tcp(0)).unwrap()
}
fn api(server: &web::Dashboard, method: &str, path: &str, payload: Option<&Value>) -> (u16, Value) {
    let body = payload.map(Value::to_string);
    let (status, _, bytes) = support::request(support::Target::Tcp(server.port.unwrap()), method, path, body.as_deref().map(str::as_bytes));
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}
fn sample() -> Value {
    json!({"day":"2026-12-03", "started_at_ms":1000, "ended_at_ms":2000,
        "interval_minutes":15, "kind":"interval", "note":"  Work  ", "productivity":4})
}
#[test]
fn test_checkins_crud_and_reopen() {
    let root = tempfile::tempdir().unwrap();
    let server = dashboard(root.path());
    let (status, result) = api(&server, "POST", "/api/checkins", Some(&sample()));
    assert_eq!(status, 200);
    assert_eq!(result["checkin"]["note"], "Work");
    let id = result["checkin"]["id"].as_i64().unwrap();
    let mut update = sample(); update["id"] = json!(id); update["note"] = json!("Edited");
    let (_, changed) = api(&server, "POST", "/api/checkins", Some(&update));
    assert_eq!(changed["checkin"]["created_at_ms"], result["checkin"]["created_at_ms"]);
    assert_eq!(changed["checkin"]["note"], "Edited");
    assert_eq!(api(&server, "GET", "/api/checkins?day=2026-12-03", None).1["checkins"].as_array().unwrap().len(), 1);
    assert_eq!(api(&server, "GET", "/api/checkins?from=2026-12-01&to=2026-12-04&limit=200", None).1["checkins"].as_array().unwrap().len(), 1);
    drop(server);
    let server = dashboard(root.path());
    assert_eq!(api(&server, "GET", "/api/checkins?day=2026-12-03", None).1["checkins"][0]["note"], "Edited");
    assert_eq!(api(&server, "DELETE", &format!("/api/checkins?id={id}"), None).1["deleted"], true);
    assert_eq!(api(&server, "DELETE", &format!("/api/checkins?id={id}"), None).1["deleted"], false);
}
#[test]
fn test_checkins_invalid_payloads() {
    let root = tempfile::tempdir().unwrap(); let server = dashboard(root.path());
    for (key, value) in [("day",json!("2026-02-30")), ("started_at_ms",json!(2001)), ("interval_minutes",json!(0)),
        ("kind",json!("other")), ("note",json!("bad\nline")), ("note",json!(" ")), ("note",json!("a".repeat(501))),
        ("productivity",json!(6)), ("id",json!(999)), ("extra",json!(1))] {
        let mut payload = sample(); payload[key] = value;
        assert_eq!(api(&server, "POST", "/api/checkins", Some(&payload)).0, 400, "{key}");
    }
    assert_eq!(api(&server,"GET","/api/checkins?from=2026-12-04&to=2026-12-01",None).0,400);
}
