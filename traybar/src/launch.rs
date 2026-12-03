//! Opening Vigil. The dashboard is a local web page served by the on-demand
//! `vigil-app` server; the tray opens its fixed address in the default browser
//! through `xdg-open`, in its own `app-*.scope` like a desktop launch.

use std::ffi::OsString;
use std::path::Path;

pub const APP_PORT: u16 = 5610;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowMode {
    Open,
    Intervention,
}

/// The address to open. The token rides only in the fragment, which the
/// browser never sends to a server; the page moves it into a session cookie.
pub fn app_url(token: &str, mode: WindowMode) -> String {
    let route = if mode == WindowMode::Intervention { "intervention&" } else { "" };
    format!("http://vigil.localhost:{APP_PORT}/#{route}token={token}")
}

pub fn open_command(url: &str, tag: &str) -> Vec<OsString> {
    let mut argv: Vec<OsString> = [
        "/usr/bin/systemd-run",
        "--user",
        "--scope",
        "--slice=app.slice",
        "--collect",
        "--quiet",
    ]
    .map(OsString::from)
    .into();
    argv.push(format!("--unit=app-vigil-{tag}.scope").into());
    argv.push("--description=Vigil".into());
    argv.push("--".into());
    argv.push("/usr/bin/xdg-open".into());
    argv.push(url.into());
    argv
}

fn valid(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Reads the page token, creating it (64 hex, mode 0600) when it is missing.
/// The server (`app-server/token.mjs`) reads and writes the same file.
pub fn app_token(file: &Path) -> std::io::Result<String> {
    use std::io::{Read, Write};
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    match std::fs::read_to_string(file) {
        Ok(text) if valid(text.trim()) => return Ok(text.trim().to_owned()),
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    if let Some(dir) = file.parent() {
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
    let mut random = [0u8; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut random)?;
    let token: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let temp = file.with_extension(format!("{}.tmp", std::process::id()));
    {
        let mut out = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temp)?;
        out.write_all(token.as_bytes())?;
        out.sync_all()?;
    }
    // First writer wins: a racing server keeps its own token, and so do we.
    let linked = std::fs::hard_link(&temp, file);
    let _ = std::fs::remove_file(&temp);
    match linked {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let stored = std::fs::read_to_string(file)?;
    if valid(stored.trim()) { Ok(stored.trim().to_owned()) } else { Err(std::io::Error::other("invalid page token file")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn open_url_is_the_fixed_loopback_address_with_the_token_in_the_fragment() {
        assert_eq!(app_url(TOKEN, WindowMode::Open), format!("http://vigil.localhost:5610/#token={TOKEN}"));
    }

    #[test]
    fn intervention_url_opens_the_intervention_route() {
        assert_eq!(app_url(TOKEN, WindowMode::Intervention), format!("http://vigil.localhost:5610/#intervention&token={TOKEN}"));
    }

    #[test]
    fn open_runs_xdg_open_on_the_url_in_its_own_app_scope() {
        let url = app_url(TOKEN, WindowMode::Open);
        let argv = open_command(&url, "123-1");
        let expected: Vec<OsString> = ["/usr/bin/systemd-run", "--user", "--scope", "--slice=app.slice", "--collect",
            "--quiet", "--unit=app-vigil-123-1.scope", "--description=Vigil", "--", "/usr/bin/xdg-open", url.as_str()]
            .map(OsString::from).into();
        assert_eq!(argv, expected);
        assert!(!argv.iter().any(|arg| arg.to_string_lossy().contains("electron")));
    }

    #[test]
    fn token_file_is_created_private_and_reused() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("vigil/app-token");
        let first = app_token(&file).unwrap();
        assert_eq!(first.len(), 64);
        assert!(first.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(app_token(&file).unwrap(), first);
    }

    #[test]
    fn an_existing_token_written_by_the_server_is_read_back_trimmed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("app-token");
        std::fs::write(&file, format!("{TOKEN}\n")).unwrap();
        assert_eq!(app_token(&file).unwrap(), TOKEN);
    }
}
