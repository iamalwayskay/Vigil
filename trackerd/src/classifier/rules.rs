//! Source precedence is absolute; lower numeric priority wins within a source.
use super::{ActivityInput, TagDecision};
use crate::py::PyResult;
use rusqlite::Connection;
use serde_json::Value;

#[derive(Clone, Debug)]
pub struct CategoryRule {
    pub id: i64,
    pub priority: i64,
    pub match_app: Option<String>,
    pub match_domain: Option<String>,
    pub match_title: Option<String>,
    pub match_url: Option<String>,
    pub match_ocr: Option<String>,
    pub category: Vec<String>,
    pub source: String,
}
impl Default for CategoryRule {
    fn default() -> Self {
        Self {
            id: 0,
            priority: 100,
            match_app: None,
            match_domain: None,
            match_title: None,
            match_url: None,
            match_ocr: None,
            category: vec![],
            source: "user".into(),
        }
    }
}
pub fn ensure_rules_table(conn: &Connection) -> PyResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS category_rules (
        id INTEGER PRIMARY KEY, priority INTEGER NOT NULL DEFAULT 100,
        match_app TEXT, match_domain TEXT, match_title TEXT, category_json TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL)",
    )?;
    Ok(())
}
pub fn load_rules(conn: &Connection) -> PyResult<Vec<CategoryRule>> {
    ensure_rules_table(conn)?;
    let mut stmt = conn.prepare(
        "SELECT id, priority, match_app, match_domain, match_title, category_json, source FROM category_rules ORDER BY id LIMIT 10000",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
        ))
    })?;
    let mut rules = vec![];
    for row in rows {
        let (id, priority, match_app, match_domain, match_title, raw, source) = row?;
        if let Ok(Value::Array(names)) = serde_json::from_str(&raw) {
            if !names.is_empty() && names.iter().all(|n| n.as_str().is_some_and(|s| !s.trim().is_empty())) {
                rules.push(CategoryRule {
                    id,
                    priority,
                    match_app,
                    match_domain,
                    match_title,
                    category: names.iter().filter_map(Value::as_str).map(String::from).collect(),
                    source,
                    ..CategoryRule::default()
                });
            }
        }
    }
    Ok(rules)
}
fn rank(source: &str) -> u8 {
    match source {
        "learned" | "correction" => 0,
        "user" => 1,
        "builtin" => 2,
        _ => 1,
    }
}
/// Literal substring matching, `re:` regexes, and ActivityWatch regex syntax.
/// Regex evaluation has a backtracking bound; invalid patterns never match.
fn matches(pattern: &str, text: &str) -> bool {
    if pattern.len() > 4096 {
        return false;
    }
    let text: String = text.chars().take(16000).collect();
    let regex = pattern.strip_prefix("re:").or_else(|| pattern.strip_prefix("regex:"));
    let looks_regex = pattern.chars().any(|ch| "^$|()[]\\*+?".contains(ch));
    if regex.is_some() || looks_regex {
        fancy_regex::RegexBuilder::new(regex.unwrap_or(pattern))
            .case_insensitive(true)
            .backtrack_limit(10000)
            .build()
            .ok()
            .is_some_and(|r| r.is_match(&text).unwrap_or(false))
    } else {
        text.to_lowercase().contains(&pattern.to_lowercase())
    }
}
pub fn domain_from_url(url: &str) -> String {
    let Some((scheme, tail)) = url.split_once("://") else {
        return String::new();
    };
    if !matches!(scheme, "http" | "https") {
        return String::new();
    }
    tail.split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('@')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_lowercase()
}
fn matches_domain(pattern: &str, domain: &str) -> bool {
    if pattern.starts_with("re:") || pattern.starts_with("regex:") || pattern.starts_with('^') || pattern.ends_with('$') {
        return matches(pattern, domain);
    }
    let wanted = pattern.trim_start_matches("*.").trim_end_matches('.').to_lowercase();
    let domain = domain.trim_end_matches('.').to_lowercase();
    !wanted.is_empty() && (domain == wanted || domain.ends_with(&format!(".{wanted}")))
}
pub fn classify_with_rules(input: &ActivityInput, rules: &[CategoryRule]) -> Option<TagDecision> {
    let mut ordered: Vec<_> = rules.iter().collect();
    ordered.sort_by_key(|r| (rank(&r.source), r.priority, r.id));
    let domain = if input.browser_domain.is_empty() { domain_from_url(&input.browser_url) } else { input.browser_domain.clone() };
    for r in ordered {
        let fields = [
            (&r.match_app, input.app.as_str()),
            (&r.match_title, input.title.as_str()),
            (&r.match_url, input.browser_url.as_str()),
            (&r.match_ocr, input.ocr_text.as_str()),
        ];
        // An empty database rule must never silently catch every observation.
        if r.category.is_empty()
            || fields.iter().all(|(p, _)| p.as_ref().is_none_or(|p| p.is_empty())) && r.match_domain.as_ref().is_none_or(|p| p.is_empty())
        {
            continue;
        }
        if fields.iter().all(|(p, t)| p.as_ref().is_none_or(|p| matches(p, t)))
            && r.match_domain.as_ref().is_none_or(|p| matches_domain(p, &domain))
        {
            return Some(TagDecision {
                category: super::categories::normalize_path(r.category.clone()),
                tags: vec![],
                summary: String::new(),
                confidence: if rank(&r.source) == 0 { 1.0 } else { 0.95 },
                source: format!("rule:{}", r.source),
            });
        }
    }
    None
}
/// Conservative app/domain taxonomy; no claim about intent or productivity.
pub fn builtin_rules() -> Vec<CategoryRule> {
    let specs = [
        (Some("re:^(code|code-oss|vscodium|kate|jetbrains.*|idea|pycharm|zed|nvim|neovim|emacs)(\\.desktop)?$"), None, vec!["Development"]),
        (Some("re:^(konsole|kitty|alacritty|gnome-terminal|wezterm)(\\.desktop)?$"), None, vec!["Terminal"]),
        (Some("re:^(discord|slack|signal|telegram|thunderbird)(\\.desktop)?$"), None, vec!["Communication"]),
        (None, Some("github.com"), vec!["Development"]),
        (None, Some("youtube.com"), vec!["Media", "Video"]),
        (None, Some("docs.google.com"), vec!["Documents"]),
    ];
    specs
        .into_iter()
        .enumerate()
        .map(|(i, (app, domain, names))| CategoryRule {
            id: i as i64,
            match_app: app.map(String::from),
            match_domain: domain.map(String::from),
            category: names.into_iter().map(String::from).collect(),
            source: "builtin".into(),
            ..CategoryRule::default()
        })
        .collect()
}
/// Existing ActivityWatch classes remain custom rules; title/app evidence first.
pub fn activitywatch_decision(input: &ActivityInput, classes: &[Value]) -> Option<TagDecision> {
    let (category, confidence) = crate::backfill::category_from_rules(&input.app, &input.title, &input.ocr_text, classes);
    (category != ["Uncategorized"]).then(|| TagDecision {
        category: super::categories::normalize_path(category),
        tags: vec![],
        summary: String::new(),
        confidence,
        source: "rule:user".into(),
    })
}
