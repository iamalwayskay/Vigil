//! API contracts and attribution/readback share one isolated catalogue.
mod support;
use jiff::{tz::TimeZone, Timestamp};
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::{path::Path, sync::Arc};
use trackerd::{
    classifier::{self, categories, ActivityInput, ModelConfig},
    store::{ContextStore, Decision, Observation},
    web,
};

fn dashboard(root: &Path) -> web::Dashboard {
    web::start_dashboard(
        web::WebConfig {
            database: root.join("context.sqlite3"),
            screen_root: root.join("screens"),
            asset_root: trackerd::config::asset_root(),
            activitywatch_base: "http://127.0.0.1:9".into(),
            dictation_database: None,
            policy: Arc::new(trackerd::capture_policy::CapturePolicy::new(&root.join("policy.json")).unwrap()),
        },
        web::Listen::Tcp(0),
    )
    .unwrap()
}
fn api(server: &web::Dashboard, method: &str, path: &str, payload: Option<&Value>) -> (u16, Value) {
    let body = payload.map(Value::to_string);
    let (status, _, bytes) = support::request(
        support::Target::Tcp(server.port.unwrap()),
        method,
        path,
        body.as_deref().map(str::as_bytes),
    );
    (status, serde_json::from_slice(&bytes).unwrap())
}
struct ConfigHome(Option<std::ffi::OsString>);
impl Drop for ConfigHome {
    fn drop(&mut self) {
        if let Some(value) = &self.0 {
            std::env::set_var("XDG_CONFIG_HOME", value);
        } else {
            std::env::remove_var("XDG_CONFIG_HOME");
        }
    }
}
fn sample(store: &mut ContextStore, stamp: &str, category: &str) -> i64 {
    let at = trackerd::pytime::parse_iso_micros(stamp).unwrap() / 1000;
    store
        .connection
        .execute(
            "INSERT INTO window_events(timestamp_ms,duration_ms,app,title) VALUES (?,60000,'test-app',?)",
            rusqlite::params![at, stamp],
        )
        .unwrap();
    store
        .connection
        .execute(
            "INSERT INTO afk_events(timestamp_ms,duration_ms,status) VALUES (?,60000,'not-afk')",
            [at],
        )
        .unwrap();
    let id = store
        .add_observation(&Observation {
            timestamp: stamp.into(),
            duration: 60.,
            app: "test-app".into(),
            title: stamp.into(),
            ..Default::default()
        })
        .unwrap();
    store
        .mark_classified(
            id,
            &Decision {
                category: vec![category.into()],
                category_confidence: 1.,
                same_task: false,
                same_task_confidence: 1.,
            },
            "decider",
        )
        .unwrap();
    id
}
#[test]
fn categories_api_persists_validates_and_drives_attribution_and_rollups() {
    // This is the only test in this binary that changes the configuration root.
    let root = tempfile::tempdir().unwrap();
    let _restore = ConfigHome(std::env::var_os("XDG_CONFIG_HOME"));
    std::env::set_var("XDG_CONFIG_HOME", root.path().join("config"));
    let mut store = ContextStore::open(&root.path().join("context.sqlite3")).unwrap();
    let server = dashboard(root.path());
    let (status, defaults) = api(&server, "GET", "/api/categories", None);
    assert_eq!(status, 200);
    assert_eq!(defaults["categories"].as_array().unwrap().len(), 5);
    assert!(!categories::categories_path().exists());
    let mut payload = defaults.clone();
    payload["categories"][0]["name"] = json!("Focused Set");
    payload["categories"][0]["color"] = json!("teal");
    payload["categories"][2]["name"] = json!("Gaming");
    payload["categories"][2]["kind"] = json!("distraction");
    payload["categories"].as_array_mut().unwrap().push(json!({"id":"study","name":"Study","kind":"focus","color":"rose","description":"Study textbooks and practise problems","daily_target_minutes":90}));
    payload["categories"].as_array_mut().unwrap().push(
        json!({"id":"trading","name":"Trading","kind":"neutral","color":"slate","description":"Markets","daily_target_minutes":null}),
    );
    assert_eq!(api(&server, "PUT", "/api/categories", Some(&payload)), (200, payload.clone()));
    let path = categories::categories_path();
    assert_eq!(path.parent().unwrap(), classifier::model_config_path().parent().unwrap());
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(categories::value(&categories::load_from(&path).unwrap()), payload);
    assert_eq!(api(&server, "GET", "/api/categories", None), (200, payload.clone()));
    assert_eq!(std::fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    let saved_bytes = std::fs::read(&path).unwrap();
    let boundary = json!({"categories":[{"id":"a".repeat(64),"name":"é".repeat(64),"kind":"neutral","color":"slate","description":"🦀".repeat(500),"daily_target_minutes":1440}]});
    assert!(categories::validate(&boundary).is_ok());
    let mut zero_target = boundary.clone();
    zero_target["categories"][0]["daily_target_minutes"] = json!(0);
    assert!(categories::validate(&zero_target).is_ok());
    let mut unknown_field = payload.clone();
    unknown_field["categories"][0]["extra"] = json!(true);
    assert_eq!(api(&server, "PUT", "/api/categories", Some(&unknown_field)).0, 400);
    let mut invalids = vec![
        json!({"categories":[]}),
        json!({"categories":vec![payload["categories"][0].clone();33]}),
        json!({"categories":payload["categories"],"extra":true}),
    ];
    for (field, value) in [
        ("id", json!("unclassified")),
        ("id", json!("Bad slug")),
        ("id", json!("a".repeat(65))),
        ("name", json!("Unclassified")),
        ("name", json!("  ")),
        ("name", json!(" Study ")),
        ("name", json!("n".repeat(65))),
        ("kind", json!("productive")),
        ("color", json!("red")),
        ("description", json!("x".repeat(501))),
        ("daily_target_minutes", json!(-1)),
        ("daily_target_minutes", json!(1441)),
        ("daily_target_minutes", json!(1.5)),
    ] {
        let mut bad = payload.clone();
        bad["categories"][0][field] = value;
        invalids.push(bad);
    }
    for field in ["id", "name", "kind", "color", "description", "daily_target_minutes"] {
        let mut bad = payload.clone();
        bad["categories"][0].as_object_mut().unwrap().remove(field);
        invalids.push(bad);
    }
    let mut duplicate_id = payload.clone();
    duplicate_id["categories"][1]["id"] = duplicate_id["categories"][0]["id"].clone();
    invalids.push(duplicate_id);
    let mut duplicate_name = payload.clone();
    duplicate_name["categories"][1]["name"] = json!("FOCUSED SET");
    invalids.push(duplicate_name);
    for bad in invalids {
        assert_eq!(api(&server, "PUT", "/api/categories", Some(&bad)).0, 400, "{bad}");
    }
    assert_eq!(std::fs::read(&path).unwrap(), saved_bytes);
    let prompt = classifier::api_client::attribution_prompt(&ModelConfig::default(), &ActivityInput::default());
    assert!(prompt.contains("Focused Set") && prompt.contains("Study textbooks"));
    let (choices, labels) = trackerd::core::category_choices(&json!([]));
    assert!(choices.iter().any(|(id, text)| id == "study" && text.contains("Study textbooks")));
    assert_eq!(trackerd::core::label_for(&labels, "study").unwrap(), &vec!["study".to_string()]);
    let decision = trackerd::core::parse_decision(
        &json!({"model":trackerd::core::DECIDER_MODEL,"answers":{
            "category":{"choice":"Study","probabilities":{"Study":0.95,"Unclassified":0.05}},
            "same_task":{"choice":"no","probabilities":{"no":1.0,"yes":0.0}}
        }}),
        &labels,
    )
    .unwrap();
    assert_eq!(decision.category, vec!["study"]);
    let image = root.path().join("image.png");
    std::fs::write(&image, b"\x89PNG\r\n\x1a\n").unwrap();
    let vision = classifier::vision::build_vision_payload(
        &ActivityInput {
            screenshot: Some(image),
            ..Default::default()
        },
        "test",
    )
    .unwrap();
    assert!(vision["messages"][0]["content"].as_str().unwrap().contains("Study textbooks"));
    for label in ["study", "Study", "STUDY"] {
        let decision = classifier::vision::parse_tag_decision(&json!({"category":[label],"confidence":1.}), "test").unwrap();
        assert_eq!(decision.category, vec!["study"]);
    }
    let rule = classifier::CategoryRule {
        match_app: Some("test-app".into()),
        category: vec!["Study".into()],
        ..Default::default()
    };
    assert_eq!(
        classifier::classify_with_rules(
            &ActivityInput {
                app: "test-app".into(),
                ..Default::default()
            },
            &[rule]
        )
        .unwrap()
        .category,
        vec!["study"]
    );
    let id = sample(&mut store, "2026-12-02T10:00:00Z", "Study");
    sample(&mut store, "2026-12-02T11:00:00Z", "Administration");
    sample(&mut store, "2026-12-02T12:00:00Z", "trading");
    sample(&mut store, "2026-12-02T13:00:00Z", "Focused work");
    sample(&mut store, "2026-12-02T14:00:00Z", "Communication");
    for (method, label) in [("POST", "Study"), ("PUT", "study")] {
        let correction = json!({"date":"2026-12-02","cardId":"1-0","category":label,"observationIds":[id]});
        assert_eq!(
            api(&server, method, "/api/corrections", Some(&correction)),
            (200, json!({"updated":1}))
        );
    }
    let stored: String = store
        .connection
        .query_row("SELECT category_json FROM observations WHERE id=?", [id], |r| r.get(0))
        .unwrap();
    assert_eq!(stored, "[\"study\"]");
    let bad = json!({"date":"2026-12-02","cardId":"1","category":"Not configured","observationIds":[id]});
    assert_eq!(api(&server, "POST", "/api/corrections", Some(&bad)).0, 400);
    let goals = root.path().join("goals.json");
    let now = "2026-12-03T12:00:00Z".parse::<Timestamp>().unwrap();
    let period = trackerd::period::read_period_at(
        &root.path().join("context.sqlite3"),
        &goals,
        "week",
        "2026-12-02",
        &TimeZone::UTC,
        now,
    )
    .unwrap();
    assert_eq!(period["totals"]["focusedMs"], 120_000);
    assert_eq!(period["totals"]["distractedMs"], 60_000);
    assert_eq!(period["totals"]["neutralMs"], 120_000);
    assert_eq!(period["focusTargetMs"], 570 * 60_000);
    assert!(period["totals"]["categories"]
        .as_array()
        .unwrap()
        .contains(&json!({"category":"study","activeMs":60000})));
    assert_eq!(period["days"][2]["hourlyFocusedMs"][10], 60_000);
    let day = web::NativeDayData::load_light(&store, now.as_millisecond() - 172_800_000, now.as_millisecond())
        .unwrap()
        .day(
            trackerd::pytime::millis("2026-12-02T00:00:00Z").unwrap(),
            trackerd::pytime::millis("2026-12-03T00:00:00Z").unwrap(),
        )
        .unwrap();
    assert_eq!(day["categories"]["study"], 60_000);
    assert_eq!(day["focusedMs"], 120_000);
    assert!(day["focusCategories"]
        .as_array()
        .unwrap()
        .contains(&json!({"name":"Study","durationMs":60000})));
    let epoch = trackerd::store::read_period_cache_epoch(&store.connection).unwrap();
    assert!(
        store
            .connection
            .query_row("SELECT COUNT(*) FROM period_day_cache", [], |r| r.get::<_, i64>(0))
            .unwrap()
            > 0
    );
    payload["categories"][5]["name"] = json!("Study renamed");
    payload["categories"][5]["kind"] = json!("neutral");
    assert_eq!(api(&server, "PUT", "/api/categories", Some(&payload)).0, 200);
    assert_eq!(
        store
            .connection
            .query_row("SELECT COUNT(*) FROM period_day_cache", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert!(trackerd::store::read_period_cache_epoch(&store.connection).unwrap() > epoch);
    let period = trackerd::period::read_period_at(
        &root.path().join("context.sqlite3"),
        &goals,
        "week",
        "2026-12-02",
        &TimeZone::UTC,
        now,
    )
    .unwrap();
    assert_eq!(period["totals"]["focusedMs"], 60_000);
    assert_eq!(period["totals"]["neutralMs"], 180_000);
    payload["categories"].as_array_mut().unwrap().remove(5);
    assert_eq!(api(&server, "PUT", "/api/categories", Some(&payload)).0, 200);
    let correction = json!({"date":"2026-12-02","cardId":"1","category":"study","observationIds":[id]});
    assert_eq!(api(&server, "PUT", "/api/corrections", Some(&correction)).0, 400);
    let events = vec![json!({"id":1,"timestamp":"2026-12-02T10:00:00Z","duration":60,"data":{"app":"code","title":"Project"}})];
    let contexts = vec![json!({"id":1,"timestamp":"2026-12-02T10:00:00Z","app":"code","title":"Project","category":["study"]})];
    let removed = trackerd::timeline::build_day(
        &events,
        &contexts,
        trackerd::pytime::millis("2026-12-02T10:00:00Z").unwrap(),
        trackerd::pytime::millis("2026-12-02T10:01:00Z").unwrap(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(removed["categories"]["unclassified"], 60_000);
    server.shutdown();
}

#[test]
fn journal_api_empty_defaults_upsert_search_order_limits_and_validation() {
    let root = tempfile::tempdir().unwrap();
    let server = dashboard(root.path());
    let empty = json!({"day":"2026-12-02","updated_at_ms":0,"mood":null,"wins":"","friction":"","tomorrow":"","notes":"",
        "template_id":"daily-default","cadence":"daily","values":{}});
    assert_eq!(api(&server, "GET", "/api/journal?day=2026-12-02", None), (200, empty.clone()));
    // A caller that only knows the original seven keys still writes the default daily entry.
    let legacy = json!({"day":"2026-11-01","mood":3,"wins":"legacy","friction":"","tomorrow":"","notes":""});
    let (status, saved) = api(&server, "PUT", "/api/journal", Some(&legacy));
    assert_eq!((status, &saved["template_id"], &saved["cadence"], &saved["values"]), (200, &json!("daily-default"), &json!("daily"), &json!({})));
    assert_eq!(api(&server, "GET", "/api/journal?day=2026-11-01", None).1["wins"], "legacy");
    for day in ["2026-02-29", "2026-13-01", "2026-12-2", "0000-01-01", ""] {
        assert_eq!(api(&server, "GET", &format!("/api/journal?day={day}"), None).0, 400);
    }
    let mut payload = empty.clone();
    payload["mood"] = json!(4);
    payload["wins"] = json!("Read RÜST 100%_");
    payload["notes"] = json!("x".repeat(16384));
    let (status, saved) = api(&server, "PUT", "/api/journal", Some(&payload));
    assert_eq!(status, 200);
    assert!(saved["updated_at_ms"].as_i64().unwrap() > 0);
    assert_eq!(saved["wins"], payload["wins"]);
    assert_eq!(api(&server, "GET", "/api/journal?day=2026-12-02", None), (200, saved));
    payload["wins"] = json!("Updated");
    payload["notes"] = json!("Search notes");
    payload["mood"] = Value::Null;
    assert_eq!(api(&server, "PUT", "/api/journal", Some(&payload)).0, 200);
    for (day, field, text) in [
        ("2026-11-30", "wins", "RÜST 100%_"),
        ("2026-12-01", "friction", "Search friction"),
        ("2026-12-03", "tomorrow", "SEARCH tomorrow"),
    ] {
        let mut entry = empty.clone();
        entry["day"] = json!(day);
        entry[field] = json!(text);
        assert_eq!(api(&server, "PUT", "/api/journal", Some(&entry)).0, 200);
    }
    let (status, list) = api(&server, "GET", "/api/journal/list", None);
    assert_eq!(status, 200);
    assert_eq!(list["entries"].as_array().unwrap().len(), 5);
    assert_eq!(list["entries"][0]["day"], "2026-12-03");
    for q in ["r%C3%BCst", "100%25_"] {
        assert_eq!(
            api(&server, "GET", &format!("/api/journal/list?q={q}"), None).1["entries"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    assert_eq!(
        api(&server, "GET", "/api/journal/list?q=search", None).1["entries"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(api(&server, "GET", "/api/journal/list?q=absent", None).1, json!({"entries":[]}));
    for limit in ["0", "-2", "1"] {
        assert_eq!(
            api(&server, "GET", &format!("/api/journal/list?limit={limit}"), None).1["entries"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    assert_eq!(
        api(&server, "GET", "/api/journal/list?limit=999", None).1["entries"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    let mut invalids = vec![];
    for mood in [json!(0), json!(6), json!(1.5), json!("4")] {
        let mut bad = empty.clone();
        bad["mood"] = mood;
        invalids.push(bad);
    }
    for field in ["wins", "friction", "tomorrow", "notes"] {
        for text in ["x".repeat(16385), "nul\0byte".into()] {
            let mut bad = empty.clone();
            bad[field] = json!(text);
            invalids.push(bad);
        }
        let mut bad = empty.clone();
        bad[field] = json!(3);
        invalids.push(bad);
    }
    for field in ["day", "mood", "wins", "friction", "tomorrow", "notes"] {
        let mut bad = empty.clone();
        bad.as_object_mut().unwrap().remove(field);
        invalids.push(bad);
    }
    let mut bad = empty.clone();
    bad["day"] = json!("2026-02-29");
    invalids.push(bad);
    for bad in invalids {
        assert_eq!(api(&server, "PUT", "/api/journal", Some(&bad)).0, 400);
    }
    // More than 400 matches exercise the upper bound, while omission uses 30.
    let store = ContextStore::open(&root.path().join("context.sqlite3")).unwrap();
    let mut day = "2023-01-01".parse::<jiff::civil::Date>().unwrap();
    for _ in 0..410 {
        store
            .connection
            .execute("INSERT INTO journal_entries(day,updated_at_ms) VALUES(?,0)", [day.to_string()])
            .unwrap();
        day = day.checked_add(jiff::Span::new().days(1)).unwrap();
    }
    assert_eq!(
        api(&server, "GET", "/api/journal/list?limit=999", None).1["entries"]
            .as_array()
            .unwrap()
            .len(),
        400
    );
    assert_eq!(
        api(&server, "GET", "/api/journal/list", None).1["entries"]
            .as_array()
            .unwrap()
            .len(),
        30
    );
    server.shutdown();
}
