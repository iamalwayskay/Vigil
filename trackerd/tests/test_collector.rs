use trackerd::{
    collector::{linux_kde, linux_wayland, linux_x11, macos, stub::MockCollector, windows, ActiveWindow, ActivityCollector},
    store::ContextStore,
};
#[test]
fn unsupported_environment_does_not_invent_window_idle_or_lock() {
    let mut collector = MockCollector::default();
    assert_eq!(collector.name(), "unsupported");
    assert_eq!(collector.active_window().unwrap(), None);
    assert_eq!(collector.idle_ms().unwrap(), None);
    assert_eq!(collector.is_locked().unwrap(), None);
    collector.window = Some(ActiveWindow {
        app: "kate".into(),
        ..Default::default()
    });
    collector.idle = Some(180_000);
    collector.locked = Some(true);
    assert_eq!(collector.active_window().unwrap().unwrap().app, "kate");
    assert_eq!(collector.idle_ms().unwrap(), Some(180_000));
    assert_eq!(collector.is_locked().unwrap(), Some(true));
}
#[test]
fn platform_probe_parsing_preserves_unicode_and_unknown_states() {
    let w = linux_kde::parse_window(
        r#"{"app":"kate","title":"雪 — notes","pid":42,"focused_output":"DP-1","geometry":{"x":-1920,"y":0,"width":1920,"height":1080}}"#,
    )
    .unwrap();
    assert_eq!(w.title, "雪 — notes");
    assert_eq!(w.geometry, Some((-1920, 0, 1920, 1080)));
    assert!(linux_kde::parse_window("null").is_none());
    assert_eq!(linux_kde::parse_idle("(uint32 180,)"), Some(180_000));
    assert_eq!(linux_kde::parse_idle("unavailable"), None);
    assert_eq!(linux_kde::parse_locked("(false,)"), Some(false));
    assert_eq!(linux_kde::parse_locked("error"), None);
    assert_eq!(macos::parse_idle("  \"HIDIdleTime\" = 180123000000"), Some(180123));
    assert_eq!(macos::parse_idle("error"), None);
    assert_eq!(
        linux_x11::property_text("_NET_WM_NAME(UTF8_STRING) = \"A title\""),
        Some("A title".into())
    );
}
#[test]
fn logind_idle_distinguishes_active_idle_and_unavailable() {
    assert_eq!(
        linux_kde::parse_logind_idle("IdleHint=no\nIdleSinceHintMonotonic=0\n", 9_000_000),
        Some(0)
    );
    assert_eq!(
        linux_kde::parse_logind_idle("IdleHint=no\n", 9_000_000),
        Some(0)
    );
    assert_eq!(
        linux_kde::parse_logind_idle("IdleHint=yes\nIdleSinceHintMonotonic=1500000\n", 9_000_000),
        Some(7500)
    );
    assert_eq!(
        linux_kde::parse_logind_idle("IdleSinceHintMonotonic=9000001\nIdleHint=yes\n", 9_000_000),
        Some(0)
    );
    for malformed in [
        "",
        "error",
        "IdleHint=maybe",
        "IdleHint=yes",
        "IdleHint=yes\nIdleSinceHintMonotonic=0",
        "IdleHint=yes\nIdleSinceHintMonotonic=invalid",
        "IdleHint=yes\nIdleSinceHintMonotonic=-1",
        "IdleHint=yes\nIdleSinceHintMonotonic=18446744073709551616",
        "IdleSinceHintMonotonic=1000",
    ] {
        assert_eq!(
            linux_kde::parse_logind_idle(malformed, 9_000_000),
            None,
            "{malformed}"
        );
    }
}
#[test]
fn heartbeats_coalesce_only_identical_adjacent_observations_and_never_bridge_downtime() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let mut window = ActiveWindow {
        app: "kate".into(),
        title: "Project".into(),
        pid: Some(42),
        ..Default::default()
    };
    let id = store.upsert_window_heartbeat(1000, &window, 30_000).unwrap();
    assert_eq!(store.upsert_window_heartbeat(16_000, &window, 30_000).unwrap(), id);
    assert_eq!(store.upsert_window_heartbeat(31_000, &window, 30_000).unwrap(), id);
    window.title = "Other".into();
    assert_ne!(store.upsert_window_heartbeat(46_000, &window, 30_000).unwrap(), id);
    store.upsert_window_heartbeat(300_000, &window, 30_000).unwrap();
    let rows = store.window_events_in_range(0, 400_000).unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["duration_ms"], 30_000);
    assert_eq!(rows[2]["duration_ms"], 0);
    assert!(store.upsert_window_heartbeat(10_000, &window, 30_000).is_err());
    store.upsert_afk_heartbeat(1000, "not-afk", "native", 30_000).unwrap();
    store.upsert_afk_heartbeat(16_000, "not-afk", "native", 30_000).unwrap();
    store.upsert_afk_heartbeat(31_000, "afk", "native", 30_000).unwrap();
    assert_eq!(store.afk_events_in_range(10_000, 40_000).unwrap().len(), 2);
    assert!(store.upsert_afk_heartbeat(50_000, "unknown", "native", 30_000).is_err());
    assert_eq!(store.first_tracked_timestamp_ms().unwrap(), Some(1000));
    let mode: String = store.connection.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
    assert_eq!(mode, "wal");
    let cache: i64 = store.connection.query_row("PRAGMA cache_size", [], |r| r.get(0)).unwrap();
    assert_eq!(cache, -4000);
}
#[test]
fn browser_heartbeats_keep_distinct_browser_streams_separate() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    for (at, browser) in [(1000, "firefox"), (2000, "chrome"), (16_000, "firefox"), (17_000, "chrome")] {
        store
            .upsert_browser_heartbeat(at, browser, "https://example.com/", "example.com", "Docs", false, 30_000)
            .unwrap();
    }
    let rows = store.browser_events_in_range(0, 20_000).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["duration_ms"], 15_000);
    assert_eq!(rows[1]["duration_ms"], 15_000);
}
#[test]
fn native_loop_records_window_and_threshold_afk_without_a_legacy_server() {
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    let store = ContextStore::open(&dir.path().join("context.sqlite3")).unwrap();
    let policy = Arc::new(trackerd::capture_policy::CapturePolicy::new(&dir.path().join("policy.json")).unwrap());
    policy
        .update(&serde_json::json!({"mode":"running","screen":false,"input":false}))
        .unwrap();
    let screens = dir.path().join("screens");
    std::fs::create_dir(&screens).unwrap();
    let mut service = trackerd::service::Loop::new(store, policy.clone(), screens, String::new(), String::new());
    service.set_collector(Box::new(MockCollector {
        window: Some(ActiveWindow {
            app: "kate".into(),
            title: "Test".into(),
            ..Default::default()
        }),
        idle: Some(180_000),
        locked: Some(false),
    }));
    service.cycle(trackerd::service::monotonic()).unwrap();
    let rows = service.store.afk_events_in_range(0, i64::MAX).unwrap();
    assert_eq!(rows[0]["status"], "afk");
    assert_eq!(service.store.window_events_in_range(0, i64::MAX).unwrap().len(), 1);
    assert!(service.store.pending(10).unwrap().is_empty());
    policy
        .update(&serde_json::json!({"mode":"paused","screen":false,"input":false}))
        .unwrap();
    assert!(service.cycle(trackerd::service::monotonic()).unwrap());
    assert_eq!(service.store.window_events_in_range(0, i64::MAX).unwrap().len(), 1);
}

#[test]
fn windows_exe_names_come_from_the_image_path() {
    for (path, name) in [
        (r"C:\Program Files\Mozilla Firefox\firefox.exe", Some("firefox")),
        (r"C:\Windows\System32\NOTEPAD.EXE", Some("notepad")),
        (r"\\?\C:\Tools\Code.Exe", Some("code")),
        ("C:/msys64/usr/bin/bash.exe", Some("bash")),
        ("  D:\\Games\\Écran Noir.exe  ", Some("écran noir")),
        (r"C:\bin\tool", Some("tool")),
        (r"C:\bin\archive.exe.bak", Some("archive.exe.bak")),
        ("explorer.exe", Some("explorer")),
        (r"C:\dir\", None),
        (r"C:\dir\.exe", None),
        ("", None),
        ("   ", None),
    ] {
        assert_eq!(windows::exe_name_from_path(path).as_deref(), name, "{path}");
    }
}

#[test]
fn windows_gdi_pixels_become_an_opaque_rgba_png() {
    let mut pixels = vec![10, 20, 30, 0, 1, 2, 3, 77];
    windows::bgra_to_rgba(&mut pixels);
    assert_eq!(pixels, [30, 20, 10, 255, 3, 2, 1, 255]);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shot.png");
    windows::write_rgba_png(&path, 2, 1, &pixels).unwrap();
    let image = trackerd::imaging::decode_png(&path).unwrap();
    assert_eq!((image.width, image.height, image.bands), (2, 1, 4));
    assert_eq!(image.data, pixels);
    assert!(windows::write_rgba_png(&path, 3, 1, &pixels).is_err());
    assert!(windows::write_rgba_png(&path, 0, 0, &[]).is_err());
}

#[test]
fn macos_lock_state_reads_the_console_session() {
    let console = |entry: &str| format!(r#"+-o Root  <class IORegistryEntry>
    {{
      "IOConsoleUsers" = ({{"kCGSSessionOnConsoleKey"=Yes,"kCGSessionLoginDoneKey"=Yes{entry},"kCGSSessionUserNameKey"="alice"}})
    }}"#);
    assert_eq!(macos::parse_locked(&console(r#","CGSSessionScreenIsLocked"=Yes"#)), Some(true));
    assert_eq!(macos::parse_locked(&console(r#","CGSSessionScreenIsLocked"=No"#)), Some(false));
    assert_eq!(macos::parse_locked(&console("")), Some(false));
    assert_eq!(macos::parse_locked(r#""CGSSessionScreenIsLocked" = 1"#), Some(true));
    assert_eq!(macos::parse_locked(r#""CGSSessionScreenIsLocked" = 0"#), Some(false));
    assert_eq!(macos::parse_locked("<key>CGSSessionScreenIsLocked</key>\n\t<true/>"), Some(true));
    assert_eq!(macos::parse_locked("<key>CGSSessionScreenIsLocked</key>\n\t<false/>"), Some(false));
    assert_eq!(macos::parse_locked(r#""CGSSessionScreenIsLocked"=maybe"#), None);
    assert_eq!(macos::parse_locked("ioreg: no such entry"), None);
    assert_eq!(macos::parse_locked(""), None);
}

#[test]
fn hyprland_active_window_json_is_parsed_or_refused() {
    let text = r#"{"address":"0x55d5","mapped":true,"hidden":false,"at":[1928,52],"size":[1904,1096],
        "workspace":{"id":2,"name":"2"},"floating":false,"monitor":1,"class":"org.kde.dolphin",
        "title":"Téléchargements — Dolphin","initialClass":"org.kde.dolphin","pid":4242,"xwayland":false}"#;
    assert_eq!(
        linux_wayland::parse_hyprland_window(text),
        Some(ActiveWindow {
            app: "org.kde.dolphin".into(),
            title: "Téléchargements — Dolphin".into(),
            process_name: "org.kde.dolphin".into(),
            pid: Some(4242),
            focused_output: String::new(),
            geometry: Some((1928, 52, 1904, 1096)),
        })
    );
    let bare = linux_wayland::parse_hyprland_window(r#"{"class":"kitty","pid":-1,"at":[0]}"#).unwrap();
    assert_eq!((bare.app.as_str(), bare.title.as_str(), bare.pid, bare.geometry), ("kitty", "", None, None));
    assert_eq!(linux_wayland::parse_hyprland_window("{}"), None);
    assert_eq!(linux_wayland::parse_hyprland_window(r#"{"class":""}"#), None);
    assert_eq!(linux_wayland::parse_hyprland_window("Invalid"), None);
    assert_eq!(linux_wayland::parse_hyprland_window(""), None);
}

#[test]
fn sway_tree_finds_the_focused_view_and_its_output() {
    let tree = |focused_tiled: bool, focused_float: bool| {
        serde_json::json!({"id":1,"type":"root","name":"root","focused":false,"nodes":[
            {"id":2,"type":"output","name":"__i3","focused":false,"nodes":[]},
            {"id":3,"type":"output","name":"DP-2","focused":false,"nodes":[
                {"id":4,"type":"workspace","name":"1","focused":false,"nodes":[
                    {"id":5,"type":"con","name":"Vigil — Firefox","focused":focused_tiled,"app_id":"firefox","pid":77,
                     "rect":{"x":0,"y":30,"width":2560,"height":1410},"nodes":[]}
                ],"floating_nodes":[
                    {"id":6,"type":"floating_con","name":"Steam","focused":focused_float,"app_id":null,
                     "window_properties":{"class":"steam","title":"Steam"},"pid":88,
                     "rect":{"x":100,"y":100,"width":800,"height":600},"nodes":[]}
                ]}
            ]}
        ]})
        .to_string()
    };
    let tiled = linux_wayland::parse_sway_tree(&tree(true, false)).unwrap();
    assert_eq!(
        tiled,
        ActiveWindow {
            app: "firefox".into(),
            title: "Vigil — Firefox".into(),
            process_name: "firefox".into(),
            pid: Some(77),
            focused_output: "DP-2".into(),
            geometry: Some((0, 30, 2560, 1410)),
        }
    );
    let xwayland = linux_wayland::parse_sway_tree(&tree(false, true)).unwrap();
    assert_eq!((xwayland.app.as_str(), xwayland.title.as_str(), xwayland.pid), ("steam", "Steam", Some(88)));
    assert_eq!(xwayland.focused_output, "DP-2");
    assert_eq!(linux_wayland::parse_sway_tree(&tree(false, false)), None);
    // An empty focused workspace is not a window.
    let empty = r#"{"type":"root","nodes":[{"type":"output","name":"HDMI-A-1","nodes":[{"type":"workspace","name":"3","focused":true,"nodes":[]}]}]}"#;
    assert_eq!(linux_wayland::parse_sway_tree(empty), None);
    // A pathologically deep tree stops at the depth bound instead of overflowing.
    let nest = |levels: usize| {
        let mut tree = serde_json::json!({"type":"con","focused":true,"app_id":"deep"});
        for _ in 0..levels {
            tree = serde_json::json!({"type":"con","focused":false,"nodes":[tree]});
        }
        tree.to_string()
    };
    assert_eq!(linux_wayland::parse_sway_tree(&nest(linux_wayland::MAX_TREE_DEPTH)).unwrap().app, "deep");
    assert_eq!(linux_wayland::parse_sway_tree(&nest(linux_wayland::MAX_TREE_DEPTH + 1)), None);
    assert_eq!(linux_wayland::parse_sway_tree(&nest(500)), None);
    assert_eq!(linux_wayland::parse_sway_tree("not json"), None);
}
