//! Python-compatible primitives the port depends on for byte-identical output.
//!
//! The Python tracker serialises with `json.dumps` defaults (", " and ": "
//! separators, ASCII escaping, `repr(float)`), slices strings by code point,
//! and reports exception class names. Each helper here reproduces one of those
//! behaviours exactly so the Rust service answers with the same bytes.

use serde_json::{Map, Value};
use std::fmt;

use crate::pytables::{NON_PRINTABLE, WHITESPACE};

/// A Python exception class name plus message. The class name is observable:
/// it is stored in `classification_failures.error_code` and selects the HTTP
/// status of `/api/day` (503 for OSError/ValueError families, 500 otherwise).
#[derive(Debug, Clone, PartialEq)]
pub struct PyErr {
    pub kind: &'static str,
    pub msg: String,
    /// HTTP status for HTTPError.
    pub code: Option<u16>,
}

impl PyErr {
    pub fn new(kind: &'static str, msg: impl Into<String>) -> Self {
        Self { kind, msg: msg.into(), code: None }
    }
    pub fn key(msg: impl Into<String>) -> Self {
        Self::new("KeyError", msg)
    }
    pub fn type_err(msg: impl Into<String>) -> Self {
        Self::new("TypeError", msg)
    }
    pub fn value(msg: impl Into<String>) -> Self {
        Self::new("ValueError", msg)
    }
    pub fn attr(msg: impl Into<String>) -> Self {
        Self::new("AttributeError", msg)
    }
    /// True for classes derived from OSError (URLError, HTTPError, TimeoutError,
    /// ConnectionError and its subclasses, FileNotFoundError, ...).
    pub fn is_os_error(&self) -> bool {
        matches!(
            self.kind,
            "OSError"
                | "URLError"
                | "HTTPError"
                | "TimeoutError"
                | "ConnectionError"
                | "ConnectionRefusedError"
                | "ConnectionResetError"
                | "ConnectionAbortedError"
                | "BrokenPipeError"
                | "FileNotFoundError"
                | "PermissionError"
                | "IsADirectoryError"
                | "NotADirectoryError"
                | "FileExistsError"
                | "BlockingIOError"
                | "RemoteDisconnected"
        )
    }
    /// True for ValueError and subclasses (JSONDecodeError, UnicodeDecodeError).
    pub fn is_value_error(&self) -> bool {
        matches!(self.kind, "ValueError" | "JSONDecodeError" | "UnicodeDecodeError")
    }
    pub fn is_sqlite_error(&self) -> bool {
        matches!(
            self.kind,
            "sqlite3.Error" | "OperationalError" | "DatabaseError" | "IntegrityError" | "ProgrammingError"
        )
    }
    /// True for http.client.HTTPException subclasses that urllib lets escape
    /// unwrapped (RemoteDisconnected is also a ConnectionResetError).
    pub fn is_http_exception(&self) -> bool {
        matches!(self.kind, "RemoteDisconnected" | "BadStatusLine" | "IncompleteRead" | "HTTPException")
    }
}

impl fmt::Display for PyErr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.kind, self.msg)
    }
}

impl std::error::Error for PyErr {}

impl From<rusqlite::Error> for PyErr {
    fn from(error: rusqlite::Error) -> Self {
        let kind = match &error {
            rusqlite::Error::SqliteFailure(code, _) => match code.code {
                rusqlite::ErrorCode::ConstraintViolation => "IntegrityError",
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase => "DatabaseError",
                _ => "OperationalError",
            },
            _ => "OperationalError",
        };
        PyErr::new(kind, error.to_string())
    }
}

impl From<std::io::Error> for PyErr {
    fn from(error: std::io::Error) -> Self {
        use std::io::ErrorKind::*;
        let kind = match error.kind() {
            NotFound => "FileNotFoundError",
            PermissionDenied => "PermissionError",
            ConnectionRefused => "ConnectionRefusedError",
            ConnectionReset => "ConnectionResetError",
            ConnectionAborted => "ConnectionAbortedError",
            BrokenPipe => "BrokenPipeError",
            TimedOut | WouldBlock => "TimeoutError",
            AlreadyExists => "FileExistsError",
            _ => "OSError",
        };
        PyErr::new(kind, error.to_string())
    }
}

pub type PyResult<T> = Result<T, PyErr>;

// ---------------------------------------------------------------------------
// json.dumps
// ---------------------------------------------------------------------------

/// `repr(float)` as CPython prints it (shortest round-trip digits; exponent
/// form when the decimal point position is <= -4 or > 16).
pub fn float_repr(value: f64) -> String {
    if value.is_nan() {
        return "nan".into();
    }
    if value.is_infinite() {
        return if value > 0.0 { "inf".into() } else { "-inf".into() };
    }
    let negative = value.is_sign_negative();
    let sign = if negative { "-" } else { "" };
    if value == 0.0 {
        return format!("{sign}0.0");
    }
    let formatted = format!("{:e}", value.abs());
    let (mantissa, exponent) = formatted.split_once('e').expect("exponent form");
    let exponent: i32 = exponent.parse().expect("exponent digits");
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let decpt = exponent + 1;
    if decpt > -4 && decpt <= 16 {
        let count = digits.len() as i32;
        let body = if decpt <= 0 {
            format!("0.{}{}", "0".repeat((-decpt) as usize), digits)
        } else if decpt >= count {
            format!("{}{}.0", digits, "0".repeat((decpt - count) as usize))
        } else {
            format!("{}.{}", &digits[..decpt as usize], &digits[decpt as usize..])
        };
        format!("{sign}{body}")
    } else {
        let exp = decpt - 1;
        let mut body = digits[..1].to_string();
        if digits.len() > 1 {
            body.push('.');
            body.push_str(&digits[1..]);
        }
        let exp_sign = if exp < 0 { '-' } else { '+' };
        format!("{sign}{body}e{exp_sign}{:02}", exp.abs())
    }
}

fn json_float(value: f64) -> String {
    if value.is_nan() {
        "NaN".into()
    } else if value.is_infinite() {
        if value > 0.0 { "Infinity".into() } else { "-Infinity".into() }
    } else {
        float_repr(value)
    }
}

fn push_json_string(out: &mut String, text: &str) {
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            ' '..='~' => out.push(ch),
            _ => {
                let code = ch as u32;
                if code > 0xFFFF {
                    let value = code - 0x10000;
                    let high = 0xD800 + (value >> 10);
                    let low = 0xDC00 + (value & 0x3FF);
                    out.push_str(&format!("\\u{high:04x}\\u{low:04x}"));
                } else {
                    out.push_str(&format!("\\u{code:04x}"));
                }
            }
        }
    }
    out.push('"');
}

fn push_number(out: &mut String, number: &serde_json::Number) {
    if let Some(value) = number.as_i64() {
        out.push_str(&value.to_string());
    } else if let Some(value) = number.as_u64() {
        out.push_str(&value.to_string());
    } else if let Some(value) = number.as_f64() {
        out.push_str(&json_float(value));
    }
}

fn push_json(out: &mut String, value: &Value, sort_keys: bool) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(number) => push_number(out, number),
        Value::String(text) => push_json_string(out, text),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push_str(", ");
                }
                push_json(out, item, sort_keys);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            if sort_keys {
                entries.sort_by(|left, right| left.0.cmp(right.0));
            }
            for (index, (key, item)) in entries.into_iter().enumerate() {
                if index > 0 {
                    out.push_str(", ");
                }
                push_json_string(out, key);
                out.push_str(": ");
                push_json(out, item, sort_keys);
            }
            out.push('}');
        }
    }
}

/// `json.dumps(value)` with Python's default arguments.
pub fn dumps(value: &Value) -> String {
    let mut out = String::new();
    push_json(&mut out, value, false);
    out
}

/// `json.dumps(value, sort_keys=True)`.
pub fn dumps_sorted(value: &Value) -> String {
    let mut out = String::new();
    push_json(&mut out, value, true);
    out
}

/// `json.loads` for bytes: invalid JSON is a JSONDecodeError (a ValueError),
/// undecodable UTF-8 a UnicodeDecodeError (also a ValueError).
pub fn loads(bytes: &[u8]) -> PyResult<Value> {
    let text = std::str::from_utf8(strip_bom(bytes))
        .map_err(|error| PyErr::new("UnicodeDecodeError", error.to_string()))?;
    loads_str(text)
}

fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)
}

pub fn loads_str(text: &str) -> PyResult<Value> {
    // Python accepts surrounding whitespace, NaN and Infinity; serde_json only
    // the first. Non-finite constants never occur in the tracker's inputs.
    serde_json::from_str(text).map_err(|error| PyErr::new("JSONDecodeError", error.to_string()))
}

pub fn float_value(value: f64) -> Value {
    serde_json::Number::from_f64(value).map(Value::Number).unwrap_or(Value::Null)
}

// ---------------------------------------------------------------------------
// Value semantics
// ---------------------------------------------------------------------------

pub static NONE: Value = Value::Null;
pub static EMPTY_OBJECT: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| Value::Object(Map::new()));

/// `bool(value)`.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().map(|v| v != 0.0).unwrap_or(true),
        Value::String(text) => !text.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(map) => !map.is_empty(),
    }
}

/// `mapping.get(key)` (None when absent or when the value is not a mapping:
/// callers check the mapping type where Python would raise).
pub fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    match value {
        Value::Object(map) => map.get(key).unwrap_or(&NONE),
        _ => &NONE,
    }
}

/// `x.get(key)` that raises AttributeError for a non-dict, as Python would.
pub fn dict_get<'a>(value: &'a Value, key: &str) -> PyResult<&'a Value> {
    match value {
        Value::Object(map) => Ok(map.get(key).unwrap_or(&NONE)),
        other => Err(PyErr::attr(format!("'{}' object has no attribute 'get'", type_name(other)))),
    }
}

/// `x[key]` for a dict: KeyError when absent, TypeError when not a dict.
pub fn index<'a>(value: &'a Value, key: &str) -> PyResult<&'a Value> {
    match value {
        Value::Object(map) => map.get(key).ok_or_else(|| PyErr::key(format!("'{key}'"))),
        Value::Array(_) => Err(PyErr::type_err("list indices must be integers or slices, not str")),
        Value::String(_) => Err(PyErr::type_err("string indices must be integers, not 'str'")),
        other => Err(PyErr::type_err(format!("'{}' object is not subscriptable", type_name(other)))),
    }
}

pub fn type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "NoneType",
        Value::Bool(_) => "bool",
        Value::Number(number) if number.is_f64() => "float",
        Value::Number(_) => "int",
        Value::String(_) => "str",
        Value::Array(_) => "list",
        Value::Object(_) => "dict",
    }
}

/// `str(value)`.
pub fn py_str(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => py_repr_value(other),
    }
}

/// `repr(value)` for JSON-shaped Python values.
pub fn py_repr_value(value: &Value) -> String {
    match value {
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        Value::Number(number) => {
            if let Some(v) = number.as_i64() {
                v.to_string()
            } else if let Some(v) = number.as_u64() {
                v.to_string()
            } else {
                float_repr(number.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(text) => py_repr_str(text),
        Value::Array(items) => {
            let parts: Vec<String> = items.iter().map(py_repr_value).collect();
            format!("[{}]", parts.join(", "))
        }
        Value::Object(map) => {
            let parts: Vec<String> = map
                .iter()
                .map(|(key, item)| format!("{}: {}", py_repr_str(key), py_repr_value(item)))
                .collect();
            format!("{{{}}}", parts.join(", "))
        }
    }
}

fn in_ranges(table: &[(u32, u32)], code: u32) -> bool {
    table
        .binary_search_by(|(low, high)| {
            if code < *low {
                std::cmp::Ordering::Greater
            } else if code > *high {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

/// `str.isprintable()` for one character.
pub fn is_printable(ch: char) -> bool {
    !in_ranges(NON_PRINTABLE, ch as u32)
}

/// `str.isspace()` for one character.
pub fn is_space(ch: char) -> bool {
    in_ranges(WHITESPACE, ch as u32)
}

/// `repr(text)`.
pub fn py_repr_str(text: &str) -> String {
    let quote = if text.contains('\'') && !text.contains('"') { '"' } else { '\'' };
    let mut out = String::with_capacity(text.len() + 2);
    out.push(quote);
    for ch in text.chars() {
        let code = ch as u32;
        if ch == quote || ch == '\\' {
            out.push('\\');
            out.push(ch);
        } else if ch == '\t' {
            out.push_str("\\t");
        } else if ch == '\n' {
            out.push_str("\\n");
        } else if ch == '\r' {
            out.push_str("\\r");
        } else if code < 0x20 || code == 0x7F {
            out.push_str(&format!("\\x{code:02x}"));
        } else if code < 0x7F {
            out.push(ch);
        } else if is_printable(ch) {
            out.push(ch);
        } else if code <= 0xFF {
            out.push_str(&format!("\\x{code:02x}"));
        } else if code <= 0xFFFF {
            out.push_str(&format!("\\u{code:04x}"));
        } else {
            out.push_str(&format!("\\U{code:08x}"));
        }
    }
    out.push(quote);
    out
}

/// `text[:limit]` (code points, not bytes).
pub fn take_chars(text: &str, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        Some((offset, _)) => text[..offset].to_string(),
        None => text.to_string(),
    }
}

pub fn char_len(text: &str) -> usize {
    text.chars().count()
}

/// `text.strip()`.
pub fn strip(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// `text.lower()`.
pub fn lower(text: &str) -> String {
    text.to_lowercase()
}

/// `text.splitlines()`.
pub fn splitlines(text: &str) -> Vec<&str> {
    let mut lines = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((offset, ch)) = chars.next() {
        let breaks = matches!(
            ch,
            '\n' | '\r' | '\u{0b}' | '\u{0c}' | '\u{1c}' | '\u{1d}' | '\u{1e}' | '\u{85}' | '\u{2028}' | '\u{2029}'
        );
        if !breaks {
            continue;
        }
        lines.push(&text[start..offset]);
        let mut end = offset + ch.len_utf8();
        if ch == '\r' {
            if let Some((next_offset, '\n')) = chars.peek().copied() {
                chars.next();
                end = next_offset + 1;
            }
        }
        start = end;
    }
    if start < text.len() {
        lines.push(&text[start..]);
    }
    lines
}

/// `float(value)` for JSON values.
pub fn py_float(value: &Value) -> PyResult<f64> {
    match value {
        Value::Number(number) => Ok(number.as_f64().unwrap_or(0.0)),
        Value::Bool(flag) => Ok(if *flag { 1.0 } else { 0.0 }),
        Value::String(text) => parse_float_str(text),
        other => Err(PyErr::type_err(format!(
            "float() argument must be a string or a real number, not '{}'",
            type_name(other)
        ))),
    }
}

pub fn parse_float_str(text: &str) -> PyResult<f64> {
    let trimmed = strip(text).replace('_', "");
    let lowered = trimmed.to_ascii_lowercase();
    let parsed = match lowered.as_str() {
        "nan" | "+nan" | "-nan" => Some(f64::NAN),
        "inf" | "+inf" | "infinity" | "+infinity" => Some(f64::INFINITY),
        "-inf" | "-infinity" => Some(f64::NEG_INFINITY),
        _ => trimmed.parse::<f64>().ok(),
    };
    parsed.ok_or_else(|| PyErr::value(format!("could not convert string to float: {}", py_repr_str(text))))
}

/// `int(text)` for a decimal string (Python allows surrounding whitespace,
/// a sign and single underscores between digits).
pub fn parse_int_str(text: &str) -> PyResult<i64> {
    let error = || PyErr::value(format!("invalid literal for int() with base 10: {}", py_repr_str(text)));
    let trimmed = strip(text);
    let (sign, digits) = match trimmed.strip_prefix('-') {
        Some(rest) => (-1i64, rest),
        None => (1i64, trimmed.strip_prefix('+').unwrap_or(trimmed)),
    };
    if digits.is_empty() || digits.starts_with('_') || digits.ends_with('_') || digits.contains("__") {
        return Err(error());
    }
    let mut value: i128 = 0;
    for ch in digits.chars() {
        if ch == '_' {
            continue;
        }
        let digit = ch.to_digit(10).ok_or_else(error)?;
        value = value.checked_mul(10).and_then(|v| v.checked_add(digit as i128)).ok_or_else(error)?;
    }
    let value = value * sign as i128;
    i64::try_from(value).map_err(|_| PyErr::new("OverflowError", "int too large"))
}

/// `int(value)` for JSON values (floats truncate toward zero).
pub fn py_int(value: &Value) -> PyResult<i64> {
    match value {
        Value::Number(number) => {
            if let Some(v) = number.as_i64() {
                Ok(v)
            } else if let Some(v) = number.as_f64() {
                if v.is_finite() {
                    Ok(v.trunc() as i64)
                } else {
                    Err(PyErr::value("cannot convert float to integer"))
                }
            } else {
                Err(PyErr::new("OverflowError", "int too large"))
            }
        }
        Value::Bool(flag) => Ok(*flag as i64),
        Value::String(text) => parse_int_str(text),
        other => Err(PyErr::type_err(format!(
            "int() argument must be a string, a bytes-like object or a real number, not '{}'",
            type_name(other)
        ))),
    }
}

/// Python `type(value) is int` (bools excluded).
pub fn is_exact_int(value: &Value) -> bool {
    matches!(value, Value::Number(number) if !number.is_f64())
}

/// Build an object from ordered pairs.
pub fn object(pairs: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (key, value) in pairs {
        map.insert(key.to_string(), value);
    }
    Value::Object(map)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn json_dumps_matches_python_defaults() {
        let value = json!({"a": [1e16, 1e-5, 0.0001, 1.5, 1234567890123456.0, 15.0,
            "\u{e9}\u{7f}\u{2028}\u{1F600}"], "b": null});
        assert_eq!(
            dumps(&value),
            "{\"a\": [1e+16, 1e-05, 0.0001, 1.5, 1234567890123456.0, 15.0, \"\\u00e9\\u007f\\u2028\\ud83d\\ude00\"], \"b\": null}"
        );
        assert_eq!(dumps(&json!({"ok": true, "n": -3, "f": -0.25})), r#"{"ok": true, "n": -3, "f": -0.25}"#);
        assert_eq!(dumps(&json!([])), "[]");
        assert_eq!(dumps(&json!({})), "{}");
    }

    #[test]
    fn float_repr_matches_python() {
        for (value, text) in [
            (0.1, "0.1"), (1.0, "1.0"), (100.0, "100.0"), (1e22, "1e+22"), (1.5e-7, "1.5e-07"),
            (123456.789, "123456.789"), (0.35, "0.35"), (0.72, "0.72"), (2.5e15, "2500000000000000.0"),
            (-0.0, "-0.0"), (1794477600.19879, "1794477600.19879"),
        ] {
            assert_eq!(float_repr(value), text);
        }
    }

    #[test]
    fn repr_matches_python() {
        assert_eq!(py_repr_str("ChatGPT"), "'ChatGPT'");
        assert_eq!(py_repr_str("it's"), "\"it's\"");
        assert_eq!(py_repr_str("a'b\"c"), "'a\\'b\"c'");
        assert_eq!(py_repr_str("tab\tnl\n\u{7f}\u{a0}\u{200b}é😀"), "'tab\\tnl\\n\\x7f\\xa0\\u200bé😀'");
    }

    #[test]
    fn string_helpers_match_python() {
        assert_eq!(splitlines("a\r\nb\x0bc\u{2028}d\n"), vec!["a", "b", "c", "d"]);
        assert_eq!(splitlines(""), Vec::<&str>::new());
        assert_eq!(strip("\x1c a \u{a0}"), "a");
        assert_eq!(take_chars("héllo", 2), "hé");
        assert_eq!(parse_int_str(" 1_000 ").unwrap(), 1000);
        assert!(parse_int_str("1.5").is_err());
    }
}
