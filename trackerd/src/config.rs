//! Endpoints and paths. Defaults equal the Python constants; the environment
//! overrides exist so tests and parity runs can point at mocks and temp roots.

use std::ffi::OsString;
use std::path::PathBuf;

/// Compatibility accessor: legacy HTTP is strictly opt-in.
pub fn collector_base() -> String {
    legacy_collector_base().unwrap_or_default()
}

/// `DECIDER_BASE` (`VIGIL_DECIDER_URL` overrides; must stay loopback).
pub fn decider_base() -> String {
    std::env::var("VIGIL_DECIDER_URL").unwrap_or_else(|_| "http://127.0.0.1:8100".into())
}

#[cfg(unix)]
pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}
/// Windows has no `HOME` by default: `USERPROFILE` names the profile folder.
#[cfg(not(unix))]
pub fn home() -> PathBuf {
    ["HOME", "USERPROFILE"]
        .into_iter()
        .find_map(|name| std::env::var_os(name).filter(|v| !v.is_empty()))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Fresh installs use Vigil's data root. Preserve existing history only when
/// neither environment override selected a location and no Vigil store exists.
pub fn data_root() -> PathBuf {
    if let Some(root) = std::env::var_os("VIGIL_DATA_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(root);
    }
    if let Some(root) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(root).join("vigil");
    }
    // Windows keeps per-user application data in `%LOCALAPPDATA%`.
    #[cfg(not(unix))]
    if let Some(root) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(root).join("vigil");
    }
    let base = home().join(".local/share");
    let root = base.join("vigil");
    let legacy = base.join("activitywatch-context");
    if !root.join("context.sqlite3").exists() && legacy.join("context.sqlite3").exists() {
        legacy
    } else {
        root
    }
}

/// Inert compatibility accessor for older API clients; no assets are served.
pub fn asset_root() -> PathBuf {
    PathBuf::new()
}

pub fn legacy_collector_base() -> Option<String> {
    std::env::var("VIGIL_LEGACY_COLLECTOR_URL").ok().filter(|s| !s.is_empty())
}
pub fn dictation_database() -> Option<PathBuf> {
    std::env::var_os("VIGIL_DICTATION_DB").filter(|v| !v.is_empty()).map(PathBuf::from)
}
pub fn browser_port() -> crate::py::PyResult<u16> {
    std::env::var("VIGIL_BROWSER_PORT")
        .unwrap_or_else(|_| "5609".into())
        .parse()
        .map_err(|_| crate::py::PyErr::value("invalid browser port"))
}
pub fn app_token() -> Option<String> {
    let token = std::env::var("VIGIL_APP_TOKEN").ok().or_else(|| {
        let path = std::env::var_os("VIGIL_APP_TOKEN_FILE").map(PathBuf::from).unwrap_or_else(|| {
            std::env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home().join(".config"))
                .join("vigil/app-token")
        });
        std::fs::read_to_string(path).ok()
    })?;
    let token = token.trim();
    if token.is_empty() {
        None
    } else {
        Some(token.into())
    }
}

/// The OCR worker command: `VIGIL_OCR_WORKER` (whitespace-separated argv)
/// or the Python worker `python -m activitywatch_context.ocr_worker` using
/// `VIGIL_OCR_PYTHON` (default: the `python3` on PATH). Values are raw
/// bytes, so a non-UTF-8 path still names that program.
pub fn ocr_worker_command() -> Vec<OsString> {
    if let Some(command) = std::env::var_os("VIGIL_OCR_WORKER") {
        let parts: Vec<OsString> = match command.to_str() {
            Some(text) => text.split_whitespace().map(OsString::from).collect(),
            None => split_raw(&command),
        };
        if !parts.is_empty() {
            return parts;
        }
    }
    #[cfg(unix)]
    let python = std::env::var_os("VIGIL_OCR_PYTHON").unwrap_or_else(|| "python3".into());
    // The python.org installer puts `python` (not `python3`) on Windows' PATH.
    #[cfg(not(unix))]
    let python = std::env::var_os("VIGIL_OCR_PYTHON").unwrap_or_else(|| "python".into());
    vec![python, "-m".into(), "activitywatch_context.ocr_worker".into()]
}

/// Split non-UTF-8 bytes on ASCII whitespace, keeping each part's raw bytes.
#[cfg(unix)]
fn split_raw(command: &std::ffi::OsStr) -> Vec<OsString> {
    use std::os::unix::ffi::OsStrExt;
    command
        .as_bytes()
        .split(|byte| byte.is_ascii_whitespace())
        .filter(|part| !part.is_empty())
        .map(|part| std::ffi::OsStr::from_bytes(part).to_os_string())
        .collect()
}
/// Windows strings are UTF-16: an unpaired surrogate is replaced, then split.
#[cfg(not(unix))]
fn split_raw(command: &std::ffi::OsStr) -> Vec<OsString> {
    command.to_string_lossy().split_whitespace().map(OsString::from).collect()
}
