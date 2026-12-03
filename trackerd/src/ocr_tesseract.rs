//! Native Tesseract TSV adapter. No Python or resident OCR process required.
use crate::py::{PyErr, PyResult};
use serde_json::{json, Value};
use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

/// Word rows only. Malformed geometry/confidence and non-word rows are skipped.
/// Coordinates remain pixels and corners match core::format_display_ocr.
pub fn parse_tsv(tsv: &str) -> Value {
    let mut boxes = vec![];
    let mut texts = vec![];
    for line in tsv.lines().take(100000) {
        let columns: Vec<_> = line.trim_end_matches('\r').splitn(12, '\t').collect();
        if columns.len() != 12 || columns[0] != "5" {
            continue;
        }
        let numbers: Option<Vec<i64>> = columns[6..10].iter().map(|v| v.parse::<i64>().ok()).collect();
        let Some(n) = numbers else {
            continue;
        };
        let (x, y, w, h) = (n[0], n[1], n[2], n[3]);
        if x < 0 || y < 0 || w <= 0 || h <= 0 {
            continue;
        }
        let (Some(right), Some(bottom)) = (x.checked_add(w), y.checked_add(h)) else {
            continue;
        };
        let Some(conf) = columns[10].parse::<f64>().ok().filter(|c| c.is_finite() && (0.0..=100.0).contains(c)) else {
            continue;
        };
        let _ = conf;
        let text = columns[11].trim();
        if text.is_empty() {
            continue;
        }
        boxes.push(json!([[x, y], [right, y], [right, bottom], [x, bottom]]));
        texts.push(json!(text));
    }
    json!({"boxes":boxes,"texts":texts})
}
pub fn recognise_image(path: &Path, timeout: Duration) -> PyResult<Value> {
    let argv: Vec<OsString> = vec!["tesseract".into(), path.as_os_str().into(), "stdout".into(), "--psm".into(), "6".into(), "tsv".into()];
    let stdout = crate::classifier::provider::run_command(&argv, b"", timeout, 16 * 1024 * 1024)?;
    let output = std::str::from_utf8(&stdout).map_err(|_| PyErr::value("invalid tesseract UTF-8"))?;
    if !output.starts_with("level\tpage_num\t") {
        return Err(PyErr::value("invalid tesseract TSV header"));
    }
    Ok(parse_tsv(output))
}
