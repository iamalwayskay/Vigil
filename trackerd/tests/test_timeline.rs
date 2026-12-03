//! Port of tracker/tests/test_timeline.py.

use serde_json::{json, Value};
use trackerd::timeline::build_day;

fn arr(value: Value) -> Vec<Value> {
    value.as_array().unwrap().clone()
}

fn day(events: Value, contexts: Value, start: i64, end: i64, afk: Option<Value>, browser: Option<Value>) -> Value {
    let afk = afk.map(arr);
    let browser = browser.map(arr);
    build_day(&arr(events), &arr(contexts), start, end, afk.as_deref(), browser.as_deref()).unwrap()
}

fn spans(day: &Value) -> Vec<(i64, i64)> {
    day["cards"].as_array().unwrap().iter().map(|c| (c["start"].as_i64().unwrap(), c["end"].as_i64().unwrap())).collect()
}

fn categories(day: &Value) -> Vec<String> {
    day["cards"].as_array().unwrap().iter().map(|c| c["category"].as_str().unwrap().to_string()).collect()
}

#[test]
fn test_build_day_keeps_bounded_browser_media_and_presence_provenance() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 60,
        "data": {"app": "firefox", "title": "YouTube — Firefox"}}]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:16:45Z", "duration": 15,
        "app": "firefox", "title": "YouTube — Firefox", "ocr_text": "video",
        "foreground_ocr_text": "Focused video title",
        "category": ["Personal"], "media_playing": true,
        "media_player": "firefox.instance_1", "media_title": "A Film",
        "media_source": "mpris", "focused_output": "DP-2"}]);
    let afk = json!([{"timestamp": "1970-01-01T00:16:40Z", "duration": 60,
        "data": {"status": "not-afk", "source": "media-playback"}}]);
    let browser = json!([{"id": 22, "timestamp": "1970-01-01T00:16:42Z", "duration": 50,
        "data": {"url": "https://www.youtube.com/watch?v=abc", "title": "A Film",
                 "audible": true, "incognito": false, "tabCount": 3, "ignored": "must not leak"}}]);
    let result = day(events, contexts, 1_000_000, 1_100_000, Some(afk), Some(browser));
    let card = &result["cards"][0];
    assert_eq!(card["browser"], json!({"url": "https://www.youtube.com/watch?v=abc", "domain": "www.youtube.com",
        "title": "A Film", "audible": true, "incognito": false, "tabCount": 3}));
    assert_eq!(card["media"], json!({"playing": true, "player": "firefox.instance_1", "title": "A Film", "source": "mpris"}));
    assert_eq!(card["presence"], json!([{"status": "not-afk", "source": "media-playback", "reason": null}]));
    assert_eq!(card["foregroundOcr"], json!("Focused video title"));
}

#[test]
fn test_build_day_merges_adjacent_window_events_and_joins_context_media() {
    let start = 1_000_000;
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30, "data": {"app": "chatgpt", "title": "ChatGPT"}},
        {"id": 2, "timestamp": "1970-01-01T00:17:10Z", "duration": 30, "data": {"app": "chatgpt", "title": "ChatGPT"}},
        {"id": 3, "timestamp": "1970-01-01T00:18:20Z", "duration": 20, "data": {"app": "discord", "title": "#general | Discord"}},
    ]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:16:45Z", "duration": 15,
        "app": "chatgpt", "title": "ChatGPT", "ocr_text": "working on code",
        "screenshot": "/screens/chat.webp", "category": ["Work", "Programming"]}]);
    let result = day(events, contexts, start, start + 200_000, None, None);
    assert_eq!(result["cards"].as_array().unwrap().len(), 2);
    assert_eq!(result["cards"][0]["durationMs"], json!(60_000));
    assert_eq!(result["cards"][0]["category"], json!("focused_work"));
    assert_eq!(result["cards"][0]["screenshot"], json!("/screens/chat.webp"));
    assert_eq!(result["cards"][1]["category"], json!("unclassified"));
    assert_eq!(result["totalMs"], json!(80_000));
}

#[test]
fn test_build_day_counts_overlapping_cards_once() {
    let start = 1_000_000;
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 100, "data": {"app": "code", "title": "project — main.py"}},
        {"id": 2, "timestamp": "1970-01-01T00:17:30Z", "duration": 100, "data": {"app": "discord", "title": "#general | Discord"}},
    ]);
    let result = day(events, json!([]), start, start + 200_000, None, None);
    let durations: Vec<i64> = result["cards"].as_array().unwrap().iter().map(|c| c["durationMs"].as_i64().unwrap()).collect();
    assert_eq!(durations, vec![100_000, 100_000]);
    assert_eq!(result["totalMs"], json!(150_000));
    let sum: i64 = result["categories"].as_object().unwrap().values().map(|v| v.as_i64().unwrap()).sum();
    assert_eq!(sum, 150_000);
    assert_eq!(result["totalMs"], result["coverage"]["observedMs"]);
}

#[test]
fn test_build_day_excludes_window_time_while_activitywatch_reports_afk() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 100,
        "data": {"app": "code", "title": "project — main.py"}}]);
    let afk = json!([
        {"timestamp": "1970-01-01T00:16:40Z", "duration": 100, "data": {"status": "not-afk"}},
        {"timestamp": "1970-01-01T00:17:10Z", "duration": 40, "data": {"status": "afk"}},
    ]);
    let result = day(events, json!([]), 1_000_000, 1_100_000, Some(afk), None);
    assert_eq!(result["totalMs"], json!(60_000));
    assert_eq!(spans(&result), vec![(1_000_000, 1_030_000), (1_070_000, 1_100_000)]);
}

#[test]
fn test_build_day_recovers_input_backed_time_after_afk_watcher_stalls() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 120,
        "data": {"app": "code", "title": "project — main.py"}}]);
    let afk = json!([
        {"timestamp": "1970-01-01T00:16:40Z", "duration": 30, "data": {"status": "not-afk"}},
        {"timestamp": "1970-01-01T00:18:20Z", "duration": 20, "data": {"status": "afk", "source": "lock-correction"}},
    ]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:17:50Z", "duration": 15,
        "app": "code", "title": "project — main.py", "ocr_text": "editing",
        "screenshot": "/screens/recovered.webp", "category": null,
        "input_keys": 3, "input_pointer_buttons": 0, "input_pointer_motion": 1, "input_scroll": 0}]);
    let result = day(events, contexts, 1_000_000, 1_120_000, Some(afk), None);
    assert_eq!(result["totalMs"], json!(45_000));
    assert_eq!(spans(&result), vec![(1_000_000, 1_030_000), (1_070_000, 1_085_000)]);
    assert_eq!(result["cards"][1]["screenshot"], json!("/screens/recovered.webp"));
}

#[test]
fn test_playing_foreground_media_overrides_input_afk_but_not_screen_lock() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 120,
        "data": {"app": "firefox", "title": "A Film - YouTube"}}]);
    let afk = json!([
        {"timestamp": "1970-01-01T00:16:40Z", "duration": 120, "data": {"status": "afk"}},
        {"timestamp": "1970-01-01T00:18:20Z", "duration": 20,
         "data": {"status": "afk", "source": "activitywatch-context", "reason": "screen-lock"}},
    ]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:17:10Z", "duration": 60,
        "app": "firefox", "title": "A Film - YouTube", "ocr_text": "",
        "screenshot": "/screens/video.webp", "category": ["Personal"],
        "media_playing": true, "media_source": "mpris"}]);
    let result = day(events, contexts, 1_000_000, 1_120_000, Some(afk), None);
    assert_eq!(result["totalMs"], json!(60_000));
    assert_eq!(spans(&result), vec![(1_030_000, 1_090_000)]);
}

#[test]
fn test_build_day_uses_the_same_high_confidence_defaults_as_activitywatch() {
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 10, "data": {"app": "dev.zed.Zed", "title": "project — main.py"}},
        {"id": 2, "timestamp": "1970-01-01T00:17:00Z", "duration": 10, "data": {"app": "org.kde.okular", "title": "document.pdf — Okular"}},
        {"id": 3, "timestamp": "1970-01-01T00:17:20Z", "duration": 10,
         "data": {"app": "firefox", "title": "Checkout · Mirieth — Firefox Developer Edition"}},
    ]);
    let result = day(events, json!([]), 1_000_000, 1_200_000, None, None);
    assert_eq!(categories(&result), vec!["focused_work", "focused_work", "administration"]);
}

#[test]
fn test_build_day_groups_contiguous_title_changes_into_one_application_session() {
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30, "data": {"app": "firefox", "title": "Video one — YouTube"}},
        {"id": 2, "timestamp": "1970-01-01T00:17:10Z", "duration": 30, "data": {"app": "firefox", "title": "Video two — YouTube"}},
    ]);
    let result = day(events, json!([]), 1_000_000, 1_100_000, None, None);
    assert_eq!(result["cards"].as_array().unwrap().len(), 1);
    assert_eq!(result["cards"][0]["durationMs"], json!(60_000));
    assert_eq!(result["cards"][0]["category"], json!("unclassified"));
}

#[test]
fn test_build_day_groups_unclassified_title_churn_inside_one_application_session() {
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 15, "data": {"app": "firefox", "title": "Project notes — Firefox"}},
        {"id": 2, "timestamp": "1970-01-01T00:16:55Z", "duration": 15, "data": {"app": "firefox", "title": "Issue tracker — Firefox"}},
    ]);
    let result = day(events, json!([]), 1_000_000, 1_100_000, None, None);
    assert_eq!(result["cards"].as_array().unwrap().len(), 1);
    assert_eq!(result["cards"][0]["durationMs"], json!(30_000));
}

#[test]
fn test_build_day_never_fills_a_gap_while_grouping_matching_activity() {
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 10, "data": {"app": "firefox", "title": "Project notes — Firefox"}},
        {"id": 2, "timestamp": "1970-01-01T00:16:55Z", "duration": 10, "data": {"app": "firefox", "title": "Issue tracker — Firefox"}},
    ]);
    let result = day(events, json!([]), 1_000_000, 1_100_000, None, None);
    let triples: Vec<(i64, i64, i64)> = result["cards"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| (c["start"].as_i64().unwrap(), c["end"].as_i64().unwrap(), c["durationMs"].as_i64().unwrap()))
        .collect();
    assert_eq!(triples, vec![(1_000_000, 1_010_000, 10_000), (1_015_000, 1_025_000, 10_000)]);
    assert_eq!(result["totalMs"], json!(20_000));
}

#[test]
fn test_build_day_reports_raw_window_coverage_and_exact_outage_gaps() {
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30, "data": {"app": "code", "title": "one.py"}},
        {"id": 2, "timestamp": "1970-01-01T00:17:30Z", "duration": 30, "data": {"app": "code", "title": "two.py"}},
    ]);
    let result = day(events, json!([]), 1_000_000, 1_100_000, None, None);
    assert_eq!(result["coverage"], json!({"status": "partial", "observedMs": 60_000, "gapMs": 40_000, "basisPoints": 6_000}));
    assert_eq!(result["gaps"], json!([
        {"start": 1_030_000, "end": 1_050_000, "durationMs": 20_000},
        {"start": 1_080_000, "end": 1_100_000, "durationMs": 20_000},
    ]));
}

#[test]
fn test_build_day_prefers_decider_category_and_marks_its_source() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30,
        "data": {"app": "firefox", "title": "YouTube — Firefox"}}]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:16:45Z", "duration": 15,
        "app": "firefox", "title": "YouTube — Firefox", "ocr_text": "course lesson",
        "screenshot": "/screens/course.webp", "category": ["Work", "Learning"],
        "category_confidence": 0.91, "classification_source": "decider", "same_task": true}]);
    let result = day(events, contexts, 1_000_000, 1_100_000, None, None);
    assert_eq!(result["cards"][0]["category"], json!("focused_work"));
    assert_eq!(result["cards"][0]["categorySource"], json!("decider"));
    assert_eq!(result["cards"][0]["categoryConfidence"], json!(0.91));
    assert_eq!(result["focusCategories"], json!([{"name": "Work / Learning", "durationMs": 30_000}]));
}

#[test]
fn test_build_day_keeps_focus_output_and_aggregate_input_as_evidence_only() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30,
        "data": {"app": "code", "title": "signals.py"}}]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:16:45Z", "duration": 15,
        "app": "code", "title": "signals.py", "ocr_text": "DesktopProbe",
        "screenshot": "/screens/code.webp", "category": ["Focused work"],
        "focused_output": "DP-2", "window_x": 0, "window_y": 0,
        "window_width": 1920, "window_height": 1080,
        "input_keys": 18, "input_pointer_buttons": 2, "input_pointer_motion": 44, "input_scroll": 3}]);
    let result = day(events, contexts, 1_000_000, 1_100_000, None, None);
    let card = &result["cards"][0];
    assert_eq!(card["focusedOutput"], json!("DP-2"));
    assert_eq!(card["windowGeometry"], json!({"x": 0, "y": 0, "width": 1920, "height": 1080}));
    assert_eq!(card["inputPulses"], json!({"keys": 18, "pointerButtons": 2, "pointerMotion": 44, "scroll": 3}));
    assert_eq!(result["totalMs"], json!(30_000));
}

#[test]
fn test_build_day_aggregates_attention_evidence_across_a_merged_session() {
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30, "data": {"app": "code", "title": "signals.py"}},
        {"id": 2, "timestamp": "1970-01-01T00:17:10Z", "duration": 30, "data": {"app": "code", "title": "signals.py"}},
    ]);
    let contexts = json!([
        {"id": 9, "timestamp": "1970-01-01T00:16:41Z", "duration": 15,
         "app": "code", "title": "signals.py", "ocr_text": "older",
         "screenshot": "/screens/older.webp", "category": ["Focused work"],
         "focused_output": "", "input_keys": 0, "input_pointer_buttons": 0,
         "input_pointer_motion": 0, "input_scroll": 0},
        {"id": 10, "timestamp": "1970-01-01T00:17:20Z", "duration": 15,
         "app": "code", "title": "signals.py", "ocr_text": "newer",
         "screenshot": "/screens/newer.webp", "category": ["Focused work"],
         "focused_output": "DP-2", "window_x": 0, "window_y": 0,
         "window_width": 1920, "window_height": 1080,
         "input_keys": 12, "input_pointer_buttons": 1, "input_pointer_motion": 22, "input_scroll": 2},
    ]);
    let result = day(events, contexts, 1_000_000, 1_100_000, None, None);
    let card = &result["cards"][0];
    assert_eq!(card["focusedOutput"], json!("DP-2"));
    assert_eq!(card["windowGeometry"], json!({"x": 0, "y": 0, "width": 1920, "height": 1080}));
    assert_eq!(card["inputPulses"], json!({"keys": 12, "pointerButtons": 1, "pointerMotion": 22, "scroll": 2}));
}

#[test]
fn test_persisted_decider_choice_is_used_and_ambiguous_apps_still_abstain() {
    let events = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 10, "data": {"app": "chatgpt", "title": "ChatGPT"}},
        {"id": 2, "timestamp": "1970-01-01T00:17:00Z", "duration": 10, "data": {"app": "discord", "title": "#general | Discord"}},
        {"id": 3, "timestamp": "1970-01-01T00:17:20Z", "duration": 10, "data": {"app": "firefox", "title": "Unclear video — YouTube"}},
    ]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:16:41Z", "duration": 10,
        "app": "chatgpt", "title": "ChatGPT", "ocr_text": "unrelated second monitor text",
        "screenshot": "/screens/all-displays.webp", "category": ["Work"],
        "category_confidence": 0.61, "classification_source": "decider"}]);
    let result = day(events, contexts, 1_000_000, 1_200_000, None, None);
    assert_eq!(categories(&result), vec!["focused_work", "unclassified", "unclassified"]);
    assert_eq!(result["cards"][0]["categorySource"], json!("decider"));
}

#[test]
fn test_explicit_uncategorized_evidence_is_not_overridden_by_an_app_guess() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 10, "data": {"app": "code", "title": "Untitled"}}]);
    let contexts = json!([{"id": 9, "timestamp": "1970-01-01T00:16:41Z", "duration": 10,
        "app": "code", "title": "Untitled", "ocr_text": "", "screenshot": null, "category": ["Uncategorized"],
        "category_confidence": 0.35, "classification_source": "rule"}]);
    let result = day(events, contexts, 1_000_000, 1_100_000, None, None);
    assert_eq!(result["cards"][0]["category"], json!("unclassified"));
}

#[test]
fn test_build_day_matches_context_to_the_same_window_title_before_nearest_app_row() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30,
        "data": {"app": "firefox-dev", "title": "Course — YouTube"}}]);
    let contexts = json!([
        {"id": 1, "timestamp": "1970-01-01T00:16:41Z", "duration": 15, "app": "firefox", "title": "Game — YouTube",
         "ocr_text": "", "screenshot": "/screens/game.webp", "category": ["Media", "Video"]},
        {"id": 2, "timestamp": "1970-01-01T00:16:50Z", "duration": 15, "app": "firefox", "title": "Course — YouTube",
         "ocr_text": "", "screenshot": "/screens/course.webp", "category": ["Work", "Learning"]},
    ]);
    let result = day(events, contexts, 1_000_000, 1_100_000, None, None);
    assert_eq!(result["cards"][0]["category"], json!("focused_work"));
    assert_eq!(result["cards"][0]["screenshot"], json!("/screens/course.webp"));
    assert_eq!(result["cards"][0]["observationIds"], json!([2]));
}

#[test]
fn test_build_day_keeps_manually_reviewed_learning_video_out_of_distraction() {
    let events = json!([{"id": 1, "timestamp": "1970-01-01T00:16:40Z", "duration": 30, "data": {"app": "firefox", "title": "Lesson — YouTube"}}]);
    let contexts = json!([{"id": 1, "timestamp": "1970-01-01T00:16:41Z", "duration": 15, "app": "firefox",
        "title": "Lesson — YouTube", "ocr_text": "", "screenshot": "/screens/lesson.webp", "category": ["Personal", "Learning"]}]);
    let result = day(events, contexts, 1_000_000, 1_100_000, None, None);
    assert_eq!(result["cards"][0]["category"], json!("personal"));
}
