//! The guard's state file (`state.json`), written by the guard daemon.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kill {
    pub proc_name: String,
    pub at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GuardState {
    pub active: bool,
    pub ends_at: Option<i64>,
    pub profile_id: Option<String>,
    /// Newest first, as the guard writes them.
    pub kills: Vec<Kill>,
}

impl GuardState {
    /// Unreadable state means no session, like `readJson(state, {active:false})`.
    pub fn parse(text: Option<&str>) -> GuardState {
        let Some(value) = text.and_then(|t| serde_json::from_str::<serde_json::Value>(t).ok()) else {
            return GuardState::default();
        };
        let kills = value
            .get("kills")
            .and_then(|k| k.as_array())
            .map(|list| {
                list.iter()
                    .filter_map(|k| {
                        Some(Kill {
                            proc_name: k.get("proc")?.as_str()?.to_owned(),
                            at: k.get("at")?.as_f64().map(|at| at as i64)?,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        GuardState {
            active: value.get("active").and_then(|a| a.as_bool()).unwrap_or(false),
            ends_at: value.get("endsAt").and_then(|e| e.as_f64()).map(|e| e as i64),
            profile_id: value.get("profileId").and_then(|p| p.as_str()).map(str::to_owned),
            kills,
        }
    }
}

/// Port of `remainingLabel` in the old Electron tray.
pub fn remaining_label(state: &GuardState, now_ms: i64) -> String {
    if !state.active {
        return "idle".into();
    }
    let ms = state.ends_at.unwrap_or(now_ms).saturating_sub(now_ms).max(0);
    let minutes = (ms + 59_999) / 60_000;
    if minutes >= 60 {
        format!("{}h {}m left", minutes / 60, minutes % 60)
    } else {
        format!("{minutes}m left")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_file_parses_session_and_kills() {
        let state = GuardState::parse(Some(
            r#"{"active":true,"endsAt":1000,"profileId":"deep-work","kills":[{"proc":"discord","at":5},{"proc":"steam","at":3}]}"#,
        ));
        assert!(state.active);
        assert_eq!(state.ends_at, Some(1000));
        assert_eq!(state.profile_id.as_deref(), Some("deep-work"));
        assert_eq!(state.kills, vec![
            Kill { proc_name: "discord".into(), at: 5 },
            Kill { proc_name: "steam".into(), at: 3 },
        ]);
        assert_eq!(GuardState::parse(None), GuardState::default());
        assert_eq!(GuardState::parse(Some("{")), GuardState::default());
    }

    #[test]
    fn remaining_label_rounds_minutes_up() {
        let now = 1_000_000;
        let at = |ms| GuardState { active: true, ends_at: Some(now + ms), ..Default::default() };
        assert_eq!(remaining_label(&GuardState::default(), now), "idle");
        assert_eq!(remaining_label(&at(25 * 60_000), now), "25m left");
        assert_eq!(remaining_label(&at(24 * 60_000 + 1), now), "25m left");
        assert_eq!(remaining_label(&at(90 * 60_000), now), "1h 30m left");
        assert_eq!(remaining_label(&at(60 * 60_000), now), "1h 0m left");
        assert_eq!(remaining_label(&at(-5_000), now), "0m left");
    }
}
