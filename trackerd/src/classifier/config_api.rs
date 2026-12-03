//! Validated, private and atomic persistence for the local model settings API.
use super::{model_config_path, ModelConfig};
use crate::py::{PyErr, PyResult};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};

impl ModelConfig {
    fn file_value(&self) -> Value {
        json!({"mode":self.mode,"vision_url":self.vision_url,"vision_model":self.vision_model,
            "decider_url":self.decider_url,"vision_command":self.vision_command,"ocr_engine":self.ocr_engine,
            "ocr_command":self.ocr_command,"api_key_env":self.api_key_env,"api_key":self.api_key,
            "timeout_seconds":self.timeout_seconds,"api_provider":self.api_provider,"api_url":self.api_url,
            "api_model":self.api_model,"subscription_cli":self.subscription_cli,"prompt_template":self.prompt_template,
            "schedule":self.schedule.value(),"quick_decider_enabled":self.quick_decider_enabled})
    }
    pub fn public_value(&self) -> Value {
        let mut value = self.file_value();
        value.as_object_mut().unwrap().remove("api_key");
        value["configured"] = Value::Bool(model_config_path().exists());
        value["has_api_key"] = Value::Bool(
            self.api_key.as_ref().is_some_and(|s| !s.is_empty())
                || self
                    .api_key_env
                    .as_ref()
                    .and_then(|name| std::env::var(name).ok())
                    .is_some_and(|s| !s.is_empty()),
        );
        value
    }
}

fn validate(value: &Value) -> PyResult<ModelConfig> {
    let invalid = || PyErr::value("invalid model configuration");
    let map = value.as_object().ok_or_else(invalid)?;
    for (key, value) in map {
        let valid = match key.as_str() {
            "mode" => value.as_str().is_some_and(|s| {
                matches!(
                    s,
                    "rules_only" | "auto" | "local" | "api" | "subscription" | "vision_http" | "vision_command" | "decision_router")
            }),
            "api_provider" => {
                value.is_null() || value.as_str().is_some_and(|s| matches!(s, "openai" | "anthropic" | "gemini" | "openai_compat"))
            }
            "subscription_cli" => value.is_null() || value.as_str().is_some_and(|s| matches!(s, "claude" | "codex" | "gemini")),
            "prompt_template" => value.is_null() || value.as_str().is_some_and(|s| s.chars().count() <= 8192 && !s.contains('\0')),
            "quick_decider_enabled" => value.is_boolean(),
            "schedule" => value.as_object().is_some_and(|s| {
                s.iter().all(|(k, v)| match k.as_str() {
                    "interval_minutes" => v.as_u64().is_some_and(|n| (5..=1440).contains(&n)),
                    "idle_only" => v.is_boolean(),
                    "quiet_hours" => {
                        v.is_null()
                            || v.as_object().is_some_and(|q| {
                                q.len() == 2
                                    && ["start_hour", "end_hour"].iter().all(|k| q.get(*k).and_then(Value::as_u64).is_some_and(|n| n < 24))
                            })
                    }
                    _ => false,
                })
            }),
            "ocr_engine" => value
                .as_str()
                .is_some_and(|s| matches!(s, "auto" | "none" | "tesseract" | "command")),
            "timeout_seconds" => value.as_u64().is_some_and(|n| (1..=300).contains(&n)),
            "vision_command" | "ocr_command" => value.as_array().is_some_and(|a| {
                a.len() <= 64
                    && a.iter().all(|v| v.as_str()
                            .is_some_and(|s| !s.is_empty() && s.len() <= 4096 && !s.contains('\0')))
            }),
            "vision_url" | "vision_model" | "decider_url" | "api_key_env" | "api_key" | "api_url" | "api_model" => {
                value.is_null()
                    || value
                        .as_str()
                        .is_some_and(|s| s.len() <= 4096 && !s.chars().any(char::is_control))
            }
            // A GET response can be edited and PUT back without exposing a key.
            "has_api_key" | "configured" => value.is_boolean(),
            _ => false,
        };
        if !valid {
            return Err(invalid());
        }
    }
    let cfg = ModelConfig::from_value(value);
    if let Some(url) = &cfg.decider_url {
        crate::core::safe_loopback_url(url)?;
    }
    for url in [&cfg.vision_url, &cfg.api_url].into_iter().flatten() {
        super::api_client::validate_url(url)?;
    }
    if cfg
        .api_key_env
        .as_ref()
        .is_some_and(|s| !s.bytes()
            .enumerate()
            .all(|(i, b)| b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit()))) {
        return Err(invalid());
    }
    if (cfg.mode == "vision_http" && (cfg.vision_url.is_none() || cfg.vision_model.is_none()))
        || (cfg.mode == "vision_command" && cfg.vision_command.is_empty())
        || (cfg.mode == "decision_router" && cfg.decider_url.is_none())
        || (cfg.mode == "api"
            && (cfg.api_provider.is_none()
                || cfg.api_model.is_none()
                || (cfg.api_provider.as_deref() == Some("openai_compat") && cfg.api_url.is_none())))
        || (cfg.mode == "subscription" && cfg.subscription_cli.is_none())
        || (cfg.ocr_engine == "command" && cfg.ocr_command.is_empty())
    {
        return Err(invalid());
    }
    Ok(cfg)
}

/// Merge with saved settings (never environment overrides), retaining omitted
/// credentials. Readers see either the old complete file or the new one.
pub fn save_model_config(patch: &Value) -> PyResult<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let patch = patch
        .as_object()
        .ok_or_else(|| PyErr::value("invalid model configuration"))?;
    let path = model_config_path();
    let mut value = match std::fs::File::open(&path) {
        Ok(file) => {
            let mut bytes = vec![];
            file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
            if bytes.len() > 1024 * 1024 {
                return Err(PyErr::value("model configuration too large"));
            }
            serde_json::from_slice::<Value>(&bytes)
                .map_err(|_| PyErr::value("invalid saved model configuration"))?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e.into()),
    };
    let map = value
        .as_object_mut()
        .ok_or_else(|| PyErr::value("invalid saved model configuration"))?;
    for (key, value) in patch {
        map.insert(key.clone(), value.clone());
    }
    let cfg = validate(&value)?;
    let root = path.parent().unwrap();
    std::fs::create_dir_all(root)?;
    let temporary = root.join(format!(
        ".models-{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = crate::platform::create_mode(std::fs::OpenOptions::new().write(true).create_new(true), 0o600)
        .open(&temporary)?;
    let result = (|| -> PyResult<()> {
        file.write_all(cfg.file_value().to_string().as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&temporary, &path)?;
        crate::platform::sync_dir(root)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}
