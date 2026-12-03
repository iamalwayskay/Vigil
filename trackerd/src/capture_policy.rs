//! Port of `capture_policy.py`: durable controls for Vigil's own screenshots,
//! OCR and aggregate input. The collector's own streams are independent.

use serde_json::{Map, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::py::{self, PyErr, PyResult};

struct State {
    desired: Map<String, Value>,
    applied: Map<String, Value>,
    revision: u64,
    applied_revision: u64,
}

pub struct CapturePolicy {
    pub path: PathBuf,
    state: Mutex<State>,
}

fn default_policy() -> Map<String, Value> {
    match py::object(vec![("mode", Value::from("running")), ("screen", Value::Bool(true)), ("input", Value::Bool(true))]) {
        Value::Object(map) => map,
        _ => unreachable!(),
    }
}

/// `CapturePolicy._validate`.
pub fn validate(value: &Value) -> PyResult<&Map<String, Value>> {
    let map = match value {
        Value::Object(map) => map,
        _ => return Err(PyErr::value("invalid capture policy")),
    };
    let keys: std::collections::BTreeSet<&str> = map.keys().map(String::as_str).collect();
    if keys != ["input", "mode", "screen"].into_iter().collect() {
        return Err(PyErr::value("invalid capture policy"));
    }
    match &map["mode"] {
        Value::String(mode) if matches!(mode.as_str(), "running" | "paused" | "stopped") => {}
        Value::Array(_) | Value::Object(_) => return Err(PyErr::type_err("unhashable type")),
        _ => return Err(PyErr::value("invalid capture policy")),
    }
    if !matches!(map["screen"], Value::Bool(_)) || !matches!(map["input"], Value::Bool(_)) {
        return Err(PyErr::value("invalid capture policy"));
    }
    Ok(map)
}

/// The applied policy at a capture-cycle boundary.
#[derive(Debug, Clone, PartialEq)]
pub struct Applied {
    pub mode: String,
    pub screen: bool,
    pub input: bool,
    pub raw: Map<String, Value>,
}

impl CapturePolicy {
    pub fn new(path: &Path) -> PyResult<CapturePolicy> {
        let mut desired = default_policy();
        if path.exists() {
            let text = std::fs::read(path)?;
            let value = py::loads(&text)?;
            desired = validate(&value)?.clone();
        }
        Ok(CapturePolicy {
            path: path.to_path_buf(),
            state: Mutex::new(State { applied: desired.clone(), desired, revision: 0, applied_revision: 0 }),
        })
    }

    pub fn snapshot(&self) -> Value {
        let state = self.state.lock().unwrap_or_else(|poison| poison.into_inner());
        let mut map = state.desired.clone();
        map.insert("applied".into(), Value::Object(state.applied.clone()));
        map.insert("pending".into(), Value::Bool(state.applied_revision != state.revision));
        map.insert("scope".into(), Value::from("screenshots_ocr_input"));
        Value::Object(map)
    }

    pub fn update(&self, value: &Value) -> PyResult<Value> {
        let map = validate(value)?.clone();
        {
            let mut state = self.state.lock().unwrap_or_else(|poison| poison.into_inner());
            let parent = self.path.parent().unwrap_or(Path::new("."));
            if !parent.is_dir() {
                crate::platform::create_dir_all_mode(parent, 0o700)?;
            }
            let name = self.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let temp = parent.join(format!(".{name}.{}.tmp", std::process::id()));
            let result = (|| -> PyResult<()> {
                let mut stream = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
                crate::platform::chmod(&temp, 0o600)?;
                stream.write_all(py::dumps(value).as_bytes())?;
                stream.flush()?;
                stream.sync_all()?;
                drop(stream);
                std::fs::rename(&temp, &self.path)?;
                crate::platform::sync_dir(parent)?;
                Ok(())
            })();
            let _ = std::fs::remove_file(&temp);
            result?;
            state.desired = map;
            state.revision += 1;
        }
        Ok(self.snapshot())
    }

    /// Called at a capture-cycle boundary after outstanding work completes.
    pub fn apply(&self) -> Applied {
        let mut state = self.state.lock().unwrap_or_else(|poison| poison.into_inner());
        state.applied = state.desired.clone();
        state.applied_revision = state.revision;
        let raw = state.applied.clone();
        Applied {
            mode: raw.get("mode").and_then(Value::as_str).unwrap_or("running").to_string(),
            screen: raw.get("screen").and_then(Value::as_bool).unwrap_or(true),
            input: raw.get("input").and_then(Value::as_bool).unwrap_or(true),
            raw,
        }
    }
}
