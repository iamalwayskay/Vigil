//! Private tracker API and authenticated extension ingestion.

mod support;

use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Arc;
use support::{request, Target};
use trackerd::capture_policy::CapturePolicy;
use trackerd::store::{ContextStore, Observation};
use trackerd::web::{
    self, attach_dictations, load_dictations, load_recent_cards, safe_screenshot_path, start_dashboard, Listen, WebConfig,
};

fn config(database: &Path, screens: &Path, collector: &str) -> WebConfig {
    WebConfig {
        database: database.to_path_buf(),
        screen_root: screens.to_path_buf(),
        asset_root: trackerd::config::asset_root(),
        activitywatch_base: collector.to_string(),
        dictation_database: None,
        policy: Arc::new(CapturePolicy::new(&database.parent().unwrap().join("capture-policy.json")).unwrap()),
    }
}

fn tcp(database: &Path, screens: &Path) -> web::Dashboard {
    start_dashboard(config(database, screens, "http://127.0.0.1:9"), Listen::Tcp(0)).unwrap()
}

fn get(dashboard: &web::Dashboard, path: &str) -> (u16, String, Vec<u8>) {
    request(Target::Tcp(dashboard.port.unwrap()), "GET", path, None)
}

#[test]
fn test_web_browser_recency_and_standby() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let store = ContextStore::open(&database).unwrap();
    let now = trackerd::pytime::now_micros() / 1000;
    store.connection.execute(
        "INSERT INTO window_events(timestamp_ms,duration_ms,app,title) VALUES (?,0,'firefox','Page')",
        [now],
    ).unwrap();
    store.connection.execute(
        "INSERT INTO browser_events(timestamp_ms,duration_ms,browser,url,domain,title) VALUES (?,0,'firefox','https://example.com','example.com','Page')",
        [now - 90_000],
    ).unwrap();
    let dashboard = tcp(&database, dir.path());
    let browser = || {
        let (status, _, body) = get(&dashboard, "/api/status");
        assert_eq!(status, 200);
        serde_json::from_slice::<Value>(&body).unwrap()["sources"]["browser"].clone()
    };
    assert_eq!(browser()["health"], "healthy");
    assert_eq!(browser()["recording"], true);
    store.connection.execute("UPDATE browser_events SET timestamp_ms = ?", [now - 180_000]).unwrap();
    assert_eq!(browser()["health"], "stale");
    store.connection.execute("UPDATE window_events SET app = 'editor'", []).unwrap();
    assert_eq!(browser()["health"], "standby");
}

fn obs(timestamp: &str, app: &str, title: &str, screenshot: &str, hash: &str) -> Observation {
    Observation {
        timestamp: timestamp.into(),
        duration: 15.0,
        app: app.into(),
        title: title.into(),
        screenshot: screenshot.into(),
        image_hash: hash.into(),
        ..Default::default()
    }
}

#[test]
fn test_unix_socket_serves_the_private_tracker_and_is_removed_on_close() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("run").join("tracker.sock");
    let dashboard = start_dashboard(
        config(&dir.path().join("context.sqlite3"), dir.path(), "http://127.0.0.1:9"),
        Listen::Unix(socket.clone()),
    )
    .unwrap();
    assert!(socket.exists());
    assert_eq!(std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777, 0o600);
    let (status, _, body) = request(Target::Unix(&socket), "GET", "/health", None);
    assert_eq!(status, 200);
    assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), json!({"ok": true}));
    dashboard.shutdown();
    assert!(!socket.exists());
}

#[test]
fn test_card_reader_keeps_one_sqlite_page_cache_across_refreshes() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    {
        let mut store = ContextStore::open(&database).unwrap();
        store
            .add_observation(&Observation {
                ocr_text: "Activity".into(),
                ..obs("2026-10-29T00:00:00Z", "firefox", "Vigil", "screen.webp", "hash")
            })
            .unwrap();
    }
    let reader = web::ContextCardReader::new(&database);
    let first = reader.load(10, None, None).unwrap();
    std::fs::remove_file(&database).unwrap();
    let second = reader.load(10, None, None).unwrap();
    reader.close();
    assert_eq!(second, first);
}

#[test]
fn test_correction_endpoint_marks_only_bounded_observation_ids_as_reviewed() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    let row_id = store
        .add_observation(&obs("2026-10-29T10:00:00Z", "firefox", "Video", "", "a"))
        .unwrap();
    let dashboard = tcp(&database, dir.path());
    let body = json!({"date": "2026-10-29", "cardId": "1-0", "category": "distraction", "observationIds": [row_id]}).to_string();
    let (status, _, response) = request(
        Target::Tcp(dashboard.port.unwrap()),
        "PUT",
        "/api/corrections",
        Some(body.as_bytes()),
    );
    assert_eq!(status, 200);
    assert_eq!(serde_json::from_slice::<Value>(&response).unwrap(), json!({"updated": 1}));
    let saved: (String, String) = store
        .connection
        .query_row(
            "SELECT category_json, classification_source FROM observations WHERE id = ?",
            [row_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(saved, ("[\"Distraction\"]".to_string(), "reviewed".to_string()));
}

#[test]
fn test_local_dictation_history_is_joined_to_the_activity_at_that_time() {
    let dir = tempfile::tempdir().unwrap();
    let archive = dir.path().join("dictate.sqlite3");
    let connection = rusqlite::Connection::open(&archive).unwrap();
    connection
        .execute_batch("CREATE TABLE transcript_history (id INTEGER PRIMARY KEY, ts INTEGER, text TEXT)")
        .unwrap();
    connection
        .execute(
            "INSERT INTO transcript_history VALUES (1, 1000, 'first dictated phrase'), (2, 2000, 'outside the day')",
            [],
        )
        .unwrap();
    drop(connection);
    let rows = load_dictations(&archive, 999_000, 1_001_000).unwrap();
    let mut day = json!({"cards": [{"start": 999_500, "end": 1_000_500, "title": "Notes"}]});
    attach_dictations(&mut day, rows.clone()).unwrap();
    assert_eq!(
        Value::Array(rows.clone()),
        json!([{"timestamp": 1_000_000, "text": "first dictated phrase"}])
    );
    assert_eq!(day["cards"][0]["dictations"], Value::Array(rows));
}

#[test]
fn test_goals_reject_invalid_days_and_out_of_range_targets() {
    let dir = tempfile::tempdir().unwrap();
    let dashboard = tcp(&dir.path().join("context.sqlite3"), dir.path());
    let body = json!({"day": "tomorrow", "focusTargetMinutes": 0, "distractionLimitMinutes": 2000}).to_string();
    let (status, _, response) = request(Target::Tcp(dashboard.port.unwrap()), "PUT", "/api/goals", Some(body.as_bytes()));
    assert_eq!(status, 400);
    assert_eq!(
        serde_json::from_slice::<Value>(&response).unwrap(),
        json!({"error": "invalid goals"})
    );
}

#[test]
fn test_recent_cards_expose_attention_telemetry_without_private_paths() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    store
        .add_observation(&Observation {
            timestamp: "2026-10-20T14:00:00Z".into(),
            duration: 15.0,
            app: "code".into(),
            title: "signals.py".into(),
            ocr_text: "DesktopProbe".into(),
            screenshot: "/private/code.webp".into(),
            image_hash: "hash".into(),
            focused_output: "DP-2".into(),
            window_x: Some(0),
            window_y: Some(0),
            window_width: Some(1920),
            window_height: Some(1080),
            input_keys: 18,
            input_pointer_buttons: 2,
            input_pointer_motion: 44,
            input_scroll: 3,
            media_playing: true,
            media_player: "firefox.instance_1".into(),
            media_title: "A Film".into(),
            media_source: "mpris".into(),
            ..Default::default()
        })
        .unwrap();
    let card = load_recent_cards(&database, 1, None, None).unwrap().remove(0);
    assert_eq!(card["screenshot"], json!("/screens/code.webp"));
    assert_eq!(card["focused_output"], json!("DP-2"));
    assert_eq!(card["input_keys"], json!(18));
    assert_eq!(card["media_playing"], json!(1));
    assert_eq!(card["media_source"], json!("mpris"));
    assert!(card.get("image_hash").is_none());
}

#[test]
fn test_recent_cards_are_newest_first_and_expose_only_screen_basename() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    legacy_store(
        &database,
        &[
            (
                1,
                "2026-10-15T10:00:00Z",
                15.0,
                "kate",
                "one",
                "alpha",
                "/private/one.webp",
                "a",
                Some("[\"Work\"]"),
                Some(0.8),
                Some(0),
                Some(0.9),
                1,
            ),
            (
                2,
                "2026-10-15T10:01:00Z",
                30.0,
                "firefox",
                "two",
                "beta",
                "/private/two.webp",
                "b",
                None,
                None,
                None,
                None,
                0,
            ),
        ],
    );
    let cards = load_recent_cards(&database, 10, None, None).unwrap();
    assert_eq!(cards.iter().map(|c| c["id"].as_i64().unwrap()).collect::<Vec<_>>(), vec![2, 1]);
    assert_eq!(cards[0]["screenshot"], json!("/screens/two.webp"));
    assert_eq!(cards[1]["category"], json!(["Work"]));
    assert_eq!(cards[0]["category"], Value::Null);
}

#[test]
fn test_cards_can_be_bounded_to_one_day_for_timeline_clients() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    legacy_store(
        &database,
        &[
            (
                1,
                "2026-10-15T23:59:59Z",
                15.0,
                "kate",
                "old",
                "",
                "/private/old.webp",
                "a",
                None,
                None,
                None,
                None,
                0,
            ),
            (
                2,
                "2026-10-16T00:00:00Z",
                15.0,
                "kate",
                "first",
                "",
                "/private/first.webp",
                "b",
                None,
                None,
                None,
                None,
                0,
            ),
            (
                3,
                "2026-10-16T23:59:59Z",
                15.0,
                "kate",
                "last",
                "",
                "/private/last.webp",
                "c",
                None,
                None,
                None,
                None,
                0,
            ),
            (
                4,
                "2026-10-17T00:00:00Z",
                15.0,
                "kate",
                "new",
                "",
                "/private/new.webp",
                "d",
                None,
                None,
                None,
                None,
                0,
            ),
        ],
    );
    let cards = load_recent_cards(&database, 2000, Some("2026-10-16T00:00:00Z"), Some("2026-10-17T00:00:00Z")).unwrap();
    assert_eq!(cards.iter().map(|c| c["id"].as_i64().unwrap()).collect::<Vec<_>>(), vec![3, 2]);
}

#[test]
fn test_screenshot_path_cannot_escape_storage_root() {
    let dir = tempfile::tempdir().unwrap();
    let screen = dir.path().join("screen.webp");
    std::fs::write(&screen, b"image").unwrap();
    assert_eq!(safe_screenshot_path(dir.path(), "screen.webp").unwrap(), Some(screen));
    assert_eq!(safe_screenshot_path(dir.path(), "../secret").unwrap(), None);
    assert_eq!(safe_screenshot_path(dir.path(), "missing.webp").unwrap(), None);
}

/// Port of test_capture_policy.test_private_socket_api_saves_policy_and_reports_applied_state.
#[test]
fn test_private_socket_api_saves_policy_and_reports_applied_state() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    drop(ContextStore::open(&database).unwrap());
    let policy = Arc::new(CapturePolicy::new(&dir.path().join("capture-policy.json")).unwrap());
    let socket = dir.path().join("tracker.sock");
    let mut settings = config(&database, &dir.path().join("screens"), "http://127.0.0.1:9");
    settings.policy = policy.clone();
    let _dashboard = start_dashboard(settings, Listen::Unix(socket.clone())).unwrap();
    let call = |method: &str, body: Option<Value>| {
        let encoded = body.map(|b| b.to_string());
        let (status, _, response) = request(
            Target::Unix(&socket),
            method,
            "/api/capture-policy",
            encoded.as_deref().map(str::as_bytes),
        );
        (status, serde_json::from_slice::<Value>(&response).unwrap())
    };
    assert_eq!(call("GET", None).1["scope"], json!("screenshots_ocr_input"));
    assert!(!policy.path.exists());
    let (status, value) = call("PUT", Some(json!({"mode": "running", "screen": false, "input": false})));
    assert_eq!(status, 200);
    assert_eq!(value["pending"], json!(true));
    policy.apply();
    assert_eq!(call("GET", None).1["applied"]["screen"], json!(false));
    assert_eq!(call("PUT", Some(json!({"network": false}))).0, 400);
}

#[test]
fn legacy_pages_and_collector_proxy_are_not_served() {
    let dir = tempfile::tempdir().unwrap();
    let dashboard = tcp(&dir.path().join("context.sqlite3"), dir.path());
    for path in ["/", "/dayflow", "/context", "/assets/dayflow.js", "/api/0/info"] {
        assert_eq!(get(&dashboard, path).0, 404, "{path}");
    }
}

#[test]
fn native_day_status_rules_and_correction_learning() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    let at = trackerd::pytime::parse_iso_micros("2026-10-29T10:00:00Z").unwrap() / 1000;
    let w = trackerd::collector::ActiveWindow {
        app: "kate".into(),
        title: "Project".into(),
        ..Default::default()
    };
    for delta in [0, 15_000, 30_000] {
        store.upsert_window_heartbeat(at + delta, &w, 30_000).unwrap();
        store.upsert_afk_heartbeat(at + delta, "not-afk", "native", 30_000).unwrap();
    }
    let id = store
        .add_observation(&obs("2026-10-29T10:00:00Z", "kate", "Project", "/private/shot.webp", "hash"))
        .unwrap();
    let dashboard = tcp(&database, dir.path());
    let port = dashboard.port.unwrap();
    let (status, _, body) = get(&dashboard, "/api/status");
    assert_eq!(status, 200);
    let status: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(status["available"], true);
    assert!(status["sources"]["idle"].is_boolean());
    assert_eq!(status["classifier"]["pending"], 1);
    let rule = json!({"match_app":"kate","category":["Focused work"],"priority":10});
    assert_eq!(
        request(Target::Tcp(port), "PUT", "/api/rules", Some(rule.to_string().as_bytes())).0,
        200
    );
    let (_, _, body) = get(&dashboard, &format!("/api/day?start={at}&end={}", at + 60_000));
    let day: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(day["totalMs"], 30_000);
    assert_eq!(day["categories"]["focused_work"], 30_000);
    assert!(!String::from_utf8_lossy(&body).contains("/private/"));
    let correction = json!({"date":"2026-10-29","cardId":"1-0","category":"personal","observationIds":[id]});
    assert_eq!(
        request(
            Target::Tcp(port),
            "PUT",
            "/api/corrections",
            Some(correction.to_string().as_bytes())
        )
        .0,
        200
    );
    let (_, _, body) = get(&dashboard, "/api/rules");
    let rules: Value = serde_json::from_slice(&body).unwrap();
    assert!(rules
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["source"] == "learned" && r["match_app"] == "kate"));
    assert_eq!(
        request(Target::Tcp(port), "PUT", "/api/rules", Some(b"{\"category\":[\"Focused work\"]}")).0,
        400
    );
    // Batch saves are atomic even when a later rule is malformed.
    let invalid = json!([{"match_app":"other","category":["Personal"]},{}]);
    assert_eq!(
        request(Target::Tcp(port), "PUT", "/api/rules", Some(invalid.to_string().as_bytes())).0,
        400
    );
    assert_eq!(store.list_rules().unwrap().len(), 2);
    let (_, _, body) = get(&dashboard, &format!("/api/day?start={at}&end={}", at + 60_000));
    let day: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(day["categories"]["personal"], 30_000);
    let period_path = "/api/period?period=week&date=2026-10-29";
    let (status, _, before) = get(&dashboard, period_path);
    assert_eq!(status, 200);
    store.connection.execute(
        "UPDATE observations SET ocr_text=?,foreground_ocr_text=?",
        [&"x".repeat(65_536), &"y".repeat(65_536)],
    ).unwrap();
    let (status, _, after) = get(&dashboard, period_path);
    assert_eq!(status, 200);
    assert_eq!(
        serde_json::from_slice::<Value>(&after).unwrap(),
        serde_json::from_slice::<Value>(&before).unwrap(),
    );
    assert_eq!(get(&dashboard, "/api/period?period=nope&date=2026-10-29").0, 400);
}

fn browser_request(
    port: u16,
    method: &str,
    path: &str,
    token: Option<&str>,
    origin: Option<&str>,
    body: &[u8],
    extra: &str,
) -> (u16, String) {
    use std::io::{Read, Write};
    let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    let mut head = format!(
        "{method} {path} HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: {}\r\n{extra}",
        body.len()
    );
    if let Some(token) = token {
        head += &format!("X-Vigil-Token: {token}\r\n");
    }
    if let Some(origin) = origin {
        head += &format!("Origin: {origin}\r\n");
    }
    head += "\r\n";
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(body).unwrap();
    let mut out = String::new();
    if let Err(e) = stream.read_to_string(&mut out) {
        assert!(e.kind() == std::io::ErrorKind::ConnectionReset && !out.is_empty(), "{e}");
    }
    (out.split_whitespace().nth(1).unwrap().parse().unwrap(), out)
}
#[test]
fn extension_listener_authenticates_bounds_and_sanitizes_without_dashboard_access() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let store = ContextStore::open(&database).unwrap();
    // Only this test changes token env; other tests use the private API.
    std::env::set_var("VIGIL_APP_TOKEN", "wp1-isolated-test-token");
    let guard_state = dir.path().join("state.json");
    let guard_config = dir.path().join("guard-config.json");
    std::env::set_var("VIGIL_GUARD_STATE_FILE", &guard_state);
    std::env::set_var("VIGIL_GUARD_CONFIG_FILE", &guard_config);
    let dashboard = web::start_browser_test_listener(config(&database, dir.path(), "")).unwrap();
    let socket = dir.path().join("tracker.sock");
    let private = start_dashboard(config(&database, dir.path(), ""), Listen::Unix(socket.clone())).unwrap();
    let port = dashboard.port.unwrap();
    let send = |method, path, token, origin, body: &[u8]| browser_request(port, method, path, token, origin, body, "");
    assert_eq!(send("GET", "/health", None, None, b"").0, 401);
    assert_eq!(send("GET", "/health", Some("wrong"), None, b"").0, 401);
    let token = Some("wp1-isolated-test-token");
    let origin = Some("chrome-extension://testid");
    assert_eq!(send("GET", "/health", token, origin, b"").0, 200);
    assert_eq!(send("GET", "/api/status", token, origin, b"").0, 404);
    assert_eq!(send("GET", "/health", token, Some("https://evil.example"), b"").0, 403);
    let preflight = browser_request(
        port,
        "OPTIONS",
        "/api/browser/heartbeat",
        None,
        origin,
        b"",
        "Access-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: X-Vigil-Token, Content-Type\r\n",
    );
    assert_eq!(preflight.0, 204);
    assert!(preflight.1.contains("Access-Control-Allow-Origin: chrome-extension://testid"));
    let preflight = browser_request(
        port,
        "OPTIONS",
        "/api/browser/policy",
        None,
        origin,
        b"",
        "Access-Control-Request-Method: GET\r\nAccess-Control-Request-Headers: X-Vigil-Token\r\n",
    );
    assert_eq!(preflight.0, 204);
    assert!(preflight.1.contains("Access-Control-Allow-Origin: chrome-extension://testid"));
    assert_eq!(
        browser_request(
            port,
            "OPTIONS",
            "/api/browser/policy",
            None,
            origin,
            b"",
            "Access-Control-Request-Method: POST\r\n",
        )
        .0,
        401
    );
    let check_policy = |expected: Value| {
        let response = send("GET", "/api/browser/policy", token, origin, b"");
        assert_eq!(response.0, 200);
        let body = response.1.split_once("\r\n\r\n").unwrap().1;
        assert_eq!(serde_json::from_str::<Value>(body).unwrap(), json!({"policy": expected}));
        let (status, _, body) = request(Target::Unix(&socket), "GET", "/api/browser/policy", None);
        assert_eq!(status, 200);
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), json!({"policy": expected}));
    };
    let idle = json!({"active":false,"mode":"block","sites":[]});
    check_policy(idle.clone()); // Missing guard files.
    std::fs::write(&guard_state, "invalid json").unwrap();
    check_policy(idle.clone());
    let now = trackerd::pytime::now_micros() / 1000;
    let mut state = json!({"active":true,"profileId":"work","endsAt":now+600_000,
        "sessionSites":["snapshot.example","passed.example","expired.example"],
        "sitePasses":{"passed.example":{"until":now+600_000},"expired.example":{"until":now-1},
            "extra.example":{"until":now+600_000}}});
    std::fs::write(&guard_state, state.to_string()).unwrap();
    check_policy(idle.clone()); // Missing profile cannot activate site rules.
    for mode in ["block", "allow"] {
        std::fs::write(
            &guard_config,
            json!({"profiles":[{"id":"work","name":"Work","mode":mode,
            "sites":["live.example","snapshot.example","passed.example"]}]})
            .to_string(),
        )
        .unwrap();
        check_policy(json!({"active":true,"mode":mode,"profileName":"Work","endsAt":state["endsAt"],
            "sites":if mode == "block" {json!(["snapshot.example","expired.example","live.example"])}
                else {json!(["snapshot.example","passed.example","expired.example","live.example","extra.example"])}}));
    }
    // Older snapshots used `sites`; unknown modes default to block, and
    // profiles without a display name fall back to their ID.
    state.as_object_mut().unwrap().shift_remove("sessionSites");
    state["sites"] = json!(["snapshot.example"]);
    std::fs::write(&guard_state, state.to_string()).unwrap();
    std::fs::write(&guard_config, json!({"profiles":[{"id":"work","sites":["live.example"]}]}).to_string()).unwrap();
    check_policy(json!({"active":true,"mode":"block","sites":["snapshot.example","live.example"],
        "profileName":"work","endsAt":state["endsAt"]}));
    state["endsAt"] = json!(now - 1);
    std::fs::write(&guard_state, state.to_string()).unwrap();
    check_policy(idle.clone());
    state["active"] = json!(false);
    state["endsAt"] = json!(now + 600_000);
    std::fs::write(&guard_state, state.to_string()).unwrap();
    check_policy(idle);
    let at = trackerd::pytime::now_micros() / 1000 - 20_000;
    for timestamp in [at, at + 15_000] {
        let payload = json!({"browser":"firefox","url":"https://user:password@example.com/docs?q=secret#private","title":"Docs","timestampMs":timestamp});
        let response = send("POST", "/api/browser/heartbeat", token, origin, payload.to_string().as_bytes());
        assert_eq!(response.0, 204, "{}", response.1);
    }
    let rows = store.browser_events_in_range(0, i64::MAX).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["duration_ms"], 15_000);
    assert_eq!(rows[0]["url"], "https://example.com/docs");
    assert_eq!(rows[0]["domain"], "example.com");
    assert_eq!(
        send("POST", "/api/browser/heartbeat", token, origin, b"{\"incognito\":true}").0,
        204
    );
    assert_eq!(store.browser_events_in_range(0, i64::MAX).unwrap().len(), 1);
    assert_eq!(send("POST", "/api/browser/heartbeat", token, origin, &vec![b' '; 8193]).0, 413);
    let invalid = json!({"browser":"firefox","url":"file:///private/file","title":"x"});
    assert_eq!(
        send("POST", "/api/browser/heartbeat", token, origin, invalid.to_string().as_bytes()).0,
        400
    );
    assert!(web::start_browser_listener(config(&database, dir.path(), ""), 0).unwrap().is_none());
    std::env::remove_var("VIGIL_APP_TOKEN");
    let token_file = dir.path().join("app-token");
    std::fs::write(&token_file, "wp1-isolated-test-token\n").unwrap();
    std::fs::set_permissions(&token_file, std::fs::Permissions::from_mode(0o600)).unwrap();
    std::env::set_var("VIGIL_APP_TOKEN_FILE", &token_file);
    assert_eq!(send("GET", "/api/browser/policy", token, origin, b"").0, 200);
    std::fs::remove_file(&token_file).unwrap();
    assert_eq!(send("GET", "/health", token, origin, b"").0, 401);
    std::env::remove_var("VIGIL_APP_TOKEN_FILE");
    dashboard.shutdown();
    private.shutdown();
    std::env::remove_var("VIGIL_GUARD_STATE_FILE");
    std::env::remove_var("VIGIL_GUARD_CONFIG_FILE");
}

fn legacy_store(
    path: &Path,
    rows: &[(
        i64,
        &str,
        f64,
        &str,
        &str,
        &str,
        &str,
        &str,
        Option<&str>,
        Option<f64>,
        Option<i64>,
        Option<f64>,
        i64,
    )],
) {
    let connection = rusqlite::Connection::open(path).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE observations (id INTEGER PRIMARY KEY, timestamp TEXT, duration REAL, app TEXT, title TEXT, ocr_text TEXT,
             screenshot TEXT, image_hash TEXT, category_json TEXT, category_confidence REAL, same_task INTEGER,
             same_task_confidence REAL, published INTEGER)",
        )
        .unwrap();
    for r in rows {
        connection
            .execute(
                "INSERT INTO observations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                rusqlite::params![r.0, r.1, r.2, r.3, r.4, r.5, r.6, r.7, r.8, r.9, r.10, r.11, r.12],
            )
            .unwrap();
    }
}

#[test]
fn native_day_keeps_lock_and_suspend_stronger_than_media_or_input_recovery() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    let timestamp = "2026-10-29T10:00:00Z";
    let at = trackerd::pytime::parse_iso_micros(timestamp).unwrap() / 1000;
    store
        .connection
        .execute(
            "INSERT INTO window_events(timestamp_ms,duration_ms,app,title) VALUES (?,60000,'firefox','A film')",
            [at],
        )
        .unwrap();
    store
        .connection
        .execute(
            "INSERT INTO afk_events(timestamp_ms,duration_ms,status) VALUES (?,60000,'afk')",
            [at],
        )
        .unwrap();
    store
        .add_observation(&Observation {
            timestamp: timestamp.into(),
            duration: 60.0,
            app: "firefox".into(),
            title: "A film".into(),
            media_playing: true,
            input_keys: 5,
            ..Default::default()
        })
        .unwrap();
    store.add_system_interval("2026-10-29T10:00:30Z", 30.0, "screen-lock").unwrap();
    let day = web::native_day(&config(&database, dir.path(), ""), at, at + 60_000).unwrap();
    assert_eq!(day["totalMs"], 30_000);
}

#[test]
fn test_goals_use_vigil_defaults_and_carry_the_latest_plan_forward() {
    let dir = tempfile::tempdir().unwrap();
    let dashboard = tcp(&dir.path().join("context.sqlite3"), dir.path());
    let port = dashboard.port.unwrap();
    let (status, _, body) = get(&dashboard, "/api/goals?day=2026-10-16");
    assert_eq!(status, 200);
    assert_eq!(
        serde_json::from_slice::<Value>(&body).unwrap(),
        json!({"day": "2026-10-16", "focusTargetMinutes": 270, "distractionLimitMinutes": 120,
               "focusCategoryKeys": ["focused_work"], "distractionCategoryKeys": ["distraction"]})
    );
    let plan = json!({"day": "2026-10-16", "focusTargetMinutes": 360, "distractionLimitMinutes": 45,
        "focusCategoryKeys": ["focused_work"], "distractionCategoryKeys": ["distraction"]})
    .to_string();
    assert_eq!(request(Target::Tcp(port), "PUT", "/api/goals", Some(plan.as_bytes())).0, 200);
    let (_, _, body) = get(&dashboard, "/api/goals?day=2026-10-17");
    assert_eq!(
        serde_json::from_slice::<Value>(&body).unwrap(),
        json!({"day": "2026-10-17", "focusTargetMinutes": 360, "distractionLimitMinutes": 45,
               "focusCategoryKeys": ["focused_work"], "distractionCategoryKeys": ["distraction"]})
    );
}

#[test]
fn model_endpoints_redact_preserve_validate_and_atomically_replace_config() {
    use std::io::Read;
    use std::os::unix::fs::MetadataExt;
    const CHILD: &str = "VIGIL_TEST_MODEL_API_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let dir = tempfile::tempdir().unwrap();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "model_endpoints_redact_preserve_validate_and_atomically_replace_config"])
            .env_clear()
            .env(CHILD, "1")
            .env("HOME", dir.path())
            .env("XDG_CONFIG_HOME", dir.path().join("config"))
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let _store = ContextStore::open(&database).unwrap();
    let dashboard = tcp(&database, dir.path());
    let read = |path| {
        let (status, _, body) = get(&dashboard, path);
        assert_eq!(status, 200);
        serde_json::from_slice::<Value>(&body).unwrap()
    };
    let put = |value: Value| request(
            Target::Tcp(dashboard.port.unwrap()),
            "PUT",
            "/api/models/config",
            Some(value.to_string().as_bytes()));
    let cfg = read("/api/models/config");
    assert_eq!(cfg["mode"], "rules_only");
    assert_eq!(cfg["configured"], false);
    assert_eq!(cfg["has_api_key"], false);
    assert!(cfg.get("api_key").is_none());
    assert_eq!(read("/api/status")["classifier"]["provider"], "rules_only");
    let (status, _, body) = put(
        json!({"mode":"vision_http","vision_url":"http://127.0.0.1:1/v1","vision_model":"moondream2","api_key":"private-test-key"}));
    assert_eq!(status, 200);
    assert!(!String::from_utf8_lossy(&body).contains("private-test-key"));
    let cfg = read("/api/models/config");
    assert_eq!(cfg["mode"], "vision_http");
    assert_eq!(cfg["configured"], true);
    assert_eq!(cfg["has_api_key"], true);
    assert!(cfg.get("api_key").is_none());
    assert!(
        !format!("{:?}", trackerd::classifier::load_model_config()).contains("private-test-key")
    );
    assert_eq!(read("/api/status")["classifier"]["provider"], "vision_http");
    let path = trackerd::classifier::model_config_path();
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let original = std::fs::read(&path).unwrap();
    let mut old_file = std::fs::File::open(&path).unwrap();
    let old_inode = old_file.metadata().unwrap().ino();
    // Roundtrip public settings and change one field; omitted API key survives.
    let mut changed = cfg;
    changed["vision_model"] = json!("smolvlm");
    assert_eq!(put(changed).0, 200);
    let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(saved["api_key"], "private-test-key");
    assert_eq!(saved["vision_model"], "smolvlm");
    assert_ne!(std::fs::metadata(&path).unwrap().ino(), old_inode);
    let mut old_bytes = vec![];
    old_file.read_to_end(&mut old_bytes).unwrap();
    assert_eq!(old_bytes, original);
    let before = std::fs::read(&path).unwrap();
    for invalid in [
        json!([]),
        json!({"mode":"arbitrary"}),
        json!({"timeout_seconds":301}),
        json!({"vision_command":"/bin/sh"}),
        json!({"vision_command":[3]}),
        json!({"api_key":"bad\r\nkey"}),
        json!({"vision_url":"http://example.com/v1"}),
        json!({"decider_url":"https://example.com"}),
        json!({"vision_url":"https://user:secret@example.com/v1"}),
        json!({"ocr_engine":"unknown"}),
        json!({"other":true}),
        json!({"api_url":"http://example.com/v1"}),
        json!({"api_url":"http://127.0.0.1@evil.example/v1"}),
        json!({"api_url":"http://[::1]evil.example/v1"}),
        json!({"api_provider":"unsupported"}),
        json!({"subscription_cli":"sh"}),
        json!({"prompt_template":"x".repeat(8193)}),
        json!({"schedule":{"interval_minutes":4}}),
        json!({"schedule":{"interval_minutes":1441}}),
        json!({"schedule":{"idle_only":"yes"}}),
        json!({"schedule":{"quiet_hours":{"start_hour":24,"end_hour":7}}}),
        json!({"schedule":{"quiet_hours":{"start_hour":22}}}),
        json!({"quick_decider_enabled":"yes"}),
    ] {
        assert_eq!(put(invalid).0, 400);
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
    assert!(std::fs::read_dir(path.parent().unwrap())
        .unwrap()
        .all(|p| !p.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
    let started = std::time::Instant::now();
    let detected = read("/api/models/detect");
    assert!(started.elapsed() < std::time::Duration::from_secs(3));
    assert!(detected["models"].is_array());
    assert!(detected.get("decision_router_url").is_some());
    assert_eq!(detected["subscription_clis"].as_array().unwrap().len(), 3);
    let hardware = read("/api/models/hardware");
    assert!(hardware["hardware"]["cpu_cores"].as_u64().unwrap() > 0);
    assert!(hardware["hardware"]["ram_mb"].is_u64());
    assert_eq!(hardware["catalogue"].as_array().unwrap().len(), 8);
    assert!(hardware.get("recommended_id").is_some());
    assert_eq!(read("/api/models/download")["status"], "idle");
    for value in [json!({"provider":"other","model":"moondream:latest"}), json!({"provider":"ollama","model":"unsafe name"})] {
        assert_eq!(
            request(Target::Tcp(dashboard.port.unwrap()), "POST", "/api/models/download", Some(value.to_string().as_bytes())).0,
            400
        );
    }
    assert_eq!(put(json!({"mode":"api","api_provider":"openai","api_url":"https://api.example.test/v1","api_model":"fixture-model",
        "prompt_template":"Fixture prompt","schedule":{"interval_minutes":30,"idle_only":true,"quiet_hours":{"start_hour":22,"end_hour":7}},"quick_decider_enabled":true})).0,200);
    let extended = read("/api/models/config");
    assert_eq!(extended["api_model"], "fixture-model");
    assert_eq!(extended["prompt_template"], "Fixture prompt");
    assert_eq!(extended["schedule"]["interval_minutes"], 30);
    assert_eq!(extended["schedule"]["idle_only"], true);
    assert_eq!(extended["has_api_key"], true);
    assert!(!extended.to_string().contains("private-test-key"));
    assert_eq!(put(extended).0, 200);
    for value in [
        json!({"mode":"subscription","subscription_cli":"claude"}),
        json!({"mode":"local"}),
        json!({"mode":"auto"}),
        json!({"mode":"decision_router","decider_url":"http://127.0.0.1:8100"}),
    ] {
        assert_eq!(put(value).0, 200);
    }
    assert!(!detected.to_string().contains("private-test-key"));
    assert_eq!(put(json!({"api_key":null})).0, 200);
    assert_eq!(read("/api/models/config")["has_api_key"], false);
}

#[test]
fn goals_and_rule_replacement_clear_finished_day_cache_and_retry_requests_bypass_schedule() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let store = ContextStore::open(&database).unwrap();
    let dashboard = tcp(&database, dir.path());
    let port = dashboard.port.unwrap();
    let seed = || {
        store.connection.execute("INSERT INTO period_day_cache(day,updated_at_ms,summary_json) VALUES('2026-10-25',1,'{}')", []).unwrap();
    };
    let count = || store.connection.query_row("SELECT count(*) FROM period_day_cache", [], |r| r.get::<_, i64>(0)).unwrap();
    seed();
    let plan = json!({"day":"2026-10-25","focusTargetMinutes":240,"distractionLimitMinutes":45});
    assert_eq!(request(Target::Tcp(port), "PUT", "/api/goals", Some(plan.to_string().as_bytes())).0, 200);
    assert_eq!(count(), 0);
    seed();
    assert_eq!(request(Target::Tcp(port), "PUT", "/api/rules", Some(b"[]")).0, 200);
    assert_eq!(count(), 0);
    assert_eq!(
        request(
            Target::Tcp(port),
            "POST",
            "/api/classification/retry",
            Some(br#"{"start":"2026-10-25T00:00:00Z","end":"2026-10-26T00:00:00Z"}"#)
        )
        .0,
        200
    );
    assert!(store
        .connection
        .query_row("SELECT force_requested FROM classification_schedule WHERE id=1", [], |r| r.get::<_, bool>(0))
        .unwrap());
}

#[test]
fn test_storage_reports_live_database_screens_and_counts() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let screens = dir.path().join("screens");
    let mut store = ContextStore::open(&database).unwrap();
    store.add_observation(&obs("2026-10-29T10:00:00Z", "firefox", "One", "", "a")).unwrap();
    store.add_observation(&obs("2026-10-29T10:01:00Z", "firefox", "Two", "", "b")).unwrap();
    store
        .connection
        .execute(
            "INSERT INTO journal_entries(day,updated_at_ms,template_id) VALUES('2026-10-29',1,'daily-default')",
            [],
        )
        .unwrap();

    // Missing screenshot directory: zero, not an error.
    let dashboard = tcp(&database, &screens);
    let (status, _, body) = get(&dashboard, "/api/storage");
    assert_eq!(status, 200);
    let info: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(info["screenshots_bytes"], 0);
    assert_eq!(info["screenshots_count"], 0);
    assert_eq!(info["observations_count"], 2);
    assert_eq!(info["journal_entries_count"], 1);
    assert_eq!(info["retention_days"], trackerd::service::SCREENSHOT_RETENTION_DAYS);
    assert_eq!(info["max_screenshot_bytes"], trackerd::service::SCREENSHOT_MAX_BYTES);
    assert_eq!(info["data_dir"], dir.path().to_string_lossy().as_ref());
    assert_eq!(info["database_path"], database.to_string_lossy().as_ref());
    assert_eq!(info["screenshots_dir"], screens.to_string_lossy().as_ref());
    let main_len = std::fs::metadata(&database).unwrap().len();
    assert!(info["database_bytes"].as_u64().unwrap() >= main_len);

    // Direct files only: subdirectories and symlinks are not walked or counted.
    std::fs::create_dir_all(screens.join("nested")).unwrap();
    std::fs::write(screens.join("a.webp"), vec![0u8; 100]).unwrap();
    std::fs::write(screens.join("b.webp"), vec![0u8; 50]).unwrap();
    std::fs::write(screens.join("nested").join("c.webp"), vec![0u8; 1000]).unwrap();
    let outside = dir.path().join("outside.bin");
    std::fs::write(&outside, vec![0u8; 5000]).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, screens.join("link.webp")).unwrap();
    let (_, _, body) = get(&dashboard, "/api/storage");
    let info: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(info["screenshots_bytes"], 150);
    assert_eq!(info["screenshots_count"], 2);
    assert_eq!(info["screenshots_truncated"], false);
    assert_eq!(web::directory_usage(&dir.path().join("absent")), (0, 0, false));
}
