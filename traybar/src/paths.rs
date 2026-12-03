//! Files and sockets, resolved like `shared/paths.mjs` in the `vigil` layout.

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    pub config_dir: PathBuf,
    pub config: PathBuf,
    pub state_dir: PathBuf,
    pub state: PathBuf,
    pub control_dir: PathBuf,
    pub tracker_socket: PathBuf,
    pub guard_service: &'static str,
    /// The browser page token shared with the `vigil-app` server.
    pub app_token: PathBuf,
}

impl Paths {
    /// `env` looks up an environment variable; relative XDG values are ignored.
    pub fn resolve(env: impl Fn(&str) -> Option<String>, home: &str, uid: u32) -> Paths {
        let absolute = |key: &str| env(key).map(PathBuf::from).filter(|p| p.is_absolute());
        let home = Path::new(home);
        let config_home = absolute("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config"));
        let state_home = absolute("XDG_STATE_HOME").unwrap_or_else(|| home.join(".local/state"));
        let runtime = absolute("XDG_RUNTIME_DIR").unwrap_or_else(|| PathBuf::from(format!("/run/user/{uid}")));
        let config_dir = config_home.join("vigil/guard");
        let state_dir = state_home.join("vigil/guard");
        Paths {
            config: config_dir.join("config.json"),
            state: state_dir.join("state.json"),
            control_dir: state_dir.join("control"),
            tracker_socket: runtime.join("vigil/tracker.sock"),
            guard_service: "vigil.service",
            app_token: config_home.join("vigil/app-token"),
            config_dir,
            state_dir,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_follow_the_vigil_layout_and_xdg_roots() {
        let env = |key: &str| match key {
            "XDG_CONFIG_HOME" => Some("/c".to_owned()),
            "XDG_STATE_HOME" => Some("relative/ignored".to_owned()),
            "XDG_RUNTIME_DIR" => Some("/run/user/7".to_owned()),
            _ => None,
        };
        let paths = Paths::resolve(env, "/home/k", 7);
        assert_eq!(paths.config, Path::new("/c/vigil/guard/config.json"));
        assert_eq!(paths.state, Path::new("/home/k/.local/state/vigil/guard/state.json"));
        assert_eq!(paths.control_dir, Path::new("/home/k/.local/state/vigil/guard/control"));
        assert_eq!(paths.tracker_socket, Path::new("/run/user/7/vigil/tracker.sock"));
        assert_eq!(paths.guard_service, "vigil.service");
        assert_eq!(paths.app_token, Path::new("/c/vigil/app-token"));
        let fallback = Paths::resolve(|_| None, "/home/k", 9);
        assert_eq!(fallback.config_dir, Path::new("/home/k/.config/vigil/guard"));
    }
}
