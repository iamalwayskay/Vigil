//! Validated self-reported activity records.
use crate::py::{PyErr, PyResult};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

fn invalid() -> PyErr { PyErr::value("invalid check-in") }
fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({"id":row.get::<_,i64>(0)?, "day":row.get::<_,String>(1)?,
        "started_at_ms":row.get::<_,i64>(2)?, "ended_at_ms":row.get::<_,i64>(3)?,
        "interval_minutes":row.get::<_,i64>(4)?, "kind":row.get::<_,String>(5)?,
        "note":row.get::<_,String>(6)?, "productivity":row.get::<_,i64>(7)?,
        "created_at_ms":row.get::<_,i64>(8)?, "updated_at_ms":row.get::<_,i64>(9)?}))
}
const COLUMNS: &str = "id, day, started_at_ms, ended_at_ms, interval_minutes, kind, note, productivity, created_at_ms, updated_at_ms";

pub fn list(conn: &Connection, from: &str, to: &str, limit: i64) -> PyResult<Vec<Value>> {
    crate::journal::validate_day(from)?;
    crate::journal::validate_day(to)?;
    if from > to || !(1..=500).contains(&limit) { return Err(invalid()); }
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM checkins WHERE day >= ?1 AND day <= ?2 ORDER BY ended_at_ms DESC, id DESC LIMIT ?3"))?;
    let rows = stmt.query_map(params![from, to, limit], row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn save(conn: &Connection, value: &Value) -> PyResult<Value> {
    let obj = value.as_object().ok_or_else(invalid)?;
    if obj.keys().any(|k| !matches!(k.as_str(), "id"|"day"|"started_at_ms"|"ended_at_ms"|"interval_minutes"|"kind"|"note"|"productivity")) { return Err(invalid()); }
    let id = match obj.get("id") { Some(v) => Some(v.as_i64().filter(|n| *n > 0).ok_or_else(invalid)?), None => None };
    let day = value["day"].as_str().ok_or_else(invalid)?;
    crate::journal::validate_day(day)?;
    let start = value["started_at_ms"].as_i64().filter(|n| *n >= 0).ok_or_else(invalid)?;
    let end = value["ended_at_ms"].as_i64().filter(|n| *n >= start).ok_or_else(invalid)?;
    let minutes = value["interval_minutes"].as_i64().filter(|n| (1..=1440).contains(n)).ok_or_else(invalid)?;
    let kind = value["kind"].as_str().filter(|s| matches!(*s, "pomodoro"|"interval"|"manual")).ok_or_else(invalid)?;
    let raw_note = value["note"].as_str().ok_or_else(invalid)?;
    if raw_note.chars().any(char::is_control) { return Err(invalid()); }
    let note = raw_note.trim();
    if note.is_empty() || note.chars().count() > 500 { return Err(invalid()); }
    let rating = value["productivity"].as_i64().filter(|n| (1..=5).contains(n)).ok_or_else(invalid)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| invalid())?.as_millis() as i64;
    let id = if let Some(id) = id {
        if conn.execute("UPDATE checkins SET day=?1, started_at_ms=?2, ended_at_ms=?3, interval_minutes=?4, kind=?5, note=?6, productivity=?7, updated_at_ms=?8 WHERE id=?9", params![day,start,end,minutes,kind,note,rating,now,id])? == 0 { return Err(invalid()); }
        id
    } else {
        conn.execute("INSERT INTO checkins (day,started_at_ms,ended_at_ms,interval_minutes,kind,note,productivity,created_at_ms,updated_at_ms) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?8)", params![day,start,end,minutes,kind,note,rating,now])?;
        conn.last_insert_rowid()
    };
    Ok(conn.query_row(&format!("SELECT {COLUMNS} FROM checkins WHERE id=?1"), [id], row)?)
}
pub fn delete(conn: &Connection, id: i64) -> PyResult<bool> {
    if id <= 0 { return Err(invalid()); }
    Ok(conn.execute("DELETE FROM checkins WHERE id=?1", [id])? > 0)
}
