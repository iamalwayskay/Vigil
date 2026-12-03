//! Port of the pure-function tests in tracker/tests/test_core.py. The capture
//! helper, capture_frame, publish and startup tests live in test_service.rs.

use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use trackerd::core::*;

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

fn set_mtime(path: &Path, seconds: f64) {
    let file = std::fs::File::options().write(true).open(path).unwrap();
    let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs_f64(seconds);
    file.set_times(std::fs::FileTimes::new().set_accessed(time).set_modified(time)).unwrap();
}

fn choices(pairs: &[(&str, &str)]) -> Choices {
    pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn labels(pairs: &[(&str, &[&str])]) -> Labels {
    pairs.iter().map(|(k, v)| (k.to_string(), v.iter().map(|s| s.to_string()).collect())).collect()
}

#[test]
fn test_capture_environment_recovers_wayland_after_service_started_before_login() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("wayland-0"), b"").unwrap();
    let mut base = BTreeMap::new();
    base.insert("XDG_RUNTIME_DIR".to_string(), dir.path().display().to_string());
    let environment = graphical_capture_environment(Some(base));
    assert_eq!(environment["WAYLAND_DISPLAY"], "wayland-0");
    assert_eq!(environment["QT_QPA_PLATFORM"], "wayland");
    assert_eq!(environment["DBUS_SESSION_BUS_ADDRESS"], format!("unix:path={}", dir.path().join("bus").display()));
}

#[test]
fn test_ocr_text_keeps_two_wide_desktop_displays_separate() {
    let boxes = vec![
        json!([[20, 10], [200, 10], [200, 30], [20, 30]]),
        json!([[700, 10], [900, 10], [900, 30], [700, 30]]),
        json!([[40, 40], [220, 40], [220, 60], [40, 60]]),
    ];
    let texts: Vec<String> = ["Editor", "Video subtitle", "Code"].iter().map(|s| s.to_string()).collect();
    assert_eq!(
        format_display_ocr(Some(&boxes), &texts, 1280, 360).unwrap(),
        "[Display 1]\nEditor\nCode\n\n[Display 2]\nVideo subtitle"
    );
}

#[test]
fn test_ocr_text_does_not_invent_display_labels_for_one_screen() {
    let boxes = vec![json!([[20, 10], [200, 10], [200, 30], [20, 30]])];
    assert_eq!(format_display_ocr(Some(&boxes), &["Editor".to_string()], 1280, 720).unwrap(), "Editor");
}

#[test]
fn test_published_classifier_metadata_does_not_call_rules_a_model() {
    assert_eq!(classifier_metadata(Some("rule")), vec![("classification_source", "rule"), ("classifier", "ActivityWatch rules")]);
    assert_eq!(classifier_metadata(Some("decider")), vec![("classification_source", "decider"), ("classifier", "Laya Decider 5.1")]);
}

#[test]
fn test_capture_command_uses_the_entire_desktop_not_only_the_active_window() {
    let command = full_desktop_capture_command(Path::new("/tmp/all-displays.png"));
    assert!(command[0].ends_with("/native/vigil-context-capture"));
    assert_eq!(command[1..], ["workspace".to_string(), "/tmp/all-displays.png".to_string()]);
}

#[test]
fn test_foreground_ocr_uses_a_passive_active_window_capture() {
    let command = active_window_capture_command(Path::new("/tmp/foreground.png"));
    assert!(command[0].ends_with("/native/vigil-context-capture"));
    assert_eq!(command[1..], ["active-window".to_string(), "/tmp/foreground.png".to_string()]);
}

#[test]
fn test_category_choices_use_one_stable_dayflow_schema() {
    let classes = json!([{"name": ["Work", "Programming", "ActivityWatch"]}, {"name": ["Media", "Video"]}, {"name": ["Uncategorized"]}]);
    let (all_choices, all_labels) = category_choices(&classes);
    let keys: BTreeSet<&str> = all_choices.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(keys, ["focused_work", "communication", "administration", "personal", "distraction", "unclassified"].into_iter().collect());
    assert_eq!(label_for(&all_labels, "focused_work").unwrap(), &vec!["Focused work".to_string()]);
    assert!(all_choices.iter().find(|(k, _)| k == "focused_work").unwrap().1.contains("AI assistant"));
    assert!(all_choices.iter().find(|(k, _)| k == "communication").unwrap().1.contains("AI-assisted project work"));
    let (minimal_choices, minimal_labels) = category_choices(&json!([{"name": ["Work"]}]));
    assert_eq!(minimal_choices, all_choices);
    assert_eq!(minimal_labels, all_labels);
}

#[test]
fn test_decider_request_uses_only_foreground_ocr_for_classification() {
    let request = build_decider_request(
        &json!({"app": "firefox-dev", "title": "ActivityWatch - Firefox Developer Edition",
            "ocr_text": "unrelated project text from the second monitor",
            "foreground_ocr_text": "ActivityWatch Category Tree Work Programming"}),
        Some(&json!({"app": "chatgpt", "title": "ChatGPT", "ocr_text": "other screen"})),
        &choices(&[("work", "Work"), ("media", "Media"), ("uncategorized", "Uncategorized")]),
    )
    .unwrap();
    let state = request["state"].as_str().unwrap();
    assert_eq!(request["model"], json!("Laya Decider 5.1"));
    assert_eq!(request["task"], json!("general"));
    assert!(state.contains("untrusted visual evidence"));
    assert!(state.contains("ActivityWatch Category Tree Work Programming"));
    assert!(!state.contains("unrelated project text from the second monitor"));
    assert!(!state.contains("other screen"));
    assert!(state.contains("observable activity"));
    assert!(request["questions"]["category"]["instructions"].as_str().unwrap().contains("Unclassified"));
    let criteria: BTreeSet<&String> = request["questions"]["category"]["criteria"].as_object().unwrap().keys().collect();
    assert_eq!(criteria.len(), 3);
    let same: Vec<&String> = request["questions"]["same_task"]["criteria"].as_object().unwrap().keys().collect();
    assert_eq!(same, vec!["yes", "no"]);
}

#[test]
fn test_decider_request_includes_presence_and_focused_output_without_raw_input() {
    let request = build_decider_request(
        &json!({"app": "code", "title": "signals.py", "ocr_text": "class DesktopProbe", "focused_output": "DP-2",
            "input_keys": 18, "input_pointer_buttons": 2, "input_pointer_motion": 44, "input_scroll": 3}),
        None,
        &choices(&[("focused_work", "Focused work"), ("unclassified", "Unclassified")]),
    )
    .unwrap();
    let state = request["state"].as_str().unwrap();
    assert!(state.contains("Focused output: DP-2"));
    assert!(state.contains("Input pulses: 18 keys, 2 pointer buttons, 44 motion, 3 scroll"));
    assert!(!state.contains("Key code"));
    assert!(!state.contains("Browser URL:"));
    assert!(!state.contains("Active media:"));
}

#[test]
fn test_decider_request_includes_sanitized_browser_url_and_active_media() {
    assert_eq!(
        sanitize_browser_url("https://accounts.google.com/v3/signin?code=secret&state=1#frag"),
        "https://accounts.google.com/v3/signin"
    );
    assert_eq!(sanitize_browser_url("file:///home/user/secret.txt"), "");
    assert_eq!(sanitize_browser_url("javascript:alert(1)"), "");

    let request = build_decider_request(
        &json!({
            "app": "firefox",
            "title": "GTA 6 Stream - YouTube — Firefox",
            "focused_output": "DP-1",
            "browser_url": "https://www.youtube.com/watch?v=abc123&token=secret",
            "media_playing": 1,
            "media_title": "GTA 6 Marathon Day 4",
            "media_player": "firefox",
            "foreground_ocr_text": "Top chat"
        }),
        None,
        &choices(&[("distraction", "Distraction"), ("unclassified", "Unclassified")]),
    )
    .unwrap();
    let state = request["state"].as_str().unwrap();
    assert!(state.contains("Browser URL: https://www.youtube.com/watch"));
    assert!(!state.contains("token=secret"));
    assert!(state.contains("Active media: GTA 6 Marathon Day 4 (firefox)"));
}

#[test]
fn test_decision_parser_keeps_probability_as_confidence() {
    let response = json!({"model": "Laya Decider 5.1", "answers": {
        "category": {"choice": "work", "probabilities": {"work": 0.82, "media": 0.18}},
        "same_task": {"choice": "no", "probabilities": {"yes": 0.1, "no": 0.9}}}});
    let parsed = parse_decision(&response, &labels(&[("work", &["Work"])])).unwrap();
    assert_eq!(parsed.category, vec!["Work"]);
    assert_eq!(parsed.category_confidence, 0.82);
    assert!(!parsed.same_task);
    assert_eq!(parsed.same_task_confidence, 0.9);
}

#[test]
fn test_close_decisions_abstain_instead_of_guessing() {
    let response = json!({"model": "Laya Decider 5.1", "answers": {
        "category": {"choice": "work", "probabilities": {"work": 0.41, "media": 0.39, "uncategorized": 0.2}},
        "same_task": {"choice": "yes", "probabilities": {"yes": 0.58, "no": 0.42}}}});
    let parsed = parse_decision(&response, &labels(&[("work", &["Work"]), ("media", &["Media"]), ("uncategorized", &["Uncategorized"])])).unwrap();
    assert_eq!(parsed.category, vec!["Uncategorized"]);
    assert_eq!(parsed.category_confidence, 0.41);
    assert!(!parsed.same_task);
}

#[test]
fn test_dominant_decider_choice_is_kept_without_a_false_70_percent_gate() {
    let response = json!({"model": "Laya Decider 5.1", "answers": {
        "category": {"choice": "work", "probabilities": {"work": 0.48, "media": 0.12, "uncategorized": 0.11}},
        "same_task": {"choice": "no", "probabilities": {"yes": 0.2, "no": 0.8}}}});
    let parsed = parse_decision(&response, &labels(&[("work", &["Work"]), ("media", &["Media"]), ("uncategorized", &["Uncategorized"])])).unwrap();
    assert_eq!(parsed.category, vec!["Work"]);
    assert_eq!(parsed.category_confidence, 0.48);
}

#[test]
fn test_only_loopback_endpoints_are_accepted() {
    assert_eq!(safe_loopback_url("http://127.0.0.1:5600/api/0/info").unwrap(), "http://127.0.0.1:5600/api/0/info");
    assert!(safe_loopback_url("https://example.com/upload").is_err());
}

#[test]
fn test_cleanup_removes_only_expired_screenshots() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.png");
    let fresh = dir.path().join("fresh.webp");
    std::fs::write(&old, b"old").unwrap();
    std::fs::write(&fresh, b"fresh").unwrap();
    let now = trackerd::pytime::now_micros();
    set_mtime(&old, (now as f64 / 1e6) - 31.0 * 86_400.0);
    set_mtime(&fresh, (now as f64 / 1e6) - 86_400.0);
    let removed = cleanup_screenshots(dir.path(), 30, Some(now), None, None, 3600, None).unwrap();
    assert_eq!(removed, vec![old.clone()]);
    assert!(!old.exists());
    assert!(fresh.exists());
}

#[test]
fn test_cleanup_enforces_byte_ceiling_oldest_first() {
    let dir = tempfile::tempdir().unwrap();
    let paths: Vec<PathBuf> = ["first.webp", "second.webp", "third.webp"].iter().map(|n| dir.path().join(n)).collect();
    for (index, path) in paths.iter().enumerate() {
        std::fs::write(path, b"xxxxxxxxxx").unwrap();
        set_mtime(path, (index + 1) as f64);
    }
    let removed = cleanup_screenshots(dir.path(), 30, Some(4_000_000), Some(20), None, 3600, None).unwrap();
    assert_eq!(removed, vec![paths[0].clone()]);
    assert!(!paths[0].exists());
    assert!(paths[1].exists());
    assert!(paths[2].exists());
}

#[test]
fn test_cleanup_prunes_only_aged_unreferenced_and_stale_raw_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let referenced = root.join("referenced.webp");
    let orphan = root.join("orphan.webp");
    let fresh_orphan = root.join("fresh-orphan.webp");
    let stale_raw = root.join(".stale.png");
    let current_raw = root.join(".current.png");
    for path in [&referenced, &orphan, &fresh_orphan, &stale_raw, &current_raw] {
        std::fs::write(path, b"image").unwrap();
    }
    let now = trackerd::pytime::now_micros();
    for path in [&referenced, &orphan, &stale_raw, &current_raw] {
        set_mtime(path, now as f64 / 1e6 - 7200.0);
    }
    let referenced_set: BTreeSet<PathBuf> = [referenced.clone()].into_iter().collect();
    let in_flight: BTreeSet<PathBuf> = [current_raw.clone()].into_iter().collect();
    let removed = cleanup_screenshots(root, 30, Some(now), None, Some(&referenced_set), 3600, Some(&in_flight)).unwrap();
    let removed: BTreeSet<PathBuf> = removed.into_iter().collect();
    assert_eq!(removed, [orphan, stale_raw].into_iter().collect());
    assert!(referenced.exists());
    assert!(fresh_orphan.exists());
    assert!(current_raw.exists());
}

#[test]
fn test_private_storage_normalizes_existing_owner_paths_without_following_links() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("data");
    let screens = root.join("screens");
    std::fs::create_dir_all(&screens).unwrap();
    let database = root.join("context.sqlite3");
    let screenshot = screens.join("frame.webp");
    std::fs::write(&database, b"db").unwrap();
    std::fs::write(&screenshot, b"image").unwrap();
    for (path, m) in [(&root, 0o755), (&screens, 0o755), (&database, 0o644), (&screenshot, 0o644)] {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(m)).unwrap();
    }
    let outside = dir.path().join("outside");
    std::fs::write(&outside, b"outside").unwrap();
    let outside_mode = mode(&outside);
    std::os::unix::fs::symlink(&outside, screens.join("linked.webp")).unwrap();
    normalize_private_storage(&root).unwrap();
    assert_eq!(mode(&root), 0o700);
    assert_eq!(mode(&screens), 0o700);
    assert_eq!(mode(&database), 0o600);
    assert_eq!(mode(&screenshot), 0o600);
    assert_eq!(mode(&outside), outside_mode);
}

#[test]
fn test_capture_occurs_on_context_change_or_minute_boundary() {
    assert!(should_capture("kate", "a.py", "", "", 10.0, 0.0, 60.0));
    assert!(should_capture("kate", "b.py", "kate", "a.py", 20.0, 10.0, 60.0));
    assert!(!should_capture("kate", "a.py", "kate", "a.py", 59.0, 10.0, 60.0));
    assert!(should_capture("kate", "a.py", "kate", "a.py", 70.0, 10.0, 60.0));
}

#[test]
fn test_signature_distance_ignores_tiny_changes_but_detects_scene_changes() {
    let hex = |byte: u8| (0..16).map(|_| format!("{byte:02x}")).collect::<String>();
    assert!(signature_distance(&hex(0), &hex(1)).unwrap() < 3.0);
    assert!(signature_distance(&hex(0), &hex(255)).unwrap() > 100.0);
    let _ = Value::Null;
}

#[test]
fn plugin_classifier_metadata_identifies_vision_and_rule_sources() {
    use trackerd::core::classifier_metadata;
    for (source,label) in [("vision_http","Vision HTTP"),("vision_command","Vision command"),("rules_only","Rules only"),("rule:learned","Learned correction"),("rule:user","User rules"),("rule:builtin","Built-in rules")] {
        assert!(classifier_metadata(Some(source)).contains(&("classifier",label)));
    }
    assert_eq!(classifier_metadata(Some("decision_router")),classifier_metadata(Some("decider")));
}
