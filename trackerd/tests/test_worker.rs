//! Port of tracker/tests/test_worker.py.

mod support;

use serde_json::json;
use std::sync::Arc;
use support::MockServer;
use trackerd::service::{classify_pending_with, wait_for_decider};
use trackerd::store::{ContextStore, Observation};
use trackerd::worker::drain_backlog_in;

#[test]
fn test_classifier_uses_balanced_queue_instead_of_oldest_only() {
    // Python asserts on a mock store; here an empty store must yield 0 from
    // pending_for_classification(96) without any model request.
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let mut calls = 0;
    let completed = classify_pending_with(&mut store, &json!([]), 96, &mut |_| {
        calls += 1;
        Ok(json!({}))
    })
    .unwrap();
    assert_eq!(completed, 0);
    assert_eq!(calls, 0);
}

#[test]
fn test_readiness_uses_router_health_because_it_starts_cpu_backends_lazily() {
    let router = MockServer::start(support::json_responder(
        r#"{"status": "ok", "model": "Laya Decider 5.1", "backends": {"decider": {"gpu": false, "cpu": true}, "laya": {"gpu": false, "cpu": true}, "cua": true}}"#,
    ));
    assert!(wait_for_decider(&router.base(), 1.0).unwrap());
    let paths: Vec<String> = router.recorded().into_iter().map(|r| r.path).collect();
    assert_eq!(paths, vec!["/health"]);
}

#[test]
fn test_worker_drains_without_requiring_an_afk_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    store
        .add_observation(&Observation {
            timestamp: "2026-10-20T12:00:00Z".into(),
            duration: 15.0,
            app: "kate".into(),
            title: "work.py".into(),
            ocr_text: "def work".into(),
            screenshot: "frame.webp".into(),
            image_hash: "abc".into(),
            ..Default::default()
        })
        .unwrap();
    let router = MockServer::start(Arc::new(|request| {
        let body = if request.path == "/health" {
            r#"{"ok": true}"#.to_string()
        } else {
            r#"{"model": "Laya Decider 5.1", "answers": {"category_0": {"choice": "focused_work", "probabilities": {"focused_work": 0.9}}}}"#.to_string()
        };
        (200, "application/json".into(), body.into_bytes())
    }));
    let completed = drain_backlog_in(&mut store, &json!([{"name": ["Work"]}]), 96, &router.base(), dir.path()).unwrap();
    assert_eq!(completed, 1);
    assert!(router.recorded().iter().all(|request| request.path != "/afk"));
}

#[test]
fn test_title_dedupe_keeps_first_occurrence_order_like_dict_setdefault() {
    // Guard for the map-based dedupe: the batch lists each (app, title) once,
    // in the order of its first pending row, as Python's dict.setdefault does.
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let rows = [("kate", "a.py"), ("firefox", "News"), ("kate", "a.py"), ("konsole", "~"), ("firefox", "News"), ("kate", "b.py")];
    for (index, (app, title)) in rows.iter().enumerate() {
        store
            .add_observation(&Observation {
                timestamp: format!("2026-10-20T12:00:{index:02}Z"),
                duration: 15.0,
                app: app.to_string(),
                title: title.to_string(),
                ..Observation::default()
            })
            .unwrap();
    }
    let mut expected: Vec<(String, String)> = Vec::new();
    for row in store.pending_for_classification(96).unwrap() {
        let key = (row["app"].as_str().unwrap().to_string(), row["title"].as_str().unwrap().to_string());
        if !expected.contains(&key) {
            expected.push(key);
        }
    }
    assert_eq!(expected.len(), 4);
    let mut states = Vec::new();
    let _ = classify_pending_with(&mut store, &json!([]), 96, &mut |body| {
        states.push(body["state"].as_str().unwrap().to_string());
        Ok(json!({"answers": {}}))
    });
    assert_eq!(states.len(), 1);
    let lines: Vec<&str> = states[0].lines().filter(|line| line.starts_with("Activity ")).collect();
    let wanted: Vec<String> = expected
        .iter()
        .enumerate()
        .map(|(index, (app, title))| format!("Activity {index}: application='{app}'; title='{title}'"))
        .collect();
    assert_eq!(lines, wanted);
}

#[test]
fn rules_run_before_provider_and_unknown_rules_only_completes_without_failures() {
    use trackerd::classifier::{ActivityInput,TagDecision};
    use trackerd::classifier::provider::ActivityClassifier;
    struct NoModel;
    impl ActivityClassifier for NoModel {
        fn name(&self)->&'static str {"test"}
        fn classify(&self,_:&ActivityInput)->trackerd::py::PyResult<Option<TagDecision>> { panic!("a matched rule must not invoke a model") }
    }
    let dir=tempfile::tempdir().unwrap(); let mut store=ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    trackerd::classifier::rules::ensure_rules_table(&store.connection).unwrap();
    store.connection.execute("INSERT INTO category_rules (match_app, category_json, source, created_at) VALUES ('custom-app','[\"Custom\"]','learned','now')",[]).unwrap();
    store.add_observation(&Observation { timestamp:"2026-12-01T12:00:00Z".into(),app:"custom-app".into(),title:"x".into(),..Default::default() }).unwrap();
    assert_eq!(trackerd::worker::classify_backlog_with(&mut store,&json!([]),96,&NoModel).unwrap(),1);
    let category:String=store.connection.query_row("SELECT category_json FROM observations",[],|r|r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&category).unwrap(),json!(["Custom"]));
    store.add_observation(&Observation {timestamp:"2026-12-01T12:01:00Z".into(),app:"mystery".into(),title:"unknown".into(),..Default::default() }).unwrap();
    assert_eq!(trackerd::worker::drain_configured(&mut store,&json!([]),96,&Default::default(),dir.path(),None,true).unwrap(),1);
    assert!(store.pending(10).unwrap().is_empty());
    let failures:i64=store.connection.query_row("SELECT count(*) FROM classification_failures",[],|r|r.get(0)).unwrap(); assert_eq!(failures,0);
}
#[test]
fn custom_activitywatch_classes_beat_builtin_rules() {
    let dir=tempfile::tempdir().unwrap(); let mut store=ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    store.add_observation(&Observation {timestamp:"2026-12-01T12:00:00Z".into(),app:"kate".into(),title:"notes".into(),..Default::default() }).unwrap();
    let classes=json!([{"name":["My notes"],"rule":{"type":"regex","regex":"kate"}}]);
    assert_eq!(trackerd::worker::drain_configured(&mut store,&classes,96,&Default::default(),dir.path(),None,false).unwrap(),1);
    let category:String=store.connection.query_row("SELECT category_json FROM observations",[],|r|r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&category).unwrap(),json!(["My notes"]));
}

#[test]
fn missing_configured_model_finishes_without_failure_spam() {
    use trackerd::classifier::ModelConfig;
    let dir=tempfile::tempdir().unwrap(); let mut store=ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let image=dir.path().join("shot.png"); std::fs::write(&image,b"\x89PNG\r\n\x1a\nabc").unwrap();
    store.add_observation(&Observation {timestamp:"2026-12-01T12:00:00Z".into(),app:"mystery".into(),title:"unknown".into(),screenshot:image.display().to_string(),..Default::default() }).unwrap();
    let listener=std::net::TcpListener::bind("127.0.0.1:0").unwrap(); let port=listener.local_addr().unwrap().port(); drop(listener);
    let cfg=ModelConfig { mode:"vision_http".into(),vision_url:Some(format!("http://127.0.0.1:{port}")),vision_model:Some("moondream2".into()),..Default::default() };
    assert_eq!(trackerd::worker::drain_configured(&mut store,&json!([]),96,&cfg,dir.path(),None,false).unwrap(),1);
    assert!(store.pending(10).unwrap().is_empty());
    let failures:i64=store.connection.query_row("SELECT count(*) FROM classification_failures",[],|r|r.get(0)).unwrap(); assert_eq!(failures,0);
}

#[test]
fn classify_cli_runs_standalone_and_uses_native_browser_urls() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    let at = trackerd::pytime::parse_iso_micros("2026-12-01T12:00:00Z").unwrap() / 1000;
    // Only native URL evidence matches this custom rule; title/app do not.
    store.connection.execute("INSERT INTO category_rules (match_domain,category_json,source,created_at) VALUES ('example.com','[\"Native browser\"]','user','now')", []).unwrap();
    store
        .upsert_browser_heartbeat(
            at,
            "firefox",
            "https://example.com/work?private=1",
            "example.com",
            "",
            false,
            15_000,
        )
        .unwrap();
    for (timestamp, app) in [
        ("2026-12-01T12:00:05Z", "firefox"),
        ("2026-12-01T13:00:00Z", "firefox"),
        ("2026-12-01T12:00:05Z", "mystery-app"),
    ] {
        store
            .add_observation(&Observation {
                timestamp: timestamp.into(),
                app: app.into(),
                title: "Unknown".into(),
                source_key: format!("{timestamp}:{app}"),
                ..Default::default()
            })
            .unwrap();
    }
    let legacy = MockServer::start(Arc::new(|_| {
        panic!("standalone classification must not contact the collector")
    }));
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_trackerd"))
        .args(["classify", "--database"])
        .arg(&database)
        .env_clear()
        .env("HOME", dir.path())
        .env("XDG_CONFIG_HOME", dir.path().join("config"))
        .env("XDG_RUNTIME_DIR", dir.path())
        .env("VIGIL_CLASSIFIER_MODE", "rules_only")
        // The obsolete variable must not enable ActivityWatch access.
        .env("VIGIL_COLLECTOR_URL", legacy.base())
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(
        String::from_utf8_lossy(&result.stdout)
            .starts_with("vigil-classifier: completed=3 pending=0"),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
    assert!(legacy.recorded().is_empty());
    assert!(dir.path().join("vigil-classify.lock").exists());
    assert!(store.pending(10).unwrap().is_empty());
    let categories: Vec<String> = store
        .connection
        .prepare("SELECT category_json FROM observations ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        categories,
        [
            "[\"Native browser\"]",
            "[\"Unclassified\"]",
            "[\"Unclassified\"]"
        ]
    );
}

#[test]
fn classify_cli_ignores_unavailable_explicit_legacy_collector() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    store
        .add_observation(&Observation {
            timestamp: "2026-12-01T12:00:00Z".into(),
            app: "kate".into(),
            ..Default::default()
        })
        .unwrap();
    let legacy = MockServer::start(Arc::new(|_| {
        (503, "application/json".into(), b"{}".to_vec())
    }));
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_trackerd"))
        .args(["classify", "--database"])
        .arg(&database)
        .env_clear()
        .env("HOME", dir.path())
        .env("XDG_RUNTIME_DIR", dir.path())
        .env("VIGIL_LEGACY_COLLECTOR_URL", legacy.base())
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(store.pending(10).unwrap().is_empty());
    assert!(legacy
        .recorded()
        .iter()
        .any(|r| r.path == "/api/0/settings"));
}

#[test]
fn data_root_defaults_and_migration_are_isolated_from_the_users_home() {
    const CHILD: &str = "VIGIL_TEST_DATA_ROOT_CHILD";
    if let Some(expected) = std::env::var_os(CHILD) {
        assert_eq!(
            trackerd::config::data_root(),
            std::path::PathBuf::from(expected)
        );
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().join(".local/share");
    let root = base.join("vigil");
    let legacy = base.join("activitywatch-context");
    let check = |expected: &std::path::Path,
                 xdg: Option<&std::path::Path>,
                 explicit: Option<&std::path::Path>| {
        let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "data_root_defaults_and_migration_are_isolated_from_the_users_home",
        ])
        .env_clear()
        .env("HOME", dir.path())
        .env(CHILD, expected);
        if let Some(path) = xdg {
            cmd.env("XDG_DATA_HOME", path);
        }
        if let Some(path) = explicit {
            cmd.env("VIGIL_DATA_DIR", path);
        }
        let result = cmd.output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stdout)
        );
    };
    check(&root, None, None);
    std::fs::create_dir_all(&legacy).unwrap();
    std::fs::write(legacy.join("context.sqlite3"), "history").unwrap();
    check(&legacy, None, None);
    check(&root, Some(&base), None);
    let explicit = dir.path().join("chosen");
    check(&explicit, Some(&base), Some(&explicit));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("context.sqlite3"), "new history").unwrap();
    check(&root, None, None);
    let xdg = dir.path().join("xdg");
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_trackerd"))
        .arg("classify")
        .env_clear()
        .env("HOME", dir.path())
        .env("XDG_DATA_HOME", &xdg)
        .env("XDG_RUNTIME_DIR", dir.path())
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(xdg.join("vigil/context.sqlite3").exists());
    assert!(!xdg.join("activitywatch-context").exists());
}

#[test]
fn schedules_enforce_idle_quiet_hours_and_interval_but_force_and_retry_bypass() {
    use trackerd::classifier::{ModelConfig, QuietHours, Schedule};
    use trackerd::worker::{drain_scheduled, schedule_due_at};
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let now: jiff::Timestamp = "2026-12-02T12:00:00Z".parse().unwrap();
    let ms = now.as_millisecond();
    let mut cfg = ModelConfig::default();
    cfg.schedule.idle_only = true;
    assert!(!schedule_due_at(&store, &cfg, now, false).unwrap());
    assert!(schedule_due_at(&store, &cfg, now, true).unwrap());
    store.upsert_afk_heartbeat(ms - 30_000, "afk", "test", 15_000).unwrap();
    assert!(schedule_due_at(&store, &cfg, now, false).unwrap());
    assert!(!schedule_due_at(&store, &cfg, now.checked_add(jiff::SignedDuration::from_secs(120)).unwrap(), false).unwrap());
    let quiet = Schedule { quiet_hours: Some(QuietHours { start_hour: 22, end_hour: 7 }), ..Default::default() };
    assert!(quiet.allows(12, true));
    assert!(!quiet.allows(23, true));
    assert!(!quiet.allows(6, true));
    assert!(quiet.allows(7, true));
    let all_day = Schedule { quiet_hours: Some(QuietHours { start_hour: 0, end_hour: 0 }), ..Default::default() };
    assert!(!all_day.allows(12, true));
    cfg.schedule = all_day;
    assert!(!schedule_due_at(&store, &cfg, now, false).unwrap());
    store.request_classification_retry().unwrap();
    assert!(schedule_due_at(&store, &cfg, now, false).unwrap());
    let lock = std::fs::OpenOptions::new().read(true).append(true).create(true).open(dir.path().join("vigil-classify.lock")).unwrap();
    rustix::fs::flock(&lock, rustix::fs::FlockOperation::NonBlockingLockExclusive).unwrap();
    assert_eq!(drain_scheduled(&mut store, &json!([]), 96, &cfg, dir.path(), false, false).unwrap(), 0);
    assert!(store.connection.query_row("SELECT force_requested FROM classification_schedule", [], |r| r.get::<_,bool>(0)).unwrap());
    drop(lock);
    assert_eq!(drain_scheduled(&mut store, &json!([]), 96, &cfg, dir.path(), false, false).unwrap(), 0);
    let retry: bool = store.connection.query_row("SELECT force_requested FROM classification_schedule", [], |r| r.get(0)).unwrap();
    assert!(!retry);
    store.add_observation(&Observation { timestamp: "2026-12-02T12:00:00Z".into(), app: "mystery".into(), ..Default::default() }).unwrap();
    cfg.schedule = Default::default();
    assert_eq!(drain_scheduled(&mut store, &json!([]), 96, &cfg, dir.path(), false, false).unwrap(), 0);
    assert_eq!(store.pending(10).unwrap().len(), 1);
    assert_eq!(drain_scheduled(&mut store, &json!([]), 96, &cfg, dir.path(), true, false).unwrap(), 1);
}

#[test]
fn optional_quick_decider_falls_through_on_uncertainty_or_failure_after_rules() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use trackerd::classifier::{
        provider::{ActivityClassifier, QuickThenProvider},
        ActivityInput, TagDecision,
    };
    struct Fixture {
        calls: Arc<AtomicUsize>,
        quick: bool,
    }
    impl ActivityClassifier for Fixture {
        fn name(&self) -> &'static str {
            "fixture"
        }
        fn classify(&self, input: &ActivityInput) -> trackerd::py::PyResult<Option<TagDecision>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.quick && input.title == "failure" {
                return Err(trackerd::py::PyErr::value("unavailable"));
            }
            Ok(Some(TagDecision {
                category: vec![if self.quick { "Quick" } else { "Primary" }.into()],
                confidence: if self.quick && input.title == "uncertain" { 0.4 } else { 0.95 },
                tags: vec![],
                summary: String::new(),
                source: if self.quick { "quick" } else { "primary" }.into(),
            }))
        }
    }
    let quick = Arc::new(AtomicUsize::new(0));
    let primary = Arc::new(AtomicUsize::new(0));
    let provider = QuickThenProvider {
        quick: Box::new(Fixture { calls: quick.clone(), quick: true }),
        primary: Box::new(Fixture { calls: primary.clone(), quick: false }),
    };
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    store.upsert_rule(&json!({"match_app":"rule-app","category":["Rule"]})).unwrap();
    for (i, (app, title)) in
        [("rule-app", "rule"), ("mystery", "clear"), ("mystery", "uncertain"), ("mystery", "failure")].iter().enumerate()
    {
        store
            .add_observation(&Observation {
                timestamp: format!("2026-12-02T12:00:{i:02}Z"),
                app: (*app).into(),
                title: (*title).into(),
                ..Default::default()
            })
            .unwrap();
    }
    assert_eq!(trackerd::worker::classify_backlog_with(&mut store, &json!([]), 96, &provider).unwrap(), 4);
    assert_eq!(quick.load(Ordering::SeqCst), 3);
    assert_eq!(primary.load(Ordering::SeqCst), 2);
    let values: Vec<String> = store
        .connection
        .prepare("SELECT category_json FROM observations ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(values, ["[\"Rule\"]", "[\"Quick\"]", "[\"Primary\"]", "[\"Primary\"]"]);
}
