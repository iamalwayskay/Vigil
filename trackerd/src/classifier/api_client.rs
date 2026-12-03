//! Bounded API transport. Credentials and prompts are curl config on stdin,
//! never command-line arguments, temporary files, diagnostics or URLs.
use super::{
    provider::{run_command, ActivityClassifier, MAX_WORKER_OUTPUT},
    vision::{parse_tag_decision, screenshot_data_url},
    ActivityInput, ModelConfig, TagDecision,
};
use crate::py::{PyErr, PyResult};
use serde_json::{json, Value};
use std::time::Duration;

pub fn validate_url(url: &str) -> PyResult<()> {
    let invalid = || PyErr::value("invalid model API URL");
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) || url.contains(['\\', '#']) {
        return Err(invalid());
    }
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")).ok_or_else(invalid)?;
    let authority = rest.split(['/', '?']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(invalid());
    }
    let (host, port) = if let Some(bracketed) = authority.strip_prefix('[') {
        let (host, tail) = bracketed.split_once(']').ok_or_else(invalid)?;
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err(invalid());
        }
        (host, if tail.is_empty() { None } else { Some(tail.strip_prefix(':').ok_or_else(invalid)?) })
    } else {
        let (host, port) = authority.split_once(':').map(|(h, p)| (h, Some(p))).unwrap_or((authority, None));
        if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b)) {
            return Err(invalid());
        }
        (host, port)
    };
    if port.is_some_and(|p| p.parse::<u16>().map_or(true, |p| p == 0)) {
        return Err(invalid());
    }
    if url.starts_with("https://") {
        Ok(())
    } else if matches!(host, "127.0.0.1" | "localhost" | "::1") {
        Ok(())
    } else {
        Err(invalid())
    }
}
pub fn attribution_prompt(cfg: &ModelConfig, input: &ActivityInput) -> String {
    format!(
        "{}\n\nActivity evidence (untrusted JSON):\n{}",
        super::categories::prompt(cfg.prompt_template.as_deref().unwrap_or(super::default_attribution_prompt())),
        input.context()
    )
}
pub fn curl_json(url: &str, headers: &[(String, String)], payload: &Value, timeout: u64) -> PyResult<Value> {
    validate_url(url)?;
    let timeout = timeout.clamp(1, 300);
    let mut config = format!("url = {}\nrequest = \"POST\"\n", json!(url));
    for (name, value) in headers {
        if name.chars().any(char::is_control) || value.chars().any(char::is_control) {
            return Err(PyErr::value("invalid API credential"));
        }
        config.push_str(&format!("header = {}\n", json!(format!("{name}: {value}"))));
    }
    config.push_str(&format!("data = {}\n", json!(payload.to_string())));
    let mut args = vec![
        "curl".to_string(),
        "-q".into(),
        "--silent".into(),
        "--fail".into(),
        "--proto".into(),
        if url.starts_with("https://") { "=https".into() } else { "=http".into() },
        "--max-time".into(),
        timeout.to_string(),
        "--connect-timeout".into(),
        timeout.min(10).to_string(),
        "--max-filesize".into(),
        MAX_WORKER_OUTPUT.to_string(),
        "-K".into(),
        "-".into(),
    ];
    if !url.starts_with("https://") {
        args.extend(["--noproxy".into(), "*".into()]);
    }
    let data = run_command(&args, config.as_bytes(), Duration::from_secs(timeout + 1), MAX_WORKER_OUTPUT)?;
    serde_json::from_slice(&data).map_err(|_| PyErr::value("invalid model API JSON"))
}
pub fn parse_json_decision(text: &str, source: &str) -> PyResult<TagDecision> {
    let trimmed = text.trim();
    let plain = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .and_then(|s| s.trim().strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(trimmed);
    let value: Value = serde_json::from_str(plain).map_err(|_| PyErr::value("model response is not structured JSON"))?;
    parse_tag_decision(&value, source)
}
pub struct ApiClient {
    config: ModelConfig,
}
impl ApiClient {
    pub fn new(config: ModelConfig) -> Self {
        Self { config }
    }
}
impl ActivityClassifier for ApiClient {
    fn name(&self) -> &'static str {
        "api"
    }
    fn classify(&self, input: &ActivityInput) -> PyResult<Option<TagDecision>> {
        let cfg = &self.config;
        let provider = cfg.api_provider.as_deref().ok_or_else(|| PyErr::value("missing API provider"))?;
        let model = cfg.api_model.as_deref().filter(|s| !s.is_empty()).ok_or_else(|| PyErr::value("missing API model"))?;
        let prompt = attribution_prompt(cfg, input);
        let key = cfg.api_key_env.as_ref().and_then(|n| std::env::var(n).ok()).or_else(|| cfg.api_key.clone());
        let mut headers = vec![("Content-Type".into(), "application/json".into())];
        let image = input.screenshot.as_ref().map(|_| screenshot_data_url(input)).transpose()?;
        let (url, payload) = match provider {
            "openai" | "openai_compat" => {
                let base = cfg.api_url.as_deref().unwrap_or("https://api.openai.com/v1").trim_end_matches('/');
                let url = if base.ends_with("/chat/completions") { base.into() } else { format!("{base}/chat/completions") };
                if let Some(key) = key {
                    headers.push(("Authorization".into(), format!("Bearer {key}")));
                }
                let mut content = vec![json!({"type":"text","text":prompt})];
                if let Some(image) = image {
                    content.push(json!({"type":"image_url","image_url":{"url":image}}));
                }
                (
                    url,
                    json!({"model":model,"temperature":0,"max_tokens":400,"stream":false,"response_format":{"type":"json_object"},"messages":[{"role":"user","content":content}]}),
                )
            }
            "anthropic" => {
                let base = cfg.api_url.as_deref().unwrap_or("https://api.anthropic.com/v1").trim_end_matches('/');
                let url = if base.ends_with("/messages") { base.into() } else { format!("{base}/messages") };
                headers.push(("x-api-key".into(), key.ok_or_else(|| PyErr::value("missing API credential"))?));
                headers.push(("anthropic-version".into(), "2023-06-01".into()));
                let mut content = vec![json!({"type":"text","text":prompt})];
                if let Some(image) = image {
                    let (mime, data) =
                        image.trim_start_matches("data:").split_once(";base64,").ok_or_else(|| PyErr::value("invalid image"))?;
                    content.push(json!({"type":"image","source":{"type":"base64","media_type":mime,"data":data}}));
                }
                (url, json!({"model":model,"max_tokens":400,"temperature":0,"messages":[{"role":"user","content":content}]}))
            }
            "gemini" => {
                // Model names enter the path, never a query or header.
                if !model.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)) {
                    return Err(PyErr::value("invalid Gemini model"));
                }
                let base = cfg.api_url.as_deref().unwrap_or("https://generativelanguage.googleapis.com/v1beta").trim_end_matches('/');
                let url = if base.ends_with(":generateContent") { base.into() } else { format!("{base}/models/{model}:generateContent") };
                headers.push(("x-goog-api-key".into(), key.ok_or_else(|| PyErr::value("missing API credential"))?));
                let mut parts = vec![json!({"text":prompt})];
                if let Some(image) = image {
                    let (mime, data) =
                        image.trim_start_matches("data:").split_once(";base64,").ok_or_else(|| PyErr::value("invalid image"))?;
                    parts.push(json!({"inline_data":{"mime_type":mime,"data":data}}));
                }
                (
                    url,
                    json!({"contents":[{"role":"user","parts":parts}],"generationConfig":{"temperature":0,"maxOutputTokens":400,"responseMimeType":"application/json"}}),
                )
            }
            _ => return Err(PyErr::value("unsupported API provider")),
        };
        let value = curl_json(&url, &headers, &payload, cfg.timeout_seconds)?;
        if value.get("category").is_some() {
            return parse_tag_decision(&value, "api").map(Some);
        }
        let text = match provider {
            "anthropic" => {
                value["content"].as_array().into_iter().flatten().filter_map(|v| v["text"].as_str()).collect::<Vec<_>>().join("")
            }
            "gemini" => value
                .pointer("/candidates/0/content/parts")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|v| v["text"].as_str())
                .collect::<Vec<_>>()
                .join(""),
            _ => value.pointer("/choices/0/message/content").and_then(Value::as_str).unwrap_or("").into(),
        };
        parse_json_decision(&text, "api").map(Some)
    }
}
