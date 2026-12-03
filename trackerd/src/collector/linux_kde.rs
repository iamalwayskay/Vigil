use super::{command, ActiveWindow, ActivityCollector};
use crate::py::PyResult;
use serde_json::Value;

pub struct KdeCollector;
pub fn parse_window(text: &str) -> Option<ActiveWindow> {
    let v: Value = serde_json::from_str(text).ok()?;
    let app = v.get("app")?.as_str()?.to_string();
    if app.is_empty() {
        return None;
    }
    let geometry = v
        .get("geometry")
        .and_then(|g| Some((g["x"].as_i64()?, g["y"].as_i64()?, g["width"].as_i64()?, g["height"].as_i64()?)));
    Some(ActiveWindow {
        process_name: v["process_name"].as_str().unwrap_or(&app).into(),
        app,
        title: v["title"].as_str().unwrap_or("").into(),
        pid: v["pid"].as_i64().filter(|p| *p > 0),
        focused_output: v["focused_output"].as_str().unwrap_or("").into(),
        geometry,
    })
}
fn screensaver(method: &str) -> Option<String> {
    command(&[
        "gdbus",
        "call",
        "--session",
        "--dest",
        "org.freedesktop.ScreenSaver",
        "--object-path",
        "/ScreenSaver",
        "--method",
        method,
    ])
}
pub fn parse_idle(text: &str) -> Option<u64> {
    text.split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .last()?
        .parse::<u64>()
        .ok()?
        .checked_mul(1000)
}
pub fn parse_logind_idle(text: &str, now_monotonic_us: u64) -> Option<u64> {
    let mut idle = None;
    let mut since = None;
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("IdleHint=") {
            idle = Some(value);
        } else if let Some(value) = line.strip_prefix("IdleSinceHintMonotonic=") {
            since = value.parse::<u64>().ok();
        }
    }
    match idle? {
        "no" => Some(0),
        "yes" => Some(now_monotonic_us.saturating_sub(since.filter(|value| *value > 0)?) / 1000),
        _ => None,
    }
}
fn logind_idle() -> Option<u64> {
    let session = std::env::var("XDG_SESSION_ID")
        .ok()
        .filter(|value| !value.is_empty())?;
    let output = command(&[
        "loginctl",
        "show-session",
        &session,
        "-p",
        "IdleHint",
        "-p",
        "IdleSinceHintMonotonic",
    ])?;
    // logind reports CLOCK_MONOTONIC; elsewhere there is no logind to ask.
    #[cfg(unix)]
    {
        let now = rustix::time::clock_gettime(rustix::time::ClockId::Monotonic);
        let now_us = (now.tv_sec as u64)
            .saturating_mul(1_000_000)
            .saturating_add(now.tv_nsec as u64 / 1000);
        parse_logind_idle(&output, now_us)
    }
    #[cfg(not(unix))]
    {
        let _ = output;
        None
    }
}
pub fn parse_locked(text: &str) -> Option<bool> {
    text.split(|c: char| !c.is_ascii_alphabetic()).find_map(|s| match s {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    })
}
impl ActivityCollector for KdeCollector {
    fn name(&self) -> &'static str {
        "linux-kde"
    }
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>> {
        let helper = capture_helper();
        Ok(command(&[&helper.to_string_lossy(), "--window"]).and_then(|s| parse_window(&s)))
    }
    fn idle_ms(&mut self) -> PyResult<Option<u64>> {
        Ok(screensaver("org.freedesktop.ScreenSaver.GetSessionIdleTime")
            .and_then(|s| parse_idle(&s))
            .or_else(logind_idle))
    }
    fn is_locked(&mut self) -> PyResult<Option<bool>> {
        Ok(screensaver("org.freedesktop.ScreenSaver.GetActive").and_then(|s| parse_locked(&s)))
    }
}

/// Release-relative helper, with the source build location as a final fallback.
pub fn capture_helper() -> std::ffi::OsString {
    if let Some(path) = std::env::var_os("VIGIL_CAPTURE_HELPER") {
        return path;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for path in [dir.join("native/vigil-context-capture"), dir.join("vigil-context-capture")] {
                if path.is_file() {
                    return path.into_os_string();
                }
            }
        }
    }
    concat!(env!("CARGO_MANIFEST_DIR"), "/native/vigil-context-capture").into()
}
