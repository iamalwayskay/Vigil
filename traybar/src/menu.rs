//! The tray menu, tooltip and icon as plain data (ported from the old
//! `buildTrayMenu`, `refreshTray` in `electron/main.mjs`).

use crate::capture::CaptureStatus;
use crate::config::Profile;
use crate::guard::{remaining_label, GuardState};

pub const APP_NAME: &str = "Vigil";
pub const DURATIONS: [(&str, u32); 3] = [("25 min", 1500), ("1 hour", 3600), ("2 hours", 7200)];
pub const QUIT_LABEL: &str = "Quit tray (blocking keeps running)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    StartFocus { profile_id: String, duration_sec: u32 },
    PauseCapture,
    OpenWindow,
    Quit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    Submenu { label: String, items: Vec<Entry> },
    Item { label: String, enabled: bool, action: Option<Action> },
    Separator,
}

pub fn build_menu(profiles: &[Profile], capture: &CaptureStatus) -> Vec<Entry> {
    let mut menu: Vec<Entry> = profiles
        .iter()
        .map(|profile| Entry::Submenu {
            label: format!("Start {} {}", profile.emoji.as_deref().unwrap_or(""), profile.name)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
            items: DURATIONS
                .iter()
                .map(|(label, sec)| Entry::Item {
                    label: (*label).into(),
                    enabled: true,
                    action: Some(Action::StartFocus { profile_id: profile.id.clone(), duration_sec: *sec }),
                })
                .collect(),
        })
        .collect();
    let pause_label = if capture.tracker_scope {
        "Pause screenshots, OCR and input"
    } else {
        "Pause Vigil observation"
    };
    menu.extend([
        Entry::Separator,
        Entry::Item { label: format!("Vigil: {}", capture.tray_label()), enabled: false, action: None },
        Entry::Item { label: pause_label.into(), enabled: capture.can_pause(), action: Some(Action::PauseCapture) },
        Entry::Separator,
        Entry::Item { label: format!("Open {APP_NAME}"), enabled: true, action: Some(Action::OpenWindow) },
        Entry::Item { label: QUIT_LABEL.into(), enabled: true, action: Some(Action::Quit) },
    ]);
    menu
}

pub fn tooltip(state: &GuardState, capture: &CaptureStatus, now_ms: i64) -> String {
    format!("{APP_NAME} — {} — Vigil: {}", remaining_label(state, now_ms), capture.tray_label())
}

/// Icon file stem in the release's `app/assets` directory.
pub fn icon_name(state: &GuardState, capture: &CaptureStatus) -> &'static str {
    if state.active || capture.recording { "tray-active" } else { "tray-idle" }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(id: &str, name: &str, emoji: Option<&str>) -> Profile {
        Profile { id: id.into(), name: name.into(), emoji: emoji.map(Into::into) }
    }

    fn capture(recording: bool, paused: bool, state: &str) -> CaptureStatus {
        CaptureStatus { available: true, state: state.into(), recording, paused,
            writable: Some(true), pending: false, tracker_scope: true }
    }

    fn label(entry: &Entry) -> &str {
        match entry {
            Entry::Submenu { label, .. } | Entry::Item { label, .. } => label,
            Entry::Separator => "---",
        }
    }

    #[test]
    fn menu_has_one_start_submenu_per_focus_profile_with_three_durations() {
        let profiles = [profile("deep-work", "Deep Work", Some("🎯")), profile("read", "Reading", None),
            profile("admin", "Admin", Some(""))];
        let menu = build_menu(&profiles, &capture(true, false, "running"));
        let labels: Vec<_> = menu.iter().map(label).collect();
        assert_eq!(labels, ["Start 🎯 Deep Work", "Start Reading", "Start Admin", "---",
            "Vigil: recording", "Pause screenshots, OCR and input", "---", "Open Vigil", QUIT_LABEL]);
        let Entry::Submenu { items, .. } = &menu[1] else { panic!("profile entry is a submenu") };
        assert_eq!(items, &DURATIONS.iter().map(|(label, sec)| Entry::Item {
            label: (*label).into(), enabled: true,
            action: Some(Action::StartFocus { profile_id: "read".into(), duration_sec: *sec }),
        }).collect::<Vec<_>>());
    }

    #[test]
    fn menu_without_profiles_starts_at_the_status_line() {
        let menu = build_menu(&[], &CaptureStatus::unavailable());
        assert_eq!(menu[0], Entry::Separator);
        assert_eq!(menu[1], Entry::Item { label: "Vigil: unavailable".into(), enabled: false, action: None });
        assert_eq!(menu[2], Entry::Item { label: "Pause Vigil observation".into(), enabled: false,
            action: Some(Action::PauseCapture) });
        assert_eq!(menu[4], Entry::Item { label: "Open Vigil".into(), enabled: true, action: Some(Action::OpenWindow) });
        assert_eq!(menu[5], Entry::Item { label: QUIT_LABEL.into(), enabled: true, action: Some(Action::Quit) });
    }

    #[test]
    fn pause_item_follows_capture_writability() {
        let paused = build_menu(&[], &capture(false, true, "paused"));
        assert!(matches!(&paused[2], Entry::Item { enabled: false, .. }));
        let running = build_menu(&[], &capture(true, false, "running"));
        assert!(matches!(&running[2], Entry::Item { enabled: true, .. }));
    }

    const NOW: i64 = 10_000_000;

    #[test]
    fn tooltip_when_idle() {
        assert_eq!(tooltip(&GuardState::default(), &capture(false, false, "stopped"), NOW),
            "Vigil — idle — Vigil: not recording");
        assert_eq!(icon_name(&GuardState::default(), &capture(false, false, "stopped")), "tray-idle");
    }

    #[test]
    fn tooltip_when_focus_is_running() {
        let state = GuardState { active: true, ends_at: Some(NOW + 90 * 60_000), ..Default::default() };
        assert_eq!(tooltip(&state, &capture(true, false, "running"), NOW), "Vigil — 1h 30m left — Vigil: recording");
        assert_eq!(icon_name(&state, &capture(false, false, "stopped")), "tray-active");
    }

    #[test]
    fn tooltip_when_capture_is_paused() {
        assert_eq!(tooltip(&GuardState::default(), &capture(false, true, "paused"), NOW),
            "Vigil — idle — Vigil: paused");
        assert_eq!(icon_name(&GuardState::default(), &capture(true, false, "running")), "tray-active");
    }
}
