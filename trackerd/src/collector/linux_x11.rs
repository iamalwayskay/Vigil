use super::{command, ActiveWindow, ActivityCollector};
use crate::py::PyResult;
pub struct X11Collector;
pub fn property_text(text: &str) -> Option<String> {
    let (_, value) = text.split_once('=')?;
    Some(value.trim().trim_matches('"').replace("\\\"", "\""))
}
impl ActivityCollector for X11Collector {
    fn name(&self) -> &'static str {
        "linux-x11"
    }
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>> {
        let Some(root) = command(&["xprop", "-root", "_NET_ACTIVE_WINDOW"]) else {
            return Ok(None);
        };
        let Some(id) = root
            .split_whitespace()
            .last()
            .filter(|v| v.starts_with("0x") && *v != "0x0" && v[2..].chars().all(|c| c.is_ascii_hexdigit()))
        else {
            return Ok(None);
        };
        let Some(text) = command(&["xprop", "-id", id, "WM_CLASS", "_NET_WM_NAME", "_NET_WM_PID"]) else {
            return Ok(None);
        };
        let mut window = ActiveWindow::default();
        for line in text.lines() {
            if line.starts_with("WM_CLASS(") {
                if let Some(value) = property_text(line) {
                    window.app = value.split("\", \"").last().unwrap_or(&value).to_string();
                }
            } else if line.starts_with("_NET_WM_NAME(") {
                window.title = property_text(line).unwrap_or_default();
            } else if line.starts_with("_NET_WM_PID(") {
                window.pid = property_text(line).and_then(|s| s.parse().ok());
            }
        }
        window.process_name = window
            .pid
            .and_then(|pid| std::fs::read_to_string(format!("/proc/{pid}/comm")).ok())
            .unwrap_or_default()
            .trim()
            .into();
        Ok(if window.app.is_empty() { None } else { Some(window) })
    }
    fn idle_ms(&mut self) -> PyResult<Option<u64>> {
        Ok(command(&["xprintidle"]).and_then(|s| s.trim().parse().ok()))
    }
    fn is_locked(&mut self) -> PyResult<Option<bool>> {
        super::linux_kde::KdeCollector.is_locked()
    }
}
