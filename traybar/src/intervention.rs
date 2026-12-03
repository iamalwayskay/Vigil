//! When the guard kills an app, open the window on "Back to work", at most
//! once per app per 60 seconds (port of `maybeShowPopup`).

use crate::guard::GuardState;
use std::collections::HashMap;

pub const PER_APP_MS: i64 = 60_000;

#[derive(Debug, Clone)]
pub struct InterventionGate {
    last_kill_seen: i64,
    last_shown: HashMap<String, i64>,
}

impl InterventionGate {
    /// Kills from before `now_ms` (tray start) never trigger.
    pub fn new(now_ms: i64) -> InterventionGate {
        InterventionGate { last_kill_seen: now_ms, last_shown: HashMap::new() }
    }

    /// The app to intervene for, if this state carries a new kill that may
    /// show now. Records the showing.
    pub fn observe(&mut self, state: &GuardState, now_ms: i64) -> Option<String> {
        if !state.active || state.kills.is_empty() {
            self.last_kill_seen = now_ms;
            return None;
        }
        let fresh: Vec<_> = state.kills.iter().filter(|k| k.at > self.last_kill_seen).collect();
        self.last_kill_seen = fresh.iter().map(|k| k.at).max()?;
        // Only entries inside the window can still hold anything back.
        self.last_shown.retain(|_, at| now_ms - *at <= PER_APP_MS);
        let kill = fresh
            .into_iter()
            .find(|k| self.last_shown.get(&k.proc_name).is_none_or(|at| now_ms - at > PER_APP_MS))?;
        self.last_shown.insert(kill.proc_name.clone(), now_ms);
        Some(kill.proc_name.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guard::Kill;

    fn session(kills: &[(&str, i64)]) -> GuardState {
        GuardState { active: true, ends_at: Some(i64::MAX), profile_id: Some("deep-work".into()),
            kills: kills.iter().map(|(p, at)| Kill { proc_name: (*p).into(), at: *at }).collect() }
    }

    #[test]
    fn kills_from_before_the_tray_started_are_ignored() {
        let mut gate = InterventionGate::new(1_000);
        assert_eq!(gate.observe(&session(&[("discord", 900)]), 1_100), None);
    }

    #[test]
    fn one_intervention_per_app_per_sixty_seconds() {
        let mut gate = InterventionGate::new(0);
        assert_eq!(gate.observe(&session(&[("discord", 10)]), 100), Some("discord".into()));
        // Same state again: nothing new.
        assert_eq!(gate.observe(&session(&[("discord", 10)]), 200), None);
        // A new kill of the same app inside 60 s.
        assert_eq!(gate.observe(&session(&[("discord", 30_000), ("discord", 10)]), 30_100), None);
        // Another app may show at once.
        assert_eq!(gate.observe(&session(&[("steam", 31_000), ("discord", 30_000)]), 31_100), Some("steam".into()));
        // The first app again after 60 s.
        assert_eq!(gate.observe(&session(&[("discord", 60_200), ("steam", 31_000)]), 60_200), Some("discord".into()));
    }

    #[test]
    fn a_session_ending_moves_the_kill_cursor() {
        let mut gate = InterventionGate::new(0);
        assert_eq!(gate.observe(&GuardState::default(), 5_000), None);
        assert_eq!(gate.observe(&session(&[("discord", 4_000)]), 5_100), None);
        assert_eq!(gate.observe(&session(&[("discord", 5_050)]), 5_200), Some("discord".into()));
    }

    #[test]
    fn remembered_apps_stay_bounded() {
        let mut gate = InterventionGate::new(0);
        for n in 0..500 {
            let at = 1 + n * 61_000;
            let name = format!("app{n}");
            assert_eq!(gate.observe(&session(&[(name.as_str(), at)]), at), Some(name));
        }
        assert!(gate.last_shown.len() <= 2);
    }
}
