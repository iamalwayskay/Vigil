//! Drain SQLite classification evidence; legacy publication is explicitly opt-in.

use serde_json::Value;
use std::path::PathBuf;

use crate::classifier::provider::ActivityClassifier;
use crate::classifier::rules::{self, CategoryRule};
use crate::classifier::{self, ActivityInput, ModelConfig, TagDecision};
use crate::config;
use crate::py::{self, PyErr, PyResult};
use crate::service::{classify_lock_dir, ensure_bucket, get_json, publish_cards};
use crate::store::ContextStore;
use crate::store::Decision;

pub const DEFAULT_LIMIT: i64 = 96;

pub fn drain_backlog(store: &mut ContextStore, classes: &Value, limit: i64) -> PyResult<i64> {
    drain_scheduled(
        store,
        classes,
        limit,
        &classifier::load_model_config(),
        &classify_lock_dir(), false, false)
}

pub fn drain_backlog_in(
    store: &mut ContextStore,
    classes: &Value,
    limit: i64,
    decider: &str,
    lock_dir: &std::path::Path,
) -> PyResult<i64> {
    let cfg = ModelConfig {
        mode: "decision_router".into(),
        decider_url: Some(decider.into()),
        ..ModelConfig::default()
    };
    drain_configured(store, classes, limit, &cfg, lock_dir, None, false)
}

fn classes_of(settings: &Value) -> PyResult<Value> {
    Ok(match py::dict_get(settings, "classes")? {
        Value::Null if settings.get("classes").is_none() => Value::Array(Vec::new()),
        other => other.clone(),
    })
}

/// Classify the native store without requiring a collector or model server.
pub fn main(database: Option<PathBuf>, limit: Option<i64>) -> PyResult<u8> {
    main_with_force(database, limit, std::env::args().any(|a| a == "--force"))
}
pub fn main_with_force(database: Option<PathBuf>, limit: Option<i64>, force: bool) -> PyResult<u8> {
    let limit = limit.unwrap_or(DEFAULT_LIMIT).min(DEFAULT_LIMIT);
    if limit < 0 {
        return Err(PyErr::value("--limit must be an integer"));
    }
    let database = database.unwrap_or_else(|| config::data_root().join("context.sqlite3"));
    // Optional legacy classes/publication must never prevent native classification.
    let legacy =
        config::legacy_collector_base().filter(|url| crate::core::safe_loopback_url(url).is_ok());
    let classes = legacy
        .as_ref()
        .and_then(|base| get_json(&format!("{base}/api/0/settings")).ok())
        .and_then(|settings| classes_of(&settings).ok())
        .unwrap_or_else(|| Value::Array(vec![]));
    let mut store = ContextStore::open(&database)?;
    let before = store.pending(limit.saturating_add(1))?.len() as i64;
    let completed = drain_scheduled(
        &mut store,
        &classes,
        limit,
        &classifier::load_model_config(),
        &classify_lock_dir(),
        force,
        true,
    )?;
    if let Some(base) = legacy {
        let _ = (|| -> PyResult<()> {
            let info = get_json(&format!("{base}/api/0/info"))?;
            let host = py::py_str(py::index(&info, "hostname")?);
            let bucket = ensure_bucket(&base, &host)?;
            publish_cards(&mut store, &base, &bucket)
        })();
    }
    let more = before > limit || !store.pending(1)?.is_empty();
    println!(
        "vigil-classifier: completed={completed} pending={}",
        if more { "more" } else { "0" }
    );
    Ok(0)
}

/// Scheduling applies only to automatic drains. Direct drain_configured calls
/// are explicit work and bypass it. Retry requests persist across processes.
pub fn schedule_due_at(store: &ContextStore, cfg: &ModelConfig, now: jiff::Timestamp, force: bool) -> PyResult<bool> {
    use rusqlite::OptionalExtension;
    let schedule: Option<(i64, bool)> = store
        .connection
        .query_row("SELECT last_run_ms,force_requested FROM classification_schedule WHERE id=1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    if force || schedule.is_some_and(|(_, retry)| retry) {
        return Ok(true);
    }
    let ms = now.as_millisecond();
    if schedule.is_some_and(|(last, _)| ms.saturating_sub(last) < cfg.schedule.interval_minutes as i64 * 60_000) {
        return Ok(false);
    }
    let idle=store.connection.query_row("SELECT status='afk' AND timestamp_ms+duration_ms>=? FROM afk_events WHERE timestamp_ms<=? ORDER BY timestamp_ms DESC,id DESC LIMIT 1",rusqlite::params![ms-60_000,ms],|r|r.get::<_,bool>(0)).optional()?.unwrap_or(false);
    let hour = now.to_zoned(jiff::tz::TimeZone::try_system().unwrap_or(jiff::tz::TimeZone::UTC)).hour() as u8;
    Ok(cfg.schedule.allows(hour, idle))
}
pub fn drain_scheduled(
    store: &mut ContextStore,
    classes: &Value,
    limit: i64,
    cfg: &ModelConfig,
    lock_dir: &std::path::Path,
    force: bool,
    run_ocr: bool,
) -> PyResult<i64> {
    if limit < 0 {
        return Err(PyErr::value("--limit must be an integer"));
    }
    let now = jiff::Timestamp::now();
    if !schedule_due_at(store, cfg, now, force)? {
        return Ok(0);
    }
    let Some(_lock) = classifier_lock(lock_dir)? else { return Ok(0); };
    // One small writer transaction claims the interval without holding SQLite
    // open across OCR/network work. Skipped runs make no persistent writes.
    store.connection.execute_batch("BEGIN IMMEDIATE")?;
    let claim = (|| -> PyResult<bool> {
        if !schedule_due_at(store, cfg, now, force)? {
            return Ok(false);
        }
        store.connection.execute("INSERT INTO classification_schedule(id,last_run_ms,force_requested) VALUES(1,?,0) ON CONFLICT(id) DO UPDATE SET last_run_ms=excluded.last_run_ms,force_requested=0",[now.as_millisecond()])?;
        Ok(true)
    })();
    let claimed = match claim {
        Ok(claimed) => {
            store.connection.execute_batch("COMMIT")?;
            claimed
        }
        Err(error) => {
            let _ = store.connection.execute_batch("ROLLBACK");
            return Err(error);
        }
    };
    if !claimed {
        return Ok(0);
    }
    drain_unlocked(store, classes, limit.min(DEFAULT_LIMIT), cfg, run_ocr)
}

fn save(store: &mut ContextStore, row: &crate::store::Record, tag: &TagDecision) -> PyResult<()> {
    let id = row
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| PyErr::value("missing observation id"))?;
    store.mark_classified(
        id,
        &Decision {
            category: tag.category.clone(),
            category_confidence: tag.confidence,
            same_task: false,
            same_task_confidence: 0.0,
        },
        &tag.source,
    )
}
fn match_rules(
    input: &ActivityInput,
    custom: &[CategoryRule],
    classes: &Value,
) -> Option<TagDecision> {
    let user: Vec<_> = custom
        .iter()
        .filter(|r| r.source != "builtin")
        .cloned()
        .collect();
    let mut builtin: Vec<_> = custom
        .iter()
        .filter(|r| r.source == "builtin")
        .cloned()
        .collect();
    builtin.extend(rules::builtin_rules());
    rules::classify_with_rules(input, &user)
        .or_else(|| {
            rules::activitywatch_decision(
                input,
                classes.as_array().map(Vec::as_slice).unwrap_or(&[]),
            )
        })
        .or_else(|| rules::classify_with_rules(input, &builtin))
}
/// Rules always run before an adapter; injected providers make this testable
/// without touching model servers. The caller owns the shared classifier lock.
pub fn classify_backlog_with(
    store: &mut ContextStore,
    classes: &Value,
    limit: i64,
    provider: &dyn ActivityClassifier,
) -> PyResult<i64> {
    let custom = rules::load_rules(&store.connection)?;
    let rows = store.pending_for_classification(limit.clamp(0, DEFAULT_LIMIT))?;
    classify_rows(store, classes, &custom, rows, provider)
}
fn classify_rows(
    store: &mut ContextStore,
    classes: &Value,
    custom: &[CategoryRule],
    rows: Vec<crate::store::Record>,
    provider: &dyn ActivityClassifier,
) -> PyResult<i64> {
    let categories: Vec<Vec<String>> = classes
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            v.get("name")
                .and_then(Value::as_array)
                .filter(|a| a.iter().all(Value::is_string))
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
        })
        .collect();
    let mut completed = 0;
    let mut unmatched = vec![];
    let mut inputs = vec![];
    for row in rows {
        let mut input = ActivityInput::from_row(&row);
        input.categories = categories.clone();
        if let Some(tag) = match_rules(&input, custom, classes) {
            save(store, &row, &tag)?;
            completed += 1;
        } else {
            unmatched.push(row);
            inputs.push(input);
        }
    }
    if !inputs.is_empty() {
        let mut decisions = provider.classify_batch(&inputs).into_iter();
        for row in unmatched {
            let tag = decisions
                .next()
                .and_then(Result::ok)
                .flatten()
                .unwrap_or_else(TagDecision::unclassified);
            save(store, &row, &tag)?;
            completed += 1;
        }
    }
    Ok(completed)
}
/// Same lock as the legacy service path: no duplicate OCR/model processes.
pub fn drain_configured(
    store: &mut ContextStore,
    classes: &Value,
    limit: i64,
    cfg: &ModelConfig,
    lock_dir: &std::path::Path,
    _collector: Option<(&str, &str)>,
    run_ocr: bool,
) -> PyResult<i64> {
    if limit < 0 {
        return Err(PyErr::value("--limit must be an integer"));
    }
    let Some(_lock) = classifier_lock(lock_dir)? else { return Ok(0); };
    drain_unlocked(store, classes, limit, cfg, run_ocr)
}
fn classifier_lock(lock_dir: &std::path::Path) -> PyResult<Option<std::fs::File>> {
    let lock = std::fs::OpenOptions::new().append(true).read(true).create(true).open(lock_dir.join("vigil-classify.lock"))?;
    Ok(crate::platform::try_lock_exclusive(&lock)?.then_some(lock))
}
fn drain_unlocked(store: &mut ContextStore, classes: &Value, limit: i64, cfg: &ModelConfig, run_ocr: bool) -> PyResult<i64> {
    let custom = rules::load_rules(&store.connection)?;
    let mut pending = store.pending_for_classification(limit)?;
    enrich_browser_urls(store, &mut pending);
    let mut unresolved = vec![];
    let mut completed = 0;
    for row in pending {
        if let Some(tag) = match_rules(&ActivityInput::from_row(&row), &custom, classes) {
            save(store, &row, &tag)?;
            completed += 1;
        } else {
            unresolved.push(row);
        }
    }
    if unresolved.is_empty() {
        return Ok(completed);
    }
    // Selecting rules_only starts neither OCR nor discovery/network traffic.
    let provider = classifier::build_provider(cfg);
    if run_ocr && provider.name() != "rules_only" {
        let _ = crate::service::process_pending_ocr(store, limit);
        // Refresh OCR without losing browser enrichment or the bounded queue.
        for row in &mut unresolved {
            if let Some(id) = row.get("id").and_then(Value::as_i64) {
                if let Ok(ocr) = store.connection.query_row(
                    "SELECT foreground_ocr_text FROM observations WHERE id=?",
                    [id],
                    |r| r.get::<_, String>(0),
                ) {
                    row.insert("foreground_ocr_text".into(), Value::String(ocr));
                }
            }
        }
    }
    completed += classify_rows(store, classes, &custom, unresolved, provider.as_ref())?;
    Ok(completed)
}

/// Native browser evidence stays time-bounded; no collector request is made.
fn enrich_browser_urls(store: &ContextStore, rows: &mut [crate::store::Record]) {
    use crate::pytime;
    let browser = |row: &crate::store::Record| {
        let app = row
            .get("app")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_lowercase();
        [
            "firefox",
            "chrome",
            "chromium",
            "brave",
            "vivaldi",
            "librewolf",
            "zen",
            "opera",
            "edge",
        ]
        .iter()
        .any(|b| app.contains(b))
    };
    let times: Vec<i64> = rows
        .iter()
        .filter(|r| browser(r))
        .filter_map(|r| {
            r.get("timestamp")
                .and_then(Value::as_str)
                .and_then(|t| pytime::parse_iso_micros(t).ok())
        })
        .collect();
    let (Some(min), Some(max)) = (times.iter().min(), times.iter().max()) else {
        return;
    };
    let spans: Vec<_> = store
        .browser_events_in_range(min / 1000 - 15_000, max / 1000 + 15_001)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|event| {
            let ts = event.get("timestamp_ms")?.as_i64()?.saturating_mul(1000);
            let duration = event.get("duration_ms")?.as_i64()?.saturating_mul(1000);
            let url = crate::core::sanitize_browser_url(event.get("url")?.as_str()?);
            (!url.is_empty()).then(|| (ts, ts.saturating_add(duration), url))
        })
        .collect();
    for row in rows.iter_mut().filter(|r| browser(r)) {
        let Some(ts) = row
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(|t| pytime::parse_iso_micros(t).ok())
        else {
            continue;
        };
        if let Some((_, _, url)) = spans
            .iter()
            .filter(|(a, b, _)| {
                ts >= a.saturating_sub(15_000_000) && ts <= b.saturating_add(15_000_000)
            })
            .min_by_key(|(a, b, _)| {
                if ts < *a {
                    a.saturating_sub(ts)
                } else if ts > *b {
                    ts.saturating_sub(*b)
                } else {
                    0
                }
            })
        {
            row.insert("browser_url".into(), Value::String(url.clone()));
        }
    }
}
