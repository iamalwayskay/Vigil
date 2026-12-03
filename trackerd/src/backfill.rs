//! Port of `backfill.py`: deterministic rule fallback for captured evidence.
//! Python `re` patterns run through fancy-regex (lookaround and
//! backreferences supported); a pattern either engine rejects is skipped.

use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::Path;

use crate::py::{self, PyResult};
use crate::store::ContextStore;

pub fn category_from_rules(app: &str, title: &str, ocr_text: &str, classes: &[Value]) -> (Vec<String>, f64) {
    let joined = format!("{app}\n{title}");
    for evidence in [joined.as_str(), ocr_text] {
        for item in classes {
            let rule = py::get(item, "rule");
            let rule = if py::truthy(rule) { rule } else { &py::NONE };
            if py::get(rule, "type") != &Value::from("regex") {
                continue;
            }
            let Some(pattern) = py::get(rule, "regex").as_str() else {
                continue;
            };
            let ignore_case = py::truthy(py::get(rule, "ignore_case"));
            let compiled = if ignore_case {
                fancy_regex::RegexBuilder::new(pattern).case_insensitive(true).build()
            } else {
                fancy_regex::Regex::new(pattern)
            };
            let Ok(regex) = compiled else {
                continue;
            };
            let matched = regex.is_match(evidence).unwrap_or(false);
            if let Value::Array(names) = py::get(item, "name") {
                if matched && names.iter().all(Value::is_string) {
                    return (names.iter().map(|name| name.as_str().unwrap_or_default().to_string()).collect(), 0.72);
                }
            }
        }
    }
    (vec!["Uncategorized".into()], 0.35)
}

pub fn backfill(database: &Path, classes: &[Value], replace: bool) -> PyResult<(i64, i64)> {
    let connection = Connection::open(database)?;
    let columns = ContextStore::columns(&connection)?;
    if !columns.contains("classification_source") {
        connection.execute("ALTER TABLE observations ADD COLUMN classification_source TEXT", [])?;
    }
    let mut query = String::from("SELECT id, app, title, ocr_text FROM observations");
    if !replace {
        query.push_str(" WHERE category_json IS NULL");
    }
    query.push_str(" ORDER BY id");
    let rows: Vec<(i64, String, String, String)> = {
        let mut statement = connection.prepare(&query)?;
        let mapped = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?;
        mapped.collect::<Result<_, _>>()?
    };
    let loaded = crate::classifier::rules::load_rules(&connection)?;
    let custom: Vec<_> = loaded.iter().filter(|r| r.source != "builtin").cloned().collect();
    let mut builtin: Vec<_> = loaded.into_iter().filter(|r| r.source == "builtin").collect();
    builtin.extend(crate::classifier::rules::builtin_rules());
    let mut matched = 0;
    let mut previous = (String::new(), String::new());
    connection.execute_batch("BEGIN")?;
    for (row_id, app, title, ocr_text) in &rows {
        let input = crate::classifier::ActivityInput {
            app: app.clone(), title: title.clone(), ocr_text: ocr_text.clone(), ..Default::default()
        };
        let tag = crate::classifier::classify_with_rules(&input, &custom)
            .or_else(|| crate::classifier::rules::activitywatch_decision(&input, classes))
            .or_else(|| crate::classifier::classify_with_rules(&input, &builtin));
        let (category, confidence) = tag.map(|t| (t.category, t.confidence)).unwrap_or_else(|| (vec!["Uncategorized".into()], 0.35));
        if category != ["Uncategorized"] {
            matched += 1;
        }
        let same_task = (app.clone(), title.clone()) == previous;
        connection.execute(
            "
                UPDATE observations
                   SET category_json = ?, category_confidence = ?,
                       same_task = ?, same_task_confidence = ?, classification_source = 'rule'
                 WHERE id = ?
                ",
            params![
                py::dumps(&Value::Array(category.into_iter().map(Value::String).collect())),
                confidence,
                same_task as i64,
                if same_task { 0.75 } else { 0.55 },
                row_id
            ],
        )?;
        previous = (app.clone(), title.clone());
    }
    connection.execute_batch("COMMIT")?;
    Ok((rows.len() as i64, matched))
}
