//! Local journal: one entry per civil day and template, and the user's templates
//! of typed fields. All text is bounded before touching SQLite.
//!
//! Five legacy field ids (`mood`, `wins`, `friction`, `tomorrow`, `notes`) live in
//! their own columns, so callers that only know those keys keep working; every
//! other field value lives in `values_json`.
use crate::py::{PyErr, PyResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

pub const DEFAULT_TEMPLATE: &str = "daily-default";
pub const CADENCES: [&str; 4] = ["daily", "weekly", "monthly", "custom"];
pub const FIELD_TYPES: [&str; 8] = ["text", "textarea", "number", "rating", "slider", "boolean", "select", "multiselect"];
pub const LEGACY_TEXT: [&str; 4] = ["wins", "friction", "tomorrow", "notes"];
pub const MAX_TEMPLATES: usize = 50;
pub const MAX_FIELDS: usize = 32;
pub const MAX_VALUES: usize = 64;
pub const MAX_OPTIONS: usize = 24;
const MAX_TEXT: usize = 16384;

#[derive(Clone, Debug, PartialEq)]
pub struct JournalEntry {
    pub day: String,
    pub updated_at_ms: i64,
    pub mood: Option<i64>,
    pub wins: String,
    pub friction: String,
    pub tomorrow: String,
    pub notes: String,
    pub template_id: String,
    pub cadence: String,
    pub values: Map<String, Value>,
}
impl JournalEntry {
    pub fn empty(day: &str) -> PyResult<Self> {
        validate_day(day)?;
        Ok(Self {
            day: day.into(),
            updated_at_ms: 0,
            mood: None,
            wins: String::new(),
            friction: String::new(),
            tomorrow: String::new(),
            notes: String::new(),
            template_id: DEFAULT_TEMPLATE.into(),
            cadence: "daily".into(),
            values: Map::new(),
        })
    }
    pub fn value(&self) -> Value {
        json!({"day":self.day,"updated_at_ms":self.updated_at_ms,"mood":self.mood,
            "wins":self.wins,"friction":self.friction,"tomorrow":self.tomorrow,"notes":self.notes,
            "template_id":self.template_id,"cadence":self.cadence,"values":self.values})
    }
}
pub fn validate_day(day: &str) -> PyResult<()> {
    if crate::pytime::valid_day(day) {
        Ok(())
    } else {
        Err(PyErr::value("invalid journal day"))
    }
}
/// Template and field ids: 1–48 of `a-z 0-9 _ -`, starting with a letter or digit.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 48
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
        && id.as_bytes()[0].is_ascii_alphanumeric()
}
fn bounded(value: &str, max: usize) -> bool {
    value.chars().count() <= max && !value.contains('\0')
}
fn is_legacy(id: &str) -> bool {
    id == "mood" || LEGACY_TEXT.contains(&id)
}

/// Custom field values: scalars, bounded text, or a short list of choices.
pub fn validate_values(value: &Value) -> PyResult<Map<String, Value>> {
    let invalid = || PyErr::value("invalid journal values");
    let map = value.as_object().ok_or_else(invalid)?;
    if map.len() > MAX_VALUES {
        return Err(invalid());
    }
    for (key, item) in map {
        if !valid_id(key) || is_legacy(key) {
            return Err(invalid());
        }
        let ok = match item {
            Value::Null | Value::Bool(_) => true,
            Value::Number(n) => n.as_f64().is_some_and(|f| f.is_finite() && f.abs() <= 1e12),
            Value::String(s) => bounded(s, MAX_TEXT),
            Value::Array(list) => {
                list.len() <= MAX_OPTIONS && list.iter().all(|v| v.as_str().is_some_and(|s| bounded(s, 48)))
            }
            Value::Object(_) => false,
        };
        if !ok {
            return Err(invalid());
        }
    }
    Ok(map.clone())
}

pub fn validate(payload: &Value) -> PyResult<JournalEntry> {
    let invalid = || PyErr::value("invalid journal entry");
    let map = payload.as_object().ok_or_else(invalid)?;
    if map.keys().any(|k| {
        !matches!(
            k.as_str(),
            "day" | "updated_at_ms" | "mood" | "wins" | "friction" | "tomorrow" | "notes" | "template_id" | "cadence" | "values"
        )
    }) || map.get("updated_at_ms").is_some_and(|v| v.as_i64().is_none_or(|n| n < 0))
    {
        return Err(invalid());
    }
    let text = |key| {
        map.get(key)
            .and_then(Value::as_str)
            .filter(|s| bounded(s, MAX_TEXT))
            .map(String::from)
            .ok_or_else(invalid)
    };
    let mut entry = JournalEntry::empty(&text("day")?)?;
    entry.mood = match map.get("mood") {
        Some(Value::Null) => None,
        Some(v) => Some(v.as_i64().filter(|n| (1..=5).contains(n)).ok_or_else(invalid)?),
        None => return Err(invalid()),
    };
    entry.wins = text("wins")?;
    entry.friction = text("friction")?;
    entry.tomorrow = text("tomorrow")?;
    entry.notes = text("notes")?;
    // The three template keys are optional: a legacy caller writes the default daily entry.
    if let Some(id) = map.get("template_id") {
        entry.template_id = id.as_str().filter(|s| valid_id(s)).ok_or_else(invalid)?.into();
    }
    if let Some(cadence) = map.get("cadence") {
        entry.cadence = cadence.as_str().filter(|s| CADENCES.contains(s)).ok_or_else(invalid)?.into();
    }
    if let Some(values) = map.get("values") {
        entry.values = validate_values(values).map_err(|_| invalid())?;
    }
    Ok(entry)
}

const ENTRY_COLUMNS: &str = "day,updated_at_ms,mood,wins,friction,tomorrow,notes,template_id,cadence,values_json";
fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<JournalEntry> {
    let values: String = row.get(9)?;
    Ok(JournalEntry {
        day: row.get(0)?,
        updated_at_ms: row.get(1)?,
        mood: row.get(2)?,
        wins: row.get(3)?,
        friction: row.get(4)?,
        tomorrow: row.get(5)?,
        notes: row.get(6)?,
        template_id: row.get(7)?,
        cadence: row.get(8)?,
        // A damaged blob reads as no custom values instead of failing the whole list.
        values: serde_json::from_str::<Value>(&values)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
    })
}

/// Create both journal tables, then migrate a pre-template `journal_entries`
/// (key `day`): add the three missing columns, then rebuild once so the key
/// becomes `(day, template_id)`. Every existing row is kept as the default
/// daily entry of its day.
pub fn ensure_schema(connection: &Connection) -> PyResult<()> {
    connection.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS journal_entries ({JOURNAL_ENTRIES_COLUMNS});
         CREATE TABLE IF NOT EXISTS journal_templates (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, cadence TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '', fields_json TEXT NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0, updated_at_ms INTEGER NOT NULL);"
    ))?;
    migrate(connection)?;
    connection.execute_batch("CREATE INDEX IF NOT EXISTS journal_entries_cadence ON journal_entries(cadence, day)")?;
    Ok(())
}
fn migrate(connection: &Connection) -> PyResult<()> {
    let needs = |connection: &Connection| -> PyResult<(Vec<&'static str>, bool)> {
        let mut statement = connection.prepare("PRAGMA table_info(journal_entries)")?;
        let rows = statement.query_map([], |row| Ok((row.get::<_, String>(1)?, row.get::<_, i64>(5)?)))?;
        let mut names = vec![];
        let mut keyed = false;
        for row in rows {
            let (name, pk) = row?;
            keyed |= name == "template_id" && pk > 0;
            names.push(name);
        }
        let missing = ["template_id", "cadence", "values_json"]
            .into_iter()
            .filter(|c| !names.iter().any(|n| n == c))
            .collect();
        Ok((missing, !keyed))
    };
    let (missing, rekey) = needs(connection)?;
    if missing.is_empty() && !rekey {
        return Ok(());
    }
    connection.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| -> PyResult<()> {
        // Another process may have migrated while this one waited for the lock.
        let (missing, rekey) = needs(connection)?;
        for column in missing {
            let declaration = match column {
                "template_id" => "TEXT NOT NULL DEFAULT 'daily-default'",
                "cadence" => "TEXT NOT NULL DEFAULT 'daily'",
                _ => "TEXT NOT NULL DEFAULT '{}'",
            };
            connection.execute(&format!("ALTER TABLE journal_entries ADD COLUMN {column} {declaration}"), [])?;
        }
        if rekey {
            connection.execute_batch(&format!(
                "CREATE TABLE journal_entries_keyed ({JOURNAL_ENTRIES_COLUMNS});
                 INSERT INTO journal_entries_keyed({ENTRY_COLUMNS}) SELECT {ENTRY_COLUMNS} FROM journal_entries;
                 DROP TABLE journal_entries;
                 ALTER TABLE journal_entries_keyed RENAME TO journal_entries;"
            ))?;
        }
        Ok(())
    })();
    match result {
        Ok(()) => connection.execute_batch("COMMIT")?,
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            return Err(error);
        }
    }
    Ok(())
}
/// Column list of the current `journal_entries`.
const JOURNAL_ENTRIES_COLUMNS: &str = "
 day TEXT NOT NULL, updated_at_ms INTEGER NOT NULL, mood INTEGER,
 wins TEXT NOT NULL DEFAULT '', friction TEXT NOT NULL DEFAULT '',
 tomorrow TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
 template_id TEXT NOT NULL DEFAULT 'daily-default', cadence TEXT NOT NULL DEFAULT 'daily',
 values_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(day, template_id)";

pub fn get(connection: &Connection, day: &str, template_id: &str) -> PyResult<JournalEntry> {
    if !valid_id(template_id) {
        return Err(PyErr::value("invalid journal template"));
    }
    let mut empty = JournalEntry::empty(day)?;
    empty.template_id = template_id.into();
    if let Some(template) = find_template(connection, template_id)? {
        empty.cadence = template["cadence"].as_str().unwrap_or("daily").into();
    }
    Ok(connection
        .query_row(
            &format!("SELECT {ENTRY_COLUMNS} FROM journal_entries WHERE day=? AND template_id=?"),
            [day, template_id],
            from_row,
        )
        .optional()?
        .unwrap_or(empty))
}
pub fn put(connection: &Connection, payload: &Value) -> PyResult<JournalEntry> {
    let mut entry = validate(payload)?;
    // A known template decides the cadence; an entry of a deleted template keeps the one sent.
    if let Some(template) = find_template(connection, &entry.template_id)? {
        entry.cadence = template["cadence"].as_str().unwrap_or("daily").into();
    }
    entry.updated_at_ms = jiff::Timestamp::now().as_millisecond();
    // A caller that sends no `values` (the Overview check-in, a legacy client) keeps the stored ones.
    let values = payload.get("values").map(|_| Value::Object(entry.values.clone()).to_string());
    connection.execute(&format!("INSERT INTO journal_entries({ENTRY_COLUMNS}) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,COALESCE(?10,'{{}}')) ON CONFLICT(day,template_id) DO UPDATE SET updated_at_ms=excluded.updated_at_ms,mood=excluded.mood,wins=excluded.wins,friction=excluded.friction,tomorrow=excluded.tomorrow,notes=excluded.notes,cadence=excluded.cadence,values_json=CASE WHEN ?10 IS NULL THEN values_json ELSE excluded.values_json END"),
        params![entry.day,entry.updated_at_ms,entry.mood,entry.wins,entry.friction,entry.tomorrow,entry.notes,entry.template_id,entry.cadence,values])?;
    if values.is_none() {
        entry = get(connection, &entry.day, &entry.template_id)?;
    }
    Ok(entry)
}
/// Remove one entry; `template_id` defaults to the daily template. True when a row went.
pub fn delete(connection: &Connection, day: &str, template_id: Option<&str>) -> PyResult<bool> {
    validate_day(day)?;
    let template_id = template_id.unwrap_or(DEFAULT_TEMPLATE);
    if !valid_id(template_id) {
        return Err(PyErr::value("invalid journal template"));
    }
    let removed = connection.execute("DELETE FROM journal_entries WHERE day=? AND template_id=?", [day, template_id])?;
    Ok(removed > 0)
}
fn matches_query(entry: &JournalEntry, query: &str) -> bool {
    let hit = |s: &str| s.to_lowercase().contains(query);
    [&entry.wins, &entry.friction, &entry.tomorrow, &entry.notes].iter().any(|s| hit(s))
        || entry.values.values().any(|value| match value {
            Value::String(s) => hit(s),
            Value::Array(list) => list.iter().filter_map(Value::as_str).any(hit),
            _ => false,
        })
}
pub fn list(
    connection: &Connection,
    limit: i64,
    q: &str,
    cadence: Option<&str>,
    template_id: Option<&str>,
) -> PyResult<Vec<JournalEntry>> {
    if !bounded(q, MAX_TEXT)
        || cadence.is_some_and(|c| !CADENCES.contains(&c))
        || template_id.is_some_and(|t| !valid_id(t))
    {
        return Err(PyErr::value("invalid journal search"));
    }
    // Literal substring search: '%' and '_' have no wildcard meaning.
    // Rust lowercase also handles non-ASCII case folding consistently on both sides.
    let query = q.to_lowercase();
    let mut statement = connection.prepare(&format!(
        "SELECT {ENTRY_COLUMNS} FROM journal_entries WHERE (?1 IS NULL OR cadence=?1) AND (?2 IS NULL OR template_id=?2) ORDER BY day DESC, template_id"
    ))?;
    let rows = statement.query_map(params![cadence, template_id], from_row)?;
    let mut entries = vec![];
    for row in rows {
        let entry = row?;
        if query.is_empty() || matches_query(&entry, &query) {
            entries.push(entry);
            if entries.len() >= limit.clamp(1, 400) as usize {
                break;
            }
        }
    }
    Ok(entries)
}

/* ---------- templates ---------- */

fn field(id: &str, label: &str, kind: &str, extra: Value) -> Value {
    let mut value = json!({"id":id,"label":label,"type":kind,"placeholder":null,"min":null,"max":null,"step":null,"unit":null,"options":null});
    if let (Some(target), Some(extra)) = (value.as_object_mut(), extra.as_object()) {
        for (key, item) in extra {
            target.insert(key.clone(), item.clone());
        }
    }
    value
}
fn template(id: &str, name: &str, cadence: &str, description: &str, fields: Vec<Value>) -> Value {
    json!({"id":id,"name":name,"cadence":cadence,"description":description,"fields":fields,"is_default":true,"updated_at_ms":0})
}
/// The three starter templates, returned until the user saves a template of their own.
pub fn builtin_templates() -> Vec<Value> {
    vec![
        template("daily-default", "Daily Reflection", "daily", "A quick check-in, then a free diary.", vec![
            field("mood", "Energy / discipline", "rating", json!({"min":1,"max":5})),
            field("focus", "Focus dial", "slider", json!({"min":0,"max":100,"step":5,"unit":"%"})),
            field("deep_work", "Hit my deep-work target", "boolean", json!({})),
            field("mode", "Mode", "select", json!({"options":["Flow","Steady","Scattered","Tired"]})),
            field("wins", "What went well", "textarea", json!({"placeholder":"Shipped, finished, learned…"})),
            field("friction", "Where time was wasted", "textarea", json!({"placeholder":"What pulled you off track?"})),
            field("tomorrow", "Tomorrow’s one move", "text", json!({"placeholder":"The first thing to do"})),
            field("notes", "Diary", "textarea", json!({"placeholder":"Anything else. Markdown works."})),
        ]),
        template("weekly-default", "Weekly Review", "weekly", "Look back on the week and set the next one.", vec![
            field("score", "Week score", "rating", json!({"min":1,"max":10})),
            field("energy", "Energy", "slider", json!({"min":0,"max":100,"step":5,"unit":"%"})),
            field("wins", "Biggest wins", "textarea", json!({})),
            field("friction", "Biggest time leaks", "textarea", json!({})),
            field("tomorrow", "Next week’s focus", "textarea", json!({})),
            field("notes", "Notes", "textarea", json!({})),
        ]),
        template("monthly-default", "Monthly Reset", "monthly", "Score the month, cut what drained it, pick what is next.", vec![
            field("score", "Month score", "rating", json!({"min":1,"max":10})),
            field("wins", "Highlights", "textarea", json!({})),
            field("friction", "Habits to cut", "textarea", json!({})),
            field("tomorrow", "Priorities for next month", "textarea", json!({})),
            field("notes", "Notes", "textarea", json!({})),
        ]),
    ]
}

fn number(value: Option<&Value>) -> PyResult<Option<serde_json::Number>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) if n.as_f64().is_some_and(|f| f.is_finite() && f.abs() <= 1e12) => Ok(Some(n.clone())),
        _ => Err(PyErr::value("invalid journal template")),
    }
}
fn optional_text(value: Option<&Value>, max: usize) -> PyResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if bounded(s, max) => Ok(if s.is_empty() { None } else { Some(s.clone()) }),
        _ => Err(PyErr::value("invalid journal template")),
    }
}
fn label(value: Option<&Value>, max: usize) -> PyResult<String> {
    value
        .and_then(Value::as_str)
        .filter(|s| bounded(s, max) && !s.trim().is_empty())
        .map(|s| s.trim().to_string())
        .ok_or_else(|| PyErr::value("invalid journal template"))
}

/// One field definition in canonical form (every key present, `null` where unused).
pub fn validate_field(value: &Value) -> PyResult<Value> {
    let invalid = || PyErr::value("invalid journal template");
    let map = value.as_object().ok_or_else(invalid)?;
    if map.keys().any(|k| !matches!(k.as_str(), "id" | "label" | "type" | "placeholder" | "min" | "max" | "step" | "unit" | "options")) {
        return Err(invalid());
    }
    let id = map.get("id").and_then(Value::as_str).filter(|s| valid_id(s)).ok_or_else(invalid)?;
    let kind = map.get("type").and_then(Value::as_str).filter(|s| FIELD_TYPES.contains(s)).ok_or_else(invalid)?;
    let name = label(map.get("label"), 80)?;
    let placeholder = optional_text(map.get("placeholder"), 200)?;
    let unit = optional_text(map.get("unit"), 16)?;
    let (mut min, mut max, mut step) = (number(map.get("min"))?, number(map.get("max"))?, number(map.get("step"))?);
    let options = match map.get("options") {
        None | Some(Value::Null) => None,
        Some(Value::Array(list)) => {
            let mut seen = std::collections::BTreeSet::new();
            let mut out = vec![];
            for item in list {
                let text = label(Some(item), 48)?;
                if !seen.insert(text.to_lowercase()) {
                    return Err(invalid());
                }
                out.push(Value::String(text));
            }
            if out.len() > MAX_OPTIONS {
                return Err(invalid());
            }
            Some(out)
        }
        _ => return Err(invalid()),
    };
    let f = |n: &Option<serde_json::Number>| n.as_ref().and_then(serde_json::Number::as_f64);
    let mut keep_options = false;
    match kind {
        "rating" => {
            min.get_or_insert(1.into());
            max.get_or_insert(5.into());
            step = None;
            let (lo, hi) = (min.as_ref().and_then(|n| n.as_i64()), max.as_ref().and_then(|n| n.as_i64()));
            if !matches!((lo, hi), (Some(lo), Some(hi)) if (0..hi).contains(&lo) && hi <= 10) {
                return Err(invalid());
            }
        }
        "slider" => {
            min.get_or_insert(0.into());
            max.get_or_insert(100.into());
            step.get_or_insert(1.into());
            if f(&min) >= f(&max) || f(&step).is_none_or(|s| s <= 0.) {
                return Err(invalid());
            }
        }
        "number" => {
            if matches!((f(&min), f(&max)), (Some(lo), Some(hi)) if lo > hi) || f(&step).is_some_and(|s| s <= 0.) {
                return Err(invalid());
            }
        }
        "select" | "multiselect" => {
            if options.as_ref().is_none_or(Vec::is_empty) {
                return Err(invalid());
            }
            keep_options = true;
            (min, max, step) = (None, None, None);
        }
        _ => (min, max, step) = (None, None, None),
    }
    // Legacy ids write their own columns, so their type is fixed by the column.
    if id == "mood" && (kind != "rating" || f(&min).is_some_and(|n| n < 1.) || f(&max).is_some_and(|n| n > 5.)) {
        return Err(invalid());
    }
    if LEGACY_TEXT.contains(&id) && !matches!(kind, "text" | "textarea") {
        return Err(invalid());
    }
    let unit = if matches!(kind, "number" | "slider") { unit } else { None };
    let placeholder = if matches!(kind, "text" | "textarea" | "number") { placeholder } else { None };
    Ok(json!({"id":id,"label":name,"type":kind,"placeholder":placeholder,"min":min,"max":max,"step":step,
        "unit":unit,"options":if keep_options { options } else { None }}))
}

/// One template in canonical form; `updated_at_ms` is set when it is saved.
pub fn validate_template(value: &Value) -> PyResult<Value> {
    let invalid = || PyErr::value("invalid journal template");
    let map = value.as_object().ok_or_else(invalid)?;
    if map.keys().any(|k| !matches!(k.as_str(), "id" | "name" | "cadence" | "description" | "fields" | "is_default" | "updated_at_ms")) {
        return Err(invalid());
    }
    let id = map.get("id").and_then(Value::as_str).filter(|s| valid_id(s)).ok_or_else(invalid)?;
    let name = label(map.get("name"), 64)?;
    let cadence = map.get("cadence").and_then(Value::as_str).filter(|s| CADENCES.contains(s)).ok_or_else(invalid)?;
    let description = match map.get("description") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) if bounded(s, 500) => s.clone(),
        _ => return Err(invalid()),
    };
    let is_default = match map.get("is_default") {
        None => false,
        Some(Value::Bool(b)) => *b,
        _ => return Err(invalid()),
    };
    let list = map.get("fields").and_then(Value::as_array).filter(|l| !l.is_empty() && l.len() <= MAX_FIELDS).ok_or_else(invalid)?;
    let mut ids = std::collections::BTreeSet::new();
    let mut fields = vec![];
    for item in list {
        let field = validate_field(item)?;
        if !ids.insert(field["id"].as_str().unwrap_or_default().to_string()) {
            return Err(invalid());
        }
        fields.push(field);
    }
    Ok(json!({"id":id,"name":name,"cadence":cadence,"description":description,"fields":fields,"is_default":is_default,"updated_at_ms":0}))
}

fn template_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let fields: String = row.get(4)?;
    Ok(json!({"id":row.get::<_, String>(0)?,"name":row.get::<_, String>(1)?,"cadence":row.get::<_, String>(2)?,
        "description":row.get::<_, String>(3)?,
        "fields":serde_json::from_str::<Value>(&fields).ok().filter(Value::is_array).unwrap_or_else(|| json!([])),
        "is_default":row.get::<_, i64>(5)? != 0,"updated_at_ms":row.get::<_, i64>(6)?}))
}
const TEMPLATE_ORDER: &str = "SELECT id,name,cadence,description,fields_json,is_default,updated_at_ms FROM journal_templates ORDER BY CASE cadence WHEN 'daily' THEN 0 WHEN 'weekly' THEN 1 WHEN 'monthly' THEN 2 ELSE 3 END, is_default DESC, name, id";

/// Saved templates, or the built-in starters while none are saved (a read never writes).
pub fn list_templates(connection: &Connection) -> PyResult<Vec<Value>> {
    let mut statement = connection.prepare(TEMPLATE_ORDER)?;
    let rows = statement.query_map([], template_from_row)?;
    let mut templates = vec![];
    for row in rows {
        templates.push(row?);
    }
    Ok(if templates.is_empty() { builtin_templates() } else { templates })
}
fn find_template(connection: &Connection, id: &str) -> PyResult<Option<Value>> {
    Ok(list_templates(connection)?.into_iter().find(|t| t["id"] == id))
}
fn write_template(connection: &Connection, template: &Value, updated_at_ms: i64) -> PyResult<()> {
    connection.execute(
        "INSERT INTO journal_templates(id,name,cadence,description,fields_json,is_default,updated_at_ms) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name,cadence=excluded.cadence,description=excluded.description,
         fields_json=excluded.fields_json,is_default=excluded.is_default,updated_at_ms=excluded.updated_at_ms",
        params![
            template["id"].as_str(),
            template["name"].as_str(),
            template["cadence"].as_str(),
            template["description"].as_str(),
            template["fields"].to_string(),
            template["is_default"].as_bool().unwrap_or(false) as i64,
            updated_at_ms
        ],
    )?;
    Ok(())
}
/// The first write stores the starters, so editing one never drops the other two.
fn seed(connection: &Connection) -> PyResult<()> {
    let count: i64 = connection.query_row("SELECT COUNT(*) FROM journal_templates", [], |row| row.get(0))?;
    if count == 0 {
        for template in builtin_templates() {
            write_template(connection, &template, 0)?;
        }
    }
    Ok(())
}
/// Each cadence that has templates keeps exactly one default.
fn settle_defaults(connection: &Connection, cadence: &str, prefer: Option<&str>) -> PyResult<()> {
    if let Some(id) = prefer {
        connection.execute("UPDATE journal_templates SET is_default=(id=?1) WHERE cadence=?2", params![id, cadence])?;
    }
    let defaults: i64 = connection.query_row(
        "SELECT COUNT(*) FROM journal_templates WHERE cadence=? AND is_default<>0",
        [cadence],
        |row| row.get(0),
    )?;
    if defaults == 0 {
        connection.execute(
            "UPDATE journal_templates SET is_default=1 WHERE id=(SELECT id FROM journal_templates WHERE cadence=?1 ORDER BY updated_at_ms DESC, id LIMIT 1)",
            [cadence],
        )?;
    }
    Ok(())
}
fn in_transaction<T>(connection: &Connection, work: impl FnOnce() -> PyResult<T>) -> PyResult<T> {
    connection.execute_batch("BEGIN IMMEDIATE")?;
    match work() {
        Ok(value) => {
            connection.execute_batch("COMMIT")?;
            Ok(value)
        }
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}
pub fn put_template(connection: &Connection, payload: &Value) -> PyResult<Vec<Value>> {
    let template = validate_template(payload)?;
    let id = template["id"].as_str().unwrap_or_default().to_string();
    let cadence = template["cadence"].as_str().unwrap_or("daily").to_string();
    in_transaction(connection, || {
        seed(connection)?;
        let previous: Option<String> = connection
            .query_row("SELECT cadence FROM journal_templates WHERE id=?", [&id], |row| row.get(0))
            .optional()?;
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM journal_templates", [], |row| row.get(0))?;
        if previous.is_none() && count as usize >= MAX_TEMPLATES {
            return Err(PyErr::value("too many journal templates"));
        }
        write_template(connection, &template, jiff::Timestamp::now().as_millisecond())?;
        let default = template["is_default"].as_bool().unwrap_or(false);
        settle_defaults(connection, &cadence, default.then_some(id.as_str()))?;
        if let Some(previous) = previous.filter(|c| *c != cadence) {
            settle_defaults(connection, &previous, None)?;
        }
        Ok(())
    })?;
    list_templates(connection)
}
pub fn delete_template(connection: &Connection, id: &str) -> PyResult<Vec<Value>> {
    if !valid_id(id) {
        return Err(PyErr::value("invalid journal template"));
    }
    in_transaction(connection, || {
        seed(connection)?;
        let cadence: String = connection
            .query_row("SELECT cadence FROM journal_templates WHERE id=?", [id], |row| row.get(0))
            .optional()?
            .ok_or_else(|| PyErr::value("unknown journal template"))?;
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM journal_templates", [], |row| row.get(0))?;
        if count <= 1 {
            return Err(PyErr::value("the last journal template cannot be deleted"));
        }
        // Entries written with it stay; they keep their values and cadence.
        connection.execute("DELETE FROM journal_templates WHERE id=?", [id])?;
        settle_defaults(connection, &cadence, None)
    })?;
    list_templates(connection)
}
