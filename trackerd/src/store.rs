//! Port of `store.py`: the SQLite observation store and its migrations.
//!
//! SQL text, column order and migration order are copied verbatim so that a
//! store created or migrated by either implementation has the same schema.

use rusqlite::types::{ToSqlOutput, Value as SqlValue, ValueRef};
use rusqlite::{params, params_from_iter, Connection, OpenFlags, Row, ToSql};
use serde_json::{Map, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::classification_status;
use crate::py::{self, PyErr, PyResult};

pub type Record = Map<String, Value>;

// Copied verbatim from store.py (indentation included).
const SCHEMA_SCRIPT: &str = "
            CREATE TABLE IF NOT EXISTS checkins (
                id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL,
                started_at_ms INTEGER NOT NULL, ended_at_ms INTEGER NOT NULL,
                interval_minutes INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL,
                productivity INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS checkins_day_end ON checkins(day, ended_at_ms DESC);
            CREATE INDEX IF NOT EXISTS checkins_end ON checkins(ended_at_ms DESC);
            CREATE TABLE IF NOT EXISTS observations (
                id INTEGER PRIMARY KEY,
                timestamp TEXT NOT NULL,
                duration REAL NOT NULL,
                app TEXT NOT NULL,
                title TEXT NOT NULL,
                ocr_text TEXT NOT NULL,
                screenshot TEXT NOT NULL,
                image_hash TEXT NOT NULL,
                category_json TEXT,
                category_confidence REAL,
                same_task INTEGER,
                same_task_confidence REAL,
                published INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS observations_pending
                ON observations(category_json, id);
            CREATE INDEX IF NOT EXISTS observations_timestamp
                ON observations(timestamp, id);
            CREATE TABLE IF NOT EXISTS system_intervals (
                id INTEGER PRIMARY KEY,
                timestamp TEXT NOT NULL,
                duration REAL NOT NULL,
                reason TEXT NOT NULL,
                published INTEGER NOT NULL DEFAULT 0,
                UNIQUE(timestamp, duration, reason)
            );
            CREATE INDEX IF NOT EXISTS system_intervals_unpublished
                ON system_intervals(published, id);
            ";

const NATIVE_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS period_day_cache (
 day TEXT PRIMARY KEY, updated_at_ms INTEGER NOT NULL, summary_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS period_cache_meta (
 id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS classification_schedule (
 id INTEGER PRIMARY KEY CHECK(id=1), last_run_ms INTEGER NOT NULL DEFAULT 0,
 force_requested INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS observations_civil_order ON observations(julianday(timestamp),id);
CREATE TABLE IF NOT EXISTS window_events (
 id INTEGER PRIMARY KEY, timestamp_ms INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
 app TEXT NOT NULL, title TEXT NOT NULL, process_name TEXT NOT NULL DEFAULT '', pid INTEGER);
CREATE INDEX IF NOT EXISTS window_events_ts ON window_events(timestamp_ms, id);
CREATE TABLE IF NOT EXISTS afk_events (
 id INTEGER PRIMARY KEY, timestamp_ms INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('afk', 'not-afk')), source TEXT NOT NULL DEFAULT 'native');
CREATE INDEX IF NOT EXISTS afk_events_ts ON afk_events(timestamp_ms, id);
CREATE TABLE IF NOT EXISTS browser_events (
 id INTEGER PRIMARY KEY, timestamp_ms INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
 browser TEXT NOT NULL, url TEXT NOT NULL, domain TEXT NOT NULL, title TEXT NOT NULL,
 audible INTEGER NOT NULL DEFAULT 0, incognito INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS browser_events_ts ON browser_events(timestamp_ms, id);
CREATE TABLE IF NOT EXISTS category_rules (
 id INTEGER PRIMARY KEY, priority INTEGER NOT NULL DEFAULT 100, match_app TEXT,
 match_domain TEXT, match_title TEXT, category_json TEXT NOT NULL,
 source TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL);
";

pub const TELEMETRY_COLUMNS: &[(&str, &str)] = &[
    ("foreground_ocr_text", "TEXT NOT NULL DEFAULT ''"),
    ("focused_output", "TEXT NOT NULL DEFAULT ''"),
    ("window_x", "INTEGER"),
    ("window_y", "INTEGER"),
    ("window_width", "INTEGER"),
    ("window_height", "INTEGER"),
    ("input_available", "INTEGER NOT NULL DEFAULT 1"),
    ("input_keys", "INTEGER NOT NULL DEFAULT 0"),
    ("input_pointer_buttons", "INTEGER NOT NULL DEFAULT 0"),
    ("input_pointer_motion", "INTEGER NOT NULL DEFAULT 0"),
    ("input_scroll", "INTEGER NOT NULL DEFAULT 0"),
    ("locked", "INTEGER"),
    ("media_playing", "INTEGER NOT NULL DEFAULT 0"),
    ("media_player", "TEXT NOT NULL DEFAULT ''"),
    ("media_title", "TEXT NOT NULL DEFAULT ''"),
    ("media_source", "TEXT NOT NULL DEFAULT ''"),
    ("capture_source", "TEXT NOT NULL DEFAULT 'live'"),
    ("source_key", "TEXT NOT NULL DEFAULT ''"),
];

/// SQLite value → the Python object `sqlite3` returns for it.
pub fn sql_to_json(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(v) => Value::from(v),
        ValueRef::Real(v) => py::float_value(v),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
        // Blobs never occur in this schema; Python would return bytes.
        ValueRef::Blob(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
    }
}

/// `dict(row)` with column names in statement order.
pub fn row_to_map(row: &Row<'_>, names: &[String]) -> rusqlite::Result<Record> {
    let mut map = Map::new();
    for (index, name) in names.iter().enumerate() {
        map.insert(name.clone(), sql_to_json(row.get_ref(index)?));
    }
    Ok(map)
}

pub fn query_maps(connection: &Connection, sql: &str, parameters: &[&dyn ToSql]) -> PyResult<Vec<Record>> {
    let mut statement = connection.prepare(sql)?;
    let names: Vec<String> = statement.column_names().iter().map(|name| name.to_string()).collect();
    let mut rows = statement.query(parameters)?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        result.push(row_to_map(row, &names)?);
    }
    Ok(result)
}

/// `ContextStore._record`: decode `category_json` into `category`.
fn record(mut map: Record) -> PyResult<Record> {
    if !matches!(map.get("category_json"), None | Some(Value::Null)) {
        let encoded = map.shift_remove("category_json").unwrap_or(Value::Null);
        let decoded = match encoded {
            Value::String(text) => py::loads_str(&text)?,
            other => other,
        };
        map.insert("category".into(), decoded);
    }
    Ok(map)
}

fn records(rows: Vec<Record>) -> PyResult<Vec<Record>> {
    rows.into_iter().map(record).collect()
}

/// Keyword arguments of `ContextStore.add_observation`, with its defaults.
#[derive(Debug, Clone)]
pub struct Observation {
    pub timestamp: String,
    pub duration: f64,
    pub app: String,
    pub title: String,
    pub ocr_text: String,
    pub foreground_ocr_text: String,
    pub screenshot: String,
    pub image_hash: String,
    pub focused_output: String,
    pub window_x: Option<i64>,
    pub window_y: Option<i64>,
    pub window_width: Option<i64>,
    pub window_height: Option<i64>,
    pub input_available: bool,
    pub input_keys: i64,
    pub input_pointer_buttons: i64,
    pub input_pointer_motion: i64,
    pub input_scroll: i64,
    pub locked: Option<bool>,
    pub media_playing: bool,
    pub media_player: String,
    pub media_title: String,
    pub media_source: String,
    pub capture_source: String,
    pub source_key: String,
}

impl Default for Observation {
    fn default() -> Self {
        Self {
            timestamp: String::new(),
            duration: 0.0,
            app: String::new(),
            title: String::new(),
            ocr_text: String::new(),
            foreground_ocr_text: String::new(),
            screenshot: String::new(),
            image_hash: String::new(),
            focused_output: String::new(),
            window_x: None,
            window_y: None,
            window_width: None,
            window_height: None,
            input_available: true,
            input_keys: 0,
            input_pointer_buttons: 0,
            input_pointer_motion: 0,
            input_scroll: 0,
            locked: None,
            media_playing: false,
            media_player: String::new(),
            media_title: String::new(),
            media_source: String::new(),
            capture_source: "live".into(),
            source_key: String::new(),
        }
    }
}

pub struct Decision {
    pub category: Vec<String>,
    pub category_confidence: f64,
    pub same_task: bool,
    pub same_task_confidence: f64,
}

fn category_json(category: &[String]) -> String {
    py::dumps(&Value::Array(category.iter().cloned().map(Value::String).collect()))
}

fn deadline_error() -> PyErr {
    PyErr::new("DatabaseError", "database integrity check deadline exceeded")
}

/// `ContextStore._verify_connection`: quick check, integrity check and foreign
/// key check, interrupted (and failed closed) at the deadline.
pub fn verify_connection(connection: &Connection, deadline_seconds: f64) -> PyResult<()> {
    if deadline_seconds < 0.0 {
        return Err(PyErr::value("integrity deadline must not be negative"));
    }
    if deadline_seconds == 0.0 {
        return Err(deadline_error());
    }
    let deadline = Instant::now() + Duration::from_secs_f64(deadline_seconds);
    let expired = Arc::new(AtomicBool::new(false));
    let flag = expired.clone();
    connection.progress_handler(
        1_000,
        Some(move || {
            let past = Instant::now() >= deadline;
            flag.store(past, Ordering::SeqCst);
            past
        }),
    )?;
    let outcome = (|| -> PyResult<()> {
        for (check, label) in [("quick_check", "quick check"), ("integrity_check", "integrity check")] {
            let row: Option<String> = match connection.query_row(&format!("PRAGMA {check}(1)"), [], |row| row.get(0)) {
                Ok(value) => Some(value),
                Err(rusqlite::Error::QueryReturnedNoRows) => None,
                Err(error) => return Err(error.into()),
            };
            if row.as_deref() != Some("ok") {
                return Err(PyErr::new("DatabaseError", format!("database {label} failed")));
            }
        }
        let violation = match connection.query_row("SELECT 1 FROM pragma_foreign_key_check LIMIT 1", [], |_| Ok(())) {
            Ok(()) => true,
            Err(rusqlite::Error::QueryReturnedNoRows) => false,
            Err(error) => return Err(error.into()),
        };
        if violation {
            return Err(PyErr::new("DatabaseError", "database foreign key check failed"));
        }
        Ok(())
    })();
    connection.progress_handler(0, None::<fn() -> bool>)?;
    match outcome {
        Err(error) if error.kind == "OperationalError" => {
            if expired.load(Ordering::SeqCst) || Instant::now() >= deadline {
                Err(deadline_error())
            } else {
                Err(error)
            }
        }
        other => other,
    }
}

pub struct ContextStore {
    pub connection: Connection,
    pub path: PathBuf,
}

impl ContextStore {
    /// `ContextStore.open_verified`.
    pub fn open_verified(path: &Path, deadline_seconds: f64) -> PyResult<ContextStore> {
        let existed = path.is_file() && std::fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false);
        if existed {
            let absolute = std::fs::canonicalize(path)?;
            let connection = Connection::open_with_flags(
                &absolute,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            verify_connection(&connection, deadline_seconds)?;
        }
        let store = ContextStore::open(path)?;
        if !existed {
            store.verify_integrity(deadline_seconds)?;
        }
        Ok(store)
    }

    /// `ContextStore(path)`: create the schema and run every migration.
    pub fn open(path: &Path) -> PyResult<ContextStore> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        let _mode: String = connection.query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))?;
        connection.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA cache_size=-4000; PRAGMA busy_timeout=5000;")?;
        connection.execute_batch(SCHEMA_SCRIPT)?;
        connection.execute_batch(NATIVE_SCHEMA)?;
        let columns = Self::columns(&connection)?;
        // Python's sqlite3 opens an implicit transaction at the first UPDATE and
        // keeps it across the following ALTERs until ensure_classification_
        // tracking's executescript commits. The same statements run here, in
        // the same order, inside one explicit transaction.
        connection.execute_batch("BEGIN")?;
        let result = (|| -> PyResult<()> {
            if !columns.contains("classification_source") {
                connection.execute("ALTER TABLE observations ADD COLUMN classification_source TEXT", [])?;
                connection.execute(
                    "
                UPDATE observations
                   SET classification_source = CASE
                     WHEN category_confidence IN (0.35, 0.72) THEN 'rule'
                     WHEN category_json IS NOT NULL THEN 'decider'
                   END
                ",
                    [],
                )?;
            }
            for (name, declaration) in TELEMETRY_COLUMNS {
                if !columns.contains(*name) {
                    connection.execute(&format!("ALTER TABLE observations ADD COLUMN {name} {declaration}"), [])?;
                }
            }
            connection.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS observations_source_key ON observations(source_key) WHERE source_key <> ''",
                [],
            )?;
            Ok(())
        })();
        match result {
            Ok(()) => connection.execute_batch("COMMIT")?,
            Err(error) => {
                let _ = connection.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
        classification_status::ensure_classification_tracking(&connection)?;
        // journal_entries and journal_templates (and the pre-template migration).
        crate::journal::ensure_schema(&connection)?;
        Ok(ContextStore {
            connection,
            path: path.to_path_buf(),
        })
    }

    pub fn columns(connection: &Connection) -> PyResult<BTreeSet<String>> {
        let mut statement = connection.prepare("PRAGMA table_info(observations)")?;
        let names = statement.query_map([], |row| row.get::<_, String>(1))?;
        let mut result = BTreeSet::new();
        for name in names {
            result.insert(name?);
        }
        Ok(result)
    }

    pub fn verify_integrity(&self, deadline_seconds: f64) -> PyResult<()> {
        verify_connection(&self.connection, deadline_seconds)
    }

    pub fn record_classification_failure(&mut self, row_ids: &[i64], error: &PyErr) -> PyResult<()> {
        classification_status::record_classification_failure(&mut self.connection, row_ids, error)
    }

    pub fn record_classification_failure_at(&mut self, row_ids: &[i64], code: &str, at: &str) -> PyResult<()> {
        classification_status::record_classification_failure_at(&mut self.connection, row_ids, code, at)
    }

    pub fn add_observation(&mut self, o: &Observation) -> PyResult<i64> {
        let previous = query_maps(
            &self.connection,
            "SELECT id, duration, app, title, image_hash, published, focused_output, \
             media_playing, media_player, media_title, media_source, input_available \
             FROM observations ORDER BY id DESC LIMIT 1",
            &[],
        )?
        .into_iter()
        .next();
        if let Some(previous) = previous {
            let text = |key: &str| previous.get(key).and_then(Value::as_str).map(str::to_string);
            let flag = |key: &str| py::truthy(previous.get(key).unwrap_or(&Value::Null));
            if o.source_key.is_empty()
                && !flag("published")
                && text("app").as_deref() == Some(o.app.as_str())
                && text("title").as_deref() == Some(o.title.as_str())
                && text("image_hash").as_deref() == Some(o.image_hash.as_str())
                && text("focused_output").as_deref() == Some(o.focused_output.as_str())
                && flag("media_playing") == o.media_playing
                && text("media_player").as_deref() == Some(o.media_player.as_str())
                && text("media_title").as_deref() == Some(o.media_title.as_str())
                && text("media_source").as_deref() == Some(o.media_source.as_str())
                && flag("input_available") == o.input_available
            {
                let id = previous.get("id").and_then(Value::as_i64).unwrap_or(0);
                let duration = py::py_float(previous.get("duration").unwrap_or(&Value::Null))? + o.duration;
                let transaction = self.connection.transaction()?;
                transaction.execute(
                    "
                UPDATE observations
                   SET duration = ?, window_x = ?, window_y = ?,
                       window_width = ?, window_height = ?, locked = ?,
                       input_keys = input_keys + ?,
                       input_pointer_buttons = input_pointer_buttons + ?,
                       input_pointer_motion = input_pointer_motion + ?,
                       input_scroll = input_scroll + ?,
                       ocr_text = CASE WHEN ? <> '' THEN ? ELSE ocr_text END,
                       foreground_ocr_text = CASE WHEN ? <> '' THEN ? ELSE foreground_ocr_text END
                 WHERE id = ?
                ",
                    params![
                        duration,
                        o.window_x,
                        o.window_y,
                        o.window_width,
                        o.window_height,
                        o.locked.map(i64::from),
                        o.input_keys,
                        o.input_pointer_buttons,
                        o.input_pointer_motion,
                        o.input_scroll,
                        o.ocr_text,
                        o.ocr_text,
                        o.foreground_ocr_text,
                        o.foreground_ocr_text,
                        id
                    ],
                )?;
                invalidate_observation_days(&transaction, &[id])?;
                transaction.commit()?;
                return Ok(id);
            }
        }
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "
            INSERT INTO observations
                (timestamp, duration, app, title, ocr_text, foreground_ocr_text,
                 screenshot, image_hash,
                 focused_output, window_x, window_y, window_width, window_height,
                 input_keys, input_pointer_buttons, input_pointer_motion, input_scroll, locked,
                 media_playing, media_player, media_title, media_source,
                 capture_source, source_key, input_available)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                o.timestamp,
                o.duration,
                o.app,
                o.title,
                o.ocr_text,
                o.foreground_ocr_text,
                o.screenshot,
                o.image_hash,
                o.focused_output,
                o.window_x,
                o.window_y,
                o.window_width,
                o.window_height,
                o.input_keys,
                o.input_pointer_buttons,
                o.input_pointer_motion,
                o.input_scroll,
                o.locked.map(i64::from),
                o.media_playing as i64,
                o.media_player,
                o.media_title,
                o.media_source,
                o.capture_source,
                o.source_key,
                o.input_available as i64
            ],
        )?;
        let id = transaction.last_insert_rowid();
        invalidate_observation_days(&transaction, &[id])?;
        transaction.commit()?;
        Ok(id)
    }

    pub fn has_source_key(&self, source_key: &str) -> PyResult<bool> {
        match self.connection.query_row(
            "SELECT 1 FROM observations WHERE source_key = ? LIMIT 1",
            params![source_key],
            |_| Ok(()),
        ) {
            Ok(()) => Ok(true),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    pub fn observations_between(&self, start: &str, end: &str) -> PyResult<Vec<Record>> {
        records(query_maps(
            &self.connection,
            "SELECT * FROM observations WHERE timestamp >= ? AND timestamp < ? ORDER BY timestamp",
            &[&start, &end],
        )?)
    }

    pub fn observations_in_range(&self, start: &str, end: &str) -> PyResult<Vec<Record>> {
        self.overlapping_observations(start, end, "*")
    }

    /// Period rollups use the same evidence as day readback, without fetching
    /// OCR payloads or screenshots from SQLite (or allocating their strings).
    pub fn observations_in_range_light(&self, start: &str, end: &str) -> PyResult<Vec<Record>> {
        self.overlapping_observations(
            start,
            end,
            "id, timestamp, duration, app, title, '' AS ocr_text, '' AS foreground_ocr_text,
             '' AS screenshot, category_json, category_confidence, same_task, same_task_confidence,
             classification_source, focused_output, window_x, window_y, window_width, window_height,
             input_available, input_keys, input_pointer_buttons, input_pointer_motion, input_scroll,
             locked, media_playing, media_player, media_title, media_source",
        )
    }

    fn overlapping_observations(&self, start: &str, end: &str, columns: &str) -> PyResult<Vec<Record>> {
        records(query_maps(
            &self.connection,
            &format!(
                "SELECT {columns} FROM observations WHERE julianday(timestamp) < julianday(?)
                AND julianday(timestamp) + duration/86400.0 >= julianday(?) ORDER BY timestamp,id"
            ),
            &[&end, &start],
        )?)
    }

    pub fn pending(&self, limit: i64) -> PyResult<Vec<Record>> {
        records(query_maps(
            &self.connection,
            "SELECT * FROM observations WHERE category_json IS NULL ORDER BY id LIMIT ?",
            &[&limit],
        )?)
    }

    /// Distinct screenshots on unclassified rows that still need batched OCR.
    pub fn pending_ocr(&self, limit: i64) -> PyResult<Vec<Record>> {
        if limit <= 0 {
            return Ok(Vec::new());
        }
        records(query_maps(
            &self.connection,
            "
            SELECT screenshot, app, title, MAX(media_playing) AS media_playing
              FROM observations
             WHERE category_json IS NULL
               AND screenshot <> ''
               AND ocr_text = ''
               AND foreground_ocr_text = ''
             GROUP BY screenshot
             ORDER BY MIN(id) ASC
             LIMIT ?
            ",
            &[&limit],
        )?)
    }

    /// Persist batched OCR text onto all rows referencing this screenshot.
    pub fn set_screenshot_ocr(&mut self, screenshot: &str, ocr_text: &str, foreground_ocr_text: &str) -> PyResult<i64> {
        let transaction = self.connection.transaction()?;
        let changed = transaction.execute(
            "
            UPDATE observations
               SET ocr_text = ?, foreground_ocr_text = ?
             WHERE screenshot = ?
               AND ocr_text = ''
               AND foreground_ocr_text = ''
            ",
            params![ocr_text, foreground_ocr_text, screenshot],
        )? as i64;
        transaction.commit()?;
        Ok(changed)
    }

    /// Propagate OCR across unclassified media-playback rows sharing `(app, title)`
    /// that skipped foreground sidecar capture via media OCR reuse.
    pub fn propagate_media_ocr(&mut self, app: &str, title: &str, ocr_text: &str, foreground_ocr_text: &str) -> PyResult<i64> {
        if ocr_text.is_empty() && foreground_ocr_text.is_empty() {
            return Ok(0);
        }
        let transaction = self.connection.transaction()?;
        let changed = transaction.execute(
            "
            UPDATE observations
               SET ocr_text = ?, foreground_ocr_text = ?
             WHERE category_json IS NULL
               AND media_playing = 1
               AND app = ?
               AND title = ?
               AND ocr_text = ''
               AND foreground_ocr_text = ''
            ",
            params![ocr_text, foreground_ocr_text, app, title],
        )? as i64;
        transaction.commit()?;
        Ok(changed)
    }

    /// Newest activity first, then an equal old-backlog lane; repeatedly
    /// failing rows back off (doubling from one minute, parked after five).
    pub fn pending_for_classification(&self, limit: i64) -> PyResult<Vec<Record>> {
        self.pending_for_classification_at(limit, &classification_status::utc_now())
    }

    pub fn pending_for_classification_at(&self, limit: i64, now: &str) -> PyResult<Vec<Record>> {
        if limit <= 0 {
            return Ok(Vec::new());
        }
        let oldest = limit.div_euclid(2);
        let newest = limit - oldest;
        let eligible = "
                 AND NOT EXISTS (
                     SELECT 1 FROM classification_failures f
                      WHERE f.observation_id = observations.id
                        AND f.resolved_at IS NULL
                        AND (f.failed_attempts >= 5
                             OR julianday(f.last_failed_at)
                                > julianday(?) - ((1 << MIN(f.failed_attempts, 6)) / 1440.0))
                 )
        ";
        let recent_sql = format!(
            "
            SELECT * FROM (
                SELECT * FROM observations
                 WHERE category_json IS NULL
            {eligible}
                 ORDER BY timestamp DESC, id DESC LIMIT ?
            ) ORDER BY timestamp ASC, id ASC
            "
        );
        let recent = query_maps(&self.connection, &recent_sql, &[&now, &newest])?;
        let recent_ids: BTreeSet<i64> = recent.iter().filter_map(|row| row.get("id").and_then(Value::as_i64)).collect();
        let old_sql = format!(
            "
            SELECT * FROM observations
             WHERE category_json IS NULL
            {eligible}
             ORDER BY timestamp ASC, id ASC LIMIT ?
            "
        );
        let old_limit = oldest + recent_ids.len() as i64;
        let old: Vec<Record> = query_maps(&self.connection, &old_sql, &[&now, &old_limit])?
            .into_iter()
            .filter(|row| !recent_ids.contains(&row.get("id").and_then(Value::as_i64).unwrap_or(-1)))
            .take(oldest as usize)
            .collect();
        records(recent.into_iter().chain(old).collect())
    }

    pub fn clear_classification_failures(&mut self, start: &str, end: &str) -> PyResult<i64> {
        classification_status::clear_classification_failures(&mut self.connection, start, end)
    }

    /// Clear dead screenshot paths while preserving OCR and classification.
    pub fn clear_missing_screenshot_references(&mut self) -> PyResult<i64> {
        let paths = self.distinct_screenshots()?;
        let missing: Vec<String> = paths.into_iter().filter(|path| !Path::new(path).is_file()).collect();
        if missing.is_empty() {
            return Ok(0);
        }
        let transaction = self.connection.transaction()?;
        let mut cleared = 0i64;
        for screenshot in &missing {
            cleared += transaction.execute("UPDATE observations SET screenshot = '' WHERE screenshot = ?", params![screenshot])? as i64;
        }
        transaction.commit()?;
        Ok(cleared)
    }

    fn distinct_screenshots(&self) -> PyResult<Vec<String>> {
        let mut statement = self
            .connection
            .prepare("SELECT DISTINCT screenshot FROM observations WHERE screenshot <> ''")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    pub fn screenshot_paths(&self) -> PyResult<BTreeSet<PathBuf>> {
        Ok(self.distinct_screenshots()?.into_iter().map(PathBuf::from).collect())
    }

    pub fn latest_classified(&self) -> PyResult<Option<Record>> {
        Ok(records(query_maps(
            &self.connection,
            "SELECT * FROM observations WHERE category_json IS NOT NULL ORDER BY timestamp DESC, id DESC LIMIT 1",
            &[],
        )?)?
        .into_iter()
        .next())
    }

    pub fn mark_classified(&mut self, row_id: i64, decision: &Decision, classification_source: &str) -> PyResult<()> {
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "
            UPDATE observations
               SET category_json = ?, category_confidence = ?,
                   same_task = ?, same_task_confidence = ?, classification_source = ?
             WHERE id = ?
            ",
            params![
                category_json(&decision.category),
                decision.category_confidence,
                decision.same_task as i64,
                decision.same_task_confidence,
                classification_source,
                row_id
            ],
        )?;
        transaction.execute(
            "UPDATE classification_failures SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE observation_id = ?",
            params![row_id],
        )?;
        invalidate_observation_days(&transaction, &[row_id])?;
        transaction.commit()?;
        Ok(())
    }

    /// Apply one explicit user category to the named observations only.
    /// `row_ids` are the raw JSON values so Python's `type(x) is int` holds.
    pub fn mark_reviewed(&mut self, row_ids: &[Value], category: &[String]) -> PyResult<i64> {
        let mut ids: Vec<i64> = Vec::new();
        let mut valid = true;
        let mut seen: Vec<&Value> = Vec::new();
        for value in row_ids {
            if seen.contains(&value) {
                continue;
            }
            seen.push(value);
            match value {
                Value::Number(number) if !number.is_f64() => match number.as_i64() {
                    Some(id) if id >= 1 => ids.push(id),
                    _ => valid = false,
                },
                _ => valid = false,
            }
        }
        if seen.is_empty() || seen.len() > 128 || !valid {
            return Err(PyErr::value("invalid observation ids"));
        }
        let placeholders = vec!["?"; ids.len()].join(",");
        self.connection.execute_batch("SAVEPOINT reviewed")?;
        let outcome = (|| -> PyResult<i64> {
            let found: i64 = self.connection.query_row(
                &format!("SELECT COUNT(*) FROM observations WHERE id IN ({placeholders})"),
                params_from_iter(ids.iter()),
                |row| row.get(0),
            )?;
            if found != ids.len() as i64 {
                return Err(PyErr::value("unknown observation id"));
            }
            let mut values: Vec<SqlValue> = vec![SqlValue::Text(category_json(category))];
            values.extend(ids.iter().map(|id| SqlValue::Integer(*id)));
            let changed = self.connection.execute(
                &format!(
                    "
                UPDATE observations
                   SET category_json = ?, category_confidence = 1.0,
                       same_task = 0, same_task_confidence = 1.0,
                       classification_source = 'reviewed'
                 WHERE id IN ({placeholders})
                "
                ),
                params_from_iter(values.iter()),
            )?;
            invalidate_observation_days(&self.connection, &ids)?;
            Ok(changed as i64)
        })();
        match outcome {
            Ok(changed) => {
                self.connection.execute_batch("RELEASE reviewed")?;
                Ok(changed)
            }
            Err(error) => {
                let _ = self.connection.execute_batch("ROLLBACK TO reviewed; RELEASE reviewed");
                Err(error)
            }
        }
    }

    /// Reuse a decision only for identical screenshotless recovery evidence.
    pub fn propagate_recovery_classification(
        &mut self,
        row_id: i64,
        app: &str,
        title: &str,
        category: &[String],
        category_confidence: f64,
        classification_source: &str,
    ) -> PyResult<i64> {
        let transaction = self.connection.transaction()?;
        let changed = transaction.execute(
            "
            UPDATE observations
               SET category_json = ?, category_confidence = ?,
                   same_task = 0, same_task_confidence = 0,
                   classification_source = ?
             WHERE id <> ? AND category_json IS NULL
               AND capture_source = 'activitywatch-recovery' AND ocr_text = ''
               AND app = ? AND title = ?
            ",
            params![
                category_json(category),
                category_confidence,
                classification_source,
                row_id,
                app,
                title
            ],
        )?;
        transaction.commit()?;
        Ok(changed as i64)
    }

    /// Reuse an exact title decision only where foreground OCR is absent.
    pub fn propagate_title_only_classification(
        &mut self,
        row_id: i64,
        app: &str,
        title: &str,
        category: &[String],
        category_confidence: f64,
        classification_source: &str,
    ) -> PyResult<i64> {
        let transaction = self.connection.transaction()?;
        let changed = transaction.execute(
            "
            UPDATE observations
               SET category_json = ?, category_confidence = ?,
                   same_task = 0, same_task_confidence = 0,
                   classification_source = ?
             WHERE id <> ? AND category_json IS NULL
               AND foreground_ocr_text = '' AND app = ? AND title = ?
            ",
            params![
                category_json(category),
                category_confidence,
                classification_source,
                row_id,
                app,
                title
            ],
        )?;
        transaction.commit()?;
        Ok(changed as i64)
    }

    pub fn unpublished(&self, limit: i64) -> PyResult<Vec<Record>> {
        records(query_maps(
            &self.connection,
            "SELECT * FROM observations WHERE category_json IS NOT NULL AND published = 0 ORDER BY id LIMIT ?",
            &[&limit],
        )?)
    }

    pub fn mark_published(&mut self, row_id: i64) -> PyResult<()> {
        self.connection
            .execute("UPDATE observations SET published = 1 WHERE id = ?", params![row_id])?;
        Ok(())
    }

    pub fn add_system_interval(&mut self, timestamp: &str, duration: f64, reason: &str) -> PyResult<i64> {
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT OR IGNORE INTO system_intervals (timestamp, duration, reason) VALUES (?, ?, ?)",
            params![timestamp, duration, reason],
        )?;
        let id: i64 = transaction.query_row(
            "SELECT id FROM system_intervals WHERE timestamp = ? AND duration = ? AND reason = ?",
            params![timestamp, duration, reason],
            |row| row.get(0),
        )?;
        let start = crate::pytime::parse_iso_micros(timestamp)? / 1000;
        invalidate_period_span(&transaction, start, start.saturating_add((duration.max(0.0)*1000.0).ceil() as i64))?;
        transaction.commit()?;
        Ok(id)
    }

    pub fn unpublished_system_intervals(&self, limit: i64) -> PyResult<Vec<Record>> {
        query_maps(
            &self.connection,
            "SELECT * FROM system_intervals WHERE published = 0 ORDER BY id LIMIT ?",
            &[&limit],
        )
    }

    pub fn mark_system_interval_published(&mut self, row_id: i64) -> PyResult<()> {
        self.connection
            .execute("UPDATE system_intervals SET published = 1 WHERE id = ?", params![row_id])?;
        Ok(())
    }
}

/// Bind helper for optional text.
pub struct OptText<'a>(pub Option<&'a str>);

impl ToSql for OptText<'_> {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        match self.0 {
            Some(text) => Ok(ToSqlOutput::Borrowed(ValueRef::Text(text.as_bytes()))),
            None => Ok(ToSqlOutput::Owned(SqlValue::Null)),
        }
    }
}

impl ContextStore {
    // All heartbeat writes serialize the read/extend operation across API connections.
    // A heartbeat starts at its sample time; only a subsequent sample proves duration.
    fn heartbeat(&mut self, table: &str, at: i64, pulse: i64, identity: &[(&str, Value)]) -> PyResult<i64> {
        if at < 0 || !(1..=300_000).contains(&pulse) {
            return Err(PyErr::value("invalid heartbeat timestamp or pulsetime"));
        }
        let tx = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let stream = if table == "browser_events" { " WHERE browser = ?" } else { "" };
        let filter = identity
            .iter()
            .find(|(key, _)| *key == "browser")
            .map(|(_, v)| v.as_str().unwrap_or(""));
        let binds: Vec<&dyn ToSql> = filter.as_ref().map(|v| vec![v as &dyn ToSql]).unwrap_or_default();
        let last = query_maps(
            &tx,
            &format!("SELECT * FROM {table}{stream} ORDER BY timestamp_ms DESC, id DESC LIMIT 1"),
            &binds,
        )?;
        if let Some(row) = last.first() {
            let start = row["timestamp_ms"].as_i64().unwrap_or(0);
            let end = start.saturating_add(row["duration_ms"].as_i64().unwrap_or(0));
            if at >= end && at - end <= pulse && identity.iter().all(|(k, v)| row.get(*k) == Some(v)) {
                let id = row["id"].as_i64().unwrap();
                tx.execute(&format!("UPDATE {table} SET duration_ms = ? WHERE id = ?"), params![at - start, id])?;
                invalidate_period_span(&tx, start, at)?;
                tx.commit()?;
                return Ok(id);
            }
            // Never extend an older sample across a newer state transition.
            if at < end {
                return Err(PyErr::value("out-of-order heartbeat"));
            }
        }
        let columns = identity.iter().map(|(k, _)| *k).collect::<Vec<_>>().join(",");
        let marks = vec!["?"; identity.len()].join(",");
        let mut values = vec![SqlValue::Integer(at)];
        values.extend(identity.iter().map(|(_, v)| match v {
            Value::String(s) => SqlValue::Text(s.clone()),
            Value::Number(n) => SqlValue::Integer(n.as_i64().unwrap_or(0)),
            _ => SqlValue::Null,
        }));
        tx.execute(
            &format!("INSERT INTO {table}(timestamp_ms,duration_ms,{columns}) VALUES (?,0,{marks})"),
            params_from_iter(values),
        )?;
        let id = tx.last_insert_rowid();
        invalidate_period_span(&tx, at, at.saturating_add(1))?;
        tx.commit()?;
        Ok(id)
    }

    pub fn upsert_window_heartbeat(&mut self, at: i64, window: &crate::collector::ActiveWindow, pulse: i64) -> PyResult<i64> {
        self.heartbeat(
            "window_events",
            at,
            pulse,
            &[
                ("app", Value::from(window.app.clone())),
                ("title", Value::from(window.title.clone())),
                ("process_name", Value::from(window.process_name.clone())),
                ("pid", window.pid.map(Value::from).unwrap_or(Value::Null)),
            ],
        )
    }
    pub fn upsert_afk_heartbeat(&mut self, at: i64, status: &str, source: &str, pulse: i64) -> PyResult<i64> {
        if !matches!(status, "afk" | "not-afk") {
            return Err(PyErr::value("invalid AFK status"));
        }
        self.heartbeat(
            "afk_events",
            at,
            pulse,
            &[("status", Value::from(status)), ("source", Value::from(source))],
        )
    }
    pub fn upsert_browser_heartbeat(
        &mut self,
        at: i64,
        browser: &str,
        url: &str,
        domain: &str,
        title: &str,
        audible: bool,
        pulse: i64,
    ) -> PyResult<i64> {
        self.heartbeat(
            "browser_events",
            at,
            pulse,
            &[
                ("browser", Value::from(browser)),
                ("url", Value::from(url)),
                ("domain", Value::from(domain)),
                ("title", Value::from(title)),
                ("audible", Value::from(i64::from(audible))),
                ("incognito", Value::from(0)),
            ],
        )
    }
    fn native_range(&self, table: &str, start: i64, end: i64) -> PyResult<Vec<Record>> {
        query_maps(
            &self.connection,
            &format!("SELECT * FROM {table} WHERE timestamp_ms < ? AND timestamp_ms + duration_ms >= ? ORDER BY timestamp_ms,id"),
            &[&end, &start],
        )
    }
    pub fn window_events_in_range(&self, start: i64, end: i64) -> PyResult<Vec<Record>> {
        self.native_range("window_events", start, end)
    }
    pub fn afk_events_in_range(&self, start: i64, end: i64) -> PyResult<Vec<Record>> {
        self.native_range("afk_events", start, end)
    }
    pub fn browser_events_in_range(&self, start: i64, end: i64) -> PyResult<Vec<Record>> {
        self.native_range("browser_events", start, end)
    }
    pub fn first_tracked_timestamp_ms(&self) -> PyResult<Option<i64>> {
        let native: Option<i64> = self
            .connection
            .query_row("SELECT min(timestamp_ms) FROM window_events", [], |r| r.get(0))?;
        // Parse the winning timestamp exactly: julianday -> integer truncation
        // can move an observation at midnight into the preceding civil day.
        let observation = query_maps(
            &self.connection,
            "SELECT timestamp FROM observations ORDER BY julianday(timestamp),id LIMIT 1",
            &[],
        )?;
        let observed = observation
            .first()
            .and_then(|r| r["timestamp"].as_str())
            .map(crate::pytime::parse_iso_micros)
            .transpose()?
            .map(|us| us / 1000);
        Ok(match (native, observed) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        })
    }
    pub fn clear_period_cache(&self) -> PyResult<()> {
        clear_period_cache_conn(&self.connection)
    }
    pub fn request_classification_retry(&self) -> PyResult<()> {
        self.connection.execute(
            "INSERT INTO classification_schedule(id,force_requested) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET force_requested=1",
            [],
        )?;
        Ok(())
    }
    pub fn list_rules(&self) -> PyResult<Vec<Record>> {
        records(query_maps(
            &self.connection,
            "SELECT * FROM category_rules ORDER BY priority,id",
            &[],
        )?)
    }
    pub fn upsert_rule(&mut self, rule: &Value) -> PyResult<i64> {
        let obj = rule.as_object().ok_or_else(|| PyErr::value("invalid rule"))?;
        let category = obj
            .get("category")
            .filter(|c| {
                c.as_array()
                    .map(|a| {
                        !a.is_empty()
                            && a.len() <= 8
                            && a.iter()
                                .all(|s| s.as_str().map(|t| !t.is_empty() && t.len() <= 100).unwrap_or(false))
                    })
                    .unwrap_or(false)
            })
            .ok_or_else(|| PyErr::value("invalid rule category"))?;
        let mut patterns = Vec::new();
        for key in ["match_app", "match_domain", "match_title"] {
            let value = match obj.get(key) {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if !s.is_empty() && s.len() <= 500 => Some(s.as_str()),
                _ => return Err(PyErr::value("invalid rule match")),
            };
            patterns.push(value);
        }
        if patterns.iter().all(Option::is_none) {
            return Err(PyErr::value("rule requires a match"));
        }
        let source = obj.get("source").and_then(Value::as_str).unwrap_or("user");
        if !matches!(source, "user" | "learned") {
            return Err(PyErr::value("invalid rule source"));
        }
        let priority = obj
            .get("priority")
            .map(|v| v.as_i64().ok_or_else(|| PyErr::value("invalid priority")))
            .transpose()?
            .unwrap_or(100);
        let id = obj
            .get("id")
            .filter(|v| !v.is_null())
            .map(|v| v.as_i64().filter(|n| *n > 0).ok_or_else(|| PyErr::value("invalid rule id")))
            .transpose()?;
        self.connection.execute("INSERT INTO category_rules(id,priority,match_app,match_domain,match_title,category_json,source,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET priority=excluded.priority,match_app=excluded.match_app,match_domain=excluded.match_domain,match_title=excluded.match_title,category_json=excluded.category_json,source=excluded.source",
            params![id, priority, patterns[0], patterns[1], patterns[2], category.to_string(), source, crate::pytime::utc_now()])?;
        let id = id.unwrap_or_else(|| self.connection.last_insert_rowid());
        self.clear_period_cache()?;
        Ok(id)
    }
    pub fn delete_rule(&mut self, id: i64) -> PyResult<bool> {
        let changed = self.connection.execute("DELETE FROM category_rules WHERE id=?", [id])? > 0;
        if changed {
            self.clear_period_cache()?;
        }
        Ok(changed)
    }
}

/// Cached summaries carry real civil-day bounds, so correction invalidation
/// does not guess the reader's timezone or discard unrelated finished days.
fn invalidate_observation_days(connection: &Connection, ids: &[i64]) -> PyResult<()> {
    let mut statement = connection.prepare("SELECT timestamp,duration FROM observations WHERE id=?")?;
    for id in ids {
        let (timestamp, duration): (String, f64) = statement.query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let start = crate::pytime::parse_iso_micros(&timestamp)? / 1000;
        let end = start.saturating_add((duration.max(0.0) * 1000.0).ceil() as i64).max(start.saturating_add(1));
        invalidate_period_span(connection, start, end)?;
    }
    Ok(())
}

pub fn read_period_cache_epoch(connection: &Connection) -> PyResult<i64> {
    use rusqlite::OptionalExtension;
    Ok(connection
        .query_row("SELECT epoch FROM period_cache_meta WHERE id=1", [], |r| r.get(0))
        .optional()?
        .unwrap_or(0))
}

pub fn bump_period_cache_epoch(connection: &Connection) -> PyResult<()> {
    connection.execute(
        "INSERT INTO period_cache_meta(id,epoch) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET epoch=epoch+1",
        [],
    )?;
    Ok(())
}

pub fn clear_period_cache_conn(connection: &Connection) -> PyResult<()> {
    connection.execute("DELETE FROM period_day_cache", [])?;
    bump_period_cache_epoch(connection)
}

fn local_today_start_ms() -> Option<i64> {
    let zone = jiff::tz::TimeZone::try_system().unwrap_or(jiff::tz::TimeZone::UTC);
    let today = jiff::Timestamp::now().to_zoned(zone.clone()).date();
    zone.to_ambiguous_zoned(today.at(0, 0, 0, 0))
        .compatible()
        .ok()
        .map(|z| z.timestamp().as_millisecond())
}

fn invalidate_period_span(connection: &Connection, start: i64, end: i64) -> PyResult<()> {
    // The date range uses the primary key to narrow candidates before parsing
    // summaries; +/- one UTC day covers every civil timezone and DST offset.
    let deleted = connection.execute(
        "DELETE FROM period_day_cache WHERE day BETWEEN date(?/1000,'unixepoch','-1 day') AND date(?/1000,'unixepoch','+1 day')
         AND CASE WHEN json_valid(summary_json) THEN CAST(json_extract(summary_json,'$.from') AS INTEGER) < ? AND CAST(json_extract(summary_json,'$.to') AS INTEGER) > ? ELSE 1 END",
        params![start,end,end.max(start.saturating_add(1)),start],
    )?;
    // Live capture heartbeats for today cannot alter finished past days (d < today);
    // only bump the epoch when a cached row was deleted or the write overlaps a past day.
    if deleted > 0 || local_today_start_ms().map_or(true, |today_ms| start < today_ms) {
        bump_period_cache_epoch(connection)?;
    }
    Ok(())
}
