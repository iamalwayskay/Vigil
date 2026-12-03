//! Native observations. Unknown probes return None, never invented activity.
use crate::py::PyResult;
pub mod linux_kde;
pub mod linux_x11;
pub mod linux_wayland;
pub mod stub;
// Parsing helpers are portable; OS calls are selected only on their platform.
pub mod macos;
pub mod windows;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ActiveWindow {
    pub app: String,
    pub title: String,
    pub process_name: String,
    pub pid: Option<i64>,
    pub focused_output: String,
    pub geometry: Option<(i64, i64, i64, i64)>,
}
pub trait ActivityCollector: Send {
    fn name(&self) -> &'static str;
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>>;
    fn idle_ms(&mut self) -> PyResult<Option<u64>>;
    fn is_locked(&mut self) -> PyResult<Option<bool>>;
}
pub fn detect_collector() -> Box<dyn ActivityCollector> {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WAYLAND_DISPLAY").is_some()
            && std::env::var("XDG_CURRENT_DESKTOP")
                .unwrap_or_default()
                .to_ascii_lowercase()
                .contains("kde")
        {
            return Box::new(linux_kde::KdeCollector);
        }
        if std::env::var_os("DISPLAY").is_some() && std::env::var_os("WAYLAND_DISPLAY").is_none() {
            return Box::new(linux_x11::X11Collector);
        }
        // Other Wayland compositors, after KDE and X11.
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some() {
                return Box::new(linux_wayland::HyprlandCollector);
            }
            if std::env::var_os("SWAYSOCK").is_some() {
                return Box::new(linux_wayland::SwayCollector);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        return Box::new(macos::MacCollector);
    }
    #[cfg(target_os = "windows")]
    {
        return Box::new(windows::WindowsCollector);
    }
    #[allow(unreachable_code)]
    Box::new(stub::MockCollector::default())
}

pub(crate) fn command(argv: &[&str]) -> Option<String> {
    crate::proc::check_output(argv, std::time::Duration::from_secs(2)).ok()
}
