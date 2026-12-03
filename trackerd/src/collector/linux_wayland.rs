//! wlroots-style compositors without KDE: Hyprland (`hyprctl`) and Sway
//! (`swaymsg`). Each probe is one short command; idle and lock reuse the
//! freedesktop ScreenSaver / logind path shared with the KDE collector.
use super::{command, ActiveWindow, ActivityCollector};
use crate::py::PyResult;
use serde_json::Value;

/// Deepest Sway tree walked; real trees are a handful of levels (serde_json
/// itself refuses input nested past 128 arrays and objects).
pub const MAX_TREE_DEPTH: usize = 32;

fn positive(value: &Value) -> Option<i64> {
    value.as_i64().filter(|n| *n > 0)
}

/// `hyprctl activewindow -j`: `{}` (or text) when nothing has focus.
pub fn parse_hyprland_window(text: &str) -> Option<ActiveWindow> {
    let v: Value = serde_json::from_str(text).ok()?;
    let app = v.get("class").and_then(Value::as_str).filter(|s| !s.is_empty())?.to_string();
    let pair = |key: &str| -> Option<(i64, i64)> {
        let list = v.get(key)?.as_array()?;
        Some((list.first()?.as_i64()?, list.get(1)?.as_i64()?))
    };
    let geometry = pair("at").zip(pair("size")).map(|((x, y), (w, h))| (x, y, w, h));
    Some(ActiveWindow {
        process_name: app.clone(),
        app,
        title: v["title"].as_str().unwrap_or("").into(),
        pid: positive(&v["pid"]),
        focused_output: v["monitor"].as_str().unwrap_or("").into(),
        geometry,
    })
}

/// `swaymsg -t get_tree`: the focused view, with the output that holds it.
pub fn parse_sway_tree(text: &str) -> Option<ActiveWindow> {
    let root: Value = serde_json::from_str(text).ok()?;
    focused(&root, "", 0)
}

fn focused(node: &Value, output: &str, depth: usize) -> Option<ActiveWindow> {
    if depth > MAX_TREE_DEPTH {
        return None;
    }
    let output = if node["type"] == "output" { node["name"].as_str().unwrap_or(output) } else { output };
    if node["focused"] == true {
        // A focused workspace or output has no window in front.
        if !matches!(node["type"].as_str(), Some("con" | "floating_con")) {
            return None;
        }
        let app = node["app_id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| node["window_properties"]["class"].as_str().filter(|s| !s.is_empty()))?
            .to_string();
        let rect = &node["rect"];
        let geometry = (|| Some((rect["x"].as_i64()?, rect["y"].as_i64()?, rect["width"].as_i64()?, rect["height"].as_i64()?)))();
        return Some(ActiveWindow {
            process_name: app.clone(),
            app,
            title: node["name"].as_str().unwrap_or("").into(),
            pid: positive(&node["pid"]),
            focused_output: output.into(),
            geometry,
        });
    }
    ["nodes", "floating_nodes"]
        .iter()
        .filter_map(|key| node[*key].as_array())
        .flatten()
        .find_map(|child| focused(child, output, depth + 1))
}

/// The real executable name beats the compositor's class when it can be read.
fn with_process_name(mut window: ActiveWindow) -> ActiveWindow {
    if let Some(name) = window
        .pid
        .and_then(|pid| std::fs::read_to_string(format!("/proc/{pid}/comm")).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        window.process_name = name;
    }
    window
}

pub struct HyprlandCollector;
pub struct SwayCollector;

impl ActivityCollector for HyprlandCollector {
    fn name(&self) -> &'static str {
        "linux-hyprland"
    }
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>> {
        Ok(command(&["hyprctl", "activewindow", "-j"]).and_then(|s| parse_hyprland_window(&s)).map(with_process_name))
    }
    fn idle_ms(&mut self) -> PyResult<Option<u64>> {
        super::linux_kde::KdeCollector.idle_ms()
    }
    fn is_locked(&mut self) -> PyResult<Option<bool>> {
        super::linux_kde::KdeCollector.is_locked()
    }
}

impl ActivityCollector for SwayCollector {
    fn name(&self) -> &'static str {
        "linux-sway"
    }
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>> {
        Ok(command(&["swaymsg", "-t", "get_tree"]).and_then(|s| parse_sway_tree(&s)).map(with_process_name))
    }
    fn idle_ms(&mut self) -> PyResult<Option<u64>> {
        super::linux_kde::KdeCollector.idle_ms()
    }
    fn is_locked(&mut self) -> PyResult<Option<bool>> {
        super::linux_kde::KdeCollector.is_locked()
    }
}
