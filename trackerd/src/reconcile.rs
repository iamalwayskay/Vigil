//! Port of `reconcile.py`: recover classification evidence from canonical
//! collector window history. Never reconstructs screenshots, OCR or time.

use jiff::civil::Date;
use serde_json::Value;
use std::collections::BTreeSet;
use std::time::Duration;

use crate::http;
use crate::py::{self, PyErr, PyResult};
use crate::pytime;
use crate::store::{ContextStore, Observation};
use crate::timeline::{active_window_events, event_start_ms, millis_value, raw_event_duration_ms};

fn historical_media_title(app: &str, title: &str) -> bool {
    let identity = py::lower(app);
    let identity = py::strip(&identity);
    let heading = py::lower(title);
    let heading = py::strip(&heading);
    if identity == "spotify" {
        return !matches!(heading, "" | "spotify");
    }
    if heading.contains("youtube") {
        return !heading.starts_with("youtube —") && !heading.starts_with("youtube -");
    }
    ["twitch", "netflix", "vimeo", "erome"].iter().any(|name| heading.contains(name))
}

fn subtract_intervals(interval: (i64, i64), blocked: &[(i64, i64)]) -> Vec<(i64, i64)> {
    let mut blocked = blocked.to_vec();
    blocked.sort();
    let mut result = vec![interval];
    for (blocked_start, blocked_end) in blocked {
        let mut remaining = Vec::new();
        for (left, right) in result {
            if blocked_end <= left || blocked_start >= right {
                remaining.push((left, right));
            } else {
                if left < blocked_start {
                    remaining.push((left, blocked_start));
                }
                if blocked_end < right {
                    remaining.push((blocked_end, right));
                }
            }
        }
        result = remaining;
    }
    result
}

fn data_of(event: &Value) -> PyResult<&Value> {
    let data = py::dict_get(event, "data")?;
    Ok(if py::truthy(data) { data } else { &py::EMPTY_OBJECT })
}

fn str_or_empty(data: &Value, key: &str) -> PyResult<String> {
    let value = py::dict_get(data, key)?;
    Ok(if py::truthy(value) { py::py_str(value) } else { String::new() })
}

fn app_title(event: &Value) -> PyResult<(String, String)> {
    let data = data_of(event)?;
    let app_value = py::dict_get(data, "app")?;
    let app = py::take_chars(
        &if py::truthy(app_value) {
            py::py_str(app_value)
        } else {
            "Unknown".into()
        },
        255,
    );
    let title_value = py::dict_get(data, "title")?;
    let title = py::take_chars(
        &if py::truthy(title_value) {
            py::py_str(title_value)
        } else {
            app.clone()
        },
        255,
    );
    Ok((app, title))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    pub timestamp: String,
    pub duration: f64,
    pub app: String,
    pub title: String,
    pub source_key: String,
    pub media: Option<(String, String, String)>,
}

/// Infer only historical foreground-media spans hidden by input-only AFK.
pub fn media_recovery_candidates(events: &[Value], afk_events: &[Value], start: i64, end: i64) -> PyResult<Vec<Candidate>> {
    let mut canonical = Vec::new();
    let mut hard = Vec::new();
    for event in afk_events {
        let data = data_of(event)?;
        if py::dict_get(data, "status")? != &Value::from("afk") {
            continue;
        }
        let at = millis_value(py::index(event, "timestamp")?)?;
        let left = start.max(at);
        let right = end.min(at + raw_event_duration_ms(event)?);
        if right <= left {
            continue;
        }
        let source = str_or_empty(data, "source")?;
        let reason = str_or_empty(data, "reason")?;
        if matches!(source.as_str(), "activitywatch-context" | "lock-correction") || matches!(reason.as_str(), "screen-lock" | "suspend") {
            hard.push((left, right));
        } else {
            canonical.push((left, right));
        }
    }
    let mut candidates = Vec::new();
    for event in events {
        let (app, title) = app_title(event)?;
        if !historical_media_title(&app, &title) {
            continue;
        }
        let at = millis_value(py::index(event, "timestamp")?)?;
        let event_start = start.max(at);
        let event_end = end.min(at + raw_event_duration_ms(event)?);
        for (afk_start, afk_end) in &canonical {
            let overlap = (event_start.max(*afk_start), event_end.min(*afk_end));
            if overlap.1 <= overlap.0 {
                continue;
            }
            for (left, right) in subtract_intervals(overlap, &hard) {
                if right <= left {
                    continue;
                }
                let id = py::py_str(py::dict_get(event, "id")?);
                candidates.push(Candidate {
                    timestamp: pytime::utc_iso_from_ms(left),
                    duration: (right - left) as f64 / 1000.0,
                    app: app.clone(),
                    title: title.clone(),
                    source_key: format!("media-window:{id}:{left}:{right}"),
                    media: Some((app.clone(), title.clone(), "foreground-title-inference".into())),
                });
            }
        }
    }
    Ok(candidates)
}

pub fn import_media_recovery_candidates(store: &mut ContextStore, candidates: &[Candidate]) -> PyResult<i64> {
    let mut imported = 0;
    for candidate in candidates {
        if store.has_source_key(&candidate.source_key)? {
            continue;
        }
        let (player, title, source) = candidate.media.clone().unwrap_or_default();
        store.add_observation(&Observation {
            timestamp: candidate.timestamp.clone(),
            duration: candidate.duration,
            app: candidate.app.clone(),
            title: candidate.title.clone(),
            media_playing: true,
            media_player: player,
            media_title: title,
            media_source: source,
            capture_source: "media-title-recovery".into(),
            source_key: candidate.source_key.clone(),
            ..Default::default()
        })?;
        imported += 1;
    }
    Ok(imported)
}

pub fn recovery_candidates(events: &[Value], afk_events: &[Value], contexts: &[Value], start: i64, end: i64) -> PyResult<Vec<Candidate>> {
    let mut points = Vec::with_capacity(contexts.len());
    for row in contexts {
        let at = millis_value(py::index(row, "timestamp")?)?;
        let app = py::dict_get(row, "app")?;
        points.push((at, if py::truthy(app) { py::py_str(app) } else { String::new() }));
    }
    let mut recovered: BTreeSet<String> = BTreeSet::new();
    for row in contexts {
        let key = py::dict_get(row, "source_key")?;
        let key = if py::truthy(key) { py::py_str(key) } else { String::new() };
        if key.starts_with("activitywatch-window:") {
            let tail = key.split_once(':').map(|(_, tail)| tail).unwrap_or("");
            recovered.extend(tail.split(',').map(String::from));
        }
    }
    struct Uncovered {
        start: i64,
        end: i64,
        app: String,
        title: String,
        source_ids: Vec<String>,
    }
    let mut uncovered = Vec::new();
    for event in active_window_events(events, afk_events, start, end)? {
        let id = py::py_str(py::dict_get(&event, "id")?);
        if recovered.contains(&id) {
            continue;
        }
        let event_start = event_start_ms(&event)?;
        let event_end = event_start + raw_event_duration_ms(&event)?;
        let (app, title) = app_title(&event)?;
        if points
            .iter()
            .any(|(at, context_app)| *context_app == app && event_start - 60_000 <= *at && *at <= event_end + 60_000)
        {
            continue;
        }
        uncovered.push(Uncovered {
            start: event_start,
            end: event_end,
            app,
            title,
            source_ids: vec![id],
        });
    }
    uncovered.sort_by_key(|row| row.start);
    let mut merged: Vec<Uncovered> = Vec::new();
    for item in uncovered {
        if let Some(previous) = merged.last_mut() {
            if previous.app == item.app && previous.title == item.title && item.start - previous.end <= 10_000 {
                previous.end = previous.end.max(item.end);
                previous.source_ids.extend(item.source_ids);
                continue;
            }
        }
        merged.push(item);
    }
    Ok(merged
        .into_iter()
        .filter(|row| row.end > row.start)
        .map(|row| Candidate {
            timestamp: pytime::utc_iso_from_ms(row.start),
            duration: (row.end - row.start) as f64 / 1000.0,
            app: row.app,
            title: row.title,
            source_key: format!("activitywatch-window:{}", row.source_ids.join(",")),
            media: None,
        })
        .collect())
}

pub fn import_recovery_candidates(store: &mut ContextStore, candidates: &[Candidate]) -> PyResult<i64> {
    let mut imported = 0;
    for candidate in candidates {
        if store.has_source_key(&candidate.source_key)? {
            continue;
        }
        store.add_observation(&Observation {
            timestamp: candidate.timestamp.clone(),
            duration: candidate.duration,
            app: candidate.app.clone(),
            title: candidate.title.clone(),
            capture_source: "activitywatch-recovery".into(),
            source_key: candidate.source_key.clone(),
            ..Default::default()
        })?;
        imported += 1;
    }
    Ok(imported)
}

pub fn get_json(url: &str, timeout: f64) -> PyResult<Value> {
    let response = http::urlopen("GET", url, &[], None, Duration::from_secs_f64(timeout))?;
    py::loads(&response.body)
}

fn load_events(base: &str, bucket: &str, start: &str, end: &str) -> PyResult<Vec<Value>> {
    let query = http::urlencode(&[("start", start.to_string()), ("end", end.to_string()), ("limit", "-1".into())]);
    let url = format!("{base}/api/0/buckets/{}/events?{query}", http::quote(bucket, ""));
    match get_json(&url, 30.0)? {
        Value::Array(items) => Ok(items),
        other => Err(PyErr::attr(format!("'{}' object has no attribute 'extend'", py::type_name(&other)))),
    }
}

/// First bucket id of a type, in the collector's response order.
pub fn bucket_of_type(buckets: &Value, kind: &str) -> PyResult<Option<String>> {
    let map = buckets
        .as_object()
        .ok_or_else(|| PyErr::attr(format!("'{}' object has no attribute 'items'", py::type_name(buckets))))?;
    for (key, value) in map {
        if py::dict_get(value, "type")? == &Value::from(kind) {
            return Ok(Some(key.clone()));
        }
    }
    Ok(None)
}

pub fn buckets_of_type(buckets: &Value, kind: &str) -> PyResult<Vec<String>> {
    let map = buckets
        .as_object()
        .ok_or_else(|| PyErr::attr(format!("'{}' object has no attribute 'items'", py::type_name(buckets))))?;
    let mut result = Vec::new();
    for (key, value) in map {
        if py::dict_get(value, "type")? == &Value::from(kind) {
            result.push(key.clone());
        }
    }
    Ok(result)
}

pub fn reconcile_range(store: &mut ContextStore, start_day: Date, end_day: Date, base: &str) -> PyResult<(i64, i64, i64, i64)> {
    let zone = jiff::tz::TimeZone::try_system().unwrap_or(jiff::tz::TimeZone::UTC);
    let (start_ms, _) = crate::period::civil_day_bounds(start_day, &zone)?;
    let (end_ms, _) = crate::period::civil_day_bounds(end_day, &zone)?;
    let start_micros = start_ms * 1000;
    let end_micros = end_ms * 1000;
    let start_iso = pytime::utc_iso_z(start_micros);
    let end_iso = pytime::utc_iso_z(end_micros);
    let mut events = crate::web::native_events(store.window_events_in_range(start_ms, end_ms)?);
    let mut afk_events = crate::web::native_events(store.afk_events_in_range(start_ms, end_ms)?);
    if events.is_empty() && crate::config::legacy_collector_base().is_some() {
        crate::core::safe_loopback_url(base)?;
        let buckets = get_json(&format!("{base}/api/0/buckets"), 10.0)?;
        let window = bucket_of_type(&buckets, "currentwindow")?.filter(|name| !name.is_empty());
        let afk = bucket_of_type(&buckets, "afkstatus")?.filter(|name| !name.is_empty());
        let (Some(window), Some(afk)) = (window, afk) else {
            return Err(PyErr::value("legacy window/AFK buckets unavailable"));
        };
        events = load_events(base, &window, &start_iso, &end_iso)?;
        afk_events = load_events(base, &afk, &start_iso, &end_iso)?;
        for key in buckets_of_type(&buckets, "afkstatus-correction")? {
            afk_events.extend(load_events(base, &key, &start_iso, &end_iso)?);
        }
    }
    let contexts: Vec<Value> = store
        .observations_between(&start_iso, &end_iso)?
        .into_iter()
        .map(Value::Object)
        .collect();
    let start_ms = (pytime::micros_to_seconds(start_micros) * 1000.0).trunc() as i64;
    let end_ms = (pytime::micros_to_seconds(end_micros) * 1000.0).trunc() as i64;
    let candidates = recovery_candidates(&events, &afk_events, &contexts, start_ms, end_ms)?;
    let media = media_recovery_candidates(&events, &afk_events, start_ms, end_ms)?;
    let imported = import_recovery_candidates(store, &candidates)?;
    let media_imported = import_media_recovery_candidates(store, &media)?;
    Ok((candidates.len() as i64, imported, media.len() as i64, media_imported))
}
