//! The guard config file, read for the tray menu and the intervention.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub emoji: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub profiles: Vec<Profile>,
}

impl Config {
    /// The same fallback the Electron code uses (`DEFAULT_CONFIG` in
    /// `shared/config.mjs`) when the file is missing or unreadable.
    pub fn default_config() -> Config {
        Config {
            profiles: vec![Profile {
                id: "deep-work".into(),
                name: "Deep Work".into(),
                emoji: Some("🎯".into()),
            }],
        }
    }

    /// `None` or text that is not a JSON object gives the default config.
    pub fn parse(text: Option<&str>) -> Config {
        let Some(value) = text.and_then(|t| serde_json::from_str::<serde_json::Value>(t).ok()) else {
            return Config::default_config();
        };
        let Some(object) = value.as_object() else {
            return Config::default_config();
        };
        let profiles = object
            .get("profiles")
            .and_then(|p| p.as_array())
            .map(|list| {
                list.iter()
                    .filter_map(|p| {
                        let id = p.get("id")?.as_str().filter(|id| !id.is_empty())?;
                        let name = p.get("name").and_then(|n| n.as_str()).unwrap_or(id);
                        let emoji = p.get("emoji").and_then(|e| e.as_str()).map(str::to_owned);
                        Some(Profile { id: id.to_owned(), name: name.to_owned(), emoji })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Config { profiles }
    }

    pub fn has_profile(&self, id: &str) -> bool {
        self.profiles.iter().any(|p| p.id == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_broken_config_falls_back_to_the_default_profile() {
        for text in [None, Some("not json"), Some("[1,2]")] {
            let config = Config::parse(text);
            assert_eq!(config.profiles.len(), 1);
            assert_eq!(config.profiles[0].id, "deep-work");
            assert_eq!(config.profiles[0].name, "Deep Work");
            assert_eq!(config.profiles[0].emoji.as_deref(), Some("🎯"));
        }
    }

    #[test]
    fn profiles_keep_their_order_and_skip_entries_without_an_id() {
        let config = Config::parse(Some(
            r#"{"profiles":[{"id":"b","name":"B"},{"name":"no id"},{"id":"a","name":"A","emoji":"📚"}]}"#,
        ));
        let ids: Vec<_> = config.profiles.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["b", "a"]);
        assert_eq!(config.profiles[1].emoji.as_deref(), Some("📚"));
    }

    #[test]
    fn a_config_object_without_profiles_has_none() {
        assert!(Config::parse(Some("{}")).profiles.is_empty());
    }
}
