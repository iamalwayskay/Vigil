//! Explicit, bounded loopback discovery. Listing models never loads a model.
use super::{load_model_config, ModelConfig};
use serde_json::Value;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub struct DetectedModel {
    pub name: String,
    /// OpenAI-compatible base URL, including /v1.
    pub endpoint: String,
    pub provider: String,
    /// Name-based hint, not a guarantee of server multimodal support.
    pub vision_capable: bool,
    pub ocr_capable: bool,
}
#[derive(Clone, Debug, Default)]
pub struct DetectedModels {
    pub models: Vec<DetectedModel>,
    pub decision_router_url: Option<String>,
    pub subscription_clis: Vec<super::subscription::SubscriptionCli>,
}
pub fn likely_vision_model(name: &str) -> bool {
    let n = name.to_lowercase().replace(['_', '.', '-'], "");
    [
        "moondream",
        "smolvlm",
        "llava",
        "qwen25vl",
        "qwen2vl",
        "qwen3vl",
        "minicpmv",
        "florence",
        "paddleocr",
        "lightonocr",
        "internvl",
        "fastvlm",
        "gemma3",
    ]
    .iter()
    .any(|hint| n.contains(hint))
}
fn fetch(url: &str, timeout: Duration) -> Option<Value> {
    use std::io::{Read, Write};
    use std::net::{IpAddr, SocketAddr, TcpStream};
    crate::core::safe_loopback_url(url).ok()?;
    let target = crate::http::parse_http_url(url).ok()?;
    // Only numeric loopback addresses: no DNS resolver can outlive the deadline.
    let ip: IpAddr = if target.host == "localhost" { "127.0.0.1".parse().ok()? } else { target.host.parse().ok()? };
    if !ip.is_loopback() {
        return None;
    }
    let deadline = std::time::Instant::now() + timeout;
    let mut stream = TcpStream::connect_timeout(&SocketAddr::new(ip, target.port), timeout).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    stream
        .write_all(
            format!("GET {} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n", target.request_target, target.host, target.port)
                .as_bytes(),
        )
        .ok()?;
    let mut bytes = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return None;
        }
        stream.set_read_timeout(Some(remaining)).ok()?;
        let n = stream.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&buf[..n]);
        if bytes.len() > 1024 * 1024 {
            return None;
        }
        // Local APIs normally close; honour Content-Length for keep-alive peers.
        if let Some(head_end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = std::str::from_utf8(&bytes[..head_end]).ok()?;
            if let Some(length) = head
                .lines()
                .filter_map(|l| l.split_once(':'))
                .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                .and_then(|(_, v)| v.trim().parse::<usize>().ok())
            {
                if length > 1024 * 1024 {
                    return None;
                }
                if bytes.len().saturating_sub(head_end + 4) >= length {
                    break;
                }
            }
        }
    }
    let head_end = bytes.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&bytes[..head_end]).ok()?;
    let status = head.lines().next()?.split_whitespace().nth(1)?.parse::<u16>().ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    let body = &bytes[head_end + 4..];
    let chunked = head
        .lines()
        .filter_map(|l| l.split_once(':'))
        .any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.trim().eq_ignore_ascii_case("chunked"));
    if chunked {
        let mut rest = body;
        let mut decoded = Vec::new();
        loop {
            let line_end = rest.windows(2).position(|w| w == b"\r\n")?;
            let size = usize::from_str_radix(std::str::from_utf8(&rest[..line_end]).ok()?.split(';').next()?.trim(), 16).ok()?;
            if size == 0 {
                break;
            }
            rest = &rest[line_end + 2..];
            decoded.extend_from_slice(rest.get(..size)?);
            if rest.get(size..size.checked_add(2)?)? != b"\r\n" {
                return None;
            }
            rest = &rest[size + 2..];
        }
        serde_json::from_slice(&decoded).ok()
    } else {
        serde_json::from_slice(body).ok()
    }
}
/// Injectable bases make discovery testable without binding a user's ports.
/// Each probe is abandoned after <=1.5 seconds, including a slow-drip peer.
pub fn detect_at(ollama: &str, openai: &[&str], decider: Option<&str>, timeout: Duration) -> DetectedModels {
    let timeout = timeout.min(Duration::from_millis(1500)).max(Duration::from_millis(1));
    let mut probes = vec![("ollama".to_string(), ollama.trim_end_matches('/').to_string())];
    probes.extend(openai.iter().map(|url| ("openai".into(), url.trim_end_matches('/').to_string())));
    if let Some(url) = decider {
        probes.push(("decision_router".into(), url.trim_end_matches('/').into()));
    }
    let (send, receive) = std::sync::mpsc::channel();
    let count = probes.len();
    for (provider, base) in probes {
        let send = send.clone();
        std::thread::spawn(move || {
            let path = match provider.as_str() {
                "ollama" => "/api/tags",
                "decision_router" => "/health",
                _ => "/models",
            };
            let result = fetch(&format!("{base}{path}"), timeout);
            let _ = send.send((provider, base, result));
        });
    }
    drop(send);
    let deadline = std::time::Instant::now() + timeout;
    let mut result = DetectedModels::default();
    for _ in 0..count {
        let Ok((provider, base, value)) = receive.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) else {
            break;
        };
        let Some(value) = value else {
            continue;
        };
        if provider == "decision_router" {
            result.decision_router_url = Some(base);
            continue;
        }
        let key = if provider == "ollama" { "models" } else { "data" };
        if let Some(models) = value.get(key).and_then(Value::as_array) {
            for model in models.iter().take(256) {
                let Some(name) =
                    model.get("name").or_else(|| model.get("id")).and_then(Value::as_str).filter(|n| !n.is_empty() && n.len() <= 512)
                else {
                    continue;
                };
                let lower = name.to_lowercase();
                result.models.push(DetectedModel {
                    name: name.into(),
                    endpoint: if provider == "ollama" { format!("{base}/v1") } else { base.clone() },
                    provider: provider.clone(),
                    vision_capable: likely_vision_model(name),
                    ocr_capable: ["ocr", "florence", "moondream"].iter().any(|h| lower.contains(h)),
                });
            }
        }
    }
    // Stable provider preference regardless of network reply order.
    result.models.sort_by_key(|m| (if m.provider == "ollama" { 0 } else { 1 }, m.endpoint.clone(), m.name.clone()));
    result
}
pub fn detect_with_config(cfg: &ModelConfig) -> DetectedModels {
    let mut result = detect_at(
        "http://127.0.0.1:11434",
        &["http://127.0.0.1:1234/v1", "http://127.0.0.1:8080/v1"],
        cfg.decider_url.as_deref().or_else(|| cfg.quick_decider_enabled.then_some("http://127.0.0.1:8100")),
        Duration::from_millis(1000),
    );
    result.subscription_clis = super::subscription::detect_subscription_clis();
    if let (Some(endpoint), Some(name)) = (&cfg.vision_url, &cfg.vision_model) {
        if !result.models.iter().any(|m| &m.name == name && &m.endpoint == endpoint) {
            result.models.insert(
                0,
                DetectedModel {
                    name: name.clone(),
                    endpoint: endpoint.clone(),
                    provider: "configured".into(),
                    vision_capable: true,
                    ocr_capable: name.to_lowercase().contains("ocr"),
                },
            );
        }
    }
    result
}
pub fn detect_local_models() -> DetectedModels {
    detect_with_config(&load_model_config())
}
