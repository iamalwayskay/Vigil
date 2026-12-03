//! OCR engine selection, short-lived workers, and native Tesseract TSV parsing.

use serde_json::json;
use std::cell::Cell;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use trackerd::imaging::{encode_webp, Image};
use trackerd::ocr::{recognise_images_with, TIMEOUT_SECONDS};
use trackerd::service::{foreground_sidecar_path, process_pending_ocr_with, should_reuse_media_ocr, MEDIA_OCR_REUSE_SECONDS};
use trackerd::store::{ContextStore, Observation};

fn script(dir: &Path, name: &str, body: &str) -> String {
    let path = dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.display().to_string()
}

fn paths() -> Vec<PathBuf> {
    vec![PathBuf::from("/tmp/a.webp"), PathBuf::from("/tmp/b.png")]
}

#[test]
fn test_resident_service_never_loads_the_ocr_engine() {
    // The engine holds about 200 MB once it has run, so it must only live in
    // the short-lived worker: no OCR or ONNX crate may be linked into trackerd.
    let lock = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.lock")).unwrap();
    for forbidden in ["name = \"ort\"", "onnx", "tract-", "rapidocr", "paddle", "tesseract", "leptess", "ocrs"] {
        assert!(!lock.contains(forbidden), "{forbidden} linked into trackerd");
    }
}

#[test]
fn test_one_worker_process_recognises_every_image() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("calls");
    let payload = r#"[{"boxes": [[[0, 0], [10, 0], [10, 5], [0, 5]]], "texts": ["Editor"]}, {"boxes": [], "texts": []}]"#;
    let worker = script(dir.path(), "worker", &format!("echo \"$@\" >> {}\ncat <<'JSON'\n{payload}\nJSON", log.display()));
    let images = paths();
    let refs: Vec<&Path> = images.iter().map(PathBuf::as_path).collect();
    let results = recognise_images_with(&[worker], &refs, Duration::from_secs(TIMEOUT_SECONDS));
    assert_eq!(serde_json::Value::Array(results), serde_json::from_str::<serde_json::Value>(payload).unwrap());
    assert_eq!(std::fs::read_to_string(&log).unwrap(), "/tmp/a.webp /tmp/b.png\n");
    assert_eq!(TIMEOUT_SECONDS, 90);
}

#[test]
fn test_worker_failure_yields_empty_text_for_every_image() {
    let dir = tempfile::tempdir().unwrap();
    let empty = vec![json!({"boxes": [], "texts": []}), json!({"boxes": [], "texts": []})];
    let images = paths();
    let refs: Vec<&Path> = images.iter().map(PathBuf::as_path).collect();
    let cases = [
        (script(dir.path(), "slow", "sleep 5"), Duration::from_millis(200)),
        ("/nonexistent/interpreter".to_string(), Duration::from_secs(5)),
        (script(dir.path(), "crash", "echo crash >&2; exit 1"), Duration::from_secs(5)),
        (script(dir.path(), "text", "echo not json"), Duration::from_secs(5)),
        (script(dir.path(), "short", "echo '[]'"), Duration::from_secs(5)),
        (script(dir.path(), "shape", "echo '[{\"texts\": 5}, {}]'"), Duration::from_secs(5)),
    ];
    for (command, timeout) in cases {
        assert_eq!(recognise_images_with(&[command.clone()], &refs, timeout), empty, "{command}");
    }
}

#[test]
fn test_no_images_starts_no_process() {
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("started");
    let worker = script(dir.path(), "worker", &format!("touch {}", marker.display()));
    assert!(recognise_images_with(&[worker], &[], Duration::from_secs(5)).is_empty());
    assert!(!marker.exists());
}

#[test]
fn test_media_ocr_reuse_requires_same_window_and_fresh_ocr() {
    // Same app & title while media plays within 5 minutes -> reuse OCR.
    assert!(should_reuse_media_ocr(true, "firefox", "Talk — YouTube", "firefox", "Talk — YouTube", 160.0, 100.0));
    assert!(should_reuse_media_ocr(
        true,
        "firefox",
        "Talk — YouTube",
        "firefox",
        "Talk — YouTube",
        100.0 + MEDIA_OCR_REUSE_SECONDS - 1.0,
        100.0
    ));
    // At/after the 5-minute window -> re-OCR.
    assert!(!should_reuse_media_ocr(
        true,
        "firefox",
        "Talk — YouTube",
        "firefox",
        "Talk — YouTube",
        100.0 + MEDIA_OCR_REUSE_SECONDS,
        100.0
    ));
    // Non-media window (e.g. scrolling code/docs) -> always re-OCR.
    assert!(!should_reuse_media_ocr(false, "firefox", "Docs", "firefox", "Docs", 160.0, 100.0));
    // Title or app change -> always re-OCR.
    assert!(!should_reuse_media_ocr(true, "firefox", "Video B", "firefox", "Video A", 160.0, 100.0));
    assert!(!should_reuse_media_ocr(true, "mpv", "Video A", "firefox", "Video A", 160.0, 100.0));
    // First capture (no prior OCR yet) -> always re-OCR.
    assert!(!should_reuse_media_ocr(true, "firefox", "Video A", "firefox", "Video A", 160.0, 0.0));
    assert!(!should_reuse_media_ocr(true, "", "", "", "", 160.0, 100.0));
}

#[test]
fn test_batched_ocr_runs_once_for_multiple_captures_and_cleans_sidecars() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&db).unwrap();

    let ss1 = dir.path().join("20261121T230000.000000Z.webp");
    let fg1 = foreground_sidecar_path(&ss1).unwrap();
    assert_eq!(fg1, dir.path().join(".20261121T230000.000000Z.fg.webp"));

    let ss2 = dir.path().join("20261121T230100.000000Z.webp");
    let fg2 = foreground_sidecar_path(&ss2).unwrap();

    let tiny = Image { width: 1280, height: 360, bands: 3, data: vec![40u8; 1280 * 360 * 3] };
    let webp_bytes = encode_webp(&tiny, 68.0, 4).unwrap();
    for path in [&ss1, &fg1, &ss2, &fg2] {
        std::fs::write(path, &webp_bytes).unwrap();
    }

    let obs1 = Observation {
        timestamp: "2026-11-21T23:00:00Z".into(),
        duration: 15.0,
        app: "code".into(),
        title: "main.rs".into(),
        screenshot: ss1.display().to_string(),
        image_hash: "h1".into(),
        ..Observation::default()
    };
    store.add_observation(&obs1).unwrap();

    let obs2 = Observation {
        timestamp: "2026-11-21T23:01:00Z".into(),
        duration: 15.0,
        app: "firefox".into(),
        title: "Docs".into(),
        screenshot: ss2.display().to_string(),
        image_hash: "h2".into(),
        ..Observation::default()
    };
    store.add_observation(&obs2).unwrap();

    // Failure keeps sidecars intact for retry.
    let failed = process_pending_ocr_with(&mut store, 16, &|_| None).unwrap();
    assert_eq!(failed, 0);
    assert!(fg1.is_file());
    assert!(fg2.is_file());

    // Success batches all 4 images (ss1, fg1, ss2, fg2) into ONE worker invocation.
    let calls = Cell::new(0usize);
    let processed = process_pending_ocr_with(&mut store, 16, &|paths| {
        calls.set(calls.get() + 1);
        assert_eq!(paths.len(), 4);
        Some(vec![
            json!({"boxes": [[[10, 10], [100, 10], [100, 30], [10, 30]]], "texts": ["Desktop1"]}),
            json!({"boxes": [], "texts": ["fn main()"]}),
            json!({"boxes": [[[700, 10], [800, 10], [800, 30], [700, 30]]], "texts": ["Desktop2"]}),
            json!({"boxes": [], "texts": ["Rust docs"]}),
        ])
    })
    .unwrap();
    assert_eq!(processed, 2);
    assert_eq!(calls.get(), 1);
    assert!(!fg1.exists());
    assert!(!fg2.exists());

    let rows = store.pending(10).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["ocr_text"], json!("[Display 1]\nDesktop1"));
    assert_eq!(rows[0]["foreground_ocr_text"], json!("fn main()"));
    assert_eq!(rows[1]["ocr_text"], json!("[Display 2]\nDesktop2"));
    assert_eq!(rows[1]["foreground_ocr_text"], json!("Rust docs"));

    // Merging a subsequent unchanged-screen tick with empty OCR must NOT wipe populated OCR.
    let obs2_merge = Observation {
        timestamp: "2026-11-21T23:01:15Z".into(),
        duration: 15.0,
        app: "firefox".into(),
        title: "Docs".into(),
        screenshot: ss2.display().to_string(),
        image_hash: "h2".into(),
        ..Observation::default()
    };
    store.add_observation(&obs2_merge).unwrap();
    let rows_after = store.pending(10).unwrap();
    assert_eq!(rows_after[1]["ocr_text"], json!("[Display 2]\nDesktop2"));
    assert_eq!(rows_after[1]["foreground_ocr_text"], json!("Rust docs"));
}

#[test]
fn tesseract_tsv_words_have_exact_corner_geometry() {
    let tsv="level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n1\t1\t0\t0\t0\t0\t0\t0\t1200\t600\t-1\t\n5\t1\t1\t1\t1\t1\t10\t20\t100\t30\t96.54\tHello\n5\t1\t1\t1\t1\t2\t120\t20\t80\t30\t0\t世界\r\n";
    let result=trackerd::ocr_tesseract::parse_tsv(tsv);
    assert_eq!(result,json!({"boxes":[[[10,20],[110,20],[110,50],[10,50]],[[120,20],[200,20],[200,50],[120,50]]],"texts":["Hello","世界"]}));
    let boxes=result["boxes"].as_array().unwrap(); let texts=result["texts"].as_array().unwrap();
    let texts:Vec<String> = texts.iter().map(|v|v.as_str().unwrap().to_string()).collect();
    let formatted=trackerd::core::format_display_ocr(Some(boxes),&texts,1200,600).unwrap();
    assert!(formatted.contains("Hello")); assert!(formatted.contains("世界"));
}
#[test]
fn tesseract_tsv_skips_bad_rows_and_preserves_word_order() {
    let mut tsv=String::from("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n");
    for (x,y,w,h,conf,text) in [("0","0","20","10","80","First"),("1","2","3","4","-1","Bad"),("bad","2","3","4","90","Bad"),("-1","2","3","4","90","Bad"),("1","2","0","4","90","Bad"),("1","2","3","4","NaN","Bad"),("1","2","3","4","101","Bad"),("9223372036854775807","2","3","4","90","Bad"),("1","2","3","4","90"," "),("30","0","20","10","99.9","Last")] {
        tsv.push_str(&format!("5\t1\t1\t1\t1\t1\t{x}\t{y}\t{w}\t{h}\t{conf}\t{text}\n"));
    }
    tsv.push_str("malformed\n");
    assert_eq!(trackerd::ocr_tesseract::parse_tsv(&tsv)["texts"],json!(["First","Last"]));
    assert_eq!(trackerd::ocr_tesseract::parse_tsv("")["texts"],json!([]));
}
#[test]
fn disabled_ocr_spawns_nothing_and_selected_command_preserves_protocol() {
    use trackerd::ocr::{recognise_images_engine,OcrEngine};
    let dir=tempfile::tempdir().unwrap(); let marker=dir.path().join("marker");
    let worker=script(dir.path(),"engine",&format!("touch '{}'; echo '[{{\"boxes\":[],\"texts\":[\"OCR\"]}}]'",marker.display()));
    let path=dir.path().join("one.png"); let paths=[path.as_path()];
    let result=recognise_images_engine(OcrEngine::None,&[worker.clone()],&paths,Duration::from_secs(2)).unwrap();
    assert_eq!(result,json!([{"boxes":[],"texts":[]}]).as_array().unwrap().clone()); assert!(!marker.exists());
    let result=recognise_images_engine(OcrEngine::Auto,&[worker],&paths,Duration::from_secs(2)).unwrap();
    assert_eq!(result[0]["texts"],json!(["OCR"])); assert!(marker.exists());
    assert!(recognise_images_engine(OcrEngine::Command,&[],&paths,Duration::from_secs(1)).is_none());
    assert_eq!(OcrEngine::parse("unrecognised"),OcrEngine::None);
}
