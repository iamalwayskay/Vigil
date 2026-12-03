//! Small entry points that only wire arguments to the ported modules.

use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::capture_policy::CapturePolicy;
use crate::config;
use crate::http;
use crate::py::{self, PyErr, PyResult};
use crate::pytime;
use crate::store::ContextStore;
use crate::web::{start_dashboard, Listen, WebConfig};

pub struct WebArgs {
    pub database: Option<PathBuf>,
    pub screens: Option<PathBuf>,
    pub socket: Option<PathBuf>,
    pub port: Option<u16>,
    pub collector: Option<String>,
    pub dictation: Option<PathBuf>,
    pub policy: Option<PathBuf>,
    pub assets: Option<PathBuf>,
}

/// Run only the web API (Python `start_dashboard`) until killed.
pub fn web_main(args: &WebArgs) -> PyResult<u8> {
    let database = args.database.clone().ok_or_else(|| PyErr::value("--database is required"))?;
    let screens = args.screens.clone().ok_or_else(|| PyErr::value("--screens is required"))?;
    let policy_path = args
        .policy
        .clone()
        .unwrap_or_else(|| database.parent().unwrap_or(std::path::Path::new(".")).join("capture-policy.json"));
    let policy = Arc::new(CapturePolicy::new(&policy_path)?);
    let listen = match (&args.socket, args.port) {
        (Some(socket), _) => Listen::Unix(socket.clone()),
        (None, Some(port)) => Listen::Tcp(port),
        (None, None) => Listen::Tcp(5600),
    };
    let collector = args.collector.clone().unwrap_or_else(config::collector_base);
    if !collector.is_empty() {
        crate::core::safe_loopback_url(&collector)?;
    }
    ContextStore::open(&database)?;
    let config = WebConfig {
        database,
        screen_root: screens,
        asset_root: args.assets.clone().unwrap_or_else(config::asset_root),
        activitywatch_base: collector,
        dictation_database: args.dictation.clone().or_else(config::dictation_database),
        policy,
    };
    let _browser = crate::web::start_browser_listener(config.clone(), config::browser_port()?)?;
    let dashboard = start_dashboard(config, listen)?;
    if let Some(port) = dashboard.port {
        println!("listening 127.0.0.1:{port}");
    } else {
        println!("listening");
    }
    loop {
        std::thread::park();
    }
}

pub fn backfill_main(database: Option<&str>, settings: Option<&str>, replace: bool) -> PyResult<u8> {
    let database = database.ok_or_else(|| PyErr::value("--database is required"))?;
    let url = settings
        .map(String::from)
        .or_else(|| config::legacy_collector_base().map(|base| format!("{base}/api/0/settings")));
    let settings = if let Some(url) = url {
        crate::core::safe_loopback_url(&url)?;
        let response = http::urlopen("GET", &url, &[], None, Duration::from_secs(10))?;
        py::loads(&response.body)?
    } else {
        serde_json::json!({"classes":[]})
    };
    let classes = match py::dict_get(&settings, "classes")? {
        Value::Array(items) => items.clone(),
        Value::Null if settings.get("classes").is_none() => Vec::new(),
        other => return Err(PyErr::type_err(format!("'{}' object is not iterable", py::type_name(other)))),
    };
    let (total, matched) = crate::backfill::backfill(std::path::Path::new(database), &classes, replace)?;
    println!(
        "{}",
        py::dumps(&py::object(vec![
            ("backfilled", Value::from(total)),
            ("ruleMatched", Value::from(matched)),
            ("fallback", Value::from(total - matched)),
        ]))
    );
    Ok(0)
}

pub fn reconcile_main(start: Option<&str>, end: Option<&str>, database: Option<&str>) -> PyResult<u8> {
    let start = pytime::parse_date(start.ok_or_else(|| PyErr::value("--start is required"))?)?;
    let end = pytime::parse_date(end.ok_or_else(|| PyErr::value("--end is required"))?)?;
    let database = database
        .map(PathBuf::from)
        .unwrap_or_else(|| config::home().join(".local/share/activitywatch-context/context.sqlite3"));
    let mut store = ContextStore::open(&database)?;
    let (candidates, imported, media_candidates, media_imported) =
        crate::reconcile::reconcile_range(&mut store, start, end, &config::collector_base())?;
    println!(
        "{}",
        py::dumps(&py::object(vec![
            ("candidates", Value::from(candidates)),
            ("imported", Value::from(imported)),
            ("mediaCandidates", Value::from(media_candidates)),
            ("mediaImported", Value::from(media_imported)),
        ]))
    );
    Ok(0)
}
