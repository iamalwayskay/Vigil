//! Port of tracker/tests/test_signals.py.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};
use trackerd::py::PyErr;
use trackerd::signals::*;

fn set(values: &[u16]) -> BTreeSet<u16> {
    values.iter().copied().collect()
}

#[test]
fn test_media_probe_requires_playing_foreground_media() {
    let probe = MediaPlaybackProbe::new(Box::new(|command| {
        Ok(if command.iter().any(|a| a == "metadata") {
            "firefox.instance_1\tPlaying\tA Film Review\thttps://youtube.test/watch\nspotify\tPaused\tBackground song\tspotify:track:1".into()
        } else {
            String::new()
        })
    }));
    assert_eq!(
        probe.snapshot("firefox", "A Film Review - YouTube — Firefox").unwrap(),
        Media { media_playing: true, media_player: "firefox.instance_1".into(), media_title: "A Film Review".into(), media_source: "mpris".into() }
    );
    assert!(!probe.snapshot("firefox", "Project docs — Firefox").unwrap().media_playing);
}

#[test]
fn test_interaction_counter_keeps_only_aggregate_counts_and_drains() {
    let counter = InteractionCounter::default();
    counter.record("key", 1);
    counter.record("key", 1);
    counter.record("pointer_button", 1);
    counter.record("pointer_motion", 7);
    counter.record("scroll", 2);
    assert_eq!(counter.drain(), Pulses { keys: 2, pointer_buttons: 1, pointer_motion: 7, scroll: 2 });
    assert_eq!(counter.drain(), Pulses::default());
}

#[test]
fn test_device_classifier_rejects_virtual_devices_and_accepts_real_inputs() {
    assert!(classify_device_capabilities("ydotoold virtual device", &set(&[30, 272]), &set(&[0, 1])).is_empty());
    assert_eq!(classify_device_capabilities("USB keyboard", &set(&[30, 31, 32]), &set(&[])), ["keyboard"].into_iter().collect());
    assert_eq!(classify_device_capabilities("USB mouse", &set(&[272, 273]), &set(&[0, 1, 8])), ["pointer"].into_iter().collect());
    assert!(classify_device_capabilities("Power Button", &set(&[116]), &set(&[])).is_empty());
}

#[test]
fn test_desktop_probe_returns_unknown_instead_of_stopping_capture() {
    let probe = DesktopProbe::new(Box::new(|_| Err(PyErr::new("OSError", "D-Bus unavailable"))));
    assert_eq!(probe.snapshot().unwrap(), Desktop::default());
}

#[test]
fn test_desktop_probe_reads_lock_and_output_without_interactive_window_picker() {
    let calls: Arc<Mutex<Vec<Vec<String>>>> = Arc::new(Mutex::new(Vec::new()));
    let log = calls.clone();
    let probe = DesktopProbe::new(Box::new(move |command| {
        log.lock().unwrap().push(command.to_vec());
        if command.iter().any(|a| a.contains("GetActive")) {
            Ok("(true,)".into())
        } else if command.iter().any(|a| a.contains("activeOutputName")) {
            Ok("('DP-2',)".into())
        } else {
            Err(PyErr::new("StopIteration", ""))
        }
    }));
    assert_eq!(probe.snapshot().unwrap(), Desktop { locked: Some(true), focused_output: "DP-2".into(), ..Desktop::default() });
    assert!(!calls.lock().unwrap().iter().flatten().any(|a| a.contains("queryWindowInfo")));
}

fn interval(start: f64, duration: f64, reason: &'static str) -> SystemInterval {
    SystemInterval { start, duration, reason }
}

#[test]
fn test_lock_boundary_emits_one_afk_interval_on_unlock() {
    let mut tracker = SystemIntervalTracker::new(30.0);
    assert!(tracker.observe(100.0, 10.0, Some(false)).is_empty());
    assert!(tracker.observe(105.0, 15.0, Some(true)).is_empty());
    assert_eq!(tracker.observe(165.0, 75.0, Some(false)), vec![interval(105.0, 60.0, "screen-lock")]);
}

#[test]
fn test_suspend_gap_emits_only_the_time_missing_from_monotonic_clock() {
    let mut tracker = SystemIntervalTracker::new(30.0);
    tracker.observe(100.0, 10.0, Some(false));
    assert_eq!(tracker.observe(3705.0, 15.0, Some(false)), vec![interval(105.0, 3600.0, "suspend")]);
}

#[test]
fn test_slow_but_equal_clocks_do_not_create_a_suspend_interval() {
    let mut tracker = SystemIntervalTracker::new(30.0);
    tracker.observe(100.0, 10.0, Some(false));
    assert!(tracker.observe(145.0, 55.0, Some(false)).is_empty());
}
