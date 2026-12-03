//! Curated capability hints, not claims that an inference runtime is installed.
use super::hardware::HardwareProfile;
use serde_json::{json, Value};
#[derive(Clone, Debug, PartialEq)]
pub struct CatalogueEntry {
    pub id: String,
    pub name: String,
    pub role: String,
    pub provider: String,
    pub pull_id: Option<String>,
    pub min_ram_mb: u64,
    pub min_vram_mb: u64,
    pub size_gb: f64,
    pub summary: String,
    pub fit: String,
    pub installed: bool,
}
impl CatalogueEntry {
    pub fn value(&self) -> Value {
        json!({"id":self.id,"name":self.name,"role":self.role,"provider":self.provider,"pull_id":self.pull_id,
        "min_ram_mb":self.min_ram_mb,"min_vram_mb":self.min_vram_mb,"size_gb":self.size_gb,"summary":self.summary,"fit":self.fit,"installed":self.installed})
    }
}
pub fn score_catalogue(hw: &HardwareProfile, installed: &[String]) -> Vec<CatalogueEntry> {
    let rows = [
        (
            "smolvlm2-500m",
            "SmolVLM2 500M",
            "vision",
            "command",
            None,
            2048,
            0,
            0.5,
            "Tiny vision and OCR; CPU friendly. Requires a configured vision command.",
        ),
        (
            "florence-2-base",
            "Florence 2 Base",
            "ocr",
            "command",
            None,
            2048,
            0,
            0.5,
            "CPU friendly OCR and region metadata. Requires a configured vision command.",
        ),
        (
            "paddleocr-vl",
            "PaddleOCR VL",
            "ocr",
            "command",
            None,
            4096,
            2048,
            1.2,
            "Document OCR and visual extraction. Requires a configured vision command.",
        ),
        (
            "moondream",
            "Moondream",
            "vision",
            "ollama",
            Some("moondream:latest"),
            4096,
            2560,
            1.8,
            "Compact local screenshot understanding.",
        ),
        (
            "qwen3-vl:2b-instruct",
            "Qwen3 VL 2B Instruct",
            "vision",
            "ollama",
            Some("qwen3-vl:2b-instruct"),
            6144,
            3584,
            2.0,
            "Small instruction-following vision model.",
        ),
        (
            "qwen3-vl:8b",
            "Qwen3 VL 8B",
            "vision",
            "ollama",
            Some("qwen3-vl:8b"),
            12288,
            7168,
            5.5,
            "Larger vision model for machines with sufficient memory.",
        ),
        (
            "qwen2.5vl:3b",
            "Qwen2.5 VL 3B",
            "vision",
            "ollama",
            Some("qwen2.5vl:3b"),
            6144,
            4096,
            2.5,
            "Balanced local screenshot and text understanding.",
        ),
        (
            "decision-router",
            "Decision Router (local HTTP)",
            "decider",
            "decision_router",
            None,
            2048,
            0,
            0.0,
            "Optional quick text layer via Decision Router at http://127.0.0.1:8100; managed externally.",
        ),
    ];
    rows.into_iter()
        .map(|(id, name, role, provider, pull_id, ram, vram, size, summary)| {
            let memory_ok = hw.ram_mb >= ram;
            let accelerated = hw.accelerator != "cpu" && hw.vram_mb.unwrap_or(0) >= vram;
            let fit = if !memory_ok {
                "unsupported"
            } else if vram == 0 || accelerated {
                "good"
            } else {
                "limited"
            };
            let present = installed.iter().any(|s| s == id || Some(s.as_str()) == pull_id || (s.strip_suffix(":latest") == Some(id)));
            CatalogueEntry {
                id: id.into(),
                name: name.into(),
                role: role.into(),
                provider: provider.into(),
                pull_id: pull_id.map(String::from),
                min_ram_mb: ram,
                min_vram_mb: vram,
                size_gb: size,
                summary: summary.into(),
                fit: fit.into(),
                installed: present,
            }
        })
        .collect()
}
pub fn recommended_id(entries: &[CatalogueEntry]) -> Option<String> {
    // Prefer a fitting installed vision runtime, then the strongest fitting
    // model. CPU-only machines get the tiny command-based option explicitly.
    entries
        .iter()
        .filter(|e| e.role == "vision" && e.fit == "good")
        .max_by_key(|e| {
            (
                e.installed,
                match e.id.as_str() {
                    "qwen3-vl:8b" => 5,
                    "qwen3-vl:2b-instruct" => 4,
                    "qwen2.5vl:3b" => 3,
                    "moondream" => 2,
                    _ => 1,
                },
            )
        })
        .map(|e| e.id.clone())
}
pub fn hardware_report() -> Value {
    let hardware = super::hardware::scan_hardware();
    let found = super::detect::detect_local_models();
    let mut installed: Vec<_> = found.models.into_iter().map(|m| m.name).collect();
    if found.decision_router_url.is_some() {
        installed.push("decision-router".into());
    }
    let catalogue = score_catalogue(&hardware, &installed);
    json!({"hardware":hardware.value(),"recommended_id":recommended_id(&catalogue),"catalogue":catalogue.iter().map(CatalogueEntry::value).collect::<Vec<_>>()})
}
