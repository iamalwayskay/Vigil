use super::{ActiveWindow, ActivityCollector};
use crate::py::PyResult;
#[cfg(target_os = "macos")]
use crate::py::PyErr;
#[cfg(target_os = "macos")]
use std::path::Path;
pub struct MacCollector;
pub fn parse_idle(text: &str) -> Option<u64> {
    let line = text.lines().find(|l| l.contains("\"HIDIdleTime\""))?;
    line.split_once('=')?.1.trim().parse::<u64>().ok().map(|ns| ns / 1_000_000)
}
/// `CGSSessionScreenIsLocked` from `ioreg -n Root -d1`: the console user's
/// session dictionary carries it (`=Yes`, `= 1`, or `<true/>` in plist form)
/// only while the screen is locked, so a console session without the key is
/// unlocked. Anything else is unknown.
pub fn parse_locked(text: &str) -> Option<bool> {
    const KEY: &str = "CGSSessionScreenIsLocked";
    let Some(at) = text.find(KEY) else {
        return text.contains("IOConsoleUsers").then_some(false);
    };
    let rest = text[at + KEY.len()..].trim_start_matches(|c: char| c == '"' || c == '=' || c.is_whitespace());
    let rest = rest.strip_prefix("</key>").unwrap_or(rest).trim_start();
    let starts = |words: &[&str]| words.iter().any(|w| rest.get(..w.len()).is_some_and(|p| p.eq_ignore_ascii_case(w)));
    if starts(&["<true/>", "yes", "true", "1"]) {
        Some(true)
    } else if starts(&["<false/>", "no", "false", "0"]) {
        Some(false)
    } else {
        None
    }
}

/// Capture every display without the shutter sound, within ten seconds.
#[cfg(target_os = "macos")]
pub fn capture_screen_png(path: &Path) -> PyResult<()> {
    let completed = crate::proc::run(
        &[std::ffi::OsStr::new("screencapture"), "-x".as_ref(), "-t".as_ref(), "png".as_ref(), path.as_os_str()],
        std::time::Duration::from_secs(10),
        None,
    )?;
    if completed.code != Some(0) || !path.is_file() {
        return Err(PyErr::new("CalledProcessError", format!("screencapture exited with {:?}", completed.code)));
    }
    Ok(())
}

impl ActivityCollector for MacCollector {
    fn name(&self) -> &'static str {
        "macos"
    }
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>> {
        #[cfg(target_os = "macos")]
        {
            let script = "tell application \"System Events\"\ntell first application process whose frontmost is true\nset appName to name\nset appPid to unix id\nset winTitle to \"\"\ntry\nset winTitle to name of front window\nend try\nreturn appName & tab & appPid & tab & winTitle\nend tell\nend tell";
            if let Some(s) = super::command(&["osascript", "-e", script]) {
                let f: Vec<_> = s.trim().splitn(3, '\t').collect();
                if f.len() == 3 {
                    return Ok(Some(ActiveWindow {
                        app: f[0].into(),
                        process_name: f[0].into(),
                        title: f[2].into(),
                        pid: f[1].parse().ok(),
                        ..Default::default()
                    }));
                }
            }
        }
        Ok(None)
    }
    fn idle_ms(&mut self) -> PyResult<Option<u64>> {
        #[cfg(target_os = "macos")]
        {
            return Ok(super::command(&["ioreg", "-c", "IOHIDSystem"]).and_then(|s| parse_idle(&s)));
        }
        #[allow(unreachable_code)]
        Ok(None)
    }
    fn is_locked(&mut self) -> PyResult<Option<bool>> {
        #[cfg(target_os = "macos")]
        {
            return Ok(super::command(&["ioreg", "-n", "Root", "-d1"]).and_then(|s| parse_locked(&s)));
        }
        #[allow(unreachable_code)]
        Ok(None)
    }
}
