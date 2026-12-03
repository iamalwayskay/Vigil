//! Port of `ocr_worker.recognise_images`: run OCR in one short-lived worker
//! process per changed capture, so no OCR engine stays resident.

use serde_json::Value;
use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::time::Duration;

use crate::py;

pub const TIMEOUT_SECONDS: u64 = 90;

fn empty() -> Value {
    py::object(vec![("boxes", Value::Array(Vec::new())), ("texts", Value::Array(Vec::new()))])
}

/// Recognise every image in one worker process. Failure yields empty text
/// for every image; no images starts no process.
pub fn recognise_images(paths: &[&Path]) -> Vec<Value> {
    recognise_images_checked(paths).unwrap_or_else(|| paths.iter().map(|_| empty()).collect())
}

/// Like `recognise_images`, returning `None` when the worker failed or returned
/// malformed output so batched callers can distinguish failure from a blank frame.
pub fn recognise_images_checked(paths: &[&Path]) -> Option<Vec<Value>> {
    let cfg = crate::classifier::load_model_config();
    recognise_images_engine(OcrEngine::parse(&cfg.ocr_engine), &cfg.ocr_command, paths, Duration::from_secs(TIMEOUT_SECONDS))
}

pub fn recognise_images_with<S: AsRef<OsStr>>(command: &[S], paths: &[&Path], timeout: Duration) -> Vec<Value> {
    recognise_images_checked_with(command, paths, timeout).unwrap_or_else(|| paths.iter().map(|_| empty()).collect())
}

pub fn recognise_images_checked_with<S: AsRef<OsStr>>(command: &[S], paths: &[&Path], timeout: Duration) -> Option<Vec<Value>> {
    if paths.is_empty() {
        return Some(Vec::new());
    }
    let mut argv: Vec<OsString> = command.iter().map(|part| part.as_ref().to_os_string()).collect();
    argv.extend(paths.iter().map(|path| path.as_os_str().to_os_string()));
    let Ok(stdout) = crate::classifier::provider::run_command(&argv, b"", timeout, 16 * 1024 * 1024) else {
        return None;
    };
    let Ok(results) = py::loads(&stdout) else {
        return None;
    };
    let Value::Array(results) = results else {
        return None;
    };
    if results.len() != paths.len() {
        return None;
    }
    for result in &results {
        if !matches!(result.get("boxes"), Some(Value::Array(_))) || !matches!(result.get("texts"), Some(Value::Array(_))) {
            return None;
        }
    }
    Some(results)
}

/// Every engine exits after the batch. Auto never falls back to a Python venv.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OcrEngine {
    Auto,
    Tesseract,
    Command,
    None,
}
impl OcrEngine {
    pub fn parse(value: &str) -> Self {
        match value {
            "auto" => Self::Auto,
            "tesseract" => Self::Tesseract,
            "command" => Self::Command,
            _ => Self::None,
        }
    }
}
fn tesseract_available() -> bool {
    std::env::var_os("PATH").is_some_and(|paths| {
        std::env::split_paths(&paths).any(|p| {
            let name = format!("tesseract{}", std::env::consts::EXE_SUFFIX);
            std::fs::metadata(p.join(name)).ok().is_some_and(|m| crate::platform::is_executable(&m))
        })
    })
}
pub fn recognise_images_engine(engine: OcrEngine, command: &[String], paths: &[&Path], timeout: Duration) -> Option<Vec<Value>> {
    if paths.is_empty() {
        return Some(vec![]);
    }
    let selected = match engine {
        OcrEngine::Auto if !command.is_empty() => OcrEngine::Command,
        OcrEngine::Auto if tesseract_available() => OcrEngine::Tesseract,
        OcrEngine::Auto => OcrEngine::None,
        other => other,
    };
    match selected {
        OcrEngine::Command => recognise_images_checked_with(command, paths, timeout),
        OcrEngine::Tesseract => {
            let deadline = std::time::Instant::now() + timeout;
            paths
                .iter()
                .map(|path| {
                    let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                    if remaining.is_zero() {
                        None
                    } else {
                        crate::ocr_tesseract::recognise_image(path, remaining).ok()
                    }
                })
                .collect()
        }
        _ => Some(paths.iter().map(|_| empty()).collect()),
    }
}
