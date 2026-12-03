//! `vigil-tray`: Vigil's always-on tray. It holds no window and no web engine.
//!
//! Threads: the main loop sleeps in `poll` on one inotify descriptor until a
//! watched file changes or the 5-second status tick is due; the action thread
//! sleeps on a channel until a menu item is clicked; one waiter per window
//! process sleeps in `wait`. ksni runs the D-Bus side.
#![forbid(unsafe_code)]

use ksni::blocking::TrayMethods;
use ksni::menu::{StandardItem, SubMenu};
use ksni::MenuItem;
use rustix::event::{poll, PollFd, PollFlags, Timespec};
use rustix::fs::inotify::{self, CreateFlags, WatchFlags};
use std::mem::MaybeUninit;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::time::{Duration, Instant};
use traybar::capture::CaptureStatus;
use traybar::config::{Config, Profile};
use traybar::control;
use traybar::guard::GuardState;
use traybar::intervention::InterventionGate;
use traybar::launch::{self, WindowMode};
use traybar::menu::{self, Action, Entry};
use traybar::notify;
use traybar::paths::Paths;
use traybar::status::{self, now_ms, Sources};

const STATUS_TICK: Duration = Duration::from_secs(5);
const DEBOUNCE: Duration = Duration::from_millis(100);

struct VigilTray {
    assets: String,
    profiles: Vec<Profile>,
    guard: GuardState,
    capture: CaptureStatus,
    now_ms: i64,
    actions: Sender<Action>,
}

fn to_ksni(entry: &Entry, actions: &Sender<Action>) -> MenuItem<VigilTray> {
    match entry {
        Entry::Separator => MenuItem::Separator,
        Entry::Submenu { label, items } => SubMenu {
            label: label.clone(),
            submenu: items.iter().map(|item| to_ksni(item, actions)).collect(),
            ..Default::default()
        }
        .into(),
        Entry::Item { label, enabled, action } => {
            let sender = actions.clone();
            let action = action.clone();
            StandardItem {
                label: label.clone(),
                enabled: *enabled,
                activate: Box::new(move |_: &mut VigilTray| {
                    if let Some(action) = &action {
                        let _ = sender.send(action.clone());
                    }
                }),
                ..Default::default()
            }
            .into()
        }
    }
}

impl ksni::Tray for VigilTray {
    fn id(&self) -> String {
        "vigil".into()
    }
    fn title(&self) -> String {
        menu::APP_NAME.into()
    }
    fn category(&self) -> ksni::Category {
        ksni::Category::ApplicationStatus
    }
    fn icon_theme_path(&self) -> String {
        self.assets.clone()
    }
    fn icon_name(&self) -> String {
        menu::icon_name(&self.guard, &self.capture).into()
    }
    fn tool_tip(&self) -> ksni::ToolTip {
        ksni::ToolTip { title: menu::tooltip(&self.guard, &self.capture, self.now_ms), ..Default::default() }
    }
    fn activate(&mut self, _x: i32, _y: i32) {
        let _ = self.actions.send(Action::OpenWindow);
    }
    fn menu(&self) -> Vec<MenuItem<Self>> {
        menu::build_menu(&self.profiles, &self.capture).iter().map(|e| to_ksni(e, &self.actions)).collect()
    }
}

struct Options {
    assets: PathBuf,
}

fn options() -> Result<Options, String> {
    let mut args = std::env::args_os().skip(1);
    let mut assets = None;
    while let Some(flag) = args.next() {
        let value = args.next().map(PathBuf::from).filter(|p| p.is_absolute());
        match flag.to_str() {
            // Releases before the browser dashboard passed the Electron launcher.
            Some("--launcher") => {}
            Some("--assets") => assets = value,
            _ => return Err(format!("unknown argument {flag:?}")),
        }
    }
    Ok(Options {
        assets: assets.ok_or("--assets ABSOLUTE_DIR is required")?,
    })
}

/// Windows started by this tray that are still running.
static WINDOWS: AtomicUsize = AtomicUsize::new(0);
static LAUNCHES: AtomicU32 = AtomicU32::new(0);

fn open_window(token_file: &Path, mode: WindowMode) {
    let tag = format!("{}-{}", std::process::id(), LAUNCHES.fetch_add(1, Ordering::Relaxed));
    let token = match launch::app_token(token_file) {
        Ok(token) => token,
        Err(error) => return eprintln!("vigil-tray: could not read the page token file: {error}"),
    };
    let url = launch::app_url(&token, mode);
    let argv = launch::open_command(&url, &tag);
    let spawn = |argv: &[std::ffi::OsString]| {
        Command::new(&argv[0]).args(&argv[1..]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    };
    // The address carries the token, so neither argv nor the URL is ever logged.
    let child = spawn(&argv).or_else(|error| {
        eprintln!("vigil-tray: systemd-run failed ({error}); opening the browser directly");
        spawn(&argv[argv.iter().position(|a| a == "--").map_or(0, |i| i + 1)..])
    });
    match child {
        Ok(mut child) => {
            WINDOWS.fetch_add(1, Ordering::SeqCst);
            std::thread::spawn(move || {
                let _ = child.wait();
                WINDOWS.fetch_sub(1, Ordering::SeqCst);
            });
        }
        Err(error) => eprintln!("vigil-tray: could not open Vigil in the browser: {error}"),
    }
}

fn guard_status(service: &str) -> String {
    Command::new("/usr/bin/systemctl")
        .args(["--user", "is-active", service])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .unwrap_or_default()
}

fn ensure_private_dir(dir: &Path) {
    use std::os::unix::fs::DirBuilderExt;
    let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir);
}

fn start_focus(paths: &Paths, profile_id: &str, duration_sec: u32) {
    let config = Config::parse(std::fs::read_to_string(&paths.config).ok().as_deref());
    let result = control::start_focus(profile_id, duration_sec.into(), &config, || guard_status(paths.guard_service), |body| {
        for dir in [&paths.config_dir, &paths.state_dir, &paths.control_dir] {
            ensure_private_dir(dir);
        }
        let random = u32::from_le_bytes(status::request_id().as_bytes()[..4].try_into().unwrap_or_default()) % 1_000_000;
        control::write_control(&paths.control_dir, &control::control_file_name(now_ms(), random), body).map(|_| ())
    });
    if let Err(message) = result {
        let argv = notify::focus_failure_command(&message);
        if let Ok(mut child) = Command::new(&argv[0]).args(&argv[1..]).stdin(Stdio::null()).spawn() {
            std::thread::spawn(move || child.wait());
        }
    }
}

fn run_actions(rx: mpsc::Receiver<Action>, tray: ksni::blocking::Handle<VigilTray>, paths: Paths) {
    for action in rx {
        match action {
            Action::OpenWindow => open_window(&paths.app_token, WindowMode::Open),
            Action::StartFocus { profile_id, duration_sec } => start_focus(&paths, &profile_id, duration_sec),
            Action::PauseCapture => {
                let after = status::pause(&Sources::live(&paths.tracker_socket));
                tray.update(|t| t.capture = after);
            }
            Action::Quit => std::process::exit(0),
        }
    }
}

fn read_guard(paths: &Paths) -> GuardState {
    GuardState::parse(std::fs::read_to_string(&paths.state).ok().as_deref())
}

fn main() {
    let options = match options() {
        Ok(options) => options,
        Err(message) => {
            eprintln!("vigil-tray: {message}");
            std::process::exit(2);
        }
    };
    let home = std::env::var("HOME").unwrap_or_default();
    let paths = Paths::resolve(|k| std::env::var(k).ok(), &home, rustix::process::getuid().as_raw());
    for dir in [&paths.config_dir, &paths.state_dir, &paths.control_dir] {
        ensure_private_dir(dir);
    }
    let (tx, rx) = mpsc::channel();
    let tray = VigilTray {
        assets: options.assets.to_string_lossy().into_owned(),
        profiles: Config::parse(std::fs::read_to_string(&paths.config).ok().as_deref()).profiles,
        guard: read_guard(&paths),
        capture: CaptureStatus::unavailable(),
        now_ms: now_ms(),
        actions: tx,
    };
    let handle = match tray.spawn() {
        Ok(handle) => handle,
        Err(error) => {
            eprintln!("vigil-tray: tray registration failed: {error}");
            std::process::exit(1);
        }
    };
    {
        let (tray, paths) = (handle.clone(), paths.clone());
        std::thread::Builder::new()
            .name("actions".into())
            .spawn(move || run_actions(rx, tray, paths))
            .expect("action thread");
    }

    let notify_fd = inotify::init(CreateFlags::CLOEXEC | CreateFlags::NONBLOCK).expect("inotify");
    // Both files are replaced by rename, so watch their directories.
    let mask = WatchFlags::CLOSE_WRITE | WatchFlags::MOVED_TO | WatchFlags::DELETE | WatchFlags::MOVED_FROM;
    let state_wd = inotify::add_watch(&notify_fd, &paths.state_dir, mask).ok();
    let config_wd = inotify::add_watch(&notify_fd, &paths.config_dir, mask).ok();
    let state_name = paths.state.file_name().map(|n| n.as_encoded_bytes().to_vec()).unwrap_or_default();
    let config_name = paths.config.file_name().map(|n| n.as_encoded_bytes().to_vec()).unwrap_or_default();

    let sources = Sources::live(&paths.tracker_socket);
    let mut gate = InterventionGate::new(now_ms());
    let mut next_tick = Instant::now();
    let (mut state_due, mut config_due): (Option<Instant>, Option<Instant>) = (None, None);
    let mut buffer = [MaybeUninit::<u8>::uninit(); 4096];
    loop {
        let now = Instant::now();
        if now >= next_tick {
            let capture = status::read_status(&sources);
            let at = now_ms();
            if handle.update(|t| { t.capture = capture; t.now_ms = at; }).is_none() {
                std::process::exit(1);
            }
            next_tick = Instant::now() + STATUS_TICK;
        }
        if state_due.is_some_and(|due| now >= due) {
            state_due = None;
            let guard = read_guard(&paths);
            let at = now_ms();
            if gate.observe(&guard, at).is_some() && WINDOWS.load(Ordering::SeqCst) == 0 {
                // An open window watches the same file and shows the intervention itself.
                open_window(&paths.app_token, WindowMode::Intervention);
            }
            handle.update(|t| { t.guard = guard; t.now_ms = at; });
        }
        if config_due.is_some_and(|due| now >= due) {
            config_due = None;
            let profiles = Config::parse(std::fs::read_to_string(&paths.config).ok().as_deref()).profiles;
            handle.update(|t| t.profiles = profiles);
        }
        let wake = [Some(next_tick), state_due, config_due].into_iter().flatten().min().unwrap_or(next_tick);
        let wait = wake.saturating_duration_since(Instant::now());
        let timeout = Timespec { tv_sec: wait.as_secs() as i64, tv_nsec: wait.subsec_nanos() as i64 };
        let mut fds = [PollFd::new(&notify_fd, PollFlags::IN)];
        match poll(&mut fds, Some(&timeout)) {
            Ok(0) | Err(rustix::io::Errno::INTR) => continue,
            Ok(_) => {}
            Err(error) => {
                eprintln!("vigil-tray: poll failed: {error}");
                std::process::exit(1);
            }
        }
        let mut reader = inotify::Reader::new(&notify_fd, &mut buffer);
        while let Ok(event) = reader.next() {
            let name = event.file_name().map(|n| n.to_bytes()).unwrap_or_default();
            let due = Some(Instant::now() + DEBOUNCE);
            if Some(event.wd()) == state_wd && name == state_name.as_slice() {
                state_due = due;
            } else if Some(event.wd()) == config_wd && name == config_name.as_slice() {
                config_due = due;
            }
        }
    }
}
