//! Port of tracker/tests/test_store.py.

use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;
use trackerd::store::{ContextStore, Decision, Observation};

fn store_in(dir: &tempfile::TempDir) -> ContextStore {
    ContextStore::open(&dir.path().join("context.sqlite3")).unwrap()
}

fn obs(timestamp: &str, duration: f64, app: &str, title: &str, ocr: &str, screenshot: &str, hash: &str) -> Observation {
    Observation {
        timestamp: timestamp.into(),
        duration,
        app: app.into(),
        title: title.into(),
        ocr_text: ocr.into(),
        screenshot: screenshot.into(),
        image_hash: hash.into(),
        ..Default::default()
    }
}

fn decision(category: &[&str], confidence: f64, same_task: bool, same_confidence: f64) -> Decision {
    Decision {
        category: category.iter().map(|s| s.to_string()).collect(),
        category_confidence: confidence,
        same_task,
        same_task_confidence: same_confidence,
    }
}

fn ids(rows: &[serde_json::Map<String, Value>]) -> Vec<i64> {
    rows.iter().map(|row| row["id"].as_i64().unwrap()).collect()
}

#[test]
fn test_integrity_gate_accepts_a_healthy_store() {
    let dir = tempfile::tempdir().unwrap();
    store_in(&dir).verify_integrity(1.0).unwrap();
}

#[test]
fn test_integrity_gate_rejects_foreign_key_violations() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(&dir);
    store
        .connection
        .execute_batch(
            "PRAGMA foreign_keys=OFF;
             CREATE TABLE parent(id INTEGER PRIMARY KEY);
             CREATE TABLE child(parent_id INTEGER REFERENCES parent(id));
             INSERT INTO child(parent_id) VALUES (42);",
        )
        .unwrap();
    let error = store.verify_integrity(1.0).unwrap_err();
    assert_eq!(error.kind, "DatabaseError");
    assert!(error.msg.contains("foreign key check failed"));
}

#[test]
fn test_integrity_gate_fails_closed_when_the_deadline_is_exhausted() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(&dir);
    for minute in 0..60 {
        store
            .connection
            .execute(
                "INSERT INTO observations(timestamp,duration,app,title,ocr_text,screenshot,image_hash) VALUES (?,?,?,?,?,?,?)",
                rusqlite::params![
                    format!("2026-10-29T00:{minute:02}:00Z"),
                    1,
                    "kate",
                    "Work",
                    "",
                    "",
                    minute.to_string()
                ],
            )
            .unwrap();
    }
    let error = store.verify_integrity(0.0).unwrap_err();
    assert_eq!(error.kind, "DatabaseError");
    assert!(error.msg.contains("deadline"));
}

#[test]
fn test_calendar_range_queries_use_timestamp_index() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(&dir);
    let mut statement = store
        .connection
        .prepare("EXPLAIN QUERY PLAN SELECT * FROM observations WHERE timestamp >= ? AND timestamp < ? ORDER BY id DESC LIMIT ?")
        .unwrap();
    let details: Vec<String> = statement
        .query_map(rusqlite::params!["2026-10-28T00:00:00Z", "2026-10-29T00:00:00Z", 2000], |row| {
            row.get::<_, String>(3)
        })
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let detail = details.join(" ");
    assert!(detail.contains("USING INDEX observations_timestamp"), "{detail}");
    assert!(!detail.contains("SCAN observations"), "{detail}");
}

#[test]
fn test_observation_retains_foreground_ocr_and_media_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let columns = ContextStore::columns(&store.connection).unwrap();
    for name in [
        "foreground_ocr_text",
        "media_playing",
        "media_player",
        "media_title",
        "media_source",
    ] {
        assert!(columns.contains(name));
    }
    let row_id = store
        .add_observation(&Observation {
            foreground_ocr_text: "video player".into(),
            media_playing: true,
            media_player: "firefox.instance_1".into(),
            media_title: "A Film".into(),
            media_source: "mpris".into(),
            ..obs(
                "2026-10-28T12:00:00Z",
                15.0,
                "firefox",
                "A Film - YouTube",
                "both screens",
                "screen.webp",
                "a",
            )
        })
        .unwrap();
    let rows = store.pending(10).unwrap();
    let row = rows.iter().find(|row| row["id"] == json!(row_id)).unwrap();
    assert_eq!(row["foreground_ocr_text"], json!("video player"));
    assert!(trackerd::py::truthy(&row["media_playing"]));
    assert_eq!(row["media_source"], json!("mpris"));
}

#[test]
fn test_pending_observation_round_trip_and_classification() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let row_id = store
        .add_observation(&obs(
            "2026-10-15T20:00:00Z",
            15.0,
            "firefox-dev",
            "ActivityWatch",
            "Category Tree",
            "screens/one.png",
            "abc",
        ))
        .unwrap();
    assert_eq!(ids(&store.pending(10).unwrap()), vec![row_id]);
    store
        .mark_classified(row_id, &decision(&["Work", "Programming"], 0.91, false, 0.88), "decider")
        .unwrap();
    assert!(store.pending(10).unwrap().is_empty());
    let saved = store.latest_classified().unwrap().unwrap();
    assert_eq!(saved["category"], json!(["Work", "Programming"]));
    assert_eq!(saved["category_confidence"], json!(0.91));
    assert_eq!(saved["classification_source"], json!("decider"));
}

#[test]
fn test_manual_review_updates_only_the_named_observations() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let first = store
        .add_observation(&obs("2026-10-29T10:00:00Z", 15.0, "firefox", "Video", "", "", "a"))
        .unwrap();
    let second = store
        .add_observation(&obs("2026-10-29T10:01:00Z", 15.0, "kate", "Notes", "", "", "b"))
        .unwrap();
    assert_eq!(store.mark_reviewed(&[json!(first)], &["Distraction".into()]).unwrap(), 1);
    let read = |id: i64| -> (Option<String>, Option<String>) {
        store
            .connection
            .query_row(
                "SELECT category_json, classification_source FROM observations WHERE id = ?",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    };
    assert_eq!(read(first), (Some("[\"Distraction\"]".into()), Some("reviewed".into())));
    assert_eq!(read(second).0, None);
}

#[test]
fn test_pending_for_classification_balances_old_backlog_with_recent_activity() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let mut row_ids = Vec::new();
    for day in 1..7 {
        row_ids.push(
            store
                .add_observation(&obs(
                    &format!("2026-10-{day:02}T12:00:00Z"),
                    15.0,
                    "kate",
                    &format!("day-{day}.md"),
                    "Notes",
                    &format!("screens/{day}.webp"),
                    &day.to_string(),
                ))
                .unwrap(),
        );
    }
    let pending = store.pending_for_classification(4).unwrap();
    assert_eq!(ids(&pending), vec![row_ids[4], row_ids[5], row_ids[0], row_ids[1]]);
}

#[test]
fn test_missing_screenshot_references_are_cleared_without_losing_ocr() {
    let dir = tempfile::tempdir().unwrap();
    let screen_root = dir.path().join("screens");
    std::fs::create_dir(&screen_root).unwrap();
    let retained = screen_root.join("retained.webp");
    std::fs::write(&retained, b"image").unwrap();
    let mut store = store_in(&dir);
    let missing_id = store
        .add_observation(&obs(
            "2026-10-20T12:00:00Z",
            15.0,
            "firefox",
            "Missing",
            "Retained OCR",
            screen_root.join("deleted.webp").to_str().unwrap(),
            "a",
        ))
        .unwrap();
    let retained_id = store
        .add_observation(&obs(
            "2026-10-20T12:01:00Z",
            15.0,
            "firefox",
            "Retained",
            "Retained OCR",
            retained.to_str().unwrap(),
            "b",
        ))
        .unwrap();
    assert_eq!(store.clear_missing_screenshot_references().unwrap(), 1);
    let rows = store.pending(10).unwrap();
    let by_id = |id: i64| rows.iter().find(|row| row["id"] == json!(id)).unwrap().clone();
    assert_eq!(by_id(missing_id)["screenshot"], json!(""));
    assert_eq!(by_id(missing_id)["ocr_text"], json!("Retained OCR"));
    assert_eq!(by_id(retained_id)["screenshot"], json!(retained.to_str().unwrap()));
}

#[test]
fn test_screenshot_paths_returns_only_distinct_nonempty_references() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    for (index, screenshot) in ["", "screens/one.webp", "screens/one.webp", "screens/two.webp"].iter().enumerate() {
        store
            .add_observation(&obs(
                &format!("2026-10-29T00:00:0{index}Z"),
                1.0,
                "code",
                "Work",
                "",
                screenshot,
                &index.to_string(),
            ))
            .unwrap();
    }
    let expected: BTreeSet<PathBuf> = ["screens/one.webp", "screens/two.webp"].iter().map(PathBuf::from).collect();
    assert_eq!(store.screenshot_paths().unwrap(), expected);
}

#[test]
fn test_exact_recovered_title_decision_propagates_only_to_recovered_rows() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let mut recovered = Vec::new();
    for minute in 0..2 {
        recovered.push(
            store
                .add_observation(&Observation {
                    capture_source: "activitywatch-recovery".into(),
                    source_key: format!("activitywatch-window:{minute}"),
                    ..obs(
                        &format!("2026-10-20T12:0{minute}:00Z"),
                        30.0,
                        "discord",
                        "#project | Team - Discord",
                        "",
                        "",
                        "",
                    )
                })
                .unwrap(),
        );
    }
    let live = store
        .add_observation(&obs(
            "2026-10-20T12:02:00Z",
            15.0,
            "discord",
            "#project | Team - Discord",
            "Visible conversation",
            "live.webp",
            "x",
        ))
        .unwrap();
    store
        .mark_classified(recovered[0], &decision(&["Communication"], 0.91, false, 0.7), "decider")
        .unwrap();
    let propagated = store
        .propagate_recovery_classification(
            recovered[0],
            "discord",
            "#project | Team - Discord",
            &["Communication".into()],
            0.91,
            "decider",
        )
        .unwrap();
    assert_eq!(propagated, 1);
    assert_eq!(ids(&store.pending(10).unwrap()), vec![live]);
}

#[test]
fn test_title_only_history_reuses_exact_decision_but_live_foreground_ocr_does_not() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let mut rows = Vec::new();
    for (minute, desktop_ocr) in [(0, "other monitor project"), (1, "other monitor chat")] {
        rows.push(
            store
                .add_observation(&obs(
                    &format!("2026-10-27T12:0{minute}:00Z"),
                    15.0,
                    "firefox",
                    "A Film - YouTube",
                    desktop_ocr,
                    &format!("{minute}.webp"),
                    &minute.to_string(),
                ))
                .unwrap(),
        );
    }
    let live = store
        .add_observation(&Observation {
            foreground_ocr_text: "video player".into(),
            ..obs(
                "2026-10-28T12:02:00Z",
                15.0,
                "firefox",
                "A Film - YouTube",
                "both monitors",
                "live.webp",
                "live",
            )
        })
        .unwrap();
    let propagated = store
        .propagate_title_only_classification(rows[0], "firefox", "A Film - YouTube", &["Distraction".into()], 0.88, "decider")
        .unwrap();
    assert_eq!(propagated, 1);
    assert_eq!(ids(&store.pending(10).unwrap()), vec![rows[0], live]);
}

#[test]
fn test_latest_classified_uses_event_time_not_late_recovery_insert_order() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let current = store
        .add_observation(&obs(
            "2026-10-27T12:00:00Z",
            15.0,
            "kate",
            "today.py",
            "work",
            "today.webp",
            "today",
        ))
        .unwrap();
    let old_recovery = store
        .add_observation(&Observation {
            capture_source: "activitywatch-recovery".into(),
            source_key: "activitywatch-window:old".into(),
            ..obs("2026-10-20T12:00:00Z", 30.0, "firefox", "old", "", "", "")
        })
        .unwrap();
    for row_id in [current, old_recovery] {
        store
            .mark_classified(row_id, &decision(&["Focused work"], 0.8, false, 0.7), "decider")
            .unwrap();
    }
    assert_eq!(store.latest_classified().unwrap().unwrap()["id"], json!(current));
}

#[test]
fn test_duplicate_image_for_same_window_extends_observation() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let first = store
        .add_observation(&obs(
            "2026-10-15T20:00:00Z",
            15.0,
            "kate",
            "notes.md",
            "Notes",
            "screens/one.png",
            "same",
        ))
        .unwrap();
    let second = store
        .add_observation(&obs(
            "2026-10-15T20:00:15Z",
            15.0,
            "kate",
            "notes.md",
            "ignored duplicate",
            "screens/two.png",
            "same",
        ))
        .unwrap();
    assert_eq!(second, first);
    let saved = store.pending(10).unwrap().remove(0);
    assert_eq!(saved["duration"], json!(30.0));
    assert_eq!(saved["screenshot"], json!("screens/one.png"));
}

#[test]
fn test_published_observation_is_not_extended() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let first = store
        .add_observation(&obs(
            "2026-10-15T20:00:00Z",
            15.0,
            "kate",
            "notes.md",
            "Notes",
            "screens/one.webp",
            "same",
        ))
        .unwrap();
    store
        .mark_classified(first, &decision(&["Work"], 0.9, true, 0.8), "decider")
        .unwrap();
    store.mark_published(first).unwrap();
    let second = store
        .add_observation(&obs(
            "2026-10-15T20:00:15Z",
            15.0,
            "kate",
            "notes.md",
            "Notes",
            "screens/one.webp",
            "same",
        ))
        .unwrap();
    assert_ne!(second, first);
    assert_eq!(store.pending(10).unwrap()[0]["id"], json!(second));
}

#[test]
fn test_merged_observation_sums_input_pulses_and_keeps_focus_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let base = Observation {
        focused_output: "DP-2".into(),
        window_x: Some(0),
        window_y: Some(0),
        window_width: Some(1920),
        window_height: Some(1080),
        ..obs(
            "2026-10-20T14:00:00Z",
            15.0,
            "chatgpt",
            "ChatGPT",
            "Plan",
            "screens/one.webp",
            "same",
        )
    };
    let first = store
        .add_observation(&Observation {
            input_keys: 2,
            input_pointer_buttons: 1,
            input_pointer_motion: 4,
            input_scroll: 0,
            ..base.clone()
        })
        .unwrap();
    let second = store
        .add_observation(&Observation {
            timestamp: "2026-10-20T14:00:15Z".into(),
            screenshot: "screens/two.webp".into(),
            input_keys: 3,
            input_pointer_buttons: 0,
            input_pointer_motion: 6,
            input_scroll: 2,
            ..base
        })
        .unwrap();
    assert_eq!(second, first);
    let saved = store.pending(10).unwrap().remove(0);
    assert_eq!(saved["duration"], json!(30.0));
    assert_eq!(saved["focused_output"], json!("DP-2"));
    assert_eq!(saved["window_width"], json!(1920));
    assert_eq!(saved["input_keys"], json!(5));
    assert_eq!(saved["input_pointer_buttons"], json!(1));
    assert_eq!(saved["input_pointer_motion"], json!(10));
    assert_eq!(saved["input_scroll"], json!(2));
}

#[test]
fn test_system_intervals_are_a_durable_publish_outbox() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store_in(&dir);
    let row_id = store.add_system_interval("2026-10-20T01:00:00Z", 3600.0, "suspend").unwrap();
    let pending = store.unpublished_system_intervals(10).unwrap();
    assert_eq!(ids(&pending), vec![row_id]);
    assert_eq!(pending[0]["reason"], json!("suspend"));
    store.mark_system_interval_published(row_id).unwrap();
    assert!(store.unpublished_system_intervals(10).unwrap().is_empty());
}

#[test]
fn native_schema_is_additive_and_rules_round_trip_without_changing_old_tables() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&path).unwrap();
    let id = store
        .add_observation(&obs("2026-10-29T00:00:00Z", 15.0, "kate", "Project", "evidence", "", "hash"))
        .unwrap();
    store.add_system_interval("2026-10-29T00:00:00Z", 10.0, "screen-lock").unwrap();
    store
        .record_classification_failure_at(&[id], "Unavailable", "2026-10-29T00:00:01Z")
        .unwrap();
    let schemas = |connection: &rusqlite::Connection| -> Vec<(String, String)> {
        connection.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name IN ('observations','system_intervals','classification_tracking','classification_failures') ORDER BY name").unwrap()
            .query_map([],|r|Ok((r.get(0)?,r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    let before = schemas(&store.connection);
    store
        .connection
        .execute_batch("DROP TABLE window_events; DROP TABLE afk_events; DROP TABLE browser_events; DROP TABLE category_rules;")
        .unwrap();
    drop(store);
    let mut store = ContextStore::open(&path).unwrap();
    assert_eq!(schemas(&store.connection), before);
    assert_eq!(store.pending(10).unwrap().len(), 1);
    assert_eq!(store.unpublished_system_intervals(10).unwrap().len(), 1);
    assert_eq!(
        store.first_tracked_timestamp_ms().unwrap(),
        Some(trackerd::pytime::parse_iso_micros("2026-10-29T00:00:00Z").unwrap() / 1000)
    );
    let rule = store.upsert_rule(&json!({"match_app":"kate","category":["Focused work"]})).unwrap();
    store
        .upsert_rule(&json!({"id":rule,"match_app":"kate","category":["Personal"],"priority":1}))
        .unwrap();
    let rules = store.list_rules().unwrap();
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0]["category"], json!(["Personal"]));
    assert!(store.delete_rule(rule).unwrap());
    assert!(!store.delete_rule(rule).unwrap());
    assert!(store.list_rules().unwrap().is_empty());
    for index in ["window_events_ts", "afk_events_ts", "browser_events_ts"] {
        let exists: bool = store
            .connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name=?)",
                [index],
                |r| r.get(0),
            )
            .unwrap();
        assert!(exists);
    }
}

#[test]
fn period_cache_schema_is_additive_and_late_tracker_evidence_invalidates_finished_days() {
    use serde_json::json;
    let dir=tempfile::tempdir().unwrap();let mut store=ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let start=trackerd::pytime::parse_iso_micros("2026-10-25T00:00:00Z").unwrap()/1000;
    let seed=|store:&ContextStore|{
        for (day,from) in [("2026-10-25",start),("2026-10-27",start+2*86_400_000)] {
            store.connection.execute("INSERT OR REPLACE INTO period_day_cache(day,updated_at_ms,summary_json) VALUES(?,1,?)",rusqlite::params![day,json!({"from":from,"to":from+86_400_000}).to_string()]).unwrap();
        }
    };
    let remaining=|store:&ContextStore|store.connection.query_row("SELECT count(*) FROM period_day_cache",[],|r|r.get::<_,i64>(0)).unwrap();
    seed(&store);
    store.add_observation(&Observation {timestamp:"2026-10-25T12:00:00Z".into(),duration:15.0,app:"late-app".into(),..Default::default()}).unwrap();
    assert_eq!(remaining(&store),1);
    seed(&store);store.add_system_interval("2026-10-25T12:00:00Z",60.0,"locked").unwrap();assert_eq!(remaining(&store),1);
    seed(&store);store.upsert_afk_heartbeat(start+3_600_000,"afk","test",15_000).unwrap();assert_eq!(remaining(&store),1);
    seed(&store);store.upsert_afk_heartbeat(start+3_615_000,"afk","test",15_000).unwrap();assert_eq!(remaining(&store),1);
    let schema:Vec<String>=store.connection.prepare("PRAGMA table_info(period_day_cache)").unwrap().query_map([],|r|r.get(1)).unwrap().collect::<Result<_,_>>().unwrap();
    assert_eq!(schema,["day","updated_at_ms","summary_json"]);
}
