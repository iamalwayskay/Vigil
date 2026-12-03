mod support;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use support::MockServer;
use trackerd::classifier::rules::{self, classify_with_rules};
use trackerd::classifier::vision::{base64, build_vision_payload, parse_vision_response};
use trackerd::classifier::{self, ActivityInput, CategoryRule, ModelConfig};

fn input() -> ActivityInput {
    ActivityInput {
        app: "Firefox".into(),
        title: "Rust docs".into(),
        browser_url: "https://docs.example.org/rust?q=yes".into(),
        ocr_text: "fn main()".into(),
        ..Default::default()
    }
}
fn rule(source: &str, category: &str, priority: i64) -> CategoryRule {
    CategoryRule {
        source: source.into(),
        category: vec![category.into()],
        match_app: Some("firefox".into()),
        priority,
        ..Default::default()
    }
}
#[test]
fn precedence_is_learned_then_user_then_builtin_before_numeric_priority() {
    let built = rule("builtin", "Builtin", -999);
    let user = rule("user", "User", 0);
    let learned = rule("learned", "Learned", 999);
    assert_eq!(classify_with_rules(&input(), &[built.clone(), user.clone(), learned]).unwrap().category, ["Learned"]);
    assert_eq!(classify_with_rules(&input(), &[built, user.clone()]).unwrap().category, ["User"]);
    assert_eq!(classify_with_rules(&input(), &[user, rule("user", "First", -1)]).unwrap().category, ["First"]);
}
#[test]
fn all_rule_fields_regexes_and_safe_domain_boundaries() {
    let r = CategoryRule {
        match_app: Some("re:^firefox$".into()),
        match_domain: Some("example.org".into()),
        match_title: Some("re:(?i)^rust.*".into()),
        match_url: Some("/rust".into()),
        match_ocr: Some("re:fn\\s+main".into()),
        category: vec!["Docs".into()],
        ..Default::default()
    };
    assert_eq!(classify_with_rules(&input(), &[r.clone()]).unwrap().category, ["Docs"]);
    let mut other = input();
    other.browser_domain = "example.org.evil.test".into();
    assert!(classify_with_rules(&other, &[r.clone()]).is_none());
    other.browser_domain = "badexample.org".into();
    assert!(classify_with_rules(&other, &[r.clone()]).is_none());
    other.browser_domain = "example.org".into();
    other.ocr_text.clear();
    assert!(classify_with_rules(&other, &[r]).is_none());
    assert!(classify_with_rules(
        &input(),
        &[CategoryRule { match_app: Some("re:[bad".into()), category: vec!["Bad".into()], ..Default::default() }]
    )
    .is_none());
    assert!(classify_with_rules(&input(), &[CategoryRule { category: vec!["Catchall".into()], ..Default::default() }]).is_none());
    assert!(classify_with_rules(&input(), &[CategoryRule::default()]).is_none());
}
#[test]
fn rules_table_matches_integration_schema_and_skips_invalid_categories() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    rules::ensure_rules_table(&conn).unwrap();
    rules::ensure_rules_table(&conn).unwrap();
    conn.execute(
        "INSERT INTO category_rules (match_app, category_json, source, created_at) VALUES ('Firefox','[\"Docs\"]','learned','now')",
        [],
    )
    .unwrap();
    conn.execute("INSERT INTO category_rules (match_app, category_json, created_at) VALUES ('Firefox','broken','now')", []).unwrap();
    conn.execute("INSERT INTO category_rules (match_app, category_json, created_at) VALUES ('Firefox','[12]','now')", []).unwrap();
    let loaded = rules::load_rules(&conn).unwrap();
    assert_eq!(loaded.len(), 1);
    assert_eq!(classify_with_rules(&input(), &loaded).unwrap().source, "rule:learned");
}
#[test]
fn builtin_rules_are_conservative_and_never_infer_from_unrelated_ocr() {
    let mut value = input();
    value.app = "mystery".into();
    value.browser_url.clear();
    value.ocr_text = "YouTube github.com".into();
    assert!(classify_with_rules(&value, &rules::builtin_rules()).is_none());
    value.app = "org.kde.unknown".into();
    value.browser_url = "https://www.youtube.com/watch?v=x".into();
    assert_eq!(classify_with_rules(&value, &rules::builtin_rules()).unwrap().category, ["Media", "Video"]);
}
fn screenshot(dir: &std::path::Path) -> PathBuf {
    let path = dir.join("shot.png");
    std::fs::write(&path, b"\x89PNG\r\n\x1a\nabc").unwrap();
    path
}
#[test]
fn base64_vectors_and_image_payload_include_real_image() {
    for (raw, want) in
        [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg=="), ("fooba", "Zm9vYmE="), ("foobar", "Zm9vYmFy")]
    {
        assert_eq!(base64(raw.as_bytes()), want);
    }
    let dir = tempfile::tempdir().unwrap();
    let mut value = input();
    value.screenshot = Some(screenshot(dir.path()));
    let payload = build_vision_payload(&value, "smolvlm").unwrap();
    assert_eq!(payload["messages"][1]["content"][1]["image_url"]["url"], "data:image/png;base64,iVBORw0KGgphYmM=");
    assert!(payload["messages"][1]["content"][0]["text"].as_str().unwrap().contains("Rust docs"));
    assert_eq!(payload["model"], "smolvlm");
    assert_eq!(payload["max_tokens"], 600);
    assert!(payload.get("think").is_none());
    let thinking = build_vision_payload(&value, "Qwen3-vl:8b").unwrap();
    assert_eq!(thinking["think"], false);
    assert_eq!(thinking["max_tokens"], 600);
    value.screenshot = None;
    assert!(build_vision_payload(&value, "smolvlm").is_err());
}
#[test]
fn vision_http_posts_image_and_parses_structured_json() {
    let server = MockServer::start(Arc::new(|req| {
        assert_eq!(req.path, "/v1/chat/completions");
        let payload: Value = serde_json::from_slice(&req.body).unwrap();
        assert!(payload["messages"][1]["content"][1]["image_url"]["url"].as_str().unwrap().starts_with("data:image/png;base64,"));
        let response = json!({"choices":[{"message":{"content":"{\"category\":[\"Development\"],\"tags\":[\"rust\"],\"summary\":\"Reading Rust docs\",\"confidence\":0.93}"}}]});
        (200, "application/json".into(), response.to_string().into_bytes())
    }));
    let cfg = ModelConfig {
        mode: "vision_http".into(),
        vision_url: Some(format!("{}/v1", server.base())),
        vision_model: Some("smolvlm".into()),
        ..Default::default()
    };
    let dir = tempfile::tempdir().unwrap();
    let mut value = input();
    value.screenshot = Some(screenshot(dir.path()));
    let decision = classifier::build_provider(&cfg).classify(&value).unwrap().unwrap();
    assert_eq!(decision.category, ["Development"]);
    assert_eq!(decision.tags, ["rust"]);
    assert_eq!(decision.confidence, 0.93);
    assert_eq!(server.recorded().len(), 1);
}
#[test]
fn response_parser_rejects_missing_malformed_and_out_of_range_fields() {
    for v in [
        json!({}),
        json!({"category":[],"confidence":0.8}),
        json!({"category":["X"],"confidence":1.1}),
        json!({"category":[3],"confidence":0.5}),
        json!({"category":"X","confidence":0.8,"tags":[1]}),
        json!({"choices":[{"message":{"content":"invented text"}}]}),
    ] {
        assert!(parse_vision_response(&v).is_err(), "{v}");
    }
    let v = json!({"choices":[{"message":{"content":"```json\n{\"category\":\"Documents\",\"confidence\":0.7}\n```"}}]});
    assert_eq!(parse_vision_response(&v).unwrap().category, ["Documents"]);
    let wrapped = json!({"choices":[{"message":{"content":"<think>reasoning</think>\nResult: {\"category\":\"Documents\",\"confidence\":0.7} done"}}]});
    assert_eq!(parse_vision_response(&wrapped).unwrap().category, ["Documents"]);
    let invalid = json!({"choices":[{"message":{"content":"<think>reasoning</think> {\"category\":\"Documents\",\"confidence\":2}"}}]});
    assert!(parse_vision_response(&invalid).is_err());
    let unclosed = json!({"choices":[{"message":{"content":"<think>{\"category\":\"Documents\",\"confidence\":0.7}"}}]});
    assert!(parse_vision_response(&unclosed).is_err());
}
#[test]
fn vision_command_uses_json_stdin_and_exits_after_one_batch() {
    let dir = tempfile::tempdir().unwrap();
    let request = dir.path().join("request.json");
    let command = vec!["/bin/sh".into(),"-c".into(),format!("cat > '{}'; printf '%s' '{{\"items\":[{{\"category\":[\"Documents\"],\"tags\":[],\"summary\":\"Reading\",\"confidence\":0.85}}]}}'",request.display())];
    let cfg = ModelConfig { mode: "vision_command".into(), vision_command: command, ..Default::default() };
    let mut value = input();
    value.screenshot = Some(screenshot(dir.path()));
    let decision = classifier::build_provider(&cfg).classify(&value).unwrap().unwrap();
    assert_eq!(decision.source, "vision_command");
    assert_eq!(decision.category, ["Documents"]);
    let sent: Value = serde_json::from_slice(&std::fs::read(request).unwrap()).unwrap();
    assert_eq!(sent["protocol"], "vigil.vision.v1");
    assert_eq!(sent["items"].as_array().unwrap().len(), 1);
    assert!(sent["items"][0]["image"].as_str().unwrap().starts_with("data:image/png;base64,"));
}
#[test]
fn command_failures_timeouts_and_output_are_bounded() {
    use classifier::provider::run_json_command;
    assert!(run_json_command(&[], &json!({}), Duration::from_secs(1)).is_err());
    for command in ["cat >/dev/null; printf nope", "cat >/dev/null; exit 2", "exec sleep 10", "cat >/dev/null; exec yes x"] {
        let start = Instant::now();
        assert!(run_json_command(&["/bin/sh".into(), "-c".into(), command.into()], &json!({}), Duration::from_millis(150)).is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
    }
}
#[test]
fn decision_router_preserves_systemone_protocol() {
    let server = MockServer::start(Arc::new(|req| {
        assert_eq!(req.path, "/v1/systemone");
        let payload: Value = serde_json::from_slice(&req.body).unwrap();
        assert!(payload["questions"]["category"].is_object());
        let response = json!({"model":trackerd::core::DECIDER_MODEL,"answers":{"category":{"choice":"focused_work","probabilities":{"focused_work":0.95}},"same_task":{"choice":"no","probabilities":{"no":0.9}}}});
        (200, "application/json".into(), response.to_string().into_bytes())
    }));
    let cfg = ModelConfig { mode: "decision_router".into(), decider_url: Some(server.base()), ..Default::default() };
    let mut value = input();
    value.categories = vec![vec!["Work".into()]];
    let decision = classifier::build_provider(&cfg).classify(&value).unwrap().unwrap();
    assert_eq!(decision.category, ["Focused work"]);
    assert_eq!(decision.source, "decision_router");
}
#[test]
fn detects_ollama_openai_and_optional_router_without_loading_models() {
    let ollama = MockServer::start(support::json_responder(r#"{"models":[{"name":"moondream:latest"},{"name":"llama3:8b"}]}"#));
    let openai = MockServer::start(support::json_responder(r#"{"data":[{"id":"Qwen2.5-VL-3B"},{"id":"LightOnOCR-2-1B"}]}"#));
    let router = MockServer::start(support::json_responder(r#"{"status":"ok"}"#));
    let found = classifier::detect::detect_at(
        &ollama.base(),
        &[&format!("{}/v1", openai.base())],
        Some(&router.base()),
        Duration::from_millis(500),
    );
    assert_eq!(found.models.len(), 4);
    assert!(found.models.iter().find(|m| m.name == "moondream:latest").unwrap().vision_capable);
    assert!(!found.models.iter().find(|m| m.name == "llama3:8b").unwrap().vision_capable);
    assert!(found.models.iter().find(|m| m.name == "LightOnOCR-2-1B").unwrap().ocr_capable);
    assert_eq!(found.decision_router_url, Some(router.base()));
    assert_eq!(ollama.recorded()[0].path, "/api/tags");
    assert_eq!(openai.recorded()[0].path, "/v1/models");
    assert_eq!(router.recorded()[0].path, "/health");
}
#[test]
fn detector_name_hints_cover_requested_families() {
    for name in [
        "moondream2",
        "SmolVLM2",
        "llava:7b",
        "qwen2.5vl",
        "qwen3-vl",
        "minicpm-v",
        "florence-2",
        "paddleocr-vl",
        "lightonocr-2-1b",
        "InternVL3",
        "fastvlm",
        "gemma3:4b",
    ] {
        assert!(classifier::detect::likely_vision_model(name), "{name}");
    }
}
#[test]
fn discovery_is_short_and_rejects_nonloopback_probes() {
    let start = Instant::now();
    let found = classifier::detect::detect_at("http://192.0.2.1:80", &[], None, Duration::from_secs(20));
    assert!(found.models.is_empty());
    assert!(start.elapsed() < Duration::from_secs(2));
}
#[test]
fn config_file_is_optional_and_modes_fail_closed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("models.json");
    assert_eq!(ModelConfig::from_file(&path).mode, "rules_only");
    std::fs::write(&path, "broken").unwrap();
    assert_eq!(ModelConfig::from_file(&path).mode, "rules_only");
    std::fs::write(
        &path,
        r#"{"mode":"vision_command","vision_command":["/some path/worker","--arg"],"ocr_engine":"none","timeout_seconds":999}"#,
    )
    .unwrap();
    let cfg = ModelConfig::from_file(&path);
    assert_eq!(cfg.vision_command, ["/some path/worker", "--arg"]);
    assert_eq!(cfg.timeout_seconds, 300);
    assert_eq!(classifier::build_provider(&ModelConfig::default()).name(), "rules_only");
    assert!(classifier::build_provider(&ModelConfig::default()).classify(&input()).unwrap().is_none());
    assert_eq!(classifier::build_provider(&ModelConfig { mode: "unknown".into(), ..Default::default() }).name(), "rules_only");
}

#[test]
fn vision_command_loads_once_for_a_batch_and_checks_result_count() {
    let dir = tempfile::tempdir().unwrap();
    let calls = dir.path().join("calls");
    let request = dir.path().join("request");
    let cfg=ModelConfig { mode:"vision_command".into(), vision_command:vec!["/bin/sh".into(),"-c".into(),
        format!("echo x >> '{}'; cat > '{}'; printf '%s' '{{\"items\":[{{\"category\":[\"A\"],\"confidence\":0.8}},{{\"category\":[\"B\"],\"confidence\":0.9}}]}}'",calls.display(),request.display())],..Default::default() };
    let mut first = input();
    first.screenshot = Some(screenshot(dir.path()));
    let mut second = first.clone();
    second.title = "Another task".into();
    let provider = classifier::build_provider(&cfg);
    let results = provider.classify_batch(&[first.clone(), second]);
    assert_eq!(results.len(), 2);
    assert_eq!(results[0].as_ref().unwrap().as_ref().unwrap().category, ["A"]);
    assert_eq!(results[1].as_ref().unwrap().as_ref().unwrap().category, ["B"]);
    assert_eq!(std::fs::read_to_string(&calls).unwrap().lines().count(), 1);
    let body: Value = serde_json::from_slice(&std::fs::read(&request).unwrap()).unwrap();
    assert_eq!(body["items"].as_array().unwrap().len(), 2);
    assert!(provider.classify(&first).is_err(), "two answers must not be accepted for a single image");
}
#[test]
fn detection_deadline_bounds_a_slow_drip_server() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        let mut buffer = [0; 4096];
        let _ = stream.read(&mut buffer);
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10000\r\n\r\n");
        for _ in 0..30 {
            if stream.write_all(b" ").is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });
    let start = Instant::now();
    let found = classifier::detect::detect_at(&format!("http://127.0.0.1:{port}"), &[], None, Duration::from_millis(75));
    assert!(found.models.is_empty());
    assert!(start.elapsed() < Duration::from_millis(500));
    server.join().unwrap();
}
#[test]
fn model_config_environment_overrides_file_in_an_isolated_process() {
    const CHILD: &str = "VIGIL_TEST_MODEL_CONFIG_CHILD";
    if std::env::var_os(CHILD).is_some() {
        let cfg = classifier::load_model_config();
        assert_eq!(cfg.mode, "vision_command");
        assert_eq!(cfg.vision_url.as_deref(), Some("http://127.0.0.1:12/v1"));
        assert_eq!(cfg.vision_model.as_deref(), Some("moondream2"));
        assert_eq!(cfg.decider_url.as_deref(), Some("http://127.0.0.1:13"));
        assert_eq!(cfg.ocr_engine, "none");
        assert_eq!(cfg.vision_command, ["/some path/worker", "--once"]);
        assert_eq!(cfg.ocr_command, ["/other path/worker"]);
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vigil");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("models.json"), r#"{"mode":"rules_only","vision_model":"old","ocr_engine":"tesseract"}"#).unwrap();
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "model_config_environment_overrides_file_in_an_isolated_process"])
        .env_clear()
        .env(CHILD, "1")
        .env("XDG_CONFIG_HOME", dir.path())
        .env("VIGIL_CLASSIFIER_MODE", "vision_command")
        .env("VIGIL_VISION_URL", "http://127.0.0.1:12/v1")
        .env("VIGIL_VISION_MODEL", "moondream2")
        .env("VIGIL_DECIDER_URL", "http://127.0.0.1:13")
        .env("VIGIL_OCR_ENGINE", "none")
        .env("VIGIL_VISION_COMMAND", r#"["/some path/worker","--once"]"#)
        .env("VIGIL_OCR_WORKER", r#"["/other path/worker"]"#)
        .output()
        .unwrap();
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stdout));
}

#[test]
fn worker_timeout_stops_model_grandchildren() {
    let dir = tempfile::tempdir().unwrap();
    let pidfile = dir.path().join("pid");
    let args = vec!["/bin/sh".to_string(), "-c".into(), format!("sleep 10 & echo $! > '{}'; wait", pidfile.display())];
    let result = classifier::provider::run_json_command(&args, &json!({}), Duration::from_millis(100));
    assert!(result.is_err());
    let pid = std::fs::read_to_string(pidfile).unwrap().trim().to_string();
    let deadline = std::time::Instant::now() + Duration::from_millis(500);
    loop {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat"));
        let stopped = match &stat {
            Err(_) => true,
            Ok(text) => text.rsplit_once(") ").is_some_and(|(_, rest)| rest.starts_with('Z') || rest.starts_with('X')),
        };
        if stopped {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "worker grandchild should be stopped");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn curated_catalogue_scores_memory_gpu_tiers_and_installed_models_without_probes() {
    use classifier::{
        catalogue::{recommended_id, score_catalogue},
        hardware::HardwareProfile,
    };
    let mut hw = HardwareProfile {
        cpu_cores: 4,
        ram_mb: 1024,
        os: "linux".into(),
        arch: "x86_64".into(),
        gpu_name: None,
        vram_mb: None,
        accelerator: "cpu".into(),
    };
    assert!(score_catalogue(&hw, &[]).iter().all(|e| e.fit == "unsupported"));
    assert_eq!(recommended_id(&score_catalogue(&hw, &[])), None);
    hw.ram_mb = 4096;
    let cpu = score_catalogue(&hw, &["moondream:latest".into()]);
    assert_eq!(recommended_id(&cpu).as_deref(), Some("smolvlm2-500m"));
    assert_eq!(cpu.iter().find(|e| e.id == "moondream").unwrap().fit, "limited");
    assert!(cpu.iter().find(|e| e.id == "moondream").unwrap().installed);
    assert_eq!(cpu.len(), 8);
    for (ram, vram, wanted) in [(4096, 2560, "moondream"), (6144, 3584, "qwen3-vl:2b-instruct"), (16384, 8192, "qwen3-vl:8b")] {
        hw.ram_mb = ram;
        hw.vram_mb = Some(vram);
        hw.accelerator = "cuda".into();
        assert_eq!(recommended_id(&score_catalogue(&hw, &[])).as_deref(), Some(wanted));
    }
    hw.accelerator = "rocm".into();
    assert_eq!(recommended_id(&score_catalogue(&hw, &[])).as_deref(), Some("qwen3-vl:8b"));
    hw.accelerator = "apple_silicon".into();
    hw.vram_mb = Some(hw.ram_mb);
    assert_eq!(recommended_id(&score_catalogue(&hw, &[])).as_deref(), Some("qwen3-vl:8b"));
    assert_eq!(recommended_id(&score_catalogue(&hw, &["moondream:latest".into()])).as_deref(), Some("moondream"));
}

#[test]
fn api_providers_use_bounded_stdin_curl_and_parse_their_envelopes() {
    use classifier::{api_client::ApiClient, ActivityClassifier};
    use std::sync::Arc;
    let server = MockServer::start(Arc::new(|req| {
        // The actual curl child is alive while this request is handled. Inspect
        // every test process child rather than trusting our argv construction.
        let mut found = false;
        for task in std::fs::read_dir("/proc/self/task").unwrap().flatten() {
            let children = std::fs::read_to_string(task.path().join("children")).unwrap_or_default();
            for pid in children.split_whitespace() {
                if let Ok(args) = std::fs::read(format!("/proc/{pid}/cmdline")) {
                    let args = String::from_utf8_lossy(&args);
                    assert!(!args.contains("synthetic-api-secret"));
                    if args.split('\0').next().is_some_and(|s| s.ends_with("curl")) {
                        found = true;
                        assert!(args.contains("-K\0-\0"));
                    }
                }
            }
        }
        assert!(found, "curl was not found while serving the request");
        let body: Value = serde_json::from_slice(&req.body).unwrap();
        let answer = json!({"category":["Work"],"confidence":0.9}).to_string();
        let response = if req.path == "/messages" {
            assert!(req.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("x-api-key") && v == "synthetic-api-secret"));
            assert_eq!(body["max_tokens"], 400);
            json!({"content":[{"type":"text","text":answer}]})
        } else if req.path.contains(":generateContent") {
            assert!(req.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("x-goog-api-key") && v == "synthetic-api-secret"));
            assert_eq!(body["generationConfig"]["responseMimeType"], "application/json");
            json!({"candidates":[{"content":{"parts":[{"text":answer}]}}]})
        } else {
            assert!(req.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("authorization") && v == "Bearer synthetic-api-secret"));
            assert_eq!(body["model"], "fixture-model");
            json!({"choices":[{"message":{"content":format!("```json\n{answer}\n```")}}]})
        };
        (200, "application/json".into(), response.to_string().into_bytes())
    }));
    for provider in ["openai", "openai_compat", "anthropic", "gemini"] {
        let cfg = ModelConfig {
            mode: "api".into(),
            api_provider: Some(provider.into()),
            api_model: Some("fixture-model".into()),
            api_url: Some(server.base()),
            api_key: Some("synthetic-api-secret".into()),
            prompt_template: Some("Fixture instructions".into()),
            ..Default::default()
        };
        let decision = ApiClient::new(cfg).classify(&input()).unwrap().unwrap();
        assert_eq!(decision.category, ["Work"]);
        assert_eq!(decision.source, "api");
    }
    assert_eq!(server.recorded().len(), 4);
    for req in server.recorded() {
        assert!(String::from_utf8_lossy(&req.body).contains("Fixture instructions"));
    }
    for url in ["http://example.org/v1", "https://user:pass@example.org/v1", "https://", "https://host/path\nheader=bad"] {
        assert!(classifier::api_client::validate_url(url).is_err());
    }
}

#[test]
fn subscription_clis_are_detected_without_execution_and_prompts_go_on_stdin() {
    use std::os::unix::fs::PermissionsExt;
    const CHILD: &str = "VIGIL_SUBSCRIPTION_FIXTURE";
    if let Some(root) = std::env::var_os(CHILD) {
        let root = std::path::PathBuf::from(root);
        assert!(!root.join("invocation").exists());
        let clis = classifier::subscription::detect_subscription_clis();
        assert_eq!(clis.len(), 3);
        assert!(clis.iter().all(|c| c.installed));
        assert!(!root.join("invocation").exists(), "discovery must never execute a CLI");
        for id in ["claude", "codex", "gemini"] {
            let cfg = ModelConfig {
                mode: "subscription".into(),
                subscription_cli: Some(id.into()),
                prompt_template: Some("Fixture instructions".into()),
                ..Default::default()
            };
            let tag = classifier::build_provider(&cfg).classify(&input()).unwrap().unwrap();
            assert_eq!(tag.category, ["Work"]);
            assert_eq!(tag.source, "subscription");
            let invocation: Value = serde_json::from_slice(&std::fs::read(root.join("invocation")).unwrap()).unwrap();
            assert!(invocation["stdin"].as_str().unwrap().starts_with("Fixture instructions"));
            assert!(!invocation["argv"].to_string().contains("Fixture instructions"));
        }
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let script = r#"#!/usr/bin/python3
import json,sys,os
root=os.environ['VIGIL_SUBSCRIPTION_FIXTURE']
with open(root+'/invocation','w') as f: json.dump({'argv':sys.argv,'stdin':sys.stdin.read()},f)
answer=json.dumps({'category':['Work'],'confidence':0.9})
name=os.path.basename(sys.argv[0])
if name=='claude': print(json.dumps({'result':answer}))
elif name=='gemini': print(json.dumps({'response':answer}))
else:
 print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':answer}}))
 print(json.dumps({'type':'turn.completed'}))
"#;
    for name in ["claude", "codex", "gemini"] {
        let path = dir.path().join(name);
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "subscription_clis_are_detected_without_execution_and_prompts_go_on_stdin"])
        .env_clear()
        .env(CHILD, dir.path())
        .env("PATH", dir.path())
        .output()
        .unwrap();
    assert!(result.status.success(), "{}\n{}", String::from_utf8_lossy(&result.stdout), String::from_utf8_lossy(&result.stderr));
}

#[test]
fn download_names_are_strict_and_no_other_provider_is_started() {
    for good in ["moondream:latest", "org/qwen3-vl:2b-instruct", "tiny_model.v1"] {
        assert!(classifier::download::valid_model_name(good));
    }
    for bad in ["", "- model", "model\n", "model?key=x", "$(command)", &"a".repeat(129)] {
        assert!(!classifier::download::valid_model_name(bad));
    }
    let manager = classifier::download::DownloadManager::default();
    assert!(manager.start("remote", "model").is_err());
    assert_eq!(manager.snapshot().status, "idle");
}
