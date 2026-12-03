//! Capture policy and live source status from the single tracker socket.
use crate::capture::{self, CaptureStatus};
use crate::http::{self, Response};
use serde_json::Value;
use std::path::Path;
use std::time::Duration;
const TRACKER_TIMEOUT: Duration = Duration::from_secs(5);
const SMALL: usize = 4_096;
const STATUS_MAX: usize = 262_144;

#[derive(Debug, Clone)]
pub struct Sources<'a> { pub tracker_socket: &'a Path }
impl<'a> Sources<'a> {
    pub fn live(tracker_socket: &'a Path) -> Sources<'a> { Sources { tracker_socket } }
}
fn json(response: Option<Response>) -> Option<Value> {
    let response = response?;
    if !(200..300).contains(&response.status) { return None; }
    serde_json::from_slice(&response.body).ok()
}
fn tracker_get(socket: &Path, path: &str, max: usize) -> Option<Value> {
    json(http::unix_request(socket, "GET", path, &[], None, TRACKER_TIMEOUT, max))
}
pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn tracker_status(sources: &Sources) -> Option<CaptureStatus> {
    let status = tracker_get(sources.tracker_socket, "/api/status", STATUS_MAX)?;
    let live = capture::status_signals(&status)?;
    let policy = tracker_get(sources.tracker_socket, "/api/capture-policy", SMALL)?;
    capture::tracker_status(&policy, &live)
}
pub fn read_status(sources: &Sources) -> CaptureStatus {
    tracker_status(sources).unwrap_or_else(CaptureStatus::unavailable)
}
pub fn pause(sources: &Sources) -> CaptureStatus {
    let before = read_status(sources);
    if before.can_pause() {
        if let Some(policy) = tracker_get(sources.tracker_socket, "/api/capture-policy", SMALL) {
            let flag = |key| policy.get(key).and_then(Value::as_bool);
            if let (Some(screen), Some(input)) = (flag("screen"), flag("input")) {
                let body = serde_json::json!({"mode": "paused", "screen": screen, "input": input}).to_string();
                let _ = http::unix_request(sources.tracker_socket, "PUT", "/api/capture-policy", &[],
                    Some(body.as_bytes()), TRACKER_TIMEOUT, SMALL);
            }
        }
    }
    read_status(sources)
}
pub fn request_id() -> String {
    use std::io::Read;
    let mut b = [0u8; 16];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).is_err() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        b = (nanos ^ ((std::process::id() as u128) << 64)).to_le_bytes();
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::os::unix::net::UnixListener;
    use std::sync::{Arc, Mutex};

    /// A one-socket fake tracker: answers by path, records each request.
    fn fake_tracker(dir: &Path, policy: Arc<Mutex<String>>) -> (std::path::PathBuf, Arc<Mutex<Vec<String>>>) {
        let socket = dir.join("tracker.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap();
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                let line = request.lines().next().unwrap_or("").to_owned();
                if line.starts_with("PUT /api/capture-policy") {
                    let body = request.split("\r\n\r\n").nth(1).unwrap_or("").to_owned();
                    let parsed: Value = serde_json::from_str(&body).unwrap();
                    *policy.lock().unwrap() = format!(
                        r#"{{"mode":"{m}","screen":true,"input":true,"pending":false,"scope":"screenshots_ocr_input","applied":{{"mode":"{m}","screen":true,"input":true}}}}"#,
                        m = parsed["mode"].as_str().unwrap());
                    log.lock().unwrap().push(format!("{line} {body}"));
                } else {
                    log.lock().unwrap().push(line.clone());
                }
                let body = if line.contains("/api/status") { r#"{"available":true,"sources":{"screen":false,"window":false,"idle":false,"browser":false,"input":false}}"#.to_owned() } else { policy.lock().unwrap().clone() };
                let _ = write!(stream, "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len());
            }
        });
        (socket, seen)
    }

    #[test]
    fn tracker_status_and_policy_are_read_and_pause_writes_policy() {
        let dir = tempfile::tempdir().unwrap();
        let policy = Arc::new(Mutex::new(
            r#"{"mode":"running","screen":true,"input":false,"pending":false,"scope":"screenshots_ocr_input","applied":{"mode":"running","screen":true,"input":false}}"#.to_owned()));
        let (socket, seen) = fake_tracker(dir.path(), policy);
        let sources = Sources { tracker_socket: &socket };
        let status = read_status(&sources);
        assert!(status.available && status.tracker_scope);
        assert_eq!(status.state, "degraded");
        assert!(status.can_pause());
        let after = pause(&sources);
        assert!(after.paused);
        assert_eq!(after.state, "paused");
        let log = seen.lock().unwrap();
        let request = log.iter().find(|line| line.starts_with("PUT /api/capture-policy ")).unwrap();
        let payload = request.split_once("HTTP/1.1 ").unwrap().1;
        assert_eq!(serde_json::from_str::<Value>(payload).unwrap(),
            serde_json::json!({"mode": "paused", "screen": true, "input": false}));
    }

    #[test]
    fn nothing_answering_is_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        let b = dir.path().join("b.sock");
        let status = read_status(&Sources { tracker_socket: &b });
        assert_eq!(status, CaptureStatus::unavailable());
    }

    #[test]
    fn request_ids_are_version_four_uuids() {
        let id = request_id();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert_ne!(id, request_id());
    }
}
