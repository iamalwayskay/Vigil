//! Capture status for the tray: the fields the tray line, icon and pause item
//! read, projected from trackerd's source observations and capture policy.

use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaptureStatus {
    pub available: bool,
    pub state: String,
    pub recording: bool,
    pub paused: bool,
    /// Whether policy changes are supported. Availability is checked separately.
    pub writable: Option<bool>,
    pub pending: bool,
    /// True when the tracker's screenshot/OCR/input policy is the control.
    pub tracker_scope: bool,
}

impl CaptureStatus {
    pub fn unavailable() -> CaptureStatus {
        CaptureStatus {
            available: false,
            state: "unavailable".into(),
            recording: false,
            paused: false,
            writable: None,
            pending: false,
            tracker_scope: false,
        }
    }

    /// Human-readable status in the tray menu.
    pub fn tray_label(&self) -> &'static str {
        if !self.available {
            "unavailable"
        } else if self.state == "failed" {
            "failed"
        } else if self.recording {
            "recording"
        } else if self.paused {
            "paused"
        } else {
            "not recording"
        }
    }

    /// Port of `canPauseCapture` (the tray pause policy).
    pub fn can_pause(&self) -> bool {
        self.available
            && self.writable != Some(false)
            && !self.pending
            && matches!(self.state.as_str(), "starting" | "running" | "degraded")
    }
}

/// What the live streams say, before the tracker policy is applied.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LiveSignals {
    /// The window, idle and context streams are all fresh.
    pub required_fresh: bool,
    pub screen: bool,
    pub input: bool,
    pub window: bool,
    pub idle: bool,
    pub network: bool,
}

/// Only explicit recording observations count; a reachable socket alone does not.
pub fn status_signals(status: &Value) -> Option<LiveSignals> {
    if status.get("available").and_then(Value::as_bool) != Some(true) { return None; }
    let sources = status.get("sources")?.as_object()?;
    let recording = |key: &str| sources.get(key).is_some_and(|source|
        source.as_bool() == Some(true) || source.get("recording").and_then(Value::as_bool) == Some(true));
    Some(LiveSignals { required_fresh: recording("window") && recording("idle"),
        screen: recording("screen"), input: recording("input"), window: recording("window"),
        idle: recording("idle"), network: recording("browser") })
}

/// The tracker policy projection (`tracker-control.mjs` `project`).
/// `None` when the policy body is not a valid policy.
pub fn tracker_status(policy: &Value, live: &LiveSignals) -> Option<CaptureStatus> {
    const MODES: [&str; 3] = ["running", "paused", "stopped"];
    fn mode(v: &Value) -> Option<&str> {
        v.get("mode").and_then(Value::as_str).filter(|m| MODES.contains(m))
    }
    let flag = |v: &Value, key: &str| v.get(key).and_then(Value::as_bool);
    mode(policy)?;
    flag(policy, "screen")?;
    flag(policy, "input")?;
    let pending = flag(policy, "pending")?;
    if policy.get("scope").and_then(Value::as_str) != Some("screenshots_ocr_input") {
        return None;
    }
    let applied = policy.get("applied")?;
    let applied_mode = mode(applied)?;
    let applied_screen = flag(applied, "screen")?;
    let applied_input = flag(applied, "input")?;
    let active = applied_mode == "running";
    let recording = (active && applied_screen && live.screen)
        || (active && applied_input && live.input)
        || live.window
        || live.idle
        || live.network;
    let state = if pending {
        "pausing"
    } else if active {
        if live.required_fresh { "running" } else { "degraded" }
    } else {
        applied_mode
    };
    Some(CaptureStatus {
        available: true,
        state: state.into(),
        recording,
        paused: applied_mode == "paused",
        writable: Some(true),
        pending,
        tracker_scope: true,
    })
}

/// RFC 3339 timestamp to epoch milliseconds (`Date.parse` for the forms the
/// tracker and tracker write).
pub fn parse_timestamp_ms(text: &str) -> Option<i64> {
    let b = text.as_bytes();
    let num = |range: std::ops::Range<usize>| -> Option<i64> {
        let part = b.get(range)?;
        if part.is_empty() || !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ')
        || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let (year, month, day) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (hour, minute, second) = (num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month)
        || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let mut at = 19;
    let mut millis = 0;
    if b[at] == b'.' {
        let start = at + 1;
        at = start;
        while at < b.len() && b[at].is_ascii_digit() {
            at += 1;
        }
        if at == start {
            return None;
        }
        let digits = &text[start..at.min(start + 3)];
        millis = digits.parse::<i64>().ok()? * 10_i64.pow(3 - digits.len() as u32);
    }
    let offset_min = match b.get(at..)? {
        [b'Z' | b'z'] => 0,
        [sign @ (b'+' | b'-'), _, _, b':', _, _] => {
            let minutes = num(at + 1..at + 3)? * 60 + num(at + 4..at + 6)?;
            if *sign == b'+' { minutes } else { -minutes }
        }
        _ => return None,
    };
    let days = days_from_civil(year, month, day);
    Some(((days * 86_400 + hour * 3_600 + minute * 60 + second) - offset_min * 60) * 1_000 + millis)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Days since 1970-01-01 (Howard Hinnant's algorithm).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn status(state: &str) -> CaptureStatus {
        CaptureStatus { available: true, state: state.into(), recording: false, paused: false,
            writable: Some(true), pending: false, tracker_scope: true }
    }

    #[test]
    fn tray_label_order_matches_the_dashboard_tray() {
        assert_eq!(CaptureStatus::unavailable().tray_label(), "unavailable");
        assert_eq!(CaptureStatus { recording: true, ..status("failed") }.tray_label(), "failed");
        assert_eq!(CaptureStatus { recording: true, paused: true, ..status("running") }.tray_label(), "recording");
        assert_eq!(CaptureStatus { paused: true, ..status("paused") }.tray_label(), "paused");
        assert_eq!(status("stopped").tray_label(), "not recording");
    }

    #[test]
    fn pause_is_offered_only_for_a_writable_running_capture() {
        assert!(!CaptureStatus { writable: Some(false), recording: true, ..status("running") }.can_pause());
        assert!(CaptureStatus { recording: true, ..status("running") }.can_pause());
        assert!(CaptureStatus { writable: None, ..status("degraded") }.can_pause());
        assert!(!CaptureStatus { pending: true, ..status("running") }.can_pause());
        assert!(!status("paused").can_pause());
        assert!(!CaptureStatus::unavailable().can_pause());
    }

    #[test]
    fn timestamps_parse_like_date_parse() {
        assert_eq!(parse_timestamp_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_timestamp_ms("2026-11-21T18:34:32.905368Z"), Some(1_795_286_072_905));
        assert_eq!(parse_timestamp_ms("2026-11-21T18:40:47.013429502Z"), Some(1_795_286_447_013));
        assert_eq!(parse_timestamp_ms("2026-11-21T19:34:32+01:00"), Some(1_795_286_072_000));
        assert_eq!(parse_timestamp_ms("2026-02-30T00:00:00Z"), None);
        assert_eq!(parse_timestamp_ms("yesterday"), None);
    }

    fn policy(mode: &str) -> Value {
        json!({"mode": mode, "screen": true, "input": true, "pending": false,
            "scope": "screenshots_ocr_input", "applied": {"mode": mode, "screen": true, "input": true}})
    }
    #[test]
    fn explicit_live_sources_drive_recording() {
        let live = status_signals(&json!({"available": true, "sources": {
            "screen": {"recording": true}, "window": true, "idle": true, "input": false }})).unwrap();
        assert!(live.screen && live.required_fresh);
        let status = tracker_status(&policy("running"), &live).unwrap();
        assert!(status.recording && status.can_pause());
        assert_eq!(status.state, "running");
        let paused = tracker_status(&policy("paused"), &live).unwrap();
        assert!(paused.paused && paused.recording); // Window and idle are outside the media policy.
        assert!(!paused.can_pause());
    }
    #[test]
    fn missing_observations_never_imply_recording() {
        assert!(status_signals(&json!({"available": false, "sources": {}})).is_none());
        let live = status_signals(&json!({"available": true, "sources": {}})).unwrap();
        let status = tracker_status(&policy("running"), &live).unwrap();
        assert!(!status.recording);
        assert_eq!(status.state, "degraded");
    }
}
