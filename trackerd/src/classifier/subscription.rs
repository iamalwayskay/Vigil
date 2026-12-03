//! Explicit subscription CLI adapters. Prompts go over stdin; no shell and no
//! permission bypass flags. The shared transport bounds runtime and output.
use super::{
    provider::{run_command, ActivityClassifier, MAX_WORKER_OUTPUT},
    ActivityInput, ModelConfig, TagDecision,
};
use crate::py::{PyErr, PyResult};
use serde_json::Value;
use std::time::Duration;
#[derive(Clone, Debug)]
pub struct SubscriptionCli {
    pub id: String,
    pub installed: bool,
    pub binary: Option<String>,
}
impl SubscriptionCli {
    pub fn value(&self) -> Value {
        serde_json::json!({"id":self.id,"installed":self.installed,"binary":self.binary})
    }
}
pub fn detect_subscription_clis() -> Vec<SubscriptionCli> {
    ["claude", "codex", "gemini"]
        .into_iter()
        .map(|id| {
            let binary = std::env::var_os("PATH")
                .into_iter()
                .flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
                .filter(|p| !p.as_os_str().is_empty() && p.is_absolute())
                .map(|p| p.join(format!("{id}{}", std::env::consts::EXE_SUFFIX)))
                .find(|p| std::fs::metadata(p).is_ok_and(|m| crate::platform::is_executable(&m)))
                .map(|p| p.to_string_lossy().into_owned());
            SubscriptionCli { id: id.into(), installed: binary.is_some(), binary }
        })
        .collect()
}
pub fn parse_subscription_response(output: &str) -> PyResult<TagDecision> {
    fn decision(v: &Value) -> PyResult<TagDecision> {
        if v.get("category").is_some() {
            return super::vision::parse_tag_decision(v, "subscription");
        }
        for key in ["structured_output", "result", "response"] {
            if let Some(v) = v.get(key) {
                if let Some(text) = v.as_str() {
                    return super::api_client::parse_json_decision(text, "subscription");
                }
                return super::vision::parse_tag_decision(v, "subscription");
            }
        }
        if v["type"] == "item.completed" && v["item"]["type"] == "agent_message" {
            if let Some(text) = v["item"]["text"].as_str() {
                return super::api_client::parse_json_decision(text, "subscription");
            }
        }
        Err(PyErr::value("missing subscription category"))
    }
    if let Ok(v) = serde_json::from_str(output) {
        if let Ok(tag) = decision(&v) {
            return Ok(tag);
        }
    }
    // Codex --json is JSONL; use the last completed agent message.
    for line in output.lines().rev() {
        if let Ok(v) = serde_json::from_str(line) {
            if let Ok(tag) = decision(&v) {
                return Ok(tag);
            }
        }
    }
    super::api_client::parse_json_decision(output, "subscription")
}
pub struct Subscription {
    config: ModelConfig,
}
impl Subscription {
    pub fn new(config: ModelConfig) -> Self {
        Self { config }
    }
}
impl ActivityClassifier for Subscription {
    fn name(&self) -> &'static str {
        "subscription"
    }
    fn classify(&self, input: &ActivityInput) -> PyResult<Option<TagDecision>> {
        let id = self.config.subscription_cli.as_deref().ok_or_else(|| PyErr::value("missing subscription CLI"))?;
        let cli = detect_subscription_clis()
            .into_iter()
            .find(|c| c.id == id)
            .and_then(|c| c.binary)
            .ok_or_else(|| PyErr::value("subscription CLI not installed"))?;
        let args: &[&str] = match id {
            "claude" => &["-p", "--output-format", "json", "--tools", ""],
            "codex" => &["exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--json", "-"],
            "gemini" => &["-p", "", "--output-format", "json"],
            _ => return Err(PyErr::value("unsupported subscription CLI")),
        };
        let mut argv = vec![cli];
        argv.extend(args.iter().map(|s| s.to_string()));
        let output = run_command(
            &argv,
            super::api_client::attribution_prompt(&self.config, input).as_bytes(),
            Duration::from_secs(self.config.timeout_seconds.clamp(1, 300)),
            MAX_WORKER_OUTPUT,
        )?;
        parse_subscription_response(std::str::from_utf8(&output).map_err(|_| PyErr::value("invalid subscription output"))?).map(Some)
    }
}
