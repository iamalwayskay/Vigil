//! `trackerd` — Rust port of Vigil's Python tracker.
//!
//! Subcommands map to the Python entry points:
//!   serve      activitywatch_context.service   (vigil-tracker.service)
//!   classify   activitywatch_context.worker    (vigil-classifier.service)
//!   backfill   activitywatch_context.backfill
//!   reconcile  activitywatch_context.reconcile
//!   web        start_dashboard() alone, for parity tests (no capture loop)

use std::path::PathBuf;
use std::process::ExitCode;

use trackerd::py::PyErr;

fn usage() -> ExitCode {
    eprintln!(
        "usage: trackerd <serve|classify|backfill|reconcile|web> [options]\n\
         serve     [--browser-port N]\n\
         classify  [--database PATH] [--limit N] [--force]\n\
         backfill  --database PATH [--settings URL] [--replace]\n\
         reconcile --start YYYY-MM-DD --end YYYY-MM-DD [--database PATH]\n\
         web       --database PATH --screens DIR (--socket PATH | --port N) [--collector URL]\n\
                   [--dictation PATH] [--policy PATH] [--browser-port N]"
    );
    ExitCode::from(2)
}

struct Args {
    values: Vec<(String, Option<String>)>,
}

impl Args {
    fn parse(raw: &[String], flags: &[&str]) -> Result<Args, String> {
        let mut values = Vec::new();
        let mut index = 0;
        while index < raw.len() {
            let name = raw[index].clone();
            if !name.starts_with("--") {
                return Err(format!("unexpected argument {name}"));
            }
            if let Some((key, value)) = name.split_once('=') {
                values.push((key.to_string(), Some(value.to_string())));
            } else if flags.contains(&name.as_str()) {
                values.push((name, None));
            } else {
                let value = raw.get(index + 1).ok_or_else(|| format!("{name} needs a value"))?;
                values.push((name, Some(value.clone())));
                index += 1;
            }
            index += 1;
        }
        Ok(Args { values })
    }
    fn get(&self, name: &str) -> Option<&str> {
        self.values
            .iter()
            .rev()
            .find(|(key, _)| key == name)
            .and_then(|(_, value)| value.as_deref())
    }
    fn flag(&self, name: &str) -> bool {
        self.values.iter().any(|(key, _)| key == name)
    }
}

fn fail(error: PyErr) -> ExitCode {
    eprintln!("trackerd: {}: {}", error.kind, error.msg);
    ExitCode::from(1)
}

fn main() -> ExitCode {
    trackerd::memory::configure_allocator();
    let raw: Vec<String> = std::env::args().skip(1).collect();
    let Some(command) = raw.first().cloned() else {
        return usage();
    };
    let rest = &raw[1..];
    let parsed = match Args::parse(
        if matches!(command.as_str(), "init-store" | "signature" | "convert-webp" | "input-probe") {
            &[]
        } else {
            rest
        },
        &["--replace", "--force"],
    ) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("trackerd: {message}");
            return usage();
        }
    };
    if let Some(port) = parsed.get("--browser-port") {
        if port.parse::<u16>().is_err() {
            return fail(PyErr::value("invalid browser port"));
        }
        std::env::set_var("VIGIL_BROWSER_PORT", port);
    }
    let result = match command.as_str() {
        "serve" => trackerd::service::main(),
        "classify" => trackerd::worker::main_with_force(
            parsed.get("--database").map(PathBuf::from),
            parsed.get("--limit").map(|v| v.parse::<i64>().unwrap_or(-1)),
            parsed.flag("--force"),
        ),
        "backfill" => trackerd::cli::backfill_main(parsed.get("--database"), parsed.get("--settings"), parsed.flag("--replace")),
        "reconcile" => trackerd::cli::reconcile_main(parsed.get("--start"), parsed.get("--end"), parsed.get("--database")),
        "web" => trackerd::cli::web_main(&trackerd::cli::WebArgs {
            database: parsed.get("--database").map(PathBuf::from),
            screens: parsed.get("--screens").map(PathBuf::from),
            socket: parsed.get("--socket").map(PathBuf::from),
            port: parsed.get("--port").and_then(|v| v.parse().ok()),
            collector: parsed.get("--collector").map(String::from),
            dictation: parsed.get("--dictation").map(PathBuf::from),
            policy: parsed.get("--policy").map(PathBuf::from),
            assets: parsed.get("--assets").map(PathBuf::from),
        }),
        "signature" => {
            for path in rest {
                match trackerd::imaging::image_signature(std::path::Path::new(path)) {
                    Ok(signature) => println!("{signature}"),
                    Err(error) => println!("ERROR {}", error.kind),
                }
            }
            Ok(0)
        }
        "convert-webp" => match (rest.first(), rest.get(1)) {
            (Some(source), Some(destination)) => {
                trackerd::imaging::convert_to_webp(std::path::Path::new(source), std::path::Path::new(destination)).map(|_| 0)
            }
            _ => return usage(),
        },
        "input-probe" => {
            // Counts physical input for N seconds (aggregate counts only, no grab).
            let seconds: u64 = rest.first().and_then(|v| v.parse().ok()).unwrap_or(5);
            for (path, name, kinds) in trackerd::signals::classified_devices() {
                println!("{path}\t{name}\t{}", kinds.join(","));
            }
            let mut observer = trackerd::signals::InputPulseObserver::new();
            observer.start();
            std::thread::sleep(std::time::Duration::from_secs(seconds));
            let pulses = observer.drain();
            observer.stop();
            println!("{pulses:?}");
            Ok(0)
        }
        "init-store" => match rest.first() {
            Some(path) => trackerd::store::ContextStore::open(std::path::Path::new(path)).map(|_| 0),
            None => return usage(),
        },
        "-h" | "--help" | "help" => return usage(),
        _ => return usage(),
    };
    match result {
        Ok(code) => ExitCode::from(code),
        Err(error) => fail(error),
    }
}
