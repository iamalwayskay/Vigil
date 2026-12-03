//! Guard control files: one-shot JSON commands the guard drains from
//! `control/`. Same bytes, name and write discipline as `writeControl` and
//! `writeAtomic` in the Electron code.

use crate::config::Config;
use std::io;
use std::path::{Path, PathBuf};

pub const GUARD_INACTIVE: &str =
    "Focus guard is inactive. Open Health and restart the guard before starting a session.";

/// `JSON.stringify({cmd: 'start', profileId, durationSec}, null, 2)`.
pub fn focus_start_json(profile_id: &str, duration_sec: u32) -> String {
    format!(
        "{{\n  \"cmd\": \"start\",\n  \"profileId\": {},\n  \"durationSec\": {duration_sec}\n}}",
        js_string(profile_id)
    )
}

/// A JSON string literal escaped exactly as `JSON.stringify` does.
fn js_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// `${Date.now()}-${crypto.randomInt(1e6)}.json`
pub fn control_file_name(now_ms: i64, random: u32) -> String {
    format!("{now_ms}-{random}.json")
}

/// Write `body` as `dir/name` through a dot-prefixed temporary file
/// (mode 0600, fsync, rename), so the guard never reads half a command.
pub fn write_control(dir: &Path, name: &str, body: &str) -> io::Result<PathBuf> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let file = dir.join(name);
    let tmp = dir.join(format!(".tmp-{}-{name}", std::process::id()));
    let result = (|| {
        let mut out = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
        out.write_all(body.as_bytes())?;
        out.sync_all()?;
        drop(out);
        std::fs::rename(&tmp, &file)
    })();
    if let Err(error) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(error);
    }
    Ok(file)
}

/// Port of `startFocusRequest`: payload check, known profile, active guard,
/// then the write. `guard_status` returns `systemctl --user is-active` output.
pub fn start_focus(
    profile_id: &str,
    duration_sec: i64,
    config: &Config,
    guard_status: impl FnOnce() -> String,
    write: impl FnOnce(&str) -> io::Result<()>,
) -> Result<(), String> {
    // JS string length counts UTF-16 units.
    let id_len = profile_id.encode_utf16().count();
    if id_len == 0 || id_len > 128 || !(60..=7 * 86_400).contains(&duration_sec) {
        return Err("bad payload".into());
    }
    if !config.has_profile(profile_id) {
        return Err(format!("unknown profile: {profile_id}"));
    }
    if guard_status().trim() != "active" {
        return Err(GUARD_INACTIVE.into());
    }
    write(&focus_start_json(profile_id, duration_sec as u32)).map_err(|e| format!("Focus did not start: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Profile;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn focus_start_bytes_match_what_electron_writes() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/focus-start-control.json")).unwrap();
        let cases = fixture.as_array().unwrap();
        assert!(cases.len() >= 5);
        for case in cases {
            let id = case["profileId"].as_str().unwrap();
            let duration = case["durationSec"].as_u64().unwrap() as u32;
            assert_eq!(focus_start_json(id, duration), case["expected"].as_str().unwrap(), "profile {id:?}");
        }
    }

    #[test]
    fn control_file_name_is_milliseconds_and_a_counter() {
        assert_eq!(control_file_name(1_795_286_072_905, 42), "1795286072905-42.json");
        assert_eq!(control_file_name(1, 999_999), "1-999999.json");
    }

    #[test]
    fn control_file_is_private_complete_and_leaves_no_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let body = focus_start_json("deep-work", 1500);
        let file = write_control(dir.path(), "1-1.json", &body).unwrap();
        assert_eq!(file, dir.path().join("1-1.json"));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), body);
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, ["1-1.json"]);
    }

    fn config() -> Config {
        Config { profiles: vec![Profile { id: "deep-work".into(), name: "Deep Work".into(), emoji: None }] }
    }

    #[test]
    fn focus_start_checks_payload_profile_and_guard_before_writing() {
        let never = |_: &str| -> io::Result<()> { panic!("must not write") };
        assert_eq!(start_focus("deep-work", 59, &config(), || "active".into(), never), Err("bad payload".into()));
        assert_eq!(start_focus("", 1500, &config(), || "active".into(), never), Err("bad payload".into()));
        assert_eq!(start_focus("nope", 1500, &config(), || "active".into(), never),
            Err("unknown profile: nope".into()));
        assert_eq!(start_focus("deep-work", 1500, &config(), || "inactive".into(), never),
            Err(GUARD_INACTIVE.into()));
        let mut written = None;
        assert_eq!(start_focus("deep-work", 3600, &config(), || "active".into(), |body| {
            written = Some(body.to_owned()); Ok(())
        }), Ok(()));
        assert_eq!(written.unwrap(), focus_start_json("deep-work", 3600));
    }
}
