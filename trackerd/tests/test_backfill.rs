//! Port of tracker/tests/test_backfill.py.

use serde_json::{json, Value};
use trackerd::backfill::category_from_rules;

fn classes(value: Value) -> Vec<Value> {
    value.as_array().unwrap().clone()
}

#[test]
fn test_category_from_rules_uses_activitywatch_rules_before_fallback() {
    let rules = classes(json!([
        {"name": ["Media", "Video"], "rule": {"type": "regex", "regex": "YouTube"}},
        {"name": ["Work", "AI"], "rule": {"type": "regex", "regex": "ChatGPT"}},
    ]));
    assert_eq!(category_from_rules("firefox", "A lesson — YouTube", "", &rules), (vec!["Media".into(), "Video".into()], 0.72));
}

#[test]
fn test_category_from_rules_marks_unmatched_activity_as_uncategorized() {
    assert_eq!(category_from_rules("firefox", "A random page", "", &[]), (vec!["Uncategorized".into()], 0.35));
}

#[test]
fn test_category_from_rules_does_not_misread_a_video_mentioned_inside_discord() {
    let rules = classes(json!([
        {"name": ["Media", "Video"], "rule": {"type": "regex", "regex": "YouTube"}},
        {"name": ["Comms", "IM"], "rule": {"type": "regex", "regex": "Discord"}},
    ]));
    assert_eq!(
        category_from_rules("discord", "#general | Trenches - Discord", "Someone linked a YouTube video", &rules),
        (vec!["Comms".into(), "IM".into()], 0.72)
    );
}

#[test]
fn backfill_uses_learned_corrections_before_custom_and_builtin_rules() {
    use trackerd::store::{ContextStore,Observation};
    let dir=tempfile::tempdir().unwrap(); let path=dir.path().join("context.sqlite3");
    let mut store=ContextStore::open(&path).unwrap();
    store.add_observation(&Observation { timestamp:"2026-12-01T12:00:00Z".into(),app:"kate".into(),title:"notes".into(),..Default::default() }).unwrap();
    trackerd::classifier::rules::ensure_rules_table(&store.connection).unwrap();
    store.connection.execute("INSERT INTO category_rules (match_app, category_json, source, created_at) VALUES ('kate','[\"Learning\"]','learned','now')",[]).unwrap();
    let custom=classes(json!([{"name":["Custom"],"rule":{"type":"regex","regex":"kate"}}]));
    assert_eq!(trackerd::backfill::backfill(&path,&custom,false).unwrap(),(1,1));
    let category:String=store.connection.query_row("SELECT category_json FROM observations",[],|r|r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&category).unwrap(),json!(["Learning"]));
}
