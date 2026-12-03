mod support;

use std::{collections::BTreeSet, os::unix::fs::{symlink, PermissionsExt}, sync::Arc};
use serde_json::{json, Value};
use support::{request, Target};
use trackerd::{capture_policy::CapturePolicy, core, store::{ContextStore, Observation}, web::{start_dashboard, Listen, WebConfig}};

#[test]
fn test_storage_purge_policy_and_preservation() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("screens");
    std::fs::create_dir(&root).unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    let old = root.join("old.webp");
    let new = root.join("new.webp");
    let outside = dir.path().join("outside.webp");
    std::fs::write(&old, b"old").unwrap();
    let sidecar = root.join(".old.fg.webp");
    std::fs::write(&new, b"newer").unwrap();
    std::fs::write(&outside, b"private").unwrap();
    let link = root.join("link.webp");
    symlink(&outside, &link).unwrap();
    for (timestamp, path) in [("2020-01-01T12:00:00Z", &old), ("2025-01-01T12:00:00Z", &new), ("2020-01-02T12:00:00Z", &outside), ("2020-01-03T12:00:00Z", &link)] {
        store.add_observation(&Observation { timestamp: timestamp.into(), duration: 15.0, app: "editor".into(), title: "title".into(), screenshot: path.to_string_lossy().into_owned(), image_hash: path.to_string_lossy().into_owned(), ocr_text: "ocr".into(), foreground_ocr_text: "foreground".into(), ..Default::default() }).unwrap();
    }
    store.connection.execute_batch("ALTER TABLE observations ADD COLUMN summary TEXT; ALTER TABLE observations ADD COLUMN reviewed_at TEXT;").unwrap();
    store.connection.execute("UPDATE observations SET category_json='[\"work\"]', summary='summary', classification_source='user', reviewed_at='2020-01-01T15:00:00Z'", []).unwrap();
    let dashboard = start_dashboard(WebConfig { database: database.clone(), screen_root: root.clone(), asset_root: dir.path().into(), activitywatch_base: "http://127.0.0.1:9".into(), dictation_database: None, policy: Arc::new(CapturePolicy::new(&dir.path().join("capture-policy.json")).unwrap()) }, Listen::Tcp(0)).unwrap();
    let port = dashboard.port.unwrap();
    let call = |method, path, body: Option<Value>| {
        let body = body.map(|v| v.to_string());
        let (status, _, data) = request(Target::Tcp(port), method, path, body.as_deref().map(str::as_bytes));
        (status, serde_json::from_slice::<Value>(&data).unwrap())
    };
    let (status, _) = call("PUT", "/api/storage/policy", Some(json!({"retention_days":0,"max_screenshot_bytes":0})));
    assert_eq!(status, 200);
    assert_eq!(std::fs::metadata(dir.path().join("storage-policy.json")).unwrap().permissions().mode() & 0o777, 0o600);
    let (_, info) = call("GET", "/api/storage", None);
    assert_eq!(info["retention_days"], 0);
    assert_eq!(info["max_screenshot_bytes"], 0);
    let referenced: BTreeSet<_> = [old.clone(), new.clone()].into_iter().collect();
    core::cleanup_screenshots(&root, 0, Some(trackerd::pytime::now_micros() + 500 * 86_400_000_000), Some(0), Some(&referenced), 3600, None).unwrap();
    assert!(old.exists());
    std::fs::write(&sidecar, b"sidecar").unwrap();
    let (status, result) = call("POST", "/api/storage/purge-screenshots", Some(json!({"before_day":"2022-01-01"})));
    assert_eq!(status, 200);
    assert_eq!(result, json!({"deleted_files":2,"freed_bytes":10,"updated_observations":3,"before_day":"2022-01-01"}));
    assert!(!old.exists() && !sidecar.exists());
    assert!(new.exists() && outside.exists() && link.symlink_metadata().is_ok());
    let rows: Vec<(String,String,String,String,String,String,String)> = store.connection.prepare("SELECT screenshot,ocr_text,foreground_ocr_text,category_json,summary,classification_source,reviewed_at FROM observations ORDER BY id").unwrap().query_map([], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).unwrap().map(Result::unwrap).collect();
    assert_eq!(rows.len(), 4);
    for (idx, row) in rows.iter().enumerate() {
        assert_eq!(row.0.is_empty(), idx != 1);
        assert_eq!((&row.1, &row.2, &row.3, &row.4, &row.5, &row.6), (&"ocr".into(), &"foreground".into(), &"[\"work\"]".into(), &"summary".into(), &"user".into(), &"2020-01-01T15:00:00Z".into()));
    }
}

#[test]
fn test_storage_purge_preserves_shared_newer_image_and_rejects_bad_dates() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("screens");
    std::fs::create_dir(&root).unwrap();
    let file = root.join("shared.webp");
    std::fs::write(&file, b"image").unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    for (timestamp, screenshot, hash) in [("2020-01-01T12:00:00Z", file.to_string_lossy().into_owned(), "old"), ("2025-01-01T12:00:00Z", "shared.webp".into(), "new")] {
        store.add_observation(&Observation { timestamp: timestamp.into(), duration: 15.0, app: "editor".into(), title: "title".into(), screenshot, image_hash: hash.into(), ..Default::default() }).unwrap();
    }
    let config = WebConfig { database, screen_root: root, asset_root: dir.path().into(), activitywatch_base: "http://127.0.0.1:9".into(), dictation_database: None, policy: Arc::new(CapturePolicy::new(&dir.path().join("capture-policy.json")).unwrap()) };
    assert!(trackerd::web::purge_screenshots(&config, &json!({"before_day":"2023-02-29"})).is_err());
    let result = trackerd::web::purge_screenshots(&config, &json!({"before_day":"2022-01-01"})).unwrap();
    assert_eq!(result["deleted_files"], 0);
    assert_eq!(result["updated_observations"], 1);
    assert!(file.exists());
    let result = trackerd::web::purge_screenshots(&config, &json!({"before_day":null})).unwrap();
    assert_eq!(result["deleted_files"], 1);
    assert_eq!(result["updated_observations"], 1);
    assert!(!file.exists());
}
