//! Port of `signals.py`: aggregate input pulses, MPRIS playback, desktop lock
//! and output probes, and suspend/lock interval detection.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::proc;
use crate::py::{self, PyErr, PyResult};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Pulses {
    pub keys: i64,
    pub pointer_buttons: i64,
    pub pointer_motion: i64,
    pub scroll: i64,
}

/// Thread-safe interval counts; no input code, text, coordinate or time survives.
#[derive(Default)]
pub struct InteractionCounter {
    counts: Mutex<Pulses>,
}

impl InteractionCounter {
    pub fn record(&self, kind: &str, amount: i64) {
        if amount <= 0 {
            return;
        }
        let mut counts = self.counts.lock().unwrap_or_else(|p| p.into_inner());
        match kind {
            "key" => counts.keys += amount,
            "pointer_button" => counts.pointer_buttons += amount,
            "pointer_motion" => counts.pointer_motion += amount,
            "scroll" => counts.scroll += amount,
            _ => {}
        }
    }

    pub fn drain(&self) -> Pulses {
        std::mem::take(&mut *self.counts.lock().unwrap_or_else(|p| p.into_inner()))
    }
}

pub fn classify_device_capabilities(name: &str, key_codes: &BTreeSet<u16>, relative_codes: &BTreeSet<u16>) -> BTreeSet<&'static str> {
    let identity = py::lower(name);
    if ["virtual", "uinput", "ydotool"].iter().any(|marker| identity.contains(marker)) {
        return BTreeSet::new();
    }
    let mut kinds = BTreeSet::new();
    if key_codes.contains(&30) {
        kinds.insert("keyboard"); // KEY_A: filters power/media-only devices.
    }
    if relative_codes.contains(&0) && relative_codes.contains(&1) && key_codes.iter().any(|code| (272..=279).contains(code)) {
        kinds.insert("pointer");
    }
    kinds
}

#[cfg(target_os = "linux")]
const EV_KEY: u16 = 0x01;
#[cfg(target_os = "linux")]
const EV_REL: u16 = 0x02;
#[cfg(target_os = "linux")]
const REL_X: u16 = 0x00;
#[cfg(target_os = "linux")]
const REL_Y: u16 = 0x01;
#[cfg(target_os = "linux")]
const REL_HWHEEL: u16 = 0x06;
#[cfg(target_os = "linux")]
const REL_WHEEL: u16 = 0x08;

/// Physical input is read from evdev, which only Linux has. Elsewhere the
/// observer counts nothing and the input totals are reported unavailable.
pub const INPUT_PULSES_SUPPORTED: bool = cfg!(target_os = "linux");

/// Non-exclusive physical-input reader which retains aggregate counts only.
pub struct InputPulseObserver {
    pub counter: Arc<InteractionCounter>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl InputPulseObserver {
    pub fn new() -> Self {
        Self { counter: Arc::new(InteractionCounter::default()), stop: Arc::new(AtomicBool::new(false)), thread: None }
    }

    pub fn start(&mut self) {
        if self.thread.as_ref().map(|t| !t.is_finished()).unwrap_or(false) {
            return;
        }
        let (counter, stop) = (self.counter.clone(), self.stop.clone());
        self.thread = std::thread::Builder::new()
            .name("activity-input-pulse".into())
            .stack_size(128 * 1024)
            .spawn(move || run_observer(&counter, &stop))
            .ok();
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            // Python joins with a 3 s timeout; the loop wakes at least every 0.5 s.
            let deadline = Instant::now() + Duration::from_secs(3);
            while !thread.is_finished() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(50));
            }
            if thread.is_finished() {
                let _ = thread.join();
            }
        }
    }

    pub fn drain(&self) -> Pulses {
        self.counter.drain()
    }
}

impl Default for InputPulseObserver {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(target_os = "linux")]
struct Opened {
    path: String,
    device: evdev::raw_stream::RawDevice,
    keyboard: bool,
    pointer: bool,
}

#[cfg(target_os = "linux")]
fn input_paths() -> Vec<String> {
    let mut paths: Vec<String> = std::fs::read_dir("/dev/input")
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok())
                .filter_map(|entry| entry.file_name().into_string().ok())
                .filter(|name| name.starts_with("event"))
                .map(|name| format!("/dev/input/{name}"))
                .collect()
        })
        .unwrap_or_default();
    paths.sort();
    paths
}

/// The devices the observer would read: (path, name, kinds). None off Linux.
#[cfg(not(target_os = "linux"))]
pub fn classified_devices() -> Vec<(String, String, Vec<&'static str>)> {
    Vec::new()
}

/// The devices the observer would read: (path, name, kinds).
#[cfg(target_os = "linux")]
pub fn classified_devices() -> Vec<(String, String, Vec<&'static str>)> {
    let mut result = Vec::new();
    for path in input_paths() {
        let Ok(device) = evdev::raw_stream::RawDevice::open(&path) else {
            continue;
        };
        let keys: BTreeSet<u16> = device.supported_keys().map(|set| set.iter().map(|key| key.code()).collect()).unwrap_or_default();
        let relative: BTreeSet<u16> = device.supported_relative_axes().map(|set| set.iter().map(|axis| axis.0).collect()).unwrap_or_default();
        let name = device.name().unwrap_or("").to_string();
        let kinds = classify_device_capabilities(&name, &keys, &relative);
        if !kinds.is_empty() {
            result.push((path, name, kinds.into_iter().collect()));
        }
    }
    result
}

/// No evdev: the observer thread ends at once and the counts stay zero.
#[cfg(not(target_os = "linux"))]
fn run_observer(_: &InteractionCounter, _: &AtomicBool) {}

#[cfg(target_os = "linux")]
fn run_observer(counter: &InteractionCounter, stop: &AtomicBool) {
    let mut devices: Vec<Opened> = Vec::new();
    let mut last_scan: Option<Instant> = None;
    while !stop.load(Ordering::SeqCst) {
        if last_scan.map(|at| at.elapsed() >= Duration::from_secs(2)).unwrap_or(true) {
            for path in input_paths() {
                if devices.iter().any(|known| known.path == path) {
                    continue;
                }
                let Ok(device) = evdev::raw_stream::RawDevice::open(&path) else {
                    continue;
                };
                let keys: BTreeSet<u16> = device.supported_keys().map(|set| set.iter().map(|key| key.code()).collect()).unwrap_or_default();
                let relative: BTreeSet<u16> =
                    device.supported_relative_axes().map(|set| set.iter().map(|axis| axis.0).collect()).unwrap_or_default();
                let kinds = classify_device_capabilities(device.name().unwrap_or(""), &keys, &relative);
                if !kinds.is_empty() {
                    devices.push(Opened { path, device, keyboard: kinds.contains("keyboard"), pointer: kinds.contains("pointer") });
                }
            }
            last_scan = Some(Instant::now());
        }
        if devices.is_empty() {
            std::thread::sleep(Duration::from_millis(500));
            continue;
        }
        let mut fds: Vec<rustix::event::PollFd> =
            devices.iter().map(|opened| rustix::event::PollFd::new(&opened.device, rustix::event::PollFlags::IN)).collect();
        let timeout = rustix::event::Timespec { tv_sec: 0, tv_nsec: 500_000_000 };
        let ready: Vec<bool> = match rustix::event::poll(&mut fds, Some(&timeout)) {
            Ok(_) => fds.iter().map(|fd| !fd.revents().is_empty()).collect(),
            Err(_) => vec![false; devices.len()],
        };
        drop(fds);
        let mut failed = Vec::new();
        for (index, opened) in devices.iter_mut().enumerate() {
            if !ready[index] {
                continue;
            }
            let (keyboard, pointer) = (opened.keyboard, opened.pointer);
            match opened.device.fetch_events() {
                Ok(events) => {
                    for event in events {
                        let (kind, code, value) = (event.event_type().0, event.code(), event.value());
                        if kind == EV_KEY && value == 1 {
                            if pointer && (272..=279).contains(&code) {
                                counter.record("pointer_button", 1);
                            } else if keyboard && code < 272 {
                                counter.record("key", 1);
                            }
                        } else if kind == EV_REL && pointer {
                            if code == REL_WHEEL || code == REL_HWHEEL {
                                counter.record("scroll", (value as i64).abs());
                            } else if code == REL_X || code == REL_Y {
                                counter.record("pointer_motion", 1);
                            }
                        }
                    }
                }
                Err(_) => failed.push(index),
            }
        }
        for index in failed.into_iter().rev() {
            devices.remove(index);
        }
    }
}

pub type Runner = Box<dyn Fn(&[String]) -> PyResult<String> + Send + Sync>;

/// `_run_command`: two-second timeout, non-zero exit raises, stdout stripped.
pub fn run_command(argv: &[String]) -> PyResult<String> {
    Ok(py::strip(&proc::check_output(argv, Duration::from_secs(2))?).to_string())
}

fn probe_failed(error: &PyErr) -> bool {
    error.is_os_error() || proc::is_subprocess_error(error)
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Media {
    pub media_playing: bool,
    pub media_player: String,
    pub media_title: String,
    pub media_source: String,
}

fn normalise(value: &str) -> String {
    let lowered = py::lower(value);
    let mut out = String::new();
    let mut in_gap = false;
    for ch in lowered.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
            in_gap = false;
        } else if !in_gap {
            out.push(' ');
            in_gap = true;
        }
    }
    py::strip(&out).to_string()
}

/// Read MPRIS without treating a background browser tab as foreground activity.
pub struct MediaPlaybackProbe {
    run: Runner,
}

impl MediaPlaybackProbe {
    pub fn new(run: Runner) -> Self {
        Self { run }
    }

    pub fn system() -> Self {
        Self::new(Box::new(|argv| run_command(argv)))
    }

    pub fn snapshot(&self, app: &str, title: &str) -> PyResult<Media> {
        let command: Vec<String> = ["playerctl", "--all-players", "metadata", "--format", "{{playerName}}\t{{status}}\t{{xesam:title}}\t{{xesam:url}}"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let output = match (self.run)(&command) {
            Ok(output) => output,
            Err(error) if probe_failed(&error) => return Ok(Media::default()),
            Err(error) => return Err(error),
        };
        let app_key = normalise(app);
        let window_key = normalise(title);
        for line in py::splitlines(&output) {
            let fields: Vec<&str> = line.splitn(4, '\t').collect();
            if fields.len() < 3 || py::lower(py::strip(fields[1])) != "playing" {
                continue;
            }
            let player = py::strip(fields[0]);
            let media_title = py::strip(fields[2]);
            let player_key = normalise(player);
            let media_key = normalise(media_title);
            let app_matches = !app_key.is_empty() && (player_key.contains(&app_key) || app_key.contains(&player_key));
            let title_matches = !media_key.is_empty()
                && py::char_len(&media_key) >= 4
                && (window_key.contains(&media_key) || media_key.contains(&window_key));
            if app_matches && title_matches {
                return Ok(Media {
                    media_playing: true,
                    media_player: py::take_chars(player, 200),
                    media_title: py::take_chars(media_title, 500),
                    media_source: "mpris".into(),
                });
            }
        }
        Ok(Media::default())
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Desktop {
    pub locked: Option<bool>,
    pub focused_output: String,
    pub window_x: Option<i64>,
    pub window_y: Option<i64>,
    pub window_width: Option<i64>,
    pub window_height: Option<i64>,
}

pub struct DesktopProbe {
    run: Runner,
}

fn find_bool_word(text: &str) -> Option<bool> {
    let regex = fancy_regex::RegexBuilder::new(r"\b(true|false)\b").case_insensitive(true).build().ok()?;
    let captures = regex.captures(text).ok()??;
    Some(py::lower(captures.get(1)?.as_str()) == "true")
}

fn find_quoted(text: &str) -> Option<String> {
    let regex = fancy_regex::Regex::new(r#"['"]([^'"]+)['"]"#).ok()?;
    let captures = regex.captures(text).ok()??;
    Some(captures.get(1)?.as_str().to_string())
}

impl DesktopProbe {
    pub fn new(run: Runner) -> Self {
        Self { run }
    }

    pub fn system() -> Self {
        Self::new(Box::new(|argv| run_command(argv)))
    }

    pub fn snapshot(&self) -> PyResult<Desktop> {
        let mut result = Desktop::default();
        let command = |parts: &[&str]| parts.iter().map(|s| s.to_string()).collect::<Vec<String>>();
        match (self.run)(&command(&[
            "gdbus", "call", "--session", "--dest", "org.freedesktop.ScreenSaver", "--object-path", "/ScreenSaver", "--method",
            "org.freedesktop.ScreenSaver.GetActive",
        ])) {
            Ok(output) => result.locked = find_bool_word(&output),
            Err(error) if probe_failed(&error) => {}
            Err(error) => return Err(error),
        }
        match (self.run)(&command(&[
            "gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/KWin", "--method", "org.kde.KWin.activeOutputName",
        ])) {
            Ok(output) => {
                if let Some(name) = find_quoted(&output) {
                    result.focused_output = name;
                }
            }
            Err(error) if probe_failed(&error) => {}
            Err(error) => return Err(error),
        }
        Ok(result)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SystemInterval {
    pub start: f64,
    pub duration: f64,
    pub reason: &'static str,
}

/// Turn screen-lock transitions and wall/monotonic divergence into AFK intervals.
pub struct SystemIntervalTracker {
    pub suspend_threshold_seconds: f64,
    previous_wall: Option<f64>,
    previous_monotonic: Option<f64>,
    locked_since: Option<f64>,
}

impl SystemIntervalTracker {
    pub fn new(suspend_threshold_seconds: f64) -> Self {
        Self { suspend_threshold_seconds, previous_wall: None, previous_monotonic: None, locked_since: None }
    }

    pub fn observe(&mut self, wall: f64, monotonic: f64, locked: Option<bool>) -> Vec<SystemInterval> {
        let mut intervals = Vec::new();
        if let (Some(previous_wall), Some(previous_monotonic)) = (self.previous_wall, self.previous_monotonic) {
            let wall_delta = (wall - previous_wall).max(0.0);
            let monotonic_delta = (monotonic - previous_monotonic).max(0.0);
            let missing = wall_delta - monotonic_delta;
            if missing >= self.suspend_threshold_seconds {
                intervals.push(SystemInterval { start: previous_wall + monotonic_delta, duration: missing, reason: "suspend" });
            }
        }
        if locked == Some(true) && self.locked_since.is_none() {
            self.locked_since = Some(wall);
        } else if locked == Some(false) {
            if let Some(since) = self.locked_since {
                if wall > since {
                    intervals.push(SystemInterval { start: since, duration: wall - since, reason: "screen-lock" });
                }
                self.locked_since = None;
            }
        }
        self.previous_wall = Some(wall);
        self.previous_monotonic = Some(monotonic);
        intervals
    }
}
