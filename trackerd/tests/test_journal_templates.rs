//! Journal templates, typed custom values and the pre-template migration.
mod support;
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
use trackerd::{journal, store::ContextStore, web};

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
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}
fn ids(list: &Value) -> Vec<String> {
    list["templates"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap().to_string()).collect()
}
fn defaults(list: &Value, cadence: &str) -> Vec<String> {
    list["templates"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["cadence"] == cadence && t["is_default"] == true)
        .map(|t| t["id"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn old_journal_table_migrates_in_place_and_keeps_every_entry() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("context.sqlite3");
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE journal_entries (
                 day TEXT PRIMARY KEY, updated_at_ms INTEGER NOT NULL, mood INTEGER,
                 wins TEXT NOT NULL DEFAULT '', friction TEXT NOT NULL DEFAULT '',
                 tomorrow TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '');
                 INSERT INTO journal_entries VALUES('2026-11-30',5,4,'old wins','old friction','old tomorrow','old notes');",
            )
            .unwrap();
    }
    let store = ContextStore::open(&path).unwrap();
    let entry = journal::get(&store.connection, "2026-11-30", journal::DEFAULT_TEMPLATE).unwrap();
    assert_eq!(
        entry.value(),
        json!({"day":"2026-11-30","updated_at_ms":5,"mood":4,"wins":"old wins","friction":"old friction",
            "tomorrow":"old tomorrow","notes":"old notes","template_id":"daily-default","cadence":"daily","values":{}})
    );
    // The key is now (day, template_id): a weekly review on the same day is a second entry.
    journal::put(
        &store.connection,
        &json!({"day":"2026-11-30","mood":null,"wins":"week","friction":"","tomorrow":"","notes":"",
            "template_id":"weekly-default","values":{"score":8}}),
    )
    .unwrap();
    let all = journal::list(&store.connection, 100, "", None, None).unwrap();
    assert_eq!(all.len(), 2);
    let weekly = journal::list(&store.connection, 100, "", Some("weekly"), None).unwrap();
    assert_eq!((weekly.len(), weekly[0].cadence.as_str(), &weekly[0].values["score"]), (1, "weekly", &json!(8)));
    // Opening again is a no-op, and the migration is idempotent.
    drop(store);
    let store = ContextStore::open(&path).unwrap();
    assert_eq!(journal::list(&store.connection, 100, "", None, None).unwrap().len(), 2);
    let pk: Vec<(String, i64)> = store
        .connection
        .prepare("PRAGMA table_info(journal_entries)")
        .unwrap()
        .query_map([], |row| Ok((row.get(1)?, row.get(5)?)))
        .unwrap()
        .map(Result::unwrap)
        .filter(|(_, pk)| *pk > 0)
        .collect();
    assert_eq!(pk, vec![("day".into(), 1), ("template_id".into(), 2)]);
}

#[test]
fn templates_api_starts_with_three_starters_and_supports_crud_and_defaults() {
    let root = tempfile::tempdir().unwrap();
    let server = dashboard(root.path());
    let (status, list) = api(&server, "GET", "/api/journal/templates", None);
    assert_eq!(status, 200);
    assert_eq!(ids(&list), ["daily-default", "weekly-default", "monthly-default"]);
    let daily = &list["templates"][0];
    let kinds: Vec<_> = daily["fields"].as_array().unwrap().iter().map(|f| f["type"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["rating", "slider", "boolean", "select", "textarea", "textarea", "text", "textarea"]);
    assert_eq!(daily["fields"][0]["id"], "mood");
    assert_eq!(daily["fields"][1]["unit"], "%");
    // A read never writes: the store still has no saved template.
    let store = ContextStore::open(&root.path().join("context.sqlite3")).unwrap();
    let count = |store: &ContextStore| -> i64 {
        store.connection.query_row("SELECT COUNT(*) FROM journal_templates", [], |r| r.get(0)).unwrap()
    };
    assert_eq!(count(&store), 0);

    // A new custom template with every field type; the first write keeps the starters.
    let custom = json!({"id":"gym-log","name":"Gym log","cadence":"custom","description":"Lifts",
        "is_default":false,"fields":[
        {"id":"lift","label":"Main lift","type":"text","placeholder":"Squat"},
        {"id":"session","label":"Session","type":"textarea"},
        {"id":"weight","label":"Top set","type":"number","min":0,"max":400,"step":2.5,"unit":"kg"},
        {"id":"rpe","label":"Effort","type":"rating","min":1,"max":10},
        {"id":"pump","label":"Pump","type":"slider"},
        {"id":"pr","label":"New PR","type":"boolean","options":["ignored"]},
        {"id":"split","label":"Split","type":"select","options":["Push","Pull","Legs"]},
        {"id":"tags","label":"Tags","type":"multiselect","options":["Heavy","Light"]}]});
    let (status, list) = api(&server, "PUT", "/api/journal/templates", Some(&custom));
    assert_eq!(status, 200);
    assert_eq!(ids(&list), ["daily-default", "weekly-default", "monthly-default", "gym-log"]);
    assert_eq!(count(&store), 4);
    let saved = list["templates"].as_array().unwrap().iter().find(|t| t["id"] == "gym-log").unwrap();
    // Alone in its cadence, it becomes that cadence's default.
    assert_eq!(saved["is_default"], true);
    assert!(saved["updated_at_ms"].as_i64().unwrap() > 0);
    assert_eq!(saved["fields"][4], json!({"id":"pump","label":"Pump","type":"slider","placeholder":null,"min":0,"max":100,"step":1,"unit":null,"options":null}));
    assert_eq!(saved["fields"][5]["options"], Value::Null);
    assert_eq!(saved["fields"][2]["step"], 2.5);

    // A second daily template marked default takes over; the starter steps down.
    let mut second = custom.clone();
    second["id"] = json!("daily-short");
    second["name"] = json!("Short day");
    second["cadence"] = json!("daily");
    second["is_default"] = json!(true);
    let (_, list) = api(&server, "PUT", "/api/journal/templates", Some(&second));
    assert_eq!(defaults(&list, "daily"), ["daily-short"]);
    // Deleting the default promotes another template of the same cadence.
    let (status, list) = api(&server, "DELETE", "/api/journal/templates?id=daily-short", None);
    assert_eq!(status, 200);
    assert_eq!(defaults(&list, "daily"), ["daily-default"]);
    assert_eq!(api(&server, "DELETE", "/api/journal/templates?id=absent", None).0, 400);
    assert_eq!(api(&server, "DELETE", "/api/journal/templates?id=Bad%20Id", None).0, 400);

    // The last template cannot be deleted.
    for id in ["weekly-default", "monthly-default", "gym-log"] {
        assert_eq!(api(&server, "DELETE", &format!("/api/journal/templates?id={id}"), None).0, 200);
    }
    assert_eq!(api(&server, "DELETE", "/api/journal/templates?id=daily-default", None).0, 400);
    assert_eq!(ids(&api(&server, "GET", "/api/journal/templates", None).1), ["daily-default"]);

    // At most 50 templates.
    for n in 0..49 {
        let mut t = custom.clone();
        t["id"] = json!(format!("t{n}"));
        assert_eq!(api(&server, "PUT", "/api/journal/templates", Some(&t)).0, 200);
    }
    let mut over = custom.clone();
    over["id"] = json!("one-too-many");
    assert_eq!(api(&server, "PUT", "/api/journal/templates", Some(&over)).0, 400);
    // Updating an existing one at the limit still works.
    over["id"] = json!("t3");
    assert_eq!(api(&server, "PUT", "/api/journal/templates", Some(&over)).0, 200);
    server.shutdown();
}

#[test]
fn template_and_field_validation_is_bounded() {
    let base = json!({"id":"x","name":"X","cadence":"daily","fields":[{"id":"a","label":"A","type":"text"}]});
    assert!(journal::validate_template(&base).is_ok());
    let field = |f: Value| {
        let mut t = base.clone();
        t["fields"] = json!([f]);
        journal::validate_template(&t)
    };
    let bad_fields = [
        json!({"id":"a","label":"A","type":"colour"}),
        json!({"id":"A","label":"A","type":"text"}),
        json!({"id":"-a","label":"A","type":"text"}),
        json!({"id":"a","label":"  ","type":"text"}),
        json!({"id":"a","label":"a".repeat(81),"type":"text"}),
        json!({"id":"a","label":"A","type":"text","extra":1}),
        json!({"id":"a","label":"A","type":"select"}),
        json!({"id":"a","label":"A","type":"select","options":[]}),
        json!({"id":"a","label":"A","type":"select","options":["x","X"]}),
        json!({"id":"a","label":"A","type":"multiselect","options":(0..25).map(|n| n.to_string()).collect::<Vec<_>>()}),
        json!({"id":"a","label":"A","type":"rating","min":0,"max":11}),
        json!({"id":"a","label":"A","type":"rating","min":5,"max":5}),
        json!({"id":"a","label":"A","type":"slider","min":10,"max":10}),
        json!({"id":"a","label":"A","type":"slider","step":0}),
        json!({"id":"a","label":"A","type":"number","min":3,"max":2}),
        json!({"id":"a","label":"A","type":"text","placeholder":"p".repeat(201)}),
        json!({"id":"mood","label":"Mood","type":"slider"}),
        json!({"id":"mood","label":"Mood","type":"rating","min":1,"max":10}),
        json!({"id":"notes","label":"Notes","type":"number"}),
    ];
    for bad in bad_fields {
        assert!(field(bad.clone()).is_err(), "{bad}");
    }
    let mut duplicate = base.clone();
    duplicate["fields"] = json!([{"id":"a","label":"A","type":"text"},{"id":"a","label":"B","type":"text"}]);
    assert!(journal::validate_template(&duplicate).is_err());
    let mut too_many = base.clone();
    too_many["fields"] = json!((0..33).map(|n| json!({"id":format!("f{n}"),"label":"F","type":"text"})).collect::<Vec<_>>());
    assert!(journal::validate_template(&too_many).is_err());
    too_many["fields"].as_array_mut().unwrap().pop();
    assert!(journal::validate_template(&too_many).is_ok());
    for (key, value) in [
        ("fields", json!([])),
        ("cadence", json!("yearly")),
        ("name", json!("")),
        ("description", json!("d".repeat(501))),
        ("is_default", json!(1)),
        ("id", json!("has space")),
    ] {
        let mut bad = base.clone();
        bad[key] = value;
        assert!(journal::validate_template(&bad).is_err(), "{key}");
    }
}

#[test]
fn custom_values_are_validated_and_searchable() {
    let root = tempfile::tempdir().unwrap();
    let server = dashboard(root.path());
    let entry = |day: &str, template: &str, values: Value| {
        json!({"day":day,"mood":null,"wins":"","friction":"","tomorrow":"","notes":"","template_id":template,"values":values})
    };
    let good = entry(
        "2026-12-01",
        "daily-default",
        json!({"focus":75,"deep_work":true,"mode":"Flow","tags":["Écriture","Gym"],"empty":null,"ratio":0.5}),
    );
    let (status, saved) = api(&server, "PUT", "/api/journal", Some(&good));
    assert_eq!(status, 200);
    assert_eq!(saved["values"], good["values"]);
    assert_eq!(
        api(&server, "GET", "/api/journal?day=2026-12-01&template_id=daily-default", None).1["values"],
        good["values"]
    );
    // A write without `values` (the Overview check-in) keeps the stored custom values.
    let legacy = json!({"day":"2026-12-01","mood":2,"wins":"widget","friction":"","tomorrow":"","notes":""});
    let (status, kept) = api(&server, "PUT", "/api/journal", Some(&legacy));
    assert_eq!((status, &kept["values"], &kept["wins"], &kept["mood"]), (200, &good["values"], &json!("widget"), &json!(2)));
    // The template decides the cadence, whatever the caller sent.
    let mut weekly = entry("2026-11-30", "weekly-default", json!({"score":9,"theme":"Ship the planner"}));
    weekly["cadence"] = json!("daily");
    assert_eq!(api(&server, "PUT", "/api/journal", Some(&weekly)).1["cadence"], "weekly");
    assert_eq!(api(&server, "GET", "/api/journal?day=2026-11-29&template_id=weekly-default", None).1["cadence"], "weekly");
    assert_eq!(api(&server, "GET", "/api/journal?day=2026-11-29&template_id=Bad", None).0, 400);
    // An entry of an unknown template keeps the cadence it was sent with.
    let mut custom = entry("2026-11-29", "gone", json!({}));
    custom["cadence"] = json!("custom");
    assert_eq!(api(&server, "PUT", "/api/journal", Some(&custom)).1["cadence"], "custom");

    let search = |q: &str| {
        let (status, list) = api(&server, "GET", &format!("/api/journal/list?{q}"), None);
        assert_eq!(status, 200, "{q}");
        list["entries"].as_array().unwrap().iter().map(|e| format!("{}/{}", e["day"].as_str().unwrap(), e["template_id"].as_str().unwrap())).collect::<Vec<_>>()
    };
    assert_eq!(search("q=planner"), ["2026-11-30/weekly-default"]);
    assert_eq!(search("q=%C3%A9criture"), ["2026-12-01/daily-default"]);
    assert_eq!(search("q=flow"), ["2026-12-01/daily-default"]);
    assert_eq!(search("cadence=weekly"), ["2026-11-30/weekly-default"]);
    assert_eq!(search("template_id=gone"), ["2026-11-29/gone"]);
    assert_eq!(search("cadence=daily&q=planner"), Vec::<String>::new());
    assert_eq!(api(&server, "GET", "/api/journal/list?cadence=yearly", None).0, 400);
    assert_eq!(api(&server, "GET", "/api/journal/list?template_id=Bad%20Id", None).0, 400);

    let bad_values = [
        json!({"Bad":1}),
        json!({"wins":"legacy keys live in their own columns"}),
        json!({"mood":3}),
        json!({"nested":{"a":1}}),
        json!({"text":"x".repeat(16385)}),
        json!({"text":"nul\u{0}"}),
        json!({"list":[1,2]}),
        json!({"list":(0..25).map(|n| n.to_string()).collect::<Vec<_>>()}),
        json!({"list":["x".repeat(49)]}),
        json!({"huge":1e13}),
        Value::Object((0..65).map(|n| (format!("k{n}"), json!(1))).collect()),
        json!([]),
    ];
    for values in bad_values {
        assert_eq!(api(&server, "PUT", "/api/journal", Some(&entry("2026-12-02", "daily-default", values.clone()))).0, 400, "{values}");
    }
    let mut bad = entry("2026-12-02", "daily-default", json!({}));
    bad["cadence"] = json!("yearly");
    assert_eq!(api(&server, "PUT", "/api/journal", Some(&bad)).0, 400);
    bad["cadence"] = json!("daily");
    bad["template_id"] = json!("Has Space");
    assert_eq!(api(&server, "PUT", "/api/journal", Some(&bad)).0, 400);
    server.shutdown();
}

#[test]
fn journal_entries_delete_by_day_and_template() {
    let root = tempfile::tempdir().unwrap();
    let server = dashboard(root.path());
    let entry = |day: &str, template: &str| {
        json!({"day":day,"mood":3,"wins":"w","friction":"","tomorrow":"","notes":"","template_id":template})
    };
    assert_eq!(api(&server, "PUT", "/api/journal", Some(&entry("2026-12-01", "daily-default"))).0, 200);
    assert_eq!(api(&server, "PUT", "/api/journal", Some(&entry("2026-12-01", "weekly-default"))).0, 200);

    // Without template_id the daily template is removed; the weekly entry of that day stays.
    let (status, reply) = api(&server, "DELETE", "/api/journal?day=2026-12-01", None);
    assert_eq!(status, 200);
    assert_eq!(reply, json!({"deleted":true,"day":"2026-12-01","template_id":"daily-default"}));
    assert_eq!(api(&server, "GET", "/api/journal?day=2026-12-01", None).1["updated_at_ms"], 0);
    assert_eq!(api(&server, "GET", "/api/journal?day=2026-12-01&template_id=weekly-default", None).1["wins"], "w");
    // A second delete finds nothing.
    assert_eq!(api(&server, "DELETE", "/api/journal?day=2026-12-01", None).1["deleted"], false);
    let (status, reply) = api(&server, "DELETE", "/api/journal?day=2026-12-01&template_id=weekly-default", None);
    assert_eq!((status, &reply["deleted"], &reply["template_id"]), (200, &json!(true), &json!("weekly-default")));
    assert!(api(&server, "GET", "/api/journal/list", None).1["entries"].as_array().unwrap().is_empty());
    // Validation.
    assert_eq!(api(&server, "DELETE", "/api/journal", None).0, 400);
    assert_eq!(api(&server, "DELETE", "/api/journal?day=2026-13-01", None).0, 400);
    assert_eq!(api(&server, "DELETE", "/api/journal?day=2026-12-01&template_id=Bad%20Id", None).0, 400);
    server.shutdown();

    let store = ContextStore::open(&root.path().join("context.sqlite3")).unwrap();
    journal::put(&store.connection, &entry("2026-11-02", "daily-default")).unwrap();
    assert!(journal::delete(&store.connection, "2026-11-02", None).unwrap());
    assert!(!journal::delete(&store.connection, "2026-11-02", Some("daily-default")).unwrap());
    assert!(journal::delete(&store.connection, "bad", None).is_err());
    assert!(journal::delete(&store.connection, "2026-11-02", Some("")).is_err());
}
