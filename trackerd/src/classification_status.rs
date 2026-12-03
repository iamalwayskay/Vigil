//! Port of `classification_status.py`: durable, local classifier failures.

use rusqlite::{params, Connection, OpenFlags};
use serde_json::Value;
use std::path::Path;

use crate::py::{self, PyErr, PyResult};
use crate::pytime;

pub use crate::pytime::utc_now;

// Text copied verbatim from classification_status.py so sqlite_master matches.
const TRACKING_SCRIPT: &str = "
        CREATE TABLE IF NOT EXISTS classification_tracking (
            id INTEGER PRIMARY KEY CHECK(id = 1), started_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS classification_failures (
            observation_id INTEGER PRIMARY KEY,
            failed_attempts INTEGER NOT NULL,
            first_failed_at TEXT NOT NULL,
            last_failed_at TEXT NOT NULL,
            error_code TEXT NOT NULL,
            resolved_at TEXT
        );
    ";

pub fn ensure_classification_tracking(connection: &Connection) -> PyResult<()> {
    connection.execute_batch(TRACKING_SCRIPT)?;
    connection.execute("INSERT OR IGNORE INTO classification_tracking VALUES (1, ?)", params![utc_now()])?;
    Ok(())
}

/// `record_classification_failure(connection, row_ids, error)` with the
/// failure time supplied (Python reads `utc_now()`; tests patch it).
pub fn record_classification_failure_at(
    connection: &mut Connection,
    row_ids: &[i64],
    error_code: &str,
    at: &str,
) -> PyResult<()> {
    if row_ids.is_empty() || row_ids.len() > 96 || row_ids.iter().any(|value| *value < 1) {
        return Err(PyErr::value("invalid failed observation ids"));
    }
    // Exception classes identify the failure without retaining model prompts,
    // URLs, credentials or arbitrary provider response content.
    let code = py::take_chars(error_code, 80);
    let mut seen = std::collections::BTreeSet::new();
    let transaction = connection.transaction()?;
    for row_id in row_ids {
        if !seen.insert(*row_id) {
            continue;
        }
        transaction.execute(
            "
                INSERT INTO classification_failures
                    (observation_id, failed_attempts, first_failed_at, last_failed_at, error_code)
                SELECT id, 1, ?, ?, ? FROM observations WHERE id = ? AND category_json IS NULL
                ON CONFLICT(observation_id) DO UPDATE SET
                    failed_attempts = failed_attempts + 1,
                    last_failed_at = excluded.last_failed_at,
                    error_code = excluded.error_code,
                    resolved_at = NULL
            ",
            params![at, at, code, row_id],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

pub fn record_classification_failure(connection: &mut Connection, row_ids: &[i64], error: &PyErr) -> PyResult<()> {
    record_classification_failure_at(connection, row_ids, error.kind, &utc_now())
}

/// Python's `_validated_bounds`: both bounds aware, 0 < span <= 36 hours.
pub fn validated_bounds(start: &str, end: &str) -> PyResult<()> {
    let (from, from_aware) = pytime::parse_iso_aware(start)?;
    let (to, to_aware) = pytime::parse_iso_aware(end)?;
    let span = pytime::micros_to_seconds(to - from);
    if !from_aware || !to_aware || !(0.0 < span && span <= 129_600.0) {
        return Err(PyErr::value("invalid classification range"));
    }
    Ok(())
}

pub fn clear_classification_failures(connection: &mut Connection, start: &str, end: &str) -> PyResult<i64> {
    validated_bounds(start, end)?;
    let transaction = connection.transaction()?;
    let removed = transaction.execute(
        "
            DELETE FROM classification_failures
             WHERE observation_id IN (
                 SELECT id FROM observations
                  WHERE julianday(timestamp) >= julianday(?) AND julianday(timestamp) < julianday(?)
             )
        ",
        params![start, end],
    )?;
    transaction.commit()?;
    Ok((removed as i64).max(0))
}

fn labels_of(encoded: &str) -> PyResult<Vec<String>> {
    match py::loads_str(encoded)? {
        Value::Array(items) => Ok(items.iter().map(py::py_str).collect()),
        Value::String(text) => Ok(text.chars().map(String::from).collect()),
        Value::Object(map) => Ok(map.keys().cloned().collect()),
        other => Err(PyErr::type_err(format!("'{}' object is not iterable", py::type_name(&other)))),
    }
}

pub fn open_read_only(database: &Path) -> PyResult<Connection> {
    let absolute = std::fs::canonicalize(database).unwrap_or_else(|_| database.to_path_buf());
    Connection::open_with_flags(&absolute, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(PyErr::from)
}

pub fn classification_status(database: &Path, start: &str, end: &str) -> PyResult<Value> {
    validated_bounds(start, end)?;
    let connection = open_read_only(database)?;
    let started: Option<String> = match connection.query_row(
        "SELECT started_at FROM classification_tracking WHERE id = 1",
        [],
        |row| row.get::<_, String>(0),
    ) {
        Ok(value) => Some(value),
        Err(rusqlite::Error::QueryReturnedNoRows) => None,
        Err(error) => return Err(error.into()),
    };
    let started = started.ok_or_else(|| PyErr::value("classification tracking unavailable"))?;
    let (mut classified, mut pending, mut abstained) = (0i64, 0i64, 0i64);
    {
        let mut statement = connection.prepare(
            "SELECT category_json FROM observations
                WHERE julianday(timestamp) >= julianday(?) AND julianday(timestamp) < julianday(?)",
        )?;
        let mut rows = statement.query(params![start, end])?;
        while let Some(row) = rows.next()? {
            let encoded: Option<String> = row.get(0)?;
            match encoded {
                None => pending += 1,
                Some(text) => {
                    let labels = labels_of(&text)?;
                    if labels.iter().any(|label| {
                        let lowered = py::lower(label);
                        lowered == "unclassified" || lowered == "uncategorized"
                    }) {
                        abstained += 1;
                    } else {
                        classified += 1;
                    }
                }
            }
        }
    }
    let (failed, attempts): (i64, i64) = connection.query_row(
        "
            SELECT COALESCE(SUM(CASE WHEN f.resolved_at IS NULL AND o.category_json IS NULL THEN 1 ELSE 0 END), 0),
                   COALESCE(SUM(f.failed_attempts), 0)
              FROM classification_failures f JOIN observations o ON o.id = f.observation_id
             WHERE julianday(o.timestamp) >= julianday(?) AND julianday(o.timestamp) < julianday(?)
        ",
        params![start, end],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok(py::object(vec![
        ("classified", Value::from(classified)),
        ("pending", Value::from(pending)),
        ("abstained", Value::from(abstained)),
        ("failed", Value::from(failed)),
        ("failedAttempts", Value::from(attempts)),
        ("failureCountAvailable", Value::Bool(true)),
        ("failureTrackingSince", Value::String(started)),
    ]))
}
