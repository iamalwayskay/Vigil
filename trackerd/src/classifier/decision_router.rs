//! Optional compatibility adapter. Never starts or supervises Decision Router.
use super::provider::ActivityClassifier;
use super::{ActivityInput, ModelConfig, TagDecision};
use crate::py::{PyErr, PyResult};
use serde_json::json;
use std::time::Duration;

pub struct DecisionRouter {
    config: ModelConfig,
}
impl DecisionRouter {
    pub fn new(config: ModelConfig) -> Self {
        Self { config }
    }
}
impl ActivityClassifier for DecisionRouter {
    fn name(&self) -> &'static str {
        "decision_router"
    }
    fn classify(&self, input: &ActivityInput) -> PyResult<Option<TagDecision>> {
        let base = self.config.decider_url.as_deref().ok_or_else(|| PyErr::value("missing Decision Router URL"))?;
        crate::core::safe_loopback_url(base)?;
        let classes: Vec<_> = input.categories.iter().map(|name| json!({"name":name})).collect();
        let (choices, labels) = crate::core::category_choices(&json!(classes));
        let observation = json!({"app":input.app, "title":input.title, "foreground_ocr_text":input.ocr_text,
            "browser_url":input.browser_url, "timestamp":"", "ocr_text":""});
        let request = crate::core::build_decider_request(&observation, None, &choices)?;
        let response = crate::http::urlopen(
            "POST",
            &format!("{}/v1/systemone", base.trim_end_matches('/')),
            &[("Content-Type".into(), "application/json".into())],
            Some(request.to_string().as_bytes()),
            Duration::from_secs(self.config.timeout_seconds),
        )?;
        let response = serde_json::from_slice(&response.body).map_err(|_| PyErr::value("invalid Decision Router JSON"))?;
        let parsed = crate::core::parse_decision(&response, &labels)?;
        Ok(Some(TagDecision {
            category: parsed.category,
            confidence: parsed.category_confidence,
            tags: vec![],
            summary: String::new(),
            source: "decision_router".into(),
        }))
    }
}
