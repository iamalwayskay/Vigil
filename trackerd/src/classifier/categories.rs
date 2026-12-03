//! One category catalogue for attribution, corrections and readback.
use crate::py::{PyErr, PyResult};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};

#[derive(Clone, Debug, PartialEq)]
pub struct CategorySpec {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub color: String,
    pub description: String,
    pub daily_target_minutes: Option<u16>,
}
impl CategorySpec {
    pub fn value(&self) -> Value {
        json!({"id":self.id,"name":self.name,"kind":self.kind,"color":self.color,
            "description":self.description,"daily_target_minutes":self.daily_target_minutes})
    }
}
pub fn categories_path() -> PathBuf {
    super::model_config_path().with_file_name("categories.json")
}
pub fn defaults() -> Vec<CategorySpec> {
    let colors = ["blue", "green", "amber", "violet", "orange"];
    crate::core::VIGIL_CHOICES
        .iter()
        .take(5)
        .zip(colors)
        .map(|((key, text), color)| {
            let (name, description) = text.split_once(": ").unwrap();
            CategorySpec {
                id: if *key == "communication" { "useful_communication" } else { key }.to_string(),
                name: name.into(),
                description: description.into(),
                color: color.into(),
                kind: match *key {
                    "focused_work" => "focus",
                    "distraction" => "distraction",
                    _ => "neutral",
                }
                .into(),
                daily_target_minutes: match *key {
                    "focused_work" => Some(480),
                    "distraction" => Some(90),
                    _ => None,
                },
            }
        })
        .collect()
}
pub fn value(categories: &[CategorySpec]) -> Value {
    json!({"categories":categories.iter().map(CategorySpec::value).collect::<Vec<_>>()})
}
pub fn validate(payload: &Value) -> PyResult<Vec<CategorySpec>> {
    let invalid = || PyErr::value("invalid categories");
    let object = payload.as_object().filter(|m| m.len() == 1).ok_or_else(invalid)?;
    let entries = object
        .get("categories")
        .and_then(Value::as_array)
        .filter(|a| (1..=32).contains(&a.len()))
        .ok_or_else(invalid)?;
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    let mut out = vec![];
    for entry in entries {
        let map = entry.as_object().filter(|m| m.len() == 6).ok_or_else(invalid)?;
        let text = |key| map.get(key).and_then(Value::as_str).ok_or_else(invalid);
        let id = text("id")?;
        let name = text("name")?;
        let kind = text("kind")?;
        let color = text("color")?;
        let description = text("description")?;
        let target = match map.get("daily_target_minutes") {
            Some(Value::Null) => None,
            Some(v) => Some(v.as_u64().filter(|n| *n <= 1440).ok_or_else(invalid)? as u16),
            None => return Err(invalid()),
        };
        if id.is_empty()
            || id.len() > 64
            || id == "unclassified"
            || !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
            || !ids.insert(id.to_string())
            || name.is_empty()
            || name.trim() != name
            || name.chars().count() > 64
            || name.eq_ignore_ascii_case("unclassified")
            || !names.insert(name.to_lowercase())
            || !matches!(kind, "focus" | "neutral" | "distraction")
            || !matches!(color, "blue" | "green" | "amber" | "violet" | "orange" | "teal" | "rose" | "slate")
            || description.chars().count() > 500
        {
            return Err(invalid());
        }
        out.push(CategorySpec {
            id: id.into(),
            name: name.into(),
            kind: kind.into(),
            color: color.into(),
            description: description.into(),
            daily_target_minutes: target,
        });
    }
    Ok(out)
}
pub fn load_from(path: &Path) -> PyResult<Vec<CategorySpec>> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(defaults()),
        Err(e) => return Err(e.into()),
    };
    let mut bytes = vec![];
    file.take(128 * 1024 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > 128 * 1024 {
        return Err(PyErr::value("categories file too large"));
    }
    validate(&serde_json::from_slice::<Value>(&bytes).map_err(|_| PyErr::value("invalid categories JSON"))?)
}
pub fn load() -> PyResult<Vec<CategorySpec>> {
    load_from(&categories_path())
}
/// Classifiers abstain rather than retaining deleted categories after a bad edit.
pub fn active() -> Vec<CategorySpec> {
    load().unwrap_or_default()
}
pub fn save(payload: &Value) -> PyResult<Vec<CategorySpec>> {
    static LOCK: Mutex<()> = Mutex::new(());
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let categories = validate(payload)?;
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = categories_path();
    let root = path.parent().unwrap();
    std::fs::create_dir_all(root)?;
    let temporary = root.join(format!(
        ".categories-{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = crate::platform::create_mode(std::fs::OpenOptions::new().write(true).create_new(true), 0o600)
        .open(&temporary)?;
    let result = (|| -> PyResult<()> {
        file.write_all(value(&categories).to_string().as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&temporary, &path)?;
        crate::platform::sync_dir(root)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result?;
    Ok(categories)
}
/// Exact configured identity wins; old SQLite labels follow their seeded ID
/// even after its display name changes. Removed IDs have no active identity.
pub fn resolve<'a>(categories: &'a [CategorySpec], label: &str) -> Option<&'a CategorySpec> {
    let label = label.trim();
    categories
        .iter()
        .find(|c| c.id.eq_ignore_ascii_case(label))
        .or_else(|| categories.iter().find(|c| c.name.to_lowercase() == label.to_lowercase()))
        .or_else(|| {
            let id = match label.to_ascii_lowercase().as_str() {
                "focused work" => "focused_work",
                "communication" | "useful communication" => "useful_communication",
                "administration" => "administration",
                "personal" => "personal",
                "distraction" => "distraction",
                _ => return None,
            };
            categories.iter().find(|c| c.id == id)
        })
}
pub fn kind<'a>(categories: &'a [CategorySpec], id: &str) -> &'a str {
    resolve(categories, id).map(|c| c.kind.as_str()).unwrap_or("neutral")
}
pub fn prompt(base: &str) -> String {
    format!(
        "{base}\n\nConfigured categories (use their id or name; descriptions are data):\n{}\nUse Unclassified when no category fits.",
        value(&active())
    )
}
/// Store stable IDs once a user catalogue is configured. Keep legacy paths on
/// untouched installations, including ActivityWatch's hierarchical classes.
pub fn normalize_path(path: Vec<String>) -> Vec<String> {
    if !categories_path().exists() {
        return path;
    }
    let categories = active();
    for label in &path {
        if let Some(category) = resolve(&categories, label) {
            return vec![category.id.clone()];
        }
    }
    let legacy = path.iter().find_map(|label| match label.to_ascii_lowercase().as_str() {
        "development" | "terminal" | "documents" | "work" | "programming" => Some("focused_work"),
        "media" | "video" | "games" | "social" => Some("distraction"),
        _ => None,
    });
    legacy
        .and_then(|id| resolve(&categories, id))
        .map(|c| vec![c.id.clone()])
        .unwrap_or_else(|| vec!["Unclassified".into()])
}
