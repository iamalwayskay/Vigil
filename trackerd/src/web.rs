//! Port of `web.py`: the tracker read API on the private Unix socket.
//!
//! The server mirrors Python's `BaseHTTPRequestHandler` with
//! `protocol_version = "HTTP/1.0"`: one request per connection, then close.
//! Unlike `ThreadingMixIn` it bounds concurrent connections and applies a
//! read timeout so a stalled client cannot pin a thread forever.

use rusqlite::{Connection, OpenFlags};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use crate::capture_policy::CapturePolicy;
use crate::classification_status::classification_status;
use crate::http;
use crate::py::{self, PyErr, PyResult};
use crate::pytime;
use crate::reconcile::{bucket_of_type, buckets_of_type};
use crate::store::{query_maps, ContextStore};
use crate::timeline::build_day;

pub const MAX_CONNECTIONS: usize = 16;
pub const CLIENT_TIMEOUT: Duration = Duration::from_secs(30);
/// Python sets `cache_size=-65536` (64 MB). The Rust reader keeps 4 MB so the
/// resident set stays small; pages come back from the OS cache when needed.
pub const CARD_READER_CACHE_KIB: i64 = 4096;

const GOAL_CATEGORY_KEYS: &[&str] = &[
    "focused_work",
    "useful_communication",
    "administration",
    "break",
    "personal",
    "distraction",
    "unclassified",
];

fn review_labels(key: &str) -> Option<String> {
    if key.eq_ignore_ascii_case("unclassified") {
        return Some("Unclassified".into());
    }
    // Keep Break corrections accepted for existing untouched installations.
    if key == "break" && !crate::classifier::categories::categories_path().exists() {
        return Some("Break".into());
    }
    let categories = crate::classifier::categories::active();
    crate::classifier::categories::resolve(&categories, key).map(|c| {
        if crate::classifier::categories::categories_path().exists() {
            c.id.clone()
        } else {
            c.name.clone()
        }
    })
}

/// `Path(text).name`.
pub fn path_name(text: &str) -> String {
    text.split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .last()
        .unwrap_or("")
        .to_string()
}

/// Keeps one read-only SQLite connection across dashboard refreshes.
pub struct ContextCardReader {
    database: PathBuf,
    connection: Mutex<Option<Connection>>,
}

impl ContextCardReader {
    pub fn new(database: &Path) -> Self {
        Self {
            database: database.to_path_buf(),
            connection: Mutex::new(None),
        }
    }

    fn open(&self) -> PyResult<Connection> {
        let uri = format!("file:{}?mode=ro", self.database.display());
        let connection = Connection::open_with_flags(
            uri,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch("PRAGMA query_only=ON")?;
        connection.execute_batch(&format!("PRAGMA cache_size=-{CARD_READER_CACHE_KIB}"))?;
        Ok(connection)
    }

    pub fn close(&self) {
        *self.connection.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }

    pub fn load(&self, limit: i64, start: Option<&str>, end: Option<&str>) -> PyResult<Vec<Value>> {
        let mut guard = self.connection.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none() {
            *guard = Some(self.open()?);
        }
        let connection = guard.as_ref().expect("connection");
        let columns = ContextStore::columns(connection)?;
        let mut clauses = Vec::new();
        let mut parameters: Vec<Value> = Vec::new();
        if let Some(start) = start.filter(|s| !s.is_empty()) {
            clauses.push("timestamp >= ?");
            parameters.push(Value::from(start));
        }
        if let Some(end) = end.filter(|s| !s.is_empty()) {
            clauses.push("timestamp < ?");
            parameters.push(Value::from(end));
        }
        let clause = if clauses.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", clauses.join(" AND "))
        };
        let source = if columns.contains("classification_source") {
            "classification_source".to_string()
        } else {
            "CASE WHEN category_confidence IN (0.35, 0.72) THEN 'rule' WHEN category_json IS NOT NULL THEN 'decider' END AS classification_source".to_string()
        };
        let telemetry: Vec<String> = [
            ("focused_output", "''"),
            ("window_x", "NULL"),
            ("window_y", "NULL"),
            ("window_width", "NULL"),
            ("window_height", "NULL"),
            ("input_keys", "0"),
            ("input_pointer_buttons", "0"),
            ("input_pointer_motion", "0"),
            ("input_scroll", "0"),
            ("locked", "NULL"),
            ("media_playing", "0"),
            ("media_player", "''"),
            ("media_title", "''"),
            ("media_source", "''"),
        ]
        .iter()
        .map(|(name, fallback)| {
            if columns.contains(*name) {
                name.to_string()
            } else {
                format!("{fallback} AS {name}")
            }
        })
        .collect();
        let sql = format!(
            "
                SELECT id, timestamp, duration, app, title, ocr_text, screenshot,
                       category_json, category_confidence, same_task,
                       same_task_confidence, {source}, {}
                  FROM observations{clause} ORDER BY id DESC LIMIT ?
                ",
            telemetry.join(", ")
        );
        let limit = limit.min(2000).max(1);
        let texts: Vec<String> = parameters.iter().map(|v| v.as_str().unwrap_or_default().to_string()).collect();
        let mut binds: Vec<&dyn rusqlite::ToSql> = texts.iter().map(|t| t as &dyn rusqlite::ToSql).collect();
        binds.push(&limit);
        let rows = query_maps(connection, &sql, &binds)?;
        drop(guard);
        let mut cards = Vec::with_capacity(rows.len());
        for mut item in rows {
            let encoded_truthy = py::truthy(item.get("category_json").unwrap_or(&Value::Null));
            let category = if encoded_truthy {
                match item.shift_remove("category_json") {
                    Some(Value::String(text)) => py::loads_str(&text)?,
                    Some(other) => other,
                    None => Value::Null,
                }
            } else {
                Value::Null
            };
            item.insert("category".into(), category);
            let screenshot = item.get("screenshot").cloned().unwrap_or(Value::Null);
            let shown = if py::truthy(&screenshot) {
                Value::String(format!("/screens/{}", path_name(&py::py_str(&screenshot))))
            } else {
                Value::Null
            };
            item.insert("screenshot".into(), shown);
            cards.push(Value::Object(item));
        }
        Ok(cards)
    }
}

pub fn load_recent_cards(database: &Path, limit: i64, start: Option<&str>, end: Option<&str>) -> PyResult<Vec<Value>> {
    let reader = ContextCardReader::new(database);
    let result = reader.load(limit, start, end);
    reader.close();
    result
}

pub fn load_dictations(database: &Path, start: i64, end: i64) -> PyResult<Vec<Value>> {
    if !database.is_file() {
        return Ok(Vec::new());
    }
    let uri = format!("file:{}?mode=ro", database.display());
    let connection = Connection::open_with_flags(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let mut statement = connection.prepare(
        "
            SELECT ts, text FROM transcript_history
             WHERE ts >= ? AND ts < ? AND trim(text) != ''
             ORDER BY ts, id
            ",
    )?;
    let lower = start.div_euclid(1000);
    let upper = (end + 999).div_euclid(1000);
    let mut rows = statement.query(rusqlite::params![lower, upper])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let timestamp = py::py_int(&crate::store::sql_to_json(row.get_ref(0)?))?;
        let text = py::py_str(&crate::store::sql_to_json(row.get_ref(1)?));
        result.push(py::object(vec![
            ("timestamp", Value::from(timestamp * 1000)),
            ("text", Value::from(py::strip(&text))),
        ]));
    }
    Ok(result)
}

pub fn attach_dictations(day: &mut Value, dictations: Vec<Value>) -> PyResult<()> {
    let Some(cards) = day.get_mut("cards").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    for card in cards.iter_mut() {
        if let Value::Object(map) = card {
            map.insert("dictations".into(), Value::Array(Vec::new()));
        }
    }
    for dictation in dictations {
        let timestamp = py::py_int(py::index(&dictation, "timestamp")?)?;
        let span = |card: &Value| -> (i64, i64) { (card["start"].as_i64().unwrap_or(0), card["end"].as_i64().unwrap_or(0)) };
        let mut target = cards.iter().position(|card| {
            let (start, end) = span(card);
            start <= timestamp && timestamp <= end
        });
        if target.is_none() && !cards.is_empty() {
            let distance = |card: &Value| {
                let (start, end) = span(card);
                (timestamp - start).abs().min((timestamp - end).abs())
            };
            let mut nearest = 0;
            for (index, card) in cards.iter().enumerate() {
                if distance(card) < distance(&cards[nearest]) {
                    nearest = index;
                }
            }
            if distance(&cards[nearest]) <= 120_000 {
                target = Some(nearest);
            }
        }
        if let Some(index) = target {
            if let Some(list) = cards[index].get_mut("dictations").and_then(Value::as_array_mut) {
                list.push(dictation.clone());
            }
        }
    }
    Ok(())
}

/// `safe_screenshot_path(root, name)`.
pub fn safe_screenshot_path(root: &Path, name: &str) -> PyResult<Option<PathBuf>> {
    if name.is_empty() || path_name(name) != name {
        return Ok(None);
    }
    if name.contains('\0') {
        return Err(PyErr::value("embedded null byte"));
    }
    let candidate = root.join(name);
    Ok(if candidate.is_file() { Some(candidate) } else { None })
}

fn valid_day(value: &Value) -> PyResult<String> {
    match value {
        Value::String(text) if pytime::valid_day(text) => Ok(text.clone()),
        Value::String(text) if py::char_len(text) == 10 => Err(PyErr::value("time data does not match format")),
        _ => Err(PyErr::value("invalid day")),
    }
}

fn load_goal_history(path: &Path) -> PyResult<Map<String, Value>> {
    if !path.exists() {
        return Ok(Map::new());
    }
    let bytes = std::fs::read(path)?;
    let text = String::from_utf8(bytes).map_err(|e| PyErr::new("UnicodeDecodeError", e.to_string()))?;
    match py::loads_str(&text)? {
        Value::Object(map) => Ok(map),
        _ => Ok(Map::new()),
    }
}

fn category_keys(value: Option<&Value>, default: &str) -> PyResult<Vec<Value>> {
    match value {
        None | Some(Value::Null) => Ok(vec![Value::from(default)]),
        Some(Value::Array(items)) if !items.is_empty() => {
            let mut result: Vec<Value> = Vec::new();
            for item in items {
                match item {
                    Value::String(key)
                        if GOAL_CATEGORY_KEYS.contains(&key.as_str())
                            || crate::classifier::categories::active().iter().any(|c| &c.id == key) =>
                    {
                        if !result.contains(item) {
                            result.push(item.clone());
                        }
                    }
                    _ => return Err(PyErr::value("invalid categories")),
                }
            }
            Ok(result)
        }
        _ => Err(PyErr::value("invalid categories")),
    }
}

fn goal_int(saved: &Map<String, Value>, key: &str, default: i64) -> PyResult<i64> {
    match saved.get(key) {
        None => Ok(default),
        Some(value) => py::py_int(value),
    }
}

pub fn goal_plan(path: &Path, day: &Value) -> PyResult<Value> {
    let day = valid_day(day)?;
    let history = load_goal_history(path)?;
    let source_day = history.keys().filter(|key| key.as_str() <= day.as_str()).max().cloned();
    let empty = Map::new();
    let saved = match source_day.as_ref().filter(|key| !key.is_empty()) {
        Some(key) => match history.get(key) {
            Some(Value::Object(map)) => map,
            Some(other) => return Err(PyErr::attr(format!("'{}' object has no attribute 'get'", py::type_name(other)))),
            None => &empty,
        },
        None => &empty,
    };
    Ok(py::object(vec![
        ("day", Value::String(day)),
        ("focusTargetMinutes", Value::from(goal_int(saved, "focusTargetMinutes", 270)?)),
        (
            "distractionLimitMinutes",
            Value::from(goal_int(saved, "distractionLimitMinutes", 120)?),
        ),
        (
            "focusCategoryKeys",
            Value::Array(category_keys(saved.get("focusCategoryKeys"), "focused_work")?),
        ),
        (
            "distractionCategoryKeys",
            Value::Array(category_keys(saved.get("distractionCategoryKeys"), "distraction")?),
        ),
    ]))
}

pub fn save_goal_plan(path: &Path, payload: &Value) -> PyResult<Value> {
    let Value::Object(map) = payload else {
        return Err(PyErr::value("invalid goals"));
    };
    let day = valid_day(map.get("day").unwrap_or(&Value::Null))?;
    let focus = map.get("focusTargetMinutes").unwrap_or(&Value::Null);
    let distraction = map.get("distractionLimitMinutes").unwrap_or(&Value::Null);
    if !py::is_exact_int(focus) || !py::is_exact_int(distraction) {
        return Err(PyErr::value("invalid goals"));
    }
    let (focus, distraction) = (focus.as_i64().unwrap_or(-1), distraction.as_i64().unwrap_or(-1));
    if !(0..=1440).contains(&focus) || !(0..=1440).contains(&distraction) {
        return Err(PyErr::value("invalid goals"));
    }
    let focus_categories = category_keys(map.get("focusCategoryKeys"), "focused_work")?;
    let distraction_categories = category_keys(map.get("distractionCategoryKeys"), "distraction")?;
    if focus_categories.iter().any(|key| distraction_categories.contains(key)) {
        return Err(PyErr::value("overlapping categories"));
    }
    let mut history = load_goal_history(path)?;
    let entry = py::object(vec![
        ("focusTargetMinutes", Value::from(focus)),
        ("distractionLimitMinutes", Value::from(distraction)),
        ("focusCategoryKeys", Value::Array(focus_categories)),
        ("distractionCategoryKeys", Value::Array(distraction_categories)),
    ]);
    history.insert(day.clone(), entry.clone());
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, py::dumps_sorted(&Value::Object(history)))?;
    std::fs::rename(&temporary, path)?;
    let mut result = Map::new();
    result.insert("day".into(), Value::String(day));
    if let Value::Object(entry) = entry {
        result.extend(entry);
    }
    Ok(Value::Object(result))
}

fn load_events(base: &str, bucket: &str, query: &str) -> PyResult<Value> {
    let url = format!("{base}/api/0/buckets/{}/events?{query}", http::quote(bucket, ""));
    let response = http::urlopen("GET", &url, &[], None, Duration::from_secs(5))?;
    py::loads(&response.body)
}

fn as_list(value: Value, operation: &str) -> PyResult<Vec<Value>> {
    match value {
        Value::Array(items) => Ok(items),
        other => Err(PyErr::attr(format!(
            "'{}' object has no attribute '{operation}'",
            py::type_name(&other)
        ))),
    }
}

pub fn activitywatch_day(config: &WebConfig, reader: &ContextCardReader, start: i64, end: i64) -> PyResult<Value> {
    crate::core::safe_loopback_url(&config.activitywatch_base)?;
    let response = http::urlopen(
        "GET",
        &format!("{}/api/0/buckets", config.activitywatch_base),
        &[],
        None,
        Duration::from_secs(3),
    )?;
    let buckets = py::loads(&response.body)?;
    // Python tests these names for truth: an empty bucket id counts as absent.
    let window_bucket = bucket_of_type(&buckets, "currentwindow")?.filter(|name| !name.is_empty());
    let afk_bucket = bucket_of_type(&buckets, "afkstatus")?.filter(|name| !name.is_empty());
    let correction_buckets = buckets_of_type(&buckets, "afkstatus-correction")?;
    let browser_buckets = buckets_of_type(&buckets, "web.tab.current")?;
    let Some(window_bucket) = window_bucket else {
        return Err(PyErr::value("window bucket unavailable"));
    };
    let start_iso = pytime::utc_iso_from_ms(start);
    let end_iso = pytime::utc_iso_from_ms(end);
    let query = http::urlencode(&[("start", start_iso.clone()), ("end", end_iso.clone()), ("limit", "-1".into())]);
    let base = &config.activitywatch_base;
    let events = load_events(base, &window_bucket, &query)?;
    let mut afk_events = match &afk_bucket {
        Some(bucket) => Some(load_events(base, bucket, &query)?),
        None => None,
    };
    if let Some(afk) = afk_events.take() {
        let mut list = as_list(afk, "extend")?;
        for bucket in &correction_buckets {
            let more = load_events(base, bucket, &query)?;
            list.extend(iterate(more)?);
        }
        afk_events = Some(Value::Array(list));
    }
    let mut browser_events = Vec::new();
    for bucket in &browser_buckets {
        browser_events.extend(iterate(load_events(base, bucket, &query)?)?);
    }
    let contexts = reader.load(2000, Some(&start_iso), Some(&end_iso))?;
    let events = iterate(events)?;
    let afk_list = afk_events.map(|value| iterate(value)).transpose()?;
    let mut day = build_day(&events, &contexts, start, end, afk_list.as_deref(), Some(&browser_events))?;
    let dictations = match &config.dictation_database {
        Some(dictation) => load_dictations(dictation, start, end)?,
        None => Vec::new(),
    };
    attach_dictations(&mut day, dictations)?;
    Ok(day)
}

/// `list.extend(value)` / iteration over a decoded JSON value.
fn iterate(value: Value) -> PyResult<Vec<Value>> {
    match value {
        Value::Array(items) => Ok(items),
        Value::Object(map) => Ok(map.keys().cloned().map(Value::String).collect()),
        Value::String(text) => Ok(text.chars().map(|c| Value::String(c.to_string())).collect()),
        other => Err(PyErr::type_err(format!("'{}' object is not iterable", py::type_name(&other)))),
    }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct WebConfig {
    pub database: PathBuf,
    pub screen_root: PathBuf,
    pub asset_root: PathBuf,
    pub activitywatch_base: String,
    pub dictation_database: Option<PathBuf>,
    pub policy: Arc<CapturePolicy>,
}

pub enum Listen {
    Tcp(u16),
    Unix(PathBuf),
}

struct Shared {
    config: WebConfig,
    reader: ContextCardReader,
    goals_lock: Mutex<()>,
    goals_path: PathBuf,
    browser_only: bool,
}

pub struct Dashboard {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    socket_path: Option<PathBuf>,
    pub port: Option<u16>,
    shared: Arc<Shared>,
}

impl Dashboard {
    pub fn shutdown(mut self) {
        self.stop_inner();
    }

    fn stop_inner(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(path) = &self.socket_path {
            #[cfg(unix)]
            let _ = std::os::unix::net::UnixStream::connect(path);
            #[cfg(not(unix))]
            let _ = path;
        } else if let Some(port) = self.port {
            let _ = std::net::TcpStream::connect(("127.0.0.1", port));
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        self.shared.reader.close();
        if let Some(path) = &self.socket_path {
            let _ = std::fs::remove_file(path);
        }
    }
}

impl Drop for Dashboard {
    fn drop(&mut self) {
        if self.thread.is_some() {
            self.stop_inner();
        }
    }
}

/// Counting gate bounding concurrent connection handlers.
struct Gate {
    count: Mutex<usize>,
    ready: Condvar,
}

impl Gate {
    fn enter(&self) {
        let mut count = self.count.lock().unwrap_or_else(|p| p.into_inner());
        while *count >= MAX_CONNECTIONS {
            count = self.ready.wait(count).unwrap_or_else(|p| p.into_inner());
        }
        *count += 1;
    }
    fn leave(&self) {
        let mut count = self.count.lock().unwrap_or_else(|p| p.into_inner());
        *count -= 1;
        self.ready.notify_one();
    }
}

trait Stream: Read + Write + Send {
    fn set_timeouts(&self, timeout: Duration);
}

#[cfg(unix)]
impl Stream for std::os::unix::net::UnixStream {
    fn set_timeouts(&self, timeout: Duration) {
        self.set_read_timeout(Some(timeout)).ok();
        self.set_write_timeout(Some(timeout)).ok();
    }
}

impl Stream for std::net::TcpStream {
    fn set_timeouts(&self, timeout: Duration) {
        self.set_read_timeout(Some(timeout)).ok();
        self.set_write_timeout(Some(timeout)).ok();
    }
}

pub fn start_dashboard(config: WebConfig, listen: Listen) -> PyResult<Dashboard> {
    start_server(config, listen, false)
}
pub fn start_browser_listener(config: WebConfig, port: u16) -> PyResult<Option<Dashboard>> {
    if port == 0 {
        return Ok(None);
    }
    start_server(config, Listen::Tcp(port), true).map(Some)
}
/// Port zero means an ephemeral port here, exclusively for isolated tests.
pub fn start_browser_test_listener(config: WebConfig) -> PyResult<Dashboard> {
    start_server(config, Listen::Tcp(0), true)
}
fn start_server(config: WebConfig, listen: Listen, browser_only: bool) -> PyResult<Dashboard> {
    let root = config.database.parent().unwrap_or(Path::new("."));
    let goals_path = root.join("vigil-goals.json");
    // Retain an existing goals history when upgrading an older installation.
    let legacy_goals = root.join("dayflow-goals.json");
    let goals_path = if !goals_path.exists() && legacy_goals.exists() {
        legacy_goals
    } else {
        goals_path
    };
    let shared = Arc::new(Shared {
        reader: ContextCardReader::new(&config.database),
        config,
        goals_lock: Mutex::new(()),
        goals_path,
        browser_only,
    });
    let stop = Arc::new(AtomicBool::new(false));
    let gate = Arc::new(Gate {
        count: Mutex::new(0),
        ready: Condvar::new(),
    });
    match listen {
        // Without Unix sockets (Windows) the private API is served over TCP only.
        #[cfg(not(unix))]
        Listen::Unix(_) => Err(PyErr::new("OSError", "Unix sockets are not available here; listen on TCP")),
        #[cfg(unix)]
        Listen::Unix(socket_path) => {
            use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
            use std::os::unix::net::UnixListener;
            if !socket_path.is_absolute() {
                return Err(PyErr::value("tracker socket must be absolute"));
            }
            let parent = socket_path.parent().unwrap_or(Path::new("/"));
            std::fs::create_dir_all(parent)?;
            std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))?;
            if let Ok(metadata) = std::fs::symlink_metadata(&socket_path) {
                if !metadata.file_type().is_socket() || metadata.uid() != rustix::process::getuid().as_raw() {
                    return Err(PyErr::value("unsafe tracker socket"));
                }
                std::fs::remove_file(&socket_path)?;
            }
            let listener = UnixListener::bind(&socket_path)?;
            std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600))?;
            let (thread_stop, thread_shared) = (stop.clone(), shared.clone());
            let thread = std::thread::Builder::new().name("context-dashboard".into()).spawn(move || {
                for connection in listener.incoming() {
                    if thread_stop.load(Ordering::SeqCst) {
                        break;
                    }
                    if let Ok(stream) = connection {
                        spawn_handler(Box::new(stream), thread_shared.clone(), gate.clone());
                    }
                }
            })?;
            Ok(Dashboard {
                stop,
                thread: Some(thread),
                socket_path: Some(socket_path),
                port: None,
                shared,
            })
        }
        Listen::Tcp(port) => {
            let listener = std::net::TcpListener::bind(("127.0.0.1", port))?;
            let port = listener.local_addr()?.port();
            let (thread_stop, thread_shared) = (stop.clone(), shared.clone());
            let thread = std::thread::Builder::new().name("context-dashboard".into()).spawn(move || {
                for connection in listener.incoming() {
                    if thread_stop.load(Ordering::SeqCst) {
                        break;
                    }
                    if let Ok(stream) = connection {
                        spawn_handler(Box::new(stream), thread_shared.clone(), gate.clone());
                    }
                }
            })?;
            Ok(Dashboard {
                stop,
                thread: Some(thread),
                socket_path: None,
                port: Some(port),
                shared,
            })
        }
    }
}

fn spawn_handler(stream: Box<dyn Stream>, shared: Arc<Shared>, gate: Arc<Gate>) {
    spawn_gated(&gate, move || handle_connection(stream, &shared));
}

/// One held gate slot, released on drop: after the handler returns, when it
/// panics, and when the thread cannot be spawned (the closure is dropped).
struct GateSlot(Arc<Gate>);

impl Drop for GateSlot {
    fn drop(&mut self) {
        self.0.leave();
    }
}

/// Run `job` on its own thread while holding one gate slot.
fn spawn_gated(gate: &Arc<Gate>, job: impl FnOnce() + Send + 'static) -> Option<JoinHandle<()>> {
    gate.enter();
    let slot = GateSlot(gate.clone());
    std::thread::Builder::new()
        .name("context-request".into())
        .stack_size(1024 * 1024)
        .spawn(move || {
            let _slot = slot;
            job();
        })
        .ok()
}

struct Request {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

enum Reply {
    Simple {
        status: u16,
        body: Vec<u8>,
        content_type: String,
    },
    Raw {
        status: u16,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    },
    Error {
        status: u16,
        message: String,
    },
    /// The Python handler raised: the connection closes without a response.
    Drop,
}

fn simple(status: u16, body: impl Into<Vec<u8>>, content_type: &str) -> Reply {
    Reply::Simple {
        status,
        body: body.into(),
        content_type: content_type.into(),
    }
}

fn json_reply(status: u16, body: &[u8]) -> Reply {
    simple(status, body.to_vec(), "application/json")
}

pub fn reason_phrase(status: u16) -> &'static str {
    match status {
        100 => "Continue",
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Request Entity Too Large",
        414 => "Request-URI Too Long",
        422 => "Unprocessable Entity",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        505 => "HTTP Version Not Supported",
        _ => "",
    }
}

fn read_line_limited(reader: &mut impl BufRead, limit: u64) -> std::io::Result<Vec<u8>> {
    let mut line = Vec::new();
    reader.by_ref().take(limit).read_until(b'\n', &mut line)?;
    Ok(line)
}

fn handle_connection(stream: Box<dyn Stream>, shared: &Shared) {
    stream.set_timeouts(CLIENT_TIMEOUT);
    let mut reader = BufReader::with_capacity(8 * 1024, stream);
    let reply_and_method = (|| -> Option<(Reply, String)> {
        let raw = read_line_limited(&mut reader, 65_537).ok()?;
        if raw.is_empty() {
            return None;
        }
        if raw.len() > 65_536 {
            return Some((
                Reply::Error {
                    status: 414,
                    message: "Request-URI Too Long".into(),
                },
                String::new(),
            ));
        }
        let line: String = raw.iter().map(|b| *b as char).collect();
        let line = line.trim_end_matches(['\r', '\n']);
        let words: Vec<&str> = line.split_whitespace().collect();
        if words.is_empty() {
            return None;
        }
        if words.len() >= 3 {
            let version = words[words.len() - 1];
            let parsed = version
                .strip_prefix("HTTP/")
                .and_then(|number| number.split_once('.'))
                .and_then(|(major, minor)| Some((major.parse::<u32>().ok()?, minor.parse::<u32>().ok()?)));
            match parsed {
                None => {
                    return Some((
                        Reply::Error {
                            status: 400,
                            message: format!("Bad request version ({})", py::py_repr_str(version)),
                        },
                        String::new(),
                    ))
                }
                Some((major, _)) if major >= 2 => {
                    return Some((
                        Reply::Error {
                            status: 505,
                            message: format!("Invalid HTTP version ({version})"),
                        },
                        String::new(),
                    ))
                }
                _ => {}
            }
        }
        if !(2..=3).contains(&words.len()) {
            return Some((
                Reply::Error {
                    status: 400,
                    message: format!("Bad request syntax ({})", py::py_repr_str(line)),
                },
                String::new(),
            ));
        }
        let method = words[0].to_string();
        if words.len() == 2 && method != "GET" {
            return Some((
                Reply::Error {
                    status: 400,
                    message: "Bad HTTP/0.9 request type".into(),
                },
                method,
            ));
        }
        let mut target = words[1].to_string();
        if target.starts_with("//") {
            target = format!("/{}", target.trim_start_matches('/'));
        }
        let mut headers = Vec::new();
        if words.len() == 3 {
            loop {
                let raw = match read_line_limited(&mut reader, 65_537) {
                    Ok(raw) => raw,
                    Err(_) => return None,
                };
                if raw.len() > 65_536 {
                    return Some((
                        Reply::Error {
                            status: 431,
                            message: "Line too long".into(),
                        },
                        method,
                    ));
                }
                let text: String = raw.iter().map(|b| *b as char).collect();
                let text = text.trim_end_matches(['\r', '\n']);
                if text.is_empty() {
                    break;
                }
                if headers.len() >= 100 {
                    return Some((
                        Reply::Error {
                            status: 431,
                            message: "Too many headers".into(),
                        },
                        method,
                    ));
                }
                if let Some((name, value)) = text.split_once(':') {
                    headers.push((name.trim().to_string(), value.trim().to_string()));
                }
            }
        }
        if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD") {
            return Some((
                Reply::Error {
                    status: 501,
                    message: format!("Unsupported method ({})", py::py_repr_str(&method)),
                },
                method,
            ));
        }
        let request = Request {
            method: method.clone(),
            target,
            headers,
        };
        let reply = if shared.browser_only {
            browser_route(shared, &request, &mut reader)
        } else if request.method == "GET" {
            route_get(shared, &request, &mut reader)
        } else {
            route_mutation(shared, &request, &mut reader)
        };
        Some((reply, method))
    })();
    let Some((reply, method)) = reply_and_method else {
        return;
    };
    let mut stream = reader.into_inner();
    let _ = write_reply(&mut *stream, reply, &method);
    let _ = stream.flush();
    drop(stream);
    crate::memory::release_free_memory();
}

fn http_date() -> String {
    let now = jiff::Timestamp::now();
    now.strftime("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

fn write_reply(stream: &mut dyn Stream, reply: Reply, method: &str) -> std::io::Result<()> {
    let head = |status: u16| {
        format!(
            "HTTP/1.0 {status} {}\r\nServer: trackerd/0.1\r\nDate: {}\r\n",
            reason_phrase(status),
            http_date()
        )
    };
    match reply {
        Reply::Drop => Ok(()),
        Reply::Simple {
            status,
            body,
            content_type,
        } => {
            let mut out = head(status);
            out.push_str(&format!(
                "Content-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n\r\n",
                body.len()
            ));
            stream.write_all(out.as_bytes())?;
            stream.write_all(&body)
        }
        Reply::Raw { status, headers, body } => {
            let mut out = head(status);
            for (name, value) in headers {
                out.push_str(&format!("{name}: {value}\r\n"));
            }
            out.push_str(&format!("Content-Length: {}\r\n\r\n", body.len()));
            stream.write_all(out.as_bytes())?;
            if method != "HEAD" {
                stream.write_all(&body)?;
            }
            Ok(())
        }
        Reply::Error { status, message } => {
            let explain = match status {
                400 => "Bad request syntax or unsupported method",
                414 => "URI is too long",
                431 => "The server is unwilling to process the request because its header fields are too large",
                501 => "Server does not support this operation",
                505 => "Cannot fulfill request",
                _ => reason_phrase(status),
            };
            let body = format!(
                "<!DOCTYPE HTML>\n<html lang=\"en\">\n    <head>\n        <meta charset=\"utf-8\">\n        <title>Error response</title>\n    </head>\n    <body>\n        <h1>Error response</h1>\n        <p>Error code: {status}</p>\n        <p>Message: {}.</p>\n        <p>Error code explanation: {status} - {explain}.</p>\n    </body>\n</html>\n",
                html_escape(&message)
            );
            let mut out = head(status);
            out.push_str("Connection: close\r\n");
            let send_body = method != "HEAD" && status >= 200 && !matches!(status, 204 | 205 | 304);
            out.push_str(&format!(
                "Content-Type: text/html;charset=utf-8\r\nContent-Length: {}\r\n\r\n",
                body.len()
            ));
            stream.write_all(out.as_bytes())?;
            if send_body {
                stream.write_all(body.as_bytes())?;
            }
            Ok(())
        }
    }
}

fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// `urlparse(target)` → (path, query), with `;params` split off the last segment.
fn split_target(target: &str) -> (String, String) {
    let mut rest = target;
    if let Some(index) = rest.find('#') {
        rest = &rest[..index];
    }
    let (mut path, query) = match rest.split_once('?') {
        Some((path, query)) => (path.to_string(), query.to_string()),
        None => (rest.to_string(), String::new()),
    };
    if let Some(scheme_end) = path.find("://") {
        let scheme = &path[..scheme_end];
        if !scheme.is_empty() && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
            let after = &path[scheme_end + 3..];
            path = match after.find('/') {
                Some(index) => after[index..].to_string(),
                None => String::new(),
            };
        }
    }
    let last_slash = path.rfind('/').map(|i| i + 1).unwrap_or(0);
    if let Some(index) = path[last_slash..].find(';') {
        path.truncate(last_slash + index);
    }
    (path, query)
}

fn content_length(request: &Request) -> PyResult<i64> {
    py::parse_int_str(request.header("Content-Length").unwrap_or("0"))
}

fn read_body(reader: &mut dyn Read, length: usize) -> PyResult<Vec<u8>> {
    let mut body = Vec::with_capacity(length.min(1 << 20));
    reader.take(length as u64).read_to_end(&mut body)?;
    Ok(body)
}

fn bounded_json_body(request: &Request, reader: &mut dyn Read, limit: i64) -> PyResult<Value> {
    let length = content_length(request)?;
    if length < 2 || length > limit {
        return Err(PyErr::value("invalid body"));
    }
    py::loads(&read_body(reader, length as usize)?)
}

fn mime_table() -> &'static HashMap<String, String> {
    static TABLE: OnceLock<HashMap<String, String>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table: HashMap<String, String> = [
            (".css", "text/css"),
            (".js", "text/javascript"),
            (".mjs", "text/javascript"),
            (".html", "text/html"),
            (".htm", "text/html"),
            (".json", "application/json"),
            (".png", "image/png"),
            (".jpg", "image/jpeg"),
            (".jpeg", "image/jpeg"),
            (".webp", "image/webp"),
            (".svg", "image/svg+xml"),
            (".txt", "text/plain"),
            (".woff", "font/woff"),
            (".woff2", "font/woff2"),
            (".ico", "image/vnd.microsoft.icon"),
        ]
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        // CPython's mimetypes.init() reads these files after its built-in map.
        for file in [
            "/etc/mime.types",
            "/etc/httpd/mime.types",
            "/etc/httpd/conf/mime.types",
            "/etc/apache/mime.types",
            "/etc/apache2/mime.types",
            "/usr/local/etc/httpd/conf/mime.types",
            "/usr/local/lib/netscape/mime.types",
            "/usr/local/etc/mime.types",
        ] {
            if let Ok(text) = std::fs::read_to_string(file) {
                for line in text.lines() {
                    let line = line.split('#').next().unwrap_or("");
                    let mut words = line.split_whitespace();
                    let Some(kind) = words.next() else { continue };
                    for extension in words {
                        table.insert(format!(".{extension}"), kind.to_string());
                    }
                }
            }
        }
        table
    })
}

/// `mimetypes.guess_type(path)[0] or "application/octet-stream"`.
pub fn guess_type(path: &Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut base = name.clone();
    for encoding in [".gz", ".Z", ".bz2", ".xz", ".br"] {
        if let Some(stripped) = base.strip_suffix(encoding) {
            base = stripped.to_string();
            break;
        }
    }
    let suffix = crate::core::path_suffix(&base);
    let table = mime_table();
    table
        .get(&suffix)
        .or_else(|| table.get(&suffix.to_lowercase()))
        .cloned()
        .unwrap_or_else(|| "application/octet-stream".into())
}

fn serve_file(root: &Path, name: &str) -> Reply {
    match safe_screenshot_path(root, name) {
        Ok(Some(path)) => match std::fs::read(&path) {
            Ok(bytes) => simple(200, bytes, &guess_type(&path)),
            Err(_) => Reply::Drop,
        },
        Ok(None) => simple(404, b"not found".to_vec(), "text/plain; charset=utf-8"),
        Err(_) => Reply::Drop,
    }
}

fn route_get(shared: &Shared, request: &Request, reader: &mut dyn Read) -> Reply {
    let (path, query_text) = split_target(&request.target);
    let query = http::parse_qs_first(&query_text);
    let config = &shared.config;
    match path.as_str() {
        "/api/status" => return api_result(native_status(config)),
        "/api/categories" => return api_result(crate::classifier::categories::load().map(|c| crate::classifier::categories::value(&c))),
        "/api/checkins" => return api_result((|| {
            let day = http::query_get(&query, "day");
            let from = day.or_else(|| http::query_get(&query, "from")).ok_or_else(|| PyErr::value("missing check-in date"))?;
            let to = day.or_else(|| http::query_get(&query, "to")).ok_or_else(|| PyErr::value("missing check-in date"))?;
            let limit = match http::query_get(&query, "limit") { Some(s) => s.parse::<i64>().map_err(|_| PyErr::value("invalid limit"))?.clamp(1, 500), None => 200 };
            let store = ContextStore::open(&config.database)?;
            Ok(serde_json::json!({"checkins":crate::checkins::list(&store.connection, from, to, limit)?}))
        })()),
        "/api/journal" => {
            return api_result((|| {
                let day = http::query_get(&query, "day").unwrap_or("");
                crate::journal::validate_day(day)?;
                let template = http::query_get(&query, "template_id").unwrap_or(crate::journal::DEFAULT_TEMPLATE);
                let store = ContextStore::open(&config.database)?;
                Ok(crate::journal::get(&store.connection, day, template)?.value())
            })())
        }
        "/api/storage" => return api_result(storage_info(config)),
        "/api/journal/templates" => {
            return api_result((|| {
                let store = ContextStore::open(&config.database)?;
                Ok(serde_json::json!({"templates":crate::journal::list_templates(&store.connection)?}))
            })())
        }
        "/api/journal/list" => {
            return api_result((|| {
                let limit = http::query_get(&query, "limit")
                    .and_then(|s| s.parse::<i64>().ok())
                    .unwrap_or(30)
                    .clamp(1, 400);
                let store = ContextStore::open(&config.database)?;
                let entries = crate::journal::list(
                    &store.connection,
                    limit,
                    http::query_get(&query, "q").unwrap_or(""),
                    http::query_get(&query, "cadence"),
                    http::query_get(&query, "template_id"),
                )?;
                Ok(serde_json::json!({"entries":entries.iter().map(crate::journal::JournalEntry::value).collect::<Vec<_>>()}))
            })())
        }
        "/api/models/config" => return api_result(Ok(crate::classifier::load_model_config().public_value())),
        "/api/models/hardware" => return api_result(Ok(crate::classifier::catalogue::hardware_report())),
        "/api/models/download" => return api_result(Ok(crate::classifier::download::manager().snapshot().value())),
        "/api/models/detect" => {
            let found = crate::classifier::detect_local_models();
            let models: Vec<_> = found
                .models
                .into_iter()
                .map(|m| {
                    serde_json::json!({
                        "name":m.name,"endpoint":m.endpoint,"provider":m.provider,
                        "vision_capable":m.vision_capable,"ocr_capable":m.ocr_capable
                    })
                })
                .collect();
            return api_result(Ok(
                serde_json::json!({"models":models,"decision_router_url":found.decision_router_url,"subscription_clis":found.subscription_clis.iter().map(|c|c.value()).collect::<Vec<_>>()}),
            ));
        }
        "/api/browser/policy" => return browser_policy_reply(),
        "/api/rules" => {
            return api_result(
                ContextStore::open(&config.database)
                    .and_then(|store| Ok(Value::Array(store.list_rules()?.into_iter().map(Value::Object).collect()))),
            )
        }
        "/api/period" => {
            return api_result(crate::period::read_period(
                &config.database,
                &shared.goals_path,
                http::query_get(&query, "period").unwrap_or(""),
                http::query_get(&query, "date").unwrap_or(""),
            ))
        }
        "/api/capture-policy" => return json_reply(200, py::dumps(&config.policy.snapshot()).as_bytes()),
        "/health" => return json_reply(200, b"{\"ok\":true}"),
        "/api/goals" => {
            let day = Value::from(http::query_get(&query, "day").unwrap_or(""));
            let result = {
                let _guard = shared.goals_lock.lock().unwrap_or_else(|p| p.into_inner());
                goal_plan(&shared.goals_path, &day)
            };
            return match result {
                Ok(plan) => json_reply(200, py::dumps(&plan).as_bytes()),
                Err(error) if error.is_os_error() || error.is_value_error() || error.kind == "TypeError" => {
                    json_reply(400, b"{\"error\":\"invalid day\"}")
                }
                Err(_) => Reply::Drop,
            };
        }
        "/api/classification" => {
            let start = http::query_get(&query, "start").unwrap_or("");
            let end = http::query_get(&query, "end").unwrap_or("");
            let result = if py::char_len(start) > 40 || py::char_len(end) > 40 {
                Err(PyErr::value("invalid date bound"))
            } else {
                classification_status(&config.database, start, end)
            };
            return match result {
                Ok(body) => json_reply(200, py::dumps(&body).as_bytes()),
                Err(error) if error.is_sqlite_error() || error.is_value_error() || error.kind == "TypeError" => {
                    json_reply(503, b"{\"error\":\"classification status unavailable\"}")
                }
                Err(_) => Reply::Drop,
            };
        }
        "/api/cards" => {
            let result = (|| -> PyResult<Vec<Value>> {
                let limit = py::parse_int_str(http::query_get(&query, "limit").unwrap_or("200"))?;
                let start = http::query_get(&query, "start");
                let end = http::query_get(&query, "end");
                if [start, end]
                    .iter()
                    .any(|value| value.map(|v| py::char_len(v) > 40).unwrap_or(false))
                {
                    return Err(PyErr::value("invalid date bound"));
                }
                shared.reader.load(limit, start, end)
            })();
            return match result {
                Ok(cards) => json_reply(200, py::dumps(&Value::Array(cards)).as_bytes()),
                Err(error) if error.is_os_error() || error.is_sqlite_error() || error.is_value_error() || error.kind == "TypeError" => {
                    json_reply(503, b"{\"error\":\"unavailable\"}")
                }
                Err(_) => Reply::Drop,
            };
        }
        "/api/day" => {
            let result = (|| -> PyResult<Value> {
                let start = py::parse_int_str(http::query_get(&query, "start").unwrap_or(""))?;
                let end = py::parse_int_str(http::query_get(&query, "end").unwrap_or(""))?;
                if start < 0 || end <= start || end - start > 129_600_000 {
                    return Err(PyErr::value("invalid day range"));
                }
                native_day(config, start, end)
            })();
            return match result {
                Ok(day) => json_reply(200, py::dumps(&day).as_bytes()),
                Err(error) if error.is_os_error() || error.is_sqlite_error() || error.is_value_error() || error.kind == "TypeError" => {
                    eprintln!("API_DAY_503 {}: {}", error.kind, error.msg);
                    json_reply(503, b"{\"error\":\"unavailable\"}")
                }
                Err(error) => {
                    eprintln!("API_DAY_500 {}: {}", error.kind, error.msg);
                    json_reply(500, b"{\"error\":\"internal\"}")
                }
            };
        }
        _ => {}
    }
    if path.starts_with("/api/") && crate::config::legacy_collector_base().is_some() {
        return proxy(shared, request, reader);
    }
    if let Some(name) = path.strip_prefix("/screens/") {
        return serve_file(&config.screen_root, &http::unquote(name));
    }
    simple(404, b"not found".to_vec(), "text/plain; charset=utf-8")
}

fn route_mutation(shared: &Shared, request: &Request, reader: &mut dyn Read) -> Reply {
    let (path, _) = split_target(&request.target);
    let config = &shared.config;
    let caught = |error: &PyErr| error.is_os_error() || error.is_value_error() || error.kind == "TypeError";
    match (path.as_str(), request.method.as_str()) {
        ("/api/storage/policy", "PUT") => api_result((|| {
            let payload = bounded_json_body(request, reader, 1024)?;
            let policy = crate::core::StoragePolicy::from_value(&payload)?;
            crate::core::save_storage_policy(config.database.parent().unwrap_or(Path::new(".")), policy)?;
            Ok(policy.value())
        })()),
        ("/api/storage/purge-screenshots", "POST") => api_result((|| {
            let payload = bounded_json_body(request, reader, 1024)?;
            purge_screenshots(config, &payload)
        })()),
        ("/api/browser/heartbeat", "POST") => browser_heartbeat(config, request, reader),
        ("/api/models/download", "POST") => api_result((|| {
            let value = bounded_json_body(request, reader, 1024)?;
            let provider = value.get("provider").and_then(Value::as_str).ok_or_else(|| PyErr::value("missing download provider"))?;
            let model = value.get("model").and_then(Value::as_str).ok_or_else(|| PyErr::value("missing download model"))?;
            Ok(crate::classifier::download::manager().start(provider, model)?.value())
        })()),
        ("/api/categories", "PUT") => api_result((|| {
            let payload = bounded_json_body(request, reader, 256 * 1024)?;
            // Take the cache write lock before publishing the new catalogue;
            // concurrent readers cannot republish old summaries afterwards.
            crate::classifier::categories::validate(&payload)?;
            let store = ContextStore::open(&config.database)?;
            store.connection.execute_batch("BEGIN IMMEDIATE")?;
            crate::store::clear_period_cache_conn(&store.connection)?;
            let categories = crate::classifier::categories::save(&payload)?;
            store.connection.execute_batch("COMMIT")?;
            Ok(crate::classifier::categories::value(&categories))
        })()),
        ("/api/checkins", "POST") => api_result((|| {
            let payload = bounded_json_body(request, reader, 16 * 1024)?;
            let store = ContextStore::open(&config.database)?;
            Ok(serde_json::json!({"checkin":crate::checkins::save(&store.connection, &payload)?}))
        })()),
        ("/api/checkins", "DELETE") => api_result((|| {
            let query = http::parse_qs_first(&split_target(&request.target).1);
            let id = http::query_get(&query, "id").and_then(|s| s.parse::<i64>().ok()).ok_or_else(|| PyErr::value("invalid check-in id"))?;
            let store = ContextStore::open(&config.database)?;
            Ok(serde_json::json!({"deleted":crate::checkins::delete(&store.connection, id)?, "id":id}))
        })()),
        ("/api/journal", "PUT") => api_result((|| {
            // Four 16K character fields plus custom values, including worst-case JSON escaping.
            let payload = bounded_json_body(request, reader, 4 * 1024 * 1024)?;
            crate::journal::validate(&payload)?;
            let store = ContextStore::open(&config.database)?;
            Ok(crate::journal::put(&store.connection, &payload)?.value())
        })()),
        ("/api/journal", "DELETE") => api_result((|| {
            let query = http::parse_qs_first(&split_target(&request.target).1);
            let day = http::query_get(&query, "day").unwrap_or("");
            let template = http::query_get(&query, "template_id").unwrap_or(crate::journal::DEFAULT_TEMPLATE);
            let store = ContextStore::open(&config.database)?;
            let deleted = crate::journal::delete(&store.connection, day, Some(template))?;
            Ok(serde_json::json!({"deleted":deleted,"day":day,"template_id":template}))
        })()),
        ("/api/journal/templates", "PUT") => api_result((|| {
            // 32 fields of short labels, options and placeholders fit easily.
            let payload = bounded_json_body(request, reader, 256 * 1024)?;
            crate::journal::validate_template(&payload)?;
            let store = ContextStore::open(&config.database)?;
            Ok(serde_json::json!({"templates":crate::journal::put_template(&store.connection, &payload)?}))
        })()),
        ("/api/journal/templates", "DELETE") => api_result((|| {
            let query = http::parse_qs_first(&split_target(&request.target).1);
            let id = http::query_get(&query, "id").unwrap_or("");
            let store = ContextStore::open(&config.database)?;
            Ok(serde_json::json!({"templates":crate::journal::delete_template(&store.connection, id)?}))
        })()),
        ("/api/models/config", "PUT") => api_result((|| {
            let value = bounded_json_body(request, reader, 64 * 1024)?;
            crate::classifier::config_api::save_model_config(&value)?;
            Ok(crate::classifier::load_model_config().public_value())
        })()),
        ("/api/rules", "PUT") => api_result((|| {
            let payload = bounded_json_body(request, reader, 8192)?;
            let mut store = ContextStore::open(&config.database)?;
            let list = payload.as_array().or_else(|| payload.get("rules").and_then(Value::as_array));
            if let Some(list) = list {
                if list.len() > 100 {
                    return Err(PyErr::value("too many rules"));
                }
                store.connection.execute_batch("BEGIN IMMEDIATE")?;
                let result = (|| {
                    store.connection.execute("DELETE FROM category_rules WHERE source='user'", [])?;
                    store.clear_period_cache()?;
                    for rule in list {
                        store.upsert_rule(rule)?;
                    }
                    Ok(())
                })();
                match result {
                    Ok(()) => store.connection.execute_batch("COMMIT")?,
                    Err(e) => {
                        let _ = store.connection.execute_batch("ROLLBACK");
                        return Err(e);
                    }
                }
            } else {
                store.upsert_rule(&payload)?;
            }
            Ok(Value::Array(store.list_rules()?.into_iter().map(Value::Object).collect()))
        })()),
        ("/api/capture-policy", "PUT") => {
            let result = bounded_json_body(request, reader, 1024).and_then(|value| config.policy.update(&value));
            match result {
                Ok(value) => json_reply(200, py::dumps(&value).as_bytes()),
                Err(error) if caught(&error) => json_reply(400, b"{\"error\":\"invalid capture policy\"}"),
                Err(_) => Reply::Drop,
            }
        }
        ("/api/corrections", "PUT" | "POST") => {
            let result = (|| -> PyResult<i64> {
                let payload = bounded_json_body(request, reader, 4096)?;
                let Value::Object(map) = &payload else {
                    return Err(PyErr::value("invalid correction"));
                };
                let keys: std::collections::BTreeSet<&str> = map.keys().map(String::as_str).collect();
                if keys != ["cardId", "category", "date", "observationIds"].into_iter().collect() {
                    return Err(PyErr::value("invalid correction"));
                }
                valid_day(&map["date"])?;
                match &map["cardId"] {
                    Value::String(card) if py::char_len(card) <= 64 => {}
                    _ => return Err(PyErr::value("invalid card")),
                }
                let labels = match &map["category"] {
                    Value::String(key) => review_labels(key),
                    Value::Array(_) | Value::Object(_) => return Err(PyErr::type_err("unhashable type")),
                    _ => None,
                };
                let (Some(label), Value::Array(ids)) = (labels, &map["observationIds"]) else {
                    return Err(PyErr::value("invalid correction"));
                };
                let mut store = ContextStore::open(&config.database)?;
                // Learn exact application/title matches only from corrected evidence.
                store.connection.execute_batch("BEGIN IMMEDIATE")?;
                let result = (|| {
                    let updated = store.mark_reviewed(ids, &[label.to_string()])?;
                    for id in ids {
                        let rows = query_maps(
                            &store.connection,
                            "SELECT app,title FROM observations WHERE id=?",
                            &[&id.as_i64().unwrap_or(-1)])?;
                        if let Some(row) = rows.first() {
                            let app = row["app"].as_str().filter(|s| !s.is_empty());
                            let title = row["title"].as_str().filter(|s| !s.is_empty());
                            if app.is_none() && title.is_none() {
                                continue;
                            }
                            let previous = query_maps(
                                &store.connection,
                                "SELECT id FROM category_rules WHERE source='learned' AND match_app IS ? AND match_title IS ? LIMIT 1",
                                &[&app, &title],
                            )?;
                            store.upsert_rule(
                                &serde_json::json!({"id": previous.first().and_then(|r| r["id"].as_i64()), "priority":50,
                                "match_app":app, "match_title":title, "category":[label], "source":"learned"}))?;
                        }
                    }
                    Ok(updated)
                })();
                // The nested review savepoint and learned rules commit together.
                match result {
                    Ok(updated) => {
                        store.connection.execute_batch("COMMIT")?;
                        Ok(updated)
                    }
                    Err(e) => {
                        let _ = store.connection.execute_batch("ROLLBACK");
                        Err(e)
                    }
                }
            })();
            match result {
                Ok(updated) => json_reply(200, py::dumps(&py::object(vec![("updated", Value::from(updated))])).as_bytes()),
                Err(error) if caught(&error) || error.is_sqlite_error() => json_reply(400, b"{\"error\":\"invalid correction\"}"),
                Err(_) => Reply::Drop,
            }
        }
        ("/api/goals", "PUT") => {
            let result = bounded_json_body(request, reader, 4096).and_then(|payload| {
                let _guard = shared.goals_lock.lock().unwrap_or_else(|p| p.into_inner());
                let mut store = ContextStore::open(&config.database)?;
                // Hold the writer lock across file replacement and invalidation:
                // a concurrent cache writer cannot publish a stale goal summary.
                let transaction = store.connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let plan = save_goal_plan(&shared.goals_path, &payload)?;
                crate::store::clear_period_cache_conn(&transaction)?;
                transaction.commit()?;
                Ok(plan)
            });
            match result {
                Ok(plan) => json_reply(200, py::dumps(&plan).as_bytes()),
                Err(error) if caught(&error) => json_reply(400, b"{\"error\":\"invalid goals\"}"),
                Err(_) => Reply::Drop,
            }
        }
        ("/api/classification/retry", "POST") => {
            let result = (|| -> PyResult<Value> {
                let payload = bounded_json_body(request, reader, 4096)?;
                let Value::Object(map) = &payload else {
                    return Err(PyErr::value("invalid retry range"));
                };
                let keys: std::collections::BTreeSet<&str> = map.keys().map(String::as_str).collect();
                if keys != ["end", "start"].into_iter().collect() {
                    return Err(PyErr::value("invalid retry range"));
                }
                let start = py::py_str(&map["start"]);
                let end = py::py_str(&map["end"]);
                let cleared = {
                    let mut store = ContextStore::open(&config.database)?;
                    let cleared = store.clear_classification_failures(&start, &end)?;
                    store.request_classification_retry()?;
                    cleared
                };
                let status = classification_status(&config.database, &start, &end)?;
                let mut result = Map::new();
                result.insert("cleared".into(), Value::from(cleared));
                if let Value::Object(status) = status {
                    result.extend(status);
                }
                Ok(Value::Object(result))
            })();
            match result {
                Ok(value) => json_reply(200, py::dumps(&value).as_bytes()),
                Err(error) if caught(&error) || error.is_sqlite_error() => json_reply(400, b"{\"error\":\"invalid retry request\"}"),
                Err(_) => Reply::Drop,
            }
        }
        _ if path.starts_with("/api/") && crate::config::legacy_collector_base().is_some() => proxy(shared, request, reader),
        _ => simple(404, b"not found".to_vec(), "text/plain; charset=utf-8"),
    }
}

/// Forward an `/api/...` request to the collector unchanged.
fn proxy(_shared: &Shared, request: &Request, reader: &mut dyn Read) -> Reply {
    let Ok(length) = content_length(request) else {
        return Reply::Drop;
    };
    if !(0..=65_536).contains(&length) {
        return simple(413, Vec::new(), "text/plain");
    }
    let body = if length > 0 {
        match read_body(reader, length as usize) {
            Ok(body) => Some(body),
            Err(_) => return Reply::Drop,
        }
    } else {
        None
    };
    let mut headers: Vec<(String, String)> = Vec::new();
    for (name, value) in &request.headers {
        let lowered = name.to_ascii_lowercase();
        if matches!(lowered.as_str(), "connection" | "content-length" | "host" | "proxy-connection") {
            continue;
        }
        // urllib.request.Request capitalises header names and keeps the last value.
        let capitalised = capitalize(name);
        headers.retain(|(existing, _)| *existing != capitalised);
        headers.push((capitalised, value.clone()));
    }
    let url = format!("{}{}", crate::config::legacy_collector_base().unwrap_or_default(), request.target);
    if crate::core::safe_loopback_url(&url).is_err() {
        return json_reply(400, b"{\"error\":\"invalid legacy endpoint\"}");
    }
    let response = http::request(&request.method, &url, &headers, body.as_deref(), Duration::from_secs(15));
    match response {
        Ok(response) => {
            let forwarded = response
                .headers
                .iter()
                .filter(|(name, _)| {
                    !matches!(
                        name.to_ascii_lowercase().as_str(),
                        "connection"
                            | "content-length"
                            | "keep-alive"
                            | "proxy-authenticate"
                            | "proxy-authorization"
                            | "te"
                            | "trailer"
                            | "transfer-encoding"
                            | "upgrade"
                    )
                })
                .cloned()
                .collect();
            Reply::Raw {
                status: response.status,
                headers: forwarded,
                body: response.body,
            }
        }
        Err(error) if error.is_os_error() || error.is_value_error() || error.kind == "InvalidURL" => {
            json_reply(502, b"{\"error\":\"activitywatch unavailable\"}")
        }
        Err(_) => Reply::Drop,
    }
}

fn capitalize(name: &str) -> String {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase(),
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_panicking_handler_releases_its_gate_slot() {
        let gate = Arc::new(Gate {
            count: Mutex::new(0),
            ready: Condvar::new(),
        });
        let handle = spawn_gated(&gate, || panic!("handler failure")).expect("spawned");
        assert!(handle.join().is_err());
        assert_eq!(*gate.count.lock().unwrap(), 0);
        let handle = spawn_gated(&gate, || {}).expect("spawned");
        handle.join().unwrap();
        assert_eq!(*gate.count.lock().unwrap(), 0);
    }
}

/// Most directory entries one storage walk looks at; past it the totals are partial.
pub const STORAGE_MAX_ENTRIES: u64 = 2_000_000;

/// Bytes and count of the regular files directly in `dir`: no recursion, no
/// symlinks followed, a missing or unreadable directory is zero. The bool is
/// true when the walk stopped at `STORAGE_MAX_ENTRIES`.
pub fn directory_usage(dir: &Path) -> (u64, u64, bool) {
    let (mut bytes, mut count) = (0u64, 0u64);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (0, 0, false);
    };
    for (seen, entry) in entries.enumerate() {
        if seen as u64 >= STORAGE_MAX_ENTRIES {
            return (bytes, count, true);
        }
        // DirEntry::metadata does not traverse symlinks.
        let Ok(metadata) = entry.and_then(|entry| entry.metadata()) else {
            continue;
        };
        if metadata.file_type().is_file() {
            bytes = bytes.saturating_add(metadata.len());
            count += 1;
        }
    }
    (bytes, count, false)
}

fn regular_file_len(path: &Path) -> u64 {
    std::fs::symlink_metadata(path).ok().filter(|m| m.file_type().is_file()).map_or(0, |m| m.len())
}

/// Live disk use of the tracker store and its screenshots, plus row counts.
pub fn storage_info(config: &WebConfig) -> PyResult<Value> {
    let database = &config.database;
    let data_dir = database.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut database_bytes = 0u64;
    for suffix in ["", "-wal", "-shm"] {
        let mut name = database.as_os_str().to_os_string();
        name.push(suffix);
        database_bytes = database_bytes.saturating_add(regular_file_len(Path::new(&name)));
    }
    let (screenshots_bytes, screenshots_count, truncated) = directory_usage(&config.screen_root);
    let policy = crate::core::load_storage_policy(&data_dir)?;
    let store = ContextStore::open(database)?;
    let count = |table: &str| -> PyResult<i64> {
        Ok(store.connection.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))?)
    };
    let observations_count = count("observations")?;
    let journal_entries_count = count("journal_entries")?;
    Ok(serde_json::json!({
        "data_dir": data_dir.to_string_lossy(),
        "database_path": database.to_string_lossy(),
        "screenshots_dir": config.screen_root.to_string_lossy(),
        "database_bytes": database_bytes,
        "screenshots_bytes": screenshots_bytes,
        "screenshots_count": screenshots_count,
        "screenshots_truncated": truncated,
        "retention_days": policy.retention_days,
        "max_screenshot_bytes": policy.max_screenshot_bytes,
        "observations_count": observations_count,
        "journal_entries_count": journal_entries_count,
    }))
}

fn api_result(result: PyResult<Value>) -> Reply {
    match result {
        Ok(value) => json_reply(200, value.to_string().as_bytes()),
        Err(e) if e.kind == "Conflict" => json_reply(409, b"{\"error\":\"model download already running\"}"),
        Err(e) if e.is_value_error() || e.kind == "TypeError" => json_reply(400, b"{\"error\":\"invalid request\"}"),
        Err(_) => json_reply(503, b"{\"error\":\"unavailable\"}"),
    }
}

pub fn ingest_browser_heartbeat(store: &mut ContextStore, payload: &Value, now: i64) -> PyResult<()> {
    if payload.get("incognito") == Some(&Value::Bool(true)) {
        return Ok(());
    }
    let get = |key: &str, limit: usize| -> PyResult<&str> {
        payload
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| s.len() <= limit)
            .ok_or_else(|| PyErr::value("invalid browser heartbeat"))
    };
    let browser = get("browser", 100)?;
    if browser.trim().is_empty() {
        return Err(PyErr::value("invalid browser"));
    }
    let raw = get("url", 6000)?;
    let title = get("title", 1000)?;
    let url = crate::core::sanitize_browser_url(raw);
    let (_, rest) = url.split_once("://").ok_or_else(|| PyErr::value("invalid URL"))?;
    let authority = rest.split('/').next().unwrap_or("");
    // Strip credentials before storage, in addition to query/fragment sanitization.
    let authority = authority.rsplit('@').next().unwrap_or("");
    if authority.is_empty() || authority.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\') {
        return Err(PyErr::value("invalid URL"));
    }
    let valid_port = |port: &str| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok();
    let domain = if authority.starts_with('[') {
        let close = authority.find(']').ok_or_else(|| PyErr::value("invalid URL host"))?;
        authority[1..close]
            .parse::<std::net::Ipv6Addr>()
            .map_err(|_| PyErr::value("invalid URL host"))?;
        let suffix = &authority[close + 1..];
        if !suffix.is_empty() && !suffix.strip_prefix(':').is_some_and(valid_port) {
            return Err(PyErr::value("invalid URL port"));
        }
        authority[..=close].to_ascii_lowercase()
    } else {
        let (host, port) = authority.split_once(':').map(|(h, p)| (h, Some(p))).unwrap_or((authority, None));
        if port.is_some_and(|p| !valid_port(p))
            || host.trim_end_matches('.').is_empty()
            || !host.chars().all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_'))
            || host.contains("..")
        {
            return Err(PyErr::value("invalid URL host"));
        }
        host.to_lowercase()
    };
    let path = rest.find('/').map(|i| &rest[i..]).unwrap_or("");
    let scheme = if url.starts_with("https://") { "https" } else { "http" };
    let url = format!("{scheme}://{authority}{path}");
    for key in ["audible", "incognito"] {
        if payload.get(key).is_some_and(|v| !v.is_boolean()) {
            return Err(PyErr::value("invalid browser boolean"));
        }
    }
    let timestamp = payload
        .get("timestampMs")
        .map(|v| v.as_i64().ok_or_else(|| PyErr::value("invalid timestamp")))
        .transpose()?
        .unwrap_or(now);
    if timestamp < 0 || timestamp > now.saturating_add(60_000) {
        return Err(PyErr::value("invalid timestamp"));
    }
    let pulse = payload
        .get("pulsetimeSec")
        .map(|v| {
            v.as_f64()
                .filter(|n| n.is_finite() && *n > 0.0 && *n <= 300.0)
                .ok_or_else(|| PyErr::value("invalid pulsetime"))
        })
        .transpose()?
        .unwrap_or(30.0);
    store.upsert_browser_heartbeat(
        timestamp,
        browser,
        &url,
        &domain,
        title,
        payload["audible"].as_bool().unwrap_or(false),
        (pulse * 1000.0) as i64,
    )?;
    Ok(())
}
fn browser_heartbeat(config: &WebConfig, request: &Request, reader: &mut dyn Read) -> Reply {
    if content_length(request).unwrap_or(i64::MAX) > 8192 {
        return simple(413, Vec::new(), "text/plain");
    }
    let result = bounded_json_body(request, reader, 8192).and_then(|v| {
        if v.get("incognito") == Some(&Value::Bool(true)) {
            return Ok(());
        }
        if config.policy.snapshot()["mode"] != "running" {
            return Ok(());
        }
        ingest_browser_heartbeat(&mut ContextStore::open(&config.database)?, &v, pytime::now_micros() / 1000)
    });
    match result {
        Ok(()) => simple(204, Vec::new(), "application/json"),
        Err(_) => json_reply(400, b"{\"error\":\"invalid heartbeat\"}"),
    }
}
fn guard_file(override_name: &str, xdg_name: &str, home_suffix: &str, filename: &str) -> PathBuf {
    if let Some(path) = std::env::var_os(override_name).filter(|s| !s.is_empty()) {
        return PathBuf::from(path);
    }
    let root = std::env::var_os(xdg_name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(home_suffix));
    root.join("vigil/guard").join(filename)
}

fn browser_policy_reply() -> Reply {
    let read = |path| {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .unwrap_or(Value::Null)
    };
    let state = read(guard_file("VIGIL_GUARD_STATE_FILE", "XDG_STATE_HOME", ".local/state", "state.json"));
    let config = read(guard_file("VIGIL_GUARD_CONFIG_FILE", "XDG_CONFIG_HOME", ".config", "config.json"));
    let policy = site_policy(&state, &config, pytime::now_micros() / 1000);
    json_reply(200, serde_json::json!({"policy": policy}).to_string().as_bytes())
}

/// Mirror daemon/policy.mjs: session snapshot union live profile, with passes
/// removed from blocklists or added to allowlists. Expired sessions are idle
/// even before the guard has drained its next tick. No guard state is written.
fn site_policy(state: &Value, config: &Value, now: i64) -> Value {
    let idle = serde_json::json!({"active": false, "mode": "block", "sites": []});
    if state["active"] != true || state["endsAt"].as_i64().unwrap_or(0) <= now {
        return idle;
    }
    let profile = config["profiles"].as_array().and_then(|profiles| {
        profiles
            .iter()
            .find(|p| !state["profileId"].is_null() && p["id"] == state["profileId"])
    });
    let Some(profile) = profile else { return idle };
    let allow = profile["mode"] == "allow";
    let mut sites = Vec::new();
    for list in [state.get("sessionSites").unwrap_or(&state["sites"]), &profile["sites"]] {
        for site in list.as_array().into_iter().flatten().filter_map(Value::as_str) {
            if !sites.contains(&site) {
                sites.push(site);
            }
        }
    }
    for (site, pass) in state["sitePasses"].as_object().into_iter().flatten() {
        if pass["until"].as_i64().unwrap_or(0) <= now {
            continue;
        }
        if allow {
            if !sites.contains(&site.as_str()) {
                sites.push(site);
            }
        } else {
            sites.retain(|s| s != site);
        }
    }
    serde_json::json!({
        "active": true, "mode": if allow { "allow" } else { "block" }, "sites": sites,
        "profileName": profile.get("name").filter(|n| !n.is_null()).unwrap_or(&state["profileId"]),
        "endsAt": state["endsAt"],
    })
}

fn browser_route(shared: &Shared, request: &Request, reader: &mut dyn Read) -> Reply {
    let origin = request.header("Origin");
    let allowed = origin
        .map(|o| {
            ["chrome-extension://", "moz-extension://", "safari-web-extension://"]
                .iter()
                .any(|p| {
                    o.strip_prefix(p).is_some_and(|id| {
                        !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
                    })
                })
        })
        .unwrap_or(true);
    if !allowed {
        return json_reply(403, b"{\"error\":\"forbidden origin\"}");
    }
    let authority = request.header("Host").unwrap_or("");
    let (host, port) = authority.split_once(':').map(|(h, p)| (h, Some(p))).unwrap_or((authority, None));
    if !matches!(host, "127.0.0.1" | "localhost")
        || port.is_some_and(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) || p.parse::<u16>().is_err())
    {
        return json_reply(403, b"{\"error\":\"invalid host\"}");
    }
    if request.header("Transfer-Encoding").is_some()
        || request
            .headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case("content-length"))
            .count()
            > 1
    {
        return json_reply(400, b"{\"error\":\"invalid framing\"}");
    }
    let path = split_target(&request.target).0;
    let preflight = request.method == "OPTIONS"
        && origin.is_some()
        && matches!(
            (path.as_str(), request.header("Access-Control-Request-Method")),
            ("/api/browser/heartbeat", Some("POST")) | ("/api/browser/policy", Some("GET"))
        );
    let authorized = crate::config::app_token().is_some_and(|expected| {
        let actual = request.header("X-Vigil-Token").unwrap_or("");
        // Constant-time comparison for equal-length token bytes.
        expected.len() == actual.len() && expected.bytes().zip(actual.bytes()).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
    });
    let reply = if preflight {
        simple(204, Vec::new(), "application/json")
    } else if !authorized {
        json_reply(401, b"{\"error\":\"unauthorized\"}")
    } else {
        match (request.method.as_str(), path.as_str()) {
            ("POST", "/api/browser/heartbeat") => browser_heartbeat(&shared.config, request, reader),
            ("GET", "/health") => json_reply(200, b"{\"ok\":true}"),
            ("GET", "/api/browser/policy") => browser_policy_reply(),
            _ => simple(404, Vec::new(), "text/plain"),
        }
    };
    if let (
        Some(origin),
        Reply::Simple {
            status,
            body,
            content_type,
        },
    ) = (origin, &reply)
    {
        Reply::Raw {
            status: *status,
            body: body.clone(),
            headers: vec![
                ("Content-Type".into(), content_type.clone()),
                ("Access-Control-Allow-Origin".into(), origin.into()),
                ("Vary".into(), "Origin".into()),
                ("Access-Control-Allow-Methods".into(), "POST, GET, OPTIONS".into()),
                ("Access-Control-Allow-Headers".into(), "X-Vigil-Token, Content-Type".into()),
            ],
        }
    } else {
        reply
    }
}

fn native_status(config: &WebConfig) -> PyResult<Value> {
    let store = ContextStore::open(&config.database)?;
    let now = pytime::now_micros() / 1000;
    let since = now - 60_000;
    let browser_since = now - 150_000;
    let recent = |table: &str| -> bool {
        store
            .connection
            .query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE timestamp_ms + duration_ms >= ?)"),
                [since],
                |r| r.get(0),
            )
            .unwrap_or(false)
    };
    let count = |sql: &str| store.connection.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0);
    let telemetry = query_maps(
        &store.connection,
        "SELECT screenshot,input_available FROM observations WHERE timestamp >= ? ORDER BY id DESC LIMIT 1",
        &[&pytime::utc_iso_from_ms(since)],
    )?;
    let browser_recent: bool = store
        .connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_events WHERE timestamp_ms + duration_ms >= ?)",
            [browser_since],
            |r| r.get(0),
        )
        .unwrap_or(false);
    let browser_seen: bool = store
        .connection
        .query_row("SELECT EXISTS(SELECT 1 FROM browser_events)", [], |r| r.get(0))
        .unwrap_or(false);
    let browser_focused: bool = store
        .connection
        .query_row(
            "SELECT app FROM window_events WHERE timestamp_ms + duration_ms >= ? ORDER BY timestamp_ms DESC LIMIT 1",
            [since],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .is_some_and(|app| crate::timeline::is_browser_app(&app));
    let browser = if browser_recent {
        serde_json::json!({"recording": true, "configured": true, "phase": "recording", "health": "healthy"})
    } else if browser_seen && !browser_focused {
        serde_json::json!({"recording": false, "configured": true, "phase": "recording", "health": "standby"})
    } else if browser_seen {
        serde_json::json!({"recording": false, "configured": true, "phase": "degraded", "health": "stale"})
    } else {
        serde_json::json!({"recording": false, "configured": false, "phase": "stopped", "health": null})
    };
    Ok(
        serde_json::json!({"available":true,"collector":crate::collector::detect_collector().name(),
        "sources":{"screen":telemetry.first().is_some_and(|r| r["screenshot"].as_str().is_some_and(|s| !s.is_empty())),"window":recent("window_events"),"idle":recent("afk_events"),"browser":browser,"input":telemetry.first().is_some_and(|r| r["input_available"].as_i64()==Some(1))},
        "policy":config.policy.snapshot(),"classifier":{"provider":crate::classifier::load_model_config().mode,
            "pending":count("SELECT count(*) FROM observations WHERE category_json IS NULL"),"failed":count("SELECT count(*) FROM classification_failures WHERE resolved_at IS NULL")}}),
    )
}

/// Convert native rows into the established timeline event contract.
pub fn native_events(rows: Vec<crate::store::Record>) -> Vec<Value> {
    rows.into_iter()
        .map(|mut r| {
            let id = r.shift_remove("id").unwrap_or(Value::Null);
            let at = r.shift_remove("timestamp_ms").and_then(|v| v.as_i64()).unwrap_or(0);
            let duration = r.shift_remove("duration_ms").and_then(|v| v.as_i64()).unwrap_or(0);
            serde_json::json!({"id":id,"timestamp":pytime::utc_iso_from_ms(at),"duration":duration as f64 / 1000.0,"data":r})
        })
        .collect()
}
#[derive(Default)]
pub struct NativeDayData {
    pub windows: Vec<Value>,
    pub afk: Vec<Value>,
    pub browsers: Vec<Value>,
    pub contexts: Vec<Value>,
}
impl NativeDayData {
    pub fn load(store: &ContextStore, start: i64, end: i64) -> PyResult<Self> {
        Self::load_evidence(store, start, end, false)
    }
    pub fn load_light(store: &ContextStore, start: i64, end: i64) -> PyResult<Self> {
        Self::load_evidence(store, start, end, true)
    }
    fn load_evidence(store: &ContextStore, start: i64, end: i64, light: bool) -> PyResult<Self> {
        let mut windows = native_events(store.window_events_in_range(start, end)?);
        let mut afk = native_events(store.afk_events_in_range(start, end)?);
        let browsers = native_events(store.browser_events_in_range(start, end)?);
        let start_iso = pytime::utc_iso_from_ms(start);
        let end_iso = pytime::utc_iso_from_ms(end);
        let observations = if light {
            store.observations_in_range_light(&start_iso, &end_iso)?
        } else {
            store.observations_in_range(&start_iso, &end_iso)?
        };
        let mut contexts: Vec<Value> = observations
            .into_iter()
            .map(|mut row| {
                row.entry("category").or_insert(Value::Null);
                let screenshot = row
                    .get("screenshot")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("/screens/{}", path_name(s)));
                row.insert("screenshot".into(), screenshot.map(Value::String).unwrap_or(Value::Null));
                Value::Object(row)
            })
            .collect();
        // Old context databases remain readable before the first native sample.
        // These are observed spans only, never invented coverage between rows.
        if windows.is_empty() {
            windows = contexts.iter().map(|c| serde_json::json!({"id":c["id"],"timestamp":c["timestamp"],"duration":c["duration"],"data":{"app":c["app"],"title":c["title"]}})).collect();
        }
        let intervals = query_maps(&store.connection,"SELECT id,timestamp,duration,reason FROM system_intervals WHERE julianday(timestamp) < julianday(?) AND julianday(timestamp) + duration/86400.0 > julianday(?)", &[&end_iso,&start_iso])?;
        afk.extend(intervals.into_iter().map(|r| serde_json::json!({"id":r["id"],"timestamp":r["timestamp"],"duration":r["duration"],"data":{"status":"afk","reason":r["reason"],"source":"lock-correction"}})));
        let rules = store.list_rules()?;
        let mut reviewed: HashMap<(String, String), Vec<i64>> = HashMap::new();
        for context in &contexts {
            if context["classification_source"] == "reviewed" {
                let at = pytime::parse_iso_micros(context["timestamp"].as_str().unwrap_or(""))? / 1000;
                reviewed
                    .entry((
                        context["app"].as_str().unwrap_or("").into(),
                        context["title"].as_str().unwrap_or("").into(),
                    ))
                    .or_default()
                    .push(at);
            }
        }
        let mut rule_contexts = Vec::new();
        for event in &windows {
            let app = event["data"]["app"].as_str().unwrap_or("");
            let title = event["data"]["title"].as_str().unwrap_or("");
            let at = pytime::parse_iso_micros(event["timestamp"].as_str().unwrap_or(""))? / 1000;
            let until = at + (event["duration"].as_f64().unwrap_or(0.0) * 1000.0) as i64;
            if reviewed.get(&(app.to_string(), title.to_string())).is_some_and(|times| {
                let index = times.partition_point(|t| *t < at - 60_000);
                times.get(index).is_some_and(|t| *t <= until + 60_000)
            }) {
                continue;
            }
            let browser_index =
                browsers.partition_point(|b| pytime::parse_iso_micros(b["timestamp"].as_str().unwrap_or("")).unwrap_or(0) / 1000 <= at);
            let domain = browsers
                .get(browser_index.saturating_sub(1))
                .filter(|b| {
                    let from = pytime::parse_iso_micros(b["timestamp"].as_str().unwrap_or("")).unwrap_or(0) / 1000;
                    let is_browser = [
                        "firefox", "chrome", "chromium", "brave", "edge", "safari", "vivaldi", "opera", "zen",
                    ]
                    .iter()
                    .any(|name| app.to_ascii_lowercase().contains(name));
                    is_browser && from <= at && from + (b["duration"].as_f64().unwrap_or(0.0) * 1000.0) as i64 >= at
                })
                .and_then(|b| b["data"]["domain"].as_str())
                .unwrap_or("");
            if let Some(rule) = rules.iter().find(|r| {
                [("match_app", app), ("match_title", title), ("match_domain", domain)]
                    .iter()
                    .all(|(k, value)| {
                        r.get(*k)
                            .and_then(Value::as_str)
                            .map(|p| {
                                if r["source"] == "learned" {
                                    value.eq_ignore_ascii_case(p)
                                } else {
                                    value.to_lowercase().contains(&p.to_lowercase())
                                }
                            })
                            .unwrap_or(true)
                    })
            }) {
                rule_contexts.push(serde_json::json!({"id":null,"input_available":0,"timestamp":event["timestamp"],"duration":event["duration"],"app":app,"title":title,"category":rule["category"],"classification_source":"rule","category_confidence":1.0}));
            }
        }
        rule_contexts.append(&mut contexts);
        Ok(Self {
            windows,
            afk,
            browsers,
            contexts: rule_contexts,
        })
    }
    /// Distribute rows once, so a year read never rescans every event per day.
    pub fn split_days(
        self,
        zone: &jiff::tz::TimeZone,
        first: jiff::civil::Date,
        last: jiff::civil::Date,
    ) -> PyResult<std::collections::BTreeMap<jiff::civil::Date, Self>> {
        // Civil boundaries are calculated once, including DST. Binary search
        // each row's first/last day rather than scanning the period per day.
        // System intervals are already folded into afk by load_evidence.
        let mut bounds = Vec::new();
        let mut date = first;
        while date <= last {
            let (start, _) = crate::period::civil_day_bounds(date, zone)?;
            bounds.push((date, start));
            date = date.tomorrow().map_err(|e| PyErr::value(e.to_string()))?;
        }
        let last_end = crate::period::civil_day_bounds(last, zone)?.1;
        let mut days = std::collections::BTreeMap::new();
        for (kind, rows) in [self.windows, self.afk, self.browsers, self.contexts].into_iter().enumerate() {
            for row in rows {
                let at = row["timestamp"].as_str().ok_or_else(|| PyErr::value("missing event timestamp"))?;
                let from = pytime::parse_iso_micros(at)? / 1000;
                let until = from.saturating_add((row["duration"].as_f64().unwrap_or(0.0) * 1000.0) as i64);
                if from >= last_end {
                    continue;
                }
                let first_index = bounds.partition_point(|(_, start)| *start <= from).saturating_sub(1);
                let end_index = bounds.partition_point(|(_, start)| *start <= until);
                let mut owned = Some(row);
                for index in first_index..end_index {
                    let entry = days.entry(bounds[index].0).or_insert_with(Self::default);
                    let rows = match kind {
                        0 => &mut entry.windows,
                        1 => &mut entry.afk,
                        2 => &mut entry.browsers,
                        _ => &mut entry.contexts,
                    };
                    // Most rows belong to one day; move them without cloning.
                    rows.push(if index + 1 == end_index {
                        owned.take().unwrap()
                    } else {
                        owned.as_ref().unwrap().clone()
                    });
                }
            }
        }
        Ok(days)
    }
    pub fn day(&self, start: i64, end: i64) -> PyResult<Value> {
        let overlaps = |event: &&Value| {
            let at = event
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(|s| pytime::parse_iso_micros(s).ok())
                .unwrap_or(0)
                / 1000;
            at < end && at + (event["duration"].as_f64().unwrap_or(0.0) * 1000.0) as i64 >= start
        };
        let windows: Vec<_> = self.windows.iter().filter(overlaps).cloned().collect();
        let afk: Vec<_> = self.afk.iter().filter(overlaps).cloned().collect();
        let browsers: Vec<_> = self.browsers.iter().filter(overlaps).cloned().collect();
        let contexts: Vec<_> = self
            .contexts
            .iter()
            .filter(overlaps)
            .cloned()
            .map(|mut c| {
                let at = c["timestamp"].as_str().and_then(|s| pytime::parse_iso_micros(s).ok()).unwrap_or(0) / 1000;
                if at < start {
                    c["timestamp"] = Value::from(pytime::utc_iso_from_ms(start));
                }
                c
            })
            .collect();
        build_day(&windows, &contexts, start, end, Some(&afk), Some(&browsers))
    }
}
pub fn native_day(config: &WebConfig, start: i64, end: i64) -> PyResult<Value> {
    let store = ContextStore::open(&config.database)?;
    let data = NativeDayData::load(&store, start, end)?;
    if let Some(base) = crate::config::legacy_collector_base() {
        if !store
            .connection
            .query_row("SELECT EXISTS(SELECT 1 FROM window_events)", [], |r| r.get::<_, bool>(0))?
        {
            let mut legacy = config.clone();
            legacy.activitywatch_base = base;
            return activitywatch_day(&legacy, &ContextCardReader::new(&config.database), start, end);
        }
    }
    let mut day = data.day(start, end)?;
    let dictations = match &config.dictation_database {
        Some(path) => load_dictations(path, start, end)?,
        None => Vec::new(),
    };
    attach_dictations(&mut day, dictations)?;
    Ok(day)
}

/// Remove only regular image files directly inside the screenshot directory.
pub fn purge_screenshots(config: &WebConfig, payload: &Value) -> PyResult<Value> {
    let object = payload.as_object().ok_or_else(|| PyErr::value("invalid purge request"))?;
    if object.len() != 1 || !object.contains_key("before_day") { return Err(PyErr::value("invalid purge request")); }
    let before = match &object["before_day"] {
        Value::Null => None,
        Value::String(day) if pytime::valid_day(day) => Some(day.as_str()),
        _ => return Err(PyErr::value("invalid date")),
    };
    let cutoff = before.map(|day| pytime::parse_iso_micros(&format!("{day}T00:00:00")).map(pytime::utc_iso_z)).transpose()?;
    let store = ContextStore::open(&config.database)?;
    store.connection.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| -> PyResult<Value> {
        let mut statement = store.connection.prepare("SELECT screenshot, CASE WHEN ?1 IS NULL OR julianday(timestamp) < julianday(?1) THEN 1 ELSE 0 END FROM observations WHERE screenshot != ''")?;
        let rows = statement.query_map([cutoff.as_deref()], |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
        drop(statement);
        let mut deleted_files = 0u64;
        let mut freed_bytes = 0u64;
        // A symlinked screenshot root is never traversed.
        let root = if std::fs::symlink_metadata(&config.screen_root).map(|m| m.file_type().is_dir()).unwrap_or(false) {
            Some(std::fs::canonicalize(&config.screen_root)?)
        } else { None };
        if let Some(root) = root {
            // Compare canonical parents, so absolute and relative references to the
            // same file protect it equally when a newer observation still uses it.
            let safe_path = |name: &str| -> Option<PathBuf> {
                let path = Path::new(name);
                if path.components().any(|part| matches!(part, std::path::Component::ParentDir)) { return None; }
                let path = if path.is_absolute() { path.to_path_buf() } else { root.join(path) };
                let parent = path.parent()?.canonicalize().ok()?;
                if parent != root { return None; }
                Some(root.join(path.file_name()?))
            };
            let mut selected = std::collections::BTreeSet::new();
            let mut retained = std::collections::BTreeSet::new();
            for (name, matches) in rows {
                if let Some(path) = safe_path(&name) {
                    if matches { selected.insert(path); } else { retained.insert(path); }
                }
            }
            if before.is_none() {
                for entry in std::fs::read_dir(&root)? { selected.insert(entry?.path()); }
            }
            let mut candidates = std::collections::BTreeSet::new();
            for path in selected.difference(&retained) {
                candidates.insert(path.clone());
                // The foreground image is derived from the same capture and
                // must not survive when its workspace screenshot is cleared.
                if let Some(sidecar) = crate::service::foreground_sidecar_path(path) {
                    candidates.insert(sidecar);
                }
            }
            for path in candidates.difference(&retained) {
                if path.parent() != Some(root.as_path()) { continue; }
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                if !["webp", "png", "jpg", "jpeg"].iter().any(|e| ext.eq_ignore_ascii_case(e)) { continue; }
                let metadata = match std::fs::symlink_metadata(path) { Ok(m) if m.file_type().is_file() => m, _ => continue };
                std::fs::remove_file(path)?;
                deleted_files += 1;
                freed_bytes += metadata.len();
            }
        }
        let updated = store.connection.execute("UPDATE observations SET screenshot = '' WHERE screenshot != '' AND (?1 IS NULL OR julianday(timestamp) < julianday(?1))", [cutoff.as_deref()])?;
        Ok(serde_json::json!({"deleted_files":deleted_files,"freed_bytes":freed_bytes,"updated_observations":updated,"before_day":before}))
    })();
    match result {
        Ok(value) => { store.connection.execute_batch("COMMIT")?; Ok(value) }
        Err(error) => { let _ = store.connection.execute_batch("ROLLBACK"); Err(error) }
    }
}
