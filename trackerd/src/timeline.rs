//! Port of `timeline.py`: turn collector events and stored observations into
//! the Vigil day (cards, coverage, gaps and one-partition totals).
//!
//! Events and contexts stay JSON values so Python's dict semantics (missing
//! keys, `or` defaults, truthiness, `str()` coercion) carry over exactly.

use serde_json::{Map, Value};
use std::collections::BTreeSet;

use crate::py::{self, PyErr, PyResult, NONE};
use crate::pytime;

const BROWSER_APPS: &[&str] = &[
    "firefox",
    "librewolf",
    "zen",
    "zen-browser",
    "app.zen_browser.zen",
    "waterfox",
    "floorp",
    "chromium",
    "google-chrome",
    "chrome",
    "brave",
    "brave-browser",
    "vivaldi",
    "vivaldi-stable",
    "microsoft-edge",
    "edge",
    "opera",
    "arc",
    "safari",
    "helium",
    "thorium",
];

pub(crate) fn is_browser_app(app: &str) -> bool {
    let lower = py::lower(app);
    let key = lower.trim();
    BROWSER_APPS.contains(&key)
        || key.contains("zen_browser")
        || key.contains("zen-browser")
        || key.ends_with("browser")
}

/// `_millis(value)` for a JSON value (`.replace` on a non-str raises AttributeError).
pub fn millis_value(value: &Value) -> PyResult<i64> {
    match value {
        Value::String(text) => pytime::millis(text),
        other => Err(PyErr::attr(format!("'{}' object has no attribute 'replace'", py::type_name(other)))),
    }
}

/// `event.get(key, default)`: the default only when the key is absent.
fn get_or<'a>(value: &'a Value, key: &str, default: &'a Value) -> PyResult<&'a Value> {
    match value {
        Value::Object(map) => Ok(map.get(key).unwrap_or(default)),
        other => Err(PyErr::attr(format!("'{}' object has no attribute 'get'", py::type_name(other)))),
    }
}

fn zero() -> &'static Value {
    static ZERO_INT: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    ZERO_INT.get_or_init(|| Value::from(0))
}

/// `max(0, int(float(event.get("duration", 0)) * 1000))`.
fn duration_ms(event: &Value) -> PyResult<i64> {
    let seconds = py::py_float(get_or(event, "duration", zero())?)?;
    let scaled = seconds * 1000.0;
    if !scaled.is_finite() {
        return Err(if scaled.is_nan() {
            PyErr::value("cannot convert float NaN to integer")
        } else {
            PyErr::new("OverflowError", "cannot convert float infinity to integer")
        });
    }
    Ok((scaled.trunc() as i64).max(0))
}

/// `int(float(event.get("duration", 0)) * 1000)` without the `max(0, ...)`.
fn raw_duration_ms(event: &Value) -> PyResult<i64> {
    let seconds = py::py_float(get_or(event, "duration", zero())?)?;
    Ok((seconds * 1000.0).trunc() as i64)
}

fn event_start(event: &Value) -> PyResult<i64> {
    millis_value(py::index(event, "timestamp")?)
}

/// `event.get("data") or {}` as a value that must support `.get`.
fn data_of(event: &Value) -> PyResult<&Value> {
    let data = py::dict_get(event, "data")?;
    Ok(if py::truthy(data) { data } else { &EMPTY_OBJECT })
}

use crate::py::EMPTY_OBJECT;

/// `" ".join(value)` / `" / ".join(value)` for a JSON value.
fn join_labels(value: &Value, separator: &str) -> PyResult<String> {
    match value {
        Value::Array(items) => {
            let mut parts = Vec::with_capacity(items.len());
            for (index, item) in items.iter().enumerate() {
                match item {
                    Value::String(text) => parts.push(text.as_str()),
                    other => {
                        return Err(PyErr::type_err(format!(
                            "sequence item {index}: expected str instance, {} found",
                            py::type_name(other)
                        )))
                    }
                }
            }
            Ok(parts.join(separator))
        }
        Value::String(text) => Ok(text.chars().map(String::from).collect::<Vec<_>>().join(separator)),
        Value::Object(map) => Ok(map.keys().cloned().collect::<Vec<_>>().join(separator)),
        other => Err(PyErr::type_err(format!("can only join an iterable, not {}", py::type_name(other)))),
    }
}

fn trusted_labels(context: Option<&Value>) -> PyResult<String> {
    let Some(context) = context else {
        return Ok(String::new());
    };
    if !py::truthy(context) || !py::truthy(py::dict_get(context, "category")?) {
        return Ok(String::new());
    }
    Ok(py::lower(&join_labels(py::index(context, "category")?, " ")?))
}

fn bounded_text(value: &Value, limit: usize) -> Option<String> {
    let text = value.as_str()?;
    if text.is_empty() || py::char_len(text) > limit {
        return None;
    }
    if text.chars().any(|ch| (ch as u32) < 32 || ch as u32 == 127) {
        return None;
    }
    Some(text.to_string())
}

fn opt_text(value: Option<String>) -> Value {
    value.map(Value::String).unwrap_or(Value::Null)
}

struct SplitUrl {
    scheme: String,
    hostname: Option<String>,
    has_username: bool,
    has_password: bool,
}

fn check_bracketed_host(host: &str) -> PyResult<()> {
    if let Some(rest) = host.strip_prefix('v') {
        let valid = rest
            .split_once('.')
            .map(|(hex, tail)| !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit()) && !tail.is_empty())
            == Some(true);
        if !valid {
            return Err(PyErr::value("IPvFuture address is invalid"));
        }
        return Ok(());
    }
    let address = host.split_once('%').map(|(address, _)| address).unwrap_or(host);
    if address.parse::<std::net::Ipv6Addr>().is_ok() {
        Ok(())
    } else if address.parse::<std::net::Ipv4Addr>().is_ok() {
        Err(PyErr::value("An IPv4 address cannot be in brackets"))
    } else {
        Err(PyErr::value(format!("{} does not appear to be an IPv4 or IPv6 address", py::py_repr_str(host))))
    }
}

/// `urllib.parse.urlsplit` as far as scheme, hostname and credentials go.
fn urlsplit(url: &str) -> PyResult<SplitUrl> {
    let url = url.trim_start_matches(|c: char| (c as u32) <= 32);
    let url: String = url.chars().filter(|c| !matches!(c, '\t' | '\r' | '\n')).collect();
    let mut scheme = String::new();
    let mut rest: &str = &url;
    if let Some(index) = url.find(':') {
        let candidate = &url[..index];
        let first_ok = candidate.chars().next().map(|c| c.is_ascii_alphabetic()) == Some(true);
        if index > 0 && first_ok && candidate.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
            scheme = candidate.to_ascii_lowercase();
            rest = &url[index + 1..];
        }
    }
    let mut netloc = "";
    if let Some(after) = rest.strip_prefix("//") {
        let end = after.find(['/', '?', '#']).unwrap_or(after.len());
        netloc = &after[..end];
        if (netloc.contains('[') && !netloc.contains(']')) || (netloc.contains(']') && !netloc.contains('[')) {
            return Err(PyErr::value("Invalid IPv6 URL"));
        }
        if netloc.contains('[') {
            let bracketed = netloc.split_once('[').map(|(_, tail)| tail).unwrap_or("");
            let bracketed = bracketed.split_once(']').map(|(host, _)| host).unwrap_or(bracketed);
            check_bracketed_host(bracketed)?;
        }
    }
    let (userinfo, hostinfo, have_info) = match netloc.rsplit_once('@') {
        Some((userinfo, hostinfo)) => (userinfo, hostinfo, true),
        None => ("", netloc, false),
    };
    let (has_username, has_password) = if have_info {
        match userinfo.split_once(':') {
            Some((user, password)) => (!user.is_empty(), !password.is_empty()),
            None => (!userinfo.is_empty(), false),
        }
    } else {
        (false, false)
    };
    let host = if hostinfo.contains('[') {
        let tail = hostinfo.split_once('[').map(|(_, tail)| tail).unwrap_or("");
        tail.split_once(']').map(|(host, _)| host).unwrap_or(tail)
    } else {
        hostinfo.split_once(':').map(|(host, _)| host).unwrap_or(hostinfo)
    };
    let hostname = if host.is_empty() {
        None
    } else {
        let (name, zone) = match host.split_once('%') {
            Some((name, zone)) => (name, format!("%{zone}")),
            None => (host, String::new()),
        };
        Some(format!("{}{}", py::lower(name), zone))
    };
    Ok(SplitUrl { scheme, hostname, has_username, has_password })
}

fn browser_evidence(events: &[Value], start: i64, end: i64) -> PyResult<Value> {
    let mut best: Option<(i64, i64, &Value)> = None;
    for event in events {
        let span = (|| -> PyResult<(i64, i64)> {
            let event_start = event_start(event)?;
            Ok((event_start, event_start + duration_ms(event)?))
        })();
        let (event_start, event_end) = match span {
            Ok(span) => span,
            Err(error) if matches!(error.kind, "KeyError" | "TypeError") || error.is_value_error() => continue,
            Err(error) => return Err(error),
        };
        let overlap = end.min(event_end) - start.max(event_start);
        if overlap > 0 {
            let data = data_of(event)?;
            let better = match best {
                None => true,
                Some((best_overlap, best_start, _)) => (overlap, event_start) > (best_overlap, best_start),
            };
            if better {
                best = Some((overlap, event_start, data));
            }
        }
    }
    let Some((_, _, data)) = best else {
        return Ok(Value::Null);
    };
    let mut url = bounded_text(py::dict_get(data, "url")?, 2048);
    let mut domain = None;
    if let Some(text) = url.clone() {
        match urlsplit(&text) {
            Ok(parsed) => {
                if !matches!(parsed.scheme.as_str(), "http" | "https")
                    || parsed.hostname.is_none()
                    || parsed.has_username
                    || parsed.has_password
                {
                    url = None;
                } else {
                    domain = parsed.hostname.map(|host| py::take_chars(&py::lower(&host), 255));
                }
            }
            Err(error) if error.is_value_error() => url = None,
            Err(error) => return Err(error),
        }
    }
    let title = bounded_text(py::dict_get(data, "title")?, 255);
    let tab_count = match py::dict_get(data, "tabCount")? {
        Value::Number(number) if !number.is_f64() => number.as_i64().filter(|value| (0..=10_000).contains(value)),
        _ => None,
    };
    let audible = py::dict_get(data, "audible")?.as_bool();
    let incognito = py::dict_get(data, "incognito")?.as_bool();
    if url.is_none() && title.is_none() && audible.is_none() && incognito.is_none() && tab_count.is_none() {
        return Ok(Value::Null);
    }
    Ok(py::object(vec![
        ("url", opt_text(url)),
        ("domain", opt_text(domain)),
        ("title", opt_text(title)),
        ("audible", audible.map(Value::Bool).unwrap_or(Value::Null)),
        ("incognito", incognito.map(Value::Bool).unwrap_or(Value::Null)),
        ("tabCount", tab_count.map(Value::from).unwrap_or(Value::Null)),
    ]))
}

fn status_of(data: &Value) -> PyResult<Option<&'static str>> {
    match py::dict_get(data, "status")? {
        Value::String(status) if status == "afk" => Ok(Some("afk")),
        Value::String(status) if status == "not-afk" => Ok(Some("not-afk")),
        Value::Array(_) | Value::Object(_) => Err(PyErr::type_err("unhashable type")),
        _ => Ok(None),
    }
}

fn presence_evidence(events: &[Value], start: i64, end: i64) -> PyResult<Vec<Value>> {
    let mut evidence = Vec::new();
    let mut seen: BTreeSet<(String, Option<String>, Option<String>)> = BTreeSet::new();
    for event in events {
        let data = data_of(event)?;
        let Some(status) = status_of(data)? else {
            continue;
        };
        let span = (|| -> PyResult<(i64, i64)> {
            let event_start = event_start(event)?;
            Ok((event_start, event_start + duration_ms(event)?))
        })();
        let (event_start, event_end) = match span {
            Ok(span) => span,
            Err(error) if matches!(error.kind, "KeyError" | "TypeError") || error.is_value_error() => continue,
            Err(error) => return Err(error),
        };
        if end.min(event_end) <= start.max(event_start) {
            continue;
        }
        let source = bounded_text(py::dict_get(data, "source")?, 64);
        let reason = bounded_text(py::dict_get(data, "reason")?, 128);
        let key = (status.to_string(), source.clone(), reason.clone());
        if seen.insert(key) {
            evidence.push(py::object(vec![
                ("status", Value::from(status)),
                ("source", opt_text(source)),
                ("reason", opt_text(reason)),
            ]));
        }
        if evidence.len() == 32 {
            break;
        }
    }
    Ok(evidence)
}

/// Stable sort of events by their raw `timestamp` value (Python `sorted`).
fn sorted_by_timestamp(events: &[Value]) -> PyResult<Vec<&Value>> {
    let mut keyed: Vec<(&str, &Value)> = Vec::with_capacity(events.len());
    for event in events {
        match py::index(event, "timestamp")? {
            Value::String(text) => keyed.push((text.as_str(), event)),
            other if events.len() > 1 => {
                return Err(PyErr::type_err(format!("'<' not supported between instances of '{}'", py::type_name(other))))
            }
            _ => keyed.push(("", event)),
        }
    }
    keyed.sort_by(|left, right| left.0.cmp(right.0));
    Ok(keyed.into_iter().map(|(_, event)| event).collect())
}

pub fn window_coverage(events: &[Value], start: i64, end: i64) -> PyResult<(Value, Vec<Value>)> {
    let mut intervals: Vec<(i64, i64)> = Vec::new();
    for event in sorted_by_timestamp(events)? {
        let event_start = start.max(event_start(event)?);
        let event_end = end.min(millis_value(py::index(event, "timestamp")?)? + duration_ms(event)?);
        if event_end <= event_start {
            continue;
        }
        match intervals.last_mut() {
            Some(last) if event_start <= last.1 => last.1 = last.1.max(event_end),
            _ => intervals.push((event_start, event_end)),
        }
    }
    let mut gaps = Vec::new();
    let mut cursor = start;
    for (left, right) in &intervals {
        if *left > cursor {
            gaps.push((cursor, *left));
        }
        cursor = cursor.max(*right);
    }
    if cursor < end {
        gaps.push((cursor, end));
    }
    let span = end - start;
    let gap_ms: i64 = gaps.iter().map(|(left, right)| right - left).sum();
    let observed_ms = (span - gap_ms).max(0);
    let basis_points = if span != 0 { (observed_ms * 10_000 + span.div_euclid(2)).div_euclid(span) } else { 0 };
    let status = if observed_ms == 0 {
        "unavailable"
    } else if gap_ms == 0 {
        "complete"
    } else {
        "partial"
    };
    let coverage = py::object(vec![
        ("status", Value::from(status)),
        ("observedMs", Value::from(observed_ms)),
        ("gapMs", Value::from(gap_ms)),
        ("basisPoints", Value::from(basis_points)),
    ]);
    let gaps = gaps
        .into_iter()
        .map(|(left, right)| {
            py::object(vec![("start", Value::from(left)), ("end", Value::from(right)), ("durationMs", Value::from(right - left))])
        })
        .collect();
    Ok((coverage, gaps))
}

/// Attribute each millisecond to at most one card: the latest-started
/// covering card wins, so no displayed aggregate double counts.
fn attribute_cards(cards: &[(i64, i64)], start: i64, end: i64) -> Vec<(i64, i64, usize)> {
    let mut spans: Vec<(i64, i64, usize)> = Vec::new();
    for (order, (card_start, card_end)) in cards.iter().enumerate() {
        let left = start.max(*card_start);
        let right = end.min(*card_end);
        if right > left {
            spans.push((left, right, order));
        }
    }
    let points: Vec<i64> = spans
        .iter()
        .flat_map(|(left, right, _)| [*left, *right])
        .collect::<BTreeSet<i64>>()
        .into_iter()
        .collect();
    let mut partition = Vec::new();
    for window in points.windows(2) {
        let (left, right) = (window[0], window[1]);
        let mut owner: Option<usize> = None;
        for (span_left, span_right, order) in &spans {
            if *span_left <= left && right <= *span_right {
                owner = match owner {
                    Some(current) if (cards[current].0, current) >= (cards[*order].0, *order) => Some(current),
                    _ => Some(*order),
                };
            }
        }
        if let Some(owner) = owner {
            partition.push((left, right, owner));
        }
    }
    partition
}

fn merge(mut intervals: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    intervals.sort();
    let mut merged: Vec<(i64, i64)> = Vec::new();
    for (left, right) in intervals {
        match merged.last_mut() {
            Some(last) if left <= last.1 => last.1 = last.1.max(right),
            _ => merged.push((left, right)),
        }
    }
    merged
}

fn subtract(intervals: Vec<(i64, i64)>, blocked: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    let mut result = merge(intervals);
    for (blocked_start, blocked_end) in merge(blocked) {
        let mut remaining = Vec::new();
        for (active_start, active_end) in result {
            if blocked_end <= active_start || blocked_start >= active_end {
                remaining.push((active_start, active_end));
                continue;
            }
            if active_start < blocked_start {
                remaining.push((active_start, blocked_start));
            }
            if blocked_end < active_end {
                remaining.push((blocked_end, active_end));
            }
        }
        result = remaining;
    }
    result
}

fn is_hard_inactive(source: &str, reason: &str) -> bool {
    matches!(source, "activitywatch-context" | "lock-correction") || matches!(reason, "screen-lock" | "suspend")
}

/// `str(data.get(key) or "")`.
fn str_or_empty(data: &Value, key: &str) -> PyResult<String> {
    let value = py::dict_get(data, key)?;
    Ok(if py::truthy(value) { py::py_str(value) } else { String::new() })
}

pub fn active_intervals(afk_events: &[Value], start: i64, end: i64) -> PyResult<Vec<(i64, i64)>> {
    let mut active = Vec::new();
    let mut media_active = Vec::new();
    let mut inactive = Vec::new();
    let mut hard_inactive = Vec::new();
    for event in afk_events {
        let data = data_of(event)?;
        let Some(status) = status_of(data)? else {
            continue;
        };
        let event_start = event_start(event)?;
        let event_end = event_start + duration_ms(event)?;
        let clipped = (start.max(event_start), end.min(event_end));
        if clipped.1 > clipped.0 {
            let source = str_or_empty(data, "source")?;
            let reason = str_or_empty(data, "reason")?;
            if status == "not-afk" {
                if source == "media-playback" {
                    media_active.push(clipped);
                } else {
                    active.push(clipped);
                }
            } else {
                inactive.push(clipped);
                if is_hard_inactive(&source, &reason) {
                    hard_inactive.push(clipped);
                }
            }
        }
    }
    let mut combined = subtract(active, inactive);
    combined.extend(subtract(media_active, hard_inactive));
    Ok(merge(combined))
}

fn with_timestamp(event: &Value, segment_start: i64, segment_end: i64) -> PyResult<Value> {
    let mut map = match event {
        Value::Object(map) => map.clone(),
        other => return Err(PyErr::type_err(format!("'{}' object is not a mapping", py::type_name(other)))),
    };
    map.insert("timestamp".into(), Value::String(pytime::local_iso_from_ms(segment_start)));
    map.insert("duration".into(), py::float_value((segment_end - segment_start) as f64 / 1000.0));
    Ok(Value::Object(map))
}

pub fn active_window_events(events: &[Value], afk_events: &[Value], start: i64, end: i64) -> PyResult<Vec<Value>> {
    let active = active_intervals(afk_events, start, end)?;
    let mut clipped = Vec::new();
    for event in events {
        let event_start = event_start(event)?;
        let event_end = event_start + duration_ms(event)?;
        for (active_start, active_end) in &active {
            let segment_start = start.max(event_start).max(*active_start);
            let segment_end = end.min(event_end).min(*active_end);
            if segment_end <= segment_start {
                continue;
            }
            clipped.push(with_timestamp(event, segment_start, segment_end)?);
        }
    }
    Ok(clipped)
}

fn count_field(context: &Value, name: &str) -> PyResult<i64> {
    let value = py::dict_get(context, name)?;
    if py::truthy(value) {
        py::py_int(value)
    } else {
        Ok(0)
    }
}

/// Python `value == 1` (True and 1.0 compare equal to 1).
fn equals_one(value: &Value) -> bool {
    match value {
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64() == Some(1.0),
        _ => false,
    }
}

fn with_input_backed_recovery(afk_events: &[Value], contexts: &[Value], start: i64, end: i64) -> PyResult<Vec<Value>> {
    let mut recovered: Vec<Value> = afk_events.to_vec();
    for context in contexts {
        let mut pulses = 0i64;
        for name in ["input_keys", "input_pointer_buttons", "input_pointer_motion", "input_scroll"] {
            pulses += count_field(context, name)?;
        }
        let media_playing = py::truthy(py::dict_get(context, "media_playing")?);
        if (pulses == 0 && !media_playing) || equals_one(py::dict_get(context, "locked")?) {
            continue;
        }
        let at = millis_value(py::index(context, "timestamp")?)?;
        let context_start = start.max(at);
        let context_end = end.min(at + duration_ms(context)?);
        if context_end <= context_start {
            continue;
        }
        recovered.push(py::object(vec![
            ("timestamp", Value::String(pytime::local_iso_from_ms(context_start))),
            ("duration", py::float_value((context_end - context_start) as f64 / 1000.0)),
            (
                "data",
                py::object(vec![
                    ("status", Value::from("not-afk")),
                    ("source", Value::from(if media_playing { "media-playback" } else { "input-recovery" })),
                ]),
            ),
        ]));
    }
    Ok(recovered)
}

fn category<'a>(
    app: &str,
    title: &str,
    context: Option<&Value>,
    categories: &'a [crate::classifier::categories::CategorySpec],
) -> PyResult<&'a str> {
    use crate::classifier::categories::resolve;
    if !crate::classifier::categories::categories_path().exists() {
        return legacy_category(app, title, context);
    }
    if let Some(labels) = context.and_then(|c| c.get("category")) {
        let labels: Vec<&str> = match labels {
            Value::String(s) => vec![s],
            Value::Array(a) => a.iter().filter_map(Value::as_str).collect(),
            _ => vec![],
        };
        for label in &labels {
            if label.eq_ignore_ascii_case("unclassified") || label.eq_ignore_ascii_case("uncategorized") {
                return Ok("unclassified");
            }
            if let Some(c) = resolve(categories, label) {
                return Ok(c.id.as_str());
            }
            if resolve(&crate::classifier::categories::defaults(), label).is_some() {
                return Ok("unclassified");
            }
        }
        if !labels.is_empty() && crate::classifier::categories::categories_path().exists() {
            // An explicit removed/unknown category must not acquire an unrelated
            // category merely because this application usually does focused work.
            let legacy = legacy_category("", "", context)?;
            return Ok(resolve(categories, legacy).map(|c| c.id.as_str()).unwrap_or("unclassified"));
        }
    }
    let legacy = legacy_category(app, title, context)?;
    Ok(resolve(categories, legacy)
        .map(|c| c.id.as_str())
        .unwrap_or(if legacy == "break" { "break" } else { "unclassified" }))
}

fn legacy_category(app: &str, title: &str, context: Option<&Value>) -> PyResult<&'static str> {
    let labels = trusted_labels(context)?;
    let has = |word: &str| labels.contains(word);
    if has("uncategorized") || has("unclassified") {
        return Ok("unclassified");
    }
    if ["focused work", "work", "programming", "code"].iter().any(|w| has(w)) {
        return Ok("focused_work");
    }
    if ["comms", "communication", "im", "email"].iter().any(|w| has(w)) {
        return Ok("useful_communication");
    }
    if has("administration") || has("admin") {
        return Ok("administration");
    }
    if has("distraction") || ["media", "games", "video", "social"].iter().any(|w| has(w)) {
        return Ok("distraction");
    }
    if has("personal") || has("learning") {
        return Ok("personal");
    }
    let identity = py::lower(app);
    let heading = py::lower(title);
    if matches!(identity.as_str(), "code" | "kate" | "obsidian" | "dev.zed.zed") {
        return Ok("focused_work");
    }
    if matches!(identity.as_str(), "org.kde.okular" | "okular") {
        return Ok("focused_work");
    }
    if heading.contains("fortnite") {
        return Ok("distraction");
    }
    if heading.contains("gmail") || heading.contains("calendar") {
        return Ok("administration");
    }
    if ["mirieth", "lutristy", "shopify", "checkout", "meta ads"].iter().any(|w| heading.contains(w)) {
        return Ok("administration");
    }
    Ok("unclassified")
}

struct Row {
    start: i64,
    end: i64,
    app: String,
    title: String,
    source_ids: Vec<Value>,
}

struct Context<'a> {
    at: i64,
    value: &'a Value,
}

fn context_get<'a>(context: &'a Value, key: &str) -> &'a Value {
    py::get(context, key)
}

/// `context.get(key, default)` for a present context.
fn context_get_or<'a>(context: &'a Value, key: &str, default: &'a Value) -> &'a Value {
    match context {
        Value::Object(map) => map.get(key).unwrap_or(default),
        _ => default,
    }
}

static EMPTY_STRING: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
fn empty_string() -> &'static Value {
    EMPTY_STRING.get_or_init(|| Value::from(""))
}

static ONE: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
fn one() -> &'static Value {
    ONE.get_or_init(|| Value::from(1))
}

static DECIDER: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
fn decider() -> &'static Value {
    DECIDER.get_or_init(|| Value::from("decider"))
}

/// `build_day(events, contexts, start, end, afk_events=..., browser_events=...)`.
pub fn build_day(
    events: &[Value],
    contexts: &[Value],
    start: i64,
    end: i64,
    afk_events: Option<&[Value]>,
    browser_events: Option<&[Value]>,
) -> PyResult<Value> {
    let categories = crate::classifier::categories::active();
    let (coverage, gaps) = window_coverage(events, start, end)?;
    let mut presence_events: Vec<Value> = Vec::new();
    let clipped_events;
    let mut events: &[Value] = events;
    if let Some(afk) = afk_events {
        if !afk.is_empty() {
            presence_events = with_input_backed_recovery(afk, contexts, start, end)?;
            clipped_events = active_window_events(events, &presence_events, start, end)?;
            events = &clipped_events;
        }
    }
    let mut context_rows: Vec<Context> = Vec::with_capacity(contexts.len());
    for row in contexts {
        context_rows.push(Context { at: millis_value(py::index(row, "timestamp")?)?, value: row });
    }
    let mut rows: Vec<Row> = Vec::new();
    for event in sorted_by_timestamp(events)? {
        let raw_event_start = event_start(event)?;
        let event_start = start.max(raw_event_start);
        let event_end = end.min(raw_event_start + duration_ms(event)?);
        let data = data_of(event)?;
        let app_value = py::dict_get(data, "app")?;
        let app = py::take_chars(&if py::truthy(app_value) { py::py_str(app_value) } else { "Unknown".into() }, 255);
        let title_value = py::dict_get(data, "title")?;
        let title = py::take_chars(&if py::truthy(title_value) { py::py_str(title_value) } else { app.clone() }, 255);
        if event_end <= event_start {
            continue;
        }
        let id = py::dict_get(event, "id")?.clone();
        let merge_into_previous = match rows.last() {
            Some(previous) => {
                let same_title = previous.app == app && previous.title == title;
                let same_category = previous.app == app
                    && category(&app, &previous.title, None, &categories)? == category(&app, &title, None, &categories)?;
                (same_title || same_category) && event_start <= previous.end
            }
            None => false,
        };
        if merge_into_previous {
            let previous = rows.last_mut().expect("previous row");
            previous.end = previous.end.max(event_end);
            previous.source_ids.push(id);
        } else {
            rows.push(Row { start: event_start, end: event_end, app, title, source_ids: vec![id] });
        }
    }

    let browser_events = browser_events.unwrap_or(&[]);
    let mut cards: Vec<Value> = Vec::with_capacity(rows.len());
    let mut card_meta: Vec<(i64, i64, &str, Option<String>, bool)> = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        let nearby: Vec<&Context> =
            context_rows.iter().filter(|item| row.start - 60_000 <= item.at && item.at <= row.end + 60_000).collect();
        let title_value = Value::String(row.title.clone());
        let app_value = Value::String(row.app.clone());
        let titled: Vec<&Context> = nearby.iter().copied().filter(|item| context_get(item.value, "title") == &title_value).collect();
        let app_candidates: Vec<&Context> =
            nearby.iter().copied().filter(|item| context_get(item.value, "app") == &app_value).collect();
        let eligible = if !titled.is_empty() { &titled } else { &app_candidates };
        let mut context: Option<&Context> = None;
        for item in eligible.iter() {
            let distance = (item.at - row.start).abs();
            if context.map(|current| distance < (current.at - row.start).abs()).unwrap_or(true) {
                context = Some(item);
            }
        }
        let context_value = context.map(|item| item.value);
        let evidence: Vec<&Context> = app_candidates.iter().copied().filter(|item| row.start <= item.at && item.at <= row.end).collect();
        let mut newest_first: Vec<&Context> = evidence.clone();
        newest_first.sort_by(|left, right| right.at.cmp(&left.at));
        let output_context = newest_first.iter().find(|item| py::truthy(context_get(item.value, "focused_output")));
        let geometry_context = newest_first.iter().find(|item| {
            ["window_x", "window_y", "window_width", "window_height"].iter().any(|name| !context_get(item.value, name).is_null())
        });
        let media_context = newest_first.iter().find(|item| {
            ["media_playing", "media_player", "media_title", "media_source"].iter().any(|name| !context_get(item.value, name).is_null())
        });
        let card_category = category(&row.app, &row.title, context_value, &categories)?;
        let labels = trusted_labels(context_value)?;
        let source_category = match context_value {
            Some(context) if !labels.is_empty() => {
                let value = py::dict_get(context, "category")?;
                let value = if py::truthy(value) { value } else { &Value::Array(Vec::new()) };
                Some(join_labels(value, " / ")?)
            }
            _ => None,
        };
        let category_source: Value = if let (false, Some(context)) = (labels.is_empty(), context_value) {
            if py::truthy(context) {
                context_get_or(context, "classification_source", decider()).clone()
            } else {
                Value::from("rule")
            }
        } else {
            Value::from("rule")
        };
        let geometry = |name: &str| {
            geometry_context
                .map(|item| context_get(item.value, name).clone())
                .unwrap_or(Value::Null)
        };
        let browser = if is_browser_app(&row.app) {
            browser_evidence(browser_events, row.start, row.end)?
        } else {
            Value::Null
        };
        let media = match media_context {
            Some(item) if py::truthy(item.value) => py::object(vec![
                ("playing", Value::Bool(py::truthy(context_get(item.value, "media_playing")))),
                ("player", opt_text(bounded_text(context_get(item.value, "media_player"), 255))),
                ("title", opt_text(bounded_text(context_get(item.value, "media_title"), 512))),
                ("source", opt_text(bounded_text(context_get(item.value, "media_source"), 64))),
            ]),
            _ => Value::Null,
        };
        let mut input_available = !evidence.is_empty();
        for item in &evidence {
            if !py::truthy(context_get_or(item.value, "input_available", one())) {
                input_available = false;
                break;
            }
        }
        let mut sums = [0i64; 4];
        for item in &evidence {
            for (slot, name) in ["input_keys", "input_pointer_buttons", "input_pointer_motion", "input_scroll"].iter().enumerate() {
                sums[slot] += count_field(item.value, name)?;
            }
        }
        let id_sources: Vec<&Value> = if !evidence.is_empty() {
            evidence.iter().map(|item| item.value).collect()
        } else {
            context_value.into_iter().collect()
        };
        let mut observation_ids: Vec<i64> = Vec::new();
        for item in id_sources {
            if !context_get(item, "id").is_null() {
                let id = py::py_int(py::index(item, "id")?)?;
                if !observation_ids.contains(&id) {
                    observation_ids.push(id);
                }
            }
        }
        let screenshot = context_value.map(|c| context_get(c, "screenshot").clone()).unwrap_or(Value::Null);
        let ocr = context_value.map(|c| context_get_or(c, "ocr_text", empty_string()).clone()).unwrap_or(Value::from(""));
        let foreground = context_value
            .map(|c| context_get_or(c, "foreground_ocr_text", empty_string()).clone())
            .unwrap_or(Value::from(""));
        let confidence = context_value.map(|c| context_get(c, "category_confidence").clone()).unwrap_or(Value::Null);
        let focused_output = output_context
            .map(|item| context_get_or(item.value, "focused_output", empty_string()).clone())
            .unwrap_or(Value::from(""));
        card_meta.push((row.start, row.end, card_category, source_category.clone(), category_source == Value::from("decider")));
        cards.push(py::object(vec![
            ("id", Value::String(format!("{}-{}", row.start, index))),
            ("start", Value::from(row.start)),
            ("end", Value::from(row.end)),
            ("durationMs", Value::from(row.end - row.start)),
            ("app", Value::String(row.app.clone())),
            ("title", Value::String(row.title.clone())),
            ("category", Value::from(card_category)),
            ("screenshot", screenshot),
            ("ocr", ocr),
            ("foregroundOcr", foreground),
            ("categorySource", category_source),
            ("categoryConfidence", confidence),
            ("sourceCategory", source_category.map(Value::String).unwrap_or(Value::Null)),
            ("focusedOutput", focused_output),
            (
                "windowGeometry",
                py::object(vec![
                    ("x", geometry("window_x")),
                    ("y", geometry("window_y")),
                    ("width", geometry("window_width")),
                    ("height", geometry("window_height")),
                ]),
            ),
            ("browser", browser),
            ("media", media),
            ("presence", Value::Array(presence_evidence(&presence_events, row.start, row.end)?)),
            ("inputAvailable", Value::Bool(input_available)),
            (
                "inputPulses",
                py::object(vec![
                    ("keys", Value::from(sums[0])),
                    ("pointerButtons", Value::from(sums[1])),
                    ("pointerMotion", Value::from(sums[2])),
                    ("scroll", Value::from(sums[3])),
                ]),
            ),
            ("observationIds", Value::Array(observation_ids.into_iter().map(Value::from).collect())),
        ]));
        let _ = &row.source_ids;
    }
    let spans: Vec<(i64, i64)> = card_meta.iter().map(|(s, e, ..)| (*s, *e)).collect();
    let partition = attribute_cards(&spans, start, end);
    let mut totals: Map<String, Value> = Map::new();
    let mut focus_totals: Vec<(String, i64)> = Vec::new();
    let mut reviewed_ms = 0i64;
    let mut total_ms = 0i64;
    for (left, right, order) in &partition {
        let (_, _, card_category, source_category, is_decider) = &card_meta[*order];
        let duration = right - left;
        total_ms += duration;
        let current = totals.get(*card_category).and_then(Value::as_i64).unwrap_or(0);
        totals.insert(card_category.to_string(), Value::from(current + duration));
        if crate::classifier::categories::kind(&categories, card_category) == "focus" {
            let name = if crate::classifier::categories::categories_path().exists() {
                crate::classifier::categories::resolve(&categories, card_category)
                    .map(|c| c.name.clone())
                    .unwrap_or_default()
            } else {
                source_category
                    .clone()
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| "Focused work".into())
            };
            match focus_totals.iter_mut().find(|(existing, _)| *existing == name) {
                Some(entry) => entry.1 += duration,
                None => focus_totals.push((name, duration)),
            }
        }
        if *is_decider {
            reviewed_ms += duration;
        }
    }
    focus_totals.sort_by(|left, right| (-left.1, &left.0).cmp(&(-right.1, &right.0)));
    let focus_categories: Vec<Value> = focus_totals
        .into_iter()
        .map(|(name, duration)| py::object(vec![("name", Value::String(name)), ("durationMs", Value::from(duration))]))
        .collect();
    let _ = &NONE;
    Ok(py::object(vec![
        ("start", Value::from(start)),
        ("end", Value::from(end)),
        ("coverage", coverage),
        ("gaps", Value::Array(gaps)),
        ("totalMs", Value::from(total_ms)),
        ("modelReviewedMs", Value::from(reviewed_ms)),
        (
            "focusedMs",
            Value::from(
                totals
                    .iter()
                    .filter(|(id, _)| crate::classifier::categories::kind(&categories, id) == "focus")
                    .map(|(_, v)| v.as_i64().unwrap_or(0))
                    .sum::<i64>(),
            ),
        ),
        (
            "distractedMs",
            Value::from(
                totals
                    .iter()
                    .filter(|(id, _)| crate::classifier::categories::kind(&categories, id) == "distraction")
                    .map(|(_, v)| v.as_i64().unwrap_or(0))
                    .sum::<i64>(),
            ),
        ),
        (
            "neutralMs",
            Value::from(
                totals
                    .iter()
                    .filter(|(id, _)| crate::classifier::categories::kind(&categories, id) == "neutral")
                    .map(|(_, v)| v.as_i64().unwrap_or(0))
                    .sum::<i64>(),
            ),
        ),
        ("categories", Value::Object(totals)),
        ("focusCategories", Value::Array(focus_categories)),
        ("cards", Value::Array(cards)),
    ]))
}

/// Exposed for reconcile, which reads raw (un-clamped) durations.
pub fn raw_event_duration_ms(event: &Value) -> PyResult<i64> {
    raw_duration_ms(event)
}

pub fn event_start_ms(event: &Value) -> PyResult<i64> {
    event_start(event)
}

pub fn event_duration_ms(event: &Value) -> PyResult<i64> {
    duration_ms(event)
}
