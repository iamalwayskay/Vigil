use super::{ActivityInput, ModelConfig, TagDecision};
use crate::py::{PyErr, PyResult};
use serde_json::Value;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub trait ActivityClassifier: Send + Sync {
    fn classify(&self, input: &ActivityInput) -> PyResult<Option<TagDecision>>;
    fn name(&self) -> &'static str;
    fn classify_batch(&self, inputs: &[ActivityInput]) -> Vec<PyResult<Option<TagDecision>>> {
        inputs.iter().map(|input| self.classify(input)).collect()
    }
}
/// Vision adapters implement the same contract as every activity classifier.
pub use ActivityClassifier as VisionTagger;
pub struct RulesOnly;
impl ActivityClassifier for RulesOnly {
    fn classify(&self, _: &ActivityInput) -> PyResult<Option<TagDecision>> {
        Ok(None)
    }
    fn name(&self) -> &'static str {
        "rules_only"
    }
}
pub fn build_provider(cfg: &ModelConfig) -> Box<dyn ActivityClassifier> {
    let primary = build_primary(cfg);
    if cfg.quick_decider_enabled && !matches!(cfg.mode.as_str(), "rules_only" | "decision_router") {
        let mut quick = cfg.clone();
        quick.decider_url = Some(cfg.decider_url.clone().unwrap_or_else(|| "http://127.0.0.1:8100".into()));
        quick.timeout_seconds = quick.timeout_seconds.min(10);
        Box::new(QuickThenProvider { quick: Box::new(super::decision_router::DecisionRouter::new(quick)), primary })
    } else {
        primary
    }
}
pub struct QuickThenProvider {
    pub quick: Box<dyn ActivityClassifier>,
    pub primary: Box<dyn ActivityClassifier>,
}
impl ActivityClassifier for QuickThenProvider {
    fn name(&self) -> &'static str {
        if self.primary.name() == "rules_only" {
            "decision_router"
        } else {
            self.primary.name()
        }
    }
    fn classify(&self, input: &ActivityInput) -> PyResult<Option<TagDecision>> {
        self.classify_batch(std::slice::from_ref(input)).pop().unwrap_or(Ok(None))
    }
    fn classify_batch(&self, inputs: &[ActivityInput]) -> Vec<PyResult<Option<TagDecision>>> {
        let mut output = vec![Ok(None); inputs.len()];
        let mut rest = vec![];
        let mut indices = vec![];
        for (i, input) in inputs.iter().enumerate() {
            match self.quick.classify(input) {
                Ok(Some(tag)) if tag.confidence >= 0.8 && !tag.category.iter().any(|c| c.eq_ignore_ascii_case("unclassified")) => {
                    output[i] = Ok(Some(tag))
                }
                _ => {
                    indices.push(i);
                    rest.push(input.clone());
                }
            }
        }
        if !rest.is_empty() {
            for (i, result) in indices.into_iter().zip(self.primary.classify_batch(&rest)) {
                output[i] = result;
            }
        }
        output
    }
}
fn build_primary(cfg: &ModelConfig) -> Box<dyn ActivityClassifier> {
    match cfg.mode.as_str() {
        "api" => Box::new(super::api_client::ApiClient::new(cfg.clone())),
        "subscription" => Box::new(super::subscription::Subscription::new(cfg.clone())),
        "vision_http" if cfg.vision_url.is_some() && cfg.vision_model.is_some() => Box::new(super::vision::HttpVision::new(cfg.clone())),
        "vision_command" if !cfg.vision_command.is_empty() => Box::new(super::vision::CommandVision::new(cfg.clone())),
        "decision_router" if cfg.decider_url.is_some() => Box::new(super::decision_router::DecisionRouter::new(cfg.clone())),
        "auto" | "local" => {
            let mut selected = cfg.clone();
            if cfg.vision_url.is_some() && cfg.vision_model.is_some() {
                selected.mode = "vision_http".into();
            } else if !cfg.vision_command.is_empty() {
                selected.mode = "vision_command".into();
            } else {
                let found = super::detect::detect_with_config(cfg);
                if let Some(model) = found.models.iter().find(|m| m.vision_capable) {
                    selected.mode = "vision_http".into();
                    selected.vision_url = Some(model.endpoint.clone());
                    selected.vision_model = Some(model.name.clone());
                } else {
                    return Box::new(RulesOnly);
                }
            }
            build_primary(&selected)
        }
        _ => Box::new(RulesOnly),
    }
}

pub const MAX_WORKER_OUTPUT: usize = 4 * 1024 * 1024;
/// One JSON document on stdin, one JSON document on stdout, then exit.
/// No shell interpolation, resident worker, or unbounded output buffer.
pub fn run_json_command(argv: &[String], input: &Value, timeout: Duration) -> PyResult<Value> {
    let payload = serde_json::to_vec(input).map_err(|_| PyErr::value("invalid worker input"))?;
    let data = run_command(argv, &payload, timeout, MAX_WORKER_OUTPUT)?;
    serde_json::from_slice(&data).map_err(|_| PyErr::value("worker returned invalid JSON"))
}
/// Shared bounded subprocess transport for OCR, vision workers and HTTPS curl.
pub fn run_command<S: AsRef<std::ffi::OsStr>>(argv: &[S], input: &[u8], timeout: Duration, max_output: usize) -> PyResult<Vec<u8>> {
    let (program, args) = argv.split_first().ok_or_else(|| PyErr::value("empty worker command"))?;
    let payload = input.to_vec();
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn()?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let writer = std::thread::spawn(move || stdin.write_all(&payload));
    let reader = std::thread::spawn(move || {
        let mut data = Vec::new();
        stdout.take(max_output as u64 + 1).read_to_end(&mut data).map(|_| data)
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(error) => {
                stop_worker(&mut child);
                return Err(error.into());
            }
        }
        if Instant::now() >= deadline {
            stop_worker(&mut child);
            return Err(PyErr::new("TimeoutExpired", "worker timed out"));
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    // A worker must not leave model grandchildren resident after it exits.
    stop_worker(&mut child);
    while !reader.is_finished() || !writer.is_finished() {
        if Instant::now() >= deadline {
            return Err(PyErr::new("TimeoutExpired", "worker pipe timed out"));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    writer.join().map_err(|_| PyErr::value("worker writer failed"))??;
    let data = reader.join().map_err(|_| PyErr::value("worker reader failed"))??;
    if !status.success() || data.len() > max_output {
        return Err(PyErr::value("worker failed or output exceeded limit"));
    }
    Ok(data)
}

fn stop_worker(child: &mut Child) {
    // process_group(0) puts only this worker and its descendants in this group.
    // Without process groups (Windows) only the worker itself is killed.
    #[cfg(unix)]
    if let Some(pid) = rustix::process::Pid::from_raw(child.id() as i32) {
        let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}
