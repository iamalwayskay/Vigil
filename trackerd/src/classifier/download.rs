//! A single bounded Ollama pull. The public manager always uses the fixed local
//! endpoint; the private injectable endpoint is only for transport tests.
use crate::py::{PyErr, PyResult};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
#[derive(Clone, Debug)]
pub struct DownloadState {
    pub status: String,
    pub model: Option<String>,
    pub progress_pct: f64,
    pub detail: String,
}
impl Default for DownloadState {
    fn default() -> Self {
        Self { status: "idle".into(), model: None, progress_pct: 0.0, detail: String::new() }
    }
}
impl DownloadState {
    pub fn value(&self) -> Value {
        json!({"status":self.status,"model":self.model,"progress_pct":self.progress_pct,"detail":self.detail})
    }
}
pub fn valid_model_name(model: &str) -> bool {
    !model.is_empty() && model.len() <= 128 && model.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:/-".contains(&b))
}
#[derive(Clone, Default)]
pub struct DownloadManager {
    state: Arc<Mutex<DownloadState>>,
}
impl DownloadManager {
    pub fn snapshot(&self) -> DownloadState {
        self.state.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
    pub fn start(&self, provider: &str, model: &str) -> PyResult<DownloadState> {
        self.start_at(provider, model, "127.0.0.1:11434".parse().map_err(|_| PyErr::value("invalid local endpoint"))?)
    }
    fn start_at(&self, provider: &str, model: &str, address: SocketAddr) -> PyResult<DownloadState> {
        if provider != "ollama" || !valid_model_name(model) || !address.ip().is_loopback() {
            return Err(PyErr::value("invalid model download"));
        }
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if state.status == "downloading" {
            return Err(PyErr::new("Conflict", "a model download is already running"));
        }
        *state = DownloadState {
            status: "downloading".into(),
            model: Some(model.into()),
            progress_pct: 0.0,
            detail: "Starting Ollama pull".into(),
        };
        let model = model.to_string();
        let target = self.state.clone();
        if let Err(error) = std::thread::Builder::new().name("vigil-model-pull".into()).spawn(move || {
            let outcome = pull(address, &model, &target);
            let mut state = target.lock().unwrap_or_else(|p| p.into_inner());
            match outcome {
                Ok(()) => {
                    state.status = "done".into();
                    state.progress_pct = 100.0;
                    state.detail = "Model downloaded".into();
                }
                Err(_) => {
                    state.status = "error".into();
                    state.detail = "Ollama pull failed or timed out; check the local Ollama service and model name".into();
                }
            }
        }) {
            state.status = "error".into();
            state.detail = "Could not start download worker".into();
            return Err(error.into());
        }
        Ok(state.clone())
    }
}
pub fn manager() -> &'static DownloadManager {
    static MANAGER: OnceLock<DownloadManager> = OnceLock::new();
    MANAGER.get_or_init(DownloadManager::default)
}
struct Wire {
    stream: TcpStream,
    deadline: Instant,
}
impl Read for Wire {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(remaining.min(Duration::from_secs(60))))?;
        self.stream.read(buf)
    }
}
fn line(reader: &mut impl BufRead) -> PyResult<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(65_537).read_until(b'\n', &mut bytes)?;
    if bytes.len() > 65_536 {
        return Err(PyErr::value("Ollama progress line too large"));
    }
    Ok(bytes)
}
fn pull(address: SocketAddr, model: &str, state: &Mutex<DownloadState>) -> PyResult<()> {
    let deadline = Instant::now() + Duration::from_secs(1800);
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(1500))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let body = json!({"model":model,"stream":true}).to_string();
    stream.write_all(format!("POST /api/pull HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes())?;
    let mut reader = BufReader::new(Wire { stream, deadline });
    let status = line(&mut reader)?;
    let status = std::str::from_utf8(&status).map_err(|_| PyErr::value("invalid Ollama status"))?;
    if !status.split_whitespace().nth(1).is_some_and(|s| s.parse::<u16>().is_ok_and(|n| (200..300).contains(&n))) {
        return Err(PyErr::value("Ollama rejected pull"));
    }
    let mut chunked = false;
    let mut length = None;
    let mut header_size = 0;
    loop {
        let bytes = line(&mut reader)?;
        header_size += bytes.len();
        if header_size > 65_536 || bytes.is_empty() {
            return Err(PyErr::value("invalid Ollama headers"));
        }
        if bytes == b"\r\n" || bytes == b"\n" {
            break;
        }
        let header = String::from_utf8_lossy(&bytes);
        if let Some((key, value)) = header.split_once(':') {
            if key.eq_ignore_ascii_case("transfer-encoding") {
                chunked = value.trim().eq_ignore_ascii_case("chunked");
            }
            if key.eq_ignore_ascii_case("content-length") {
                length = Some(value.trim().parse::<usize>().map_err(|_| PyErr::value("invalid Ollama length"))?);
            }
        }
    }
    let mut remaining = if chunked { 0 } else { length.unwrap_or(usize::MAX) };
    let mut total = 0usize;
    let mut pending = Vec::new();
    let mut success = false;
    let mut layers = std::collections::HashMap::<String, (u64, u64)>::new();
    loop {
        if chunked && remaining == 0 {
            let bytes = line(&mut reader)?;
            let size = std::str::from_utf8(&bytes)
                .ok()
                .and_then(|s| usize::from_str_radix(s.trim().split(';').next().unwrap_or(""), 16).ok())
                .ok_or_else(|| PyErr::value("invalid Ollama chunk"))?;
            if size == 0 {
                break;
            }
            remaining = size;
        }
        if remaining == 0 {
            break;
        }
        let mut buf = [0u8; 8192];
        let want = remaining.min(buf.len());
        let n = reader.read(&mut buf[..want])?;
        if n == 0 {
            if chunked || length.is_some() {
                return Err(PyErr::value("truncated Ollama progress"));
            }
            break;
        }
        remaining -= n;
        total += n;
        if total > 64 * 1024 * 1024 {
            return Err(PyErr::value("Ollama progress exceeded limit"));
        }
        for byte in &buf[..n] {
            if *byte == b'\n' {
                progress(&pending, state, &mut layers, &mut success)?;
                pending.clear();
            } else {
                pending.push(*byte);
                if pending.len() > 65_536 {
                    return Err(PyErr::value("Ollama progress line too large"));
                }
            }
        }
        if chunked && remaining == 0 {
            let mut end = [0; 2];
            reader.read_exact(&mut end)?;
            if end != *b"\r\n" {
                return Err(PyErr::value("invalid chunk ending"));
            }
        }
    }
    if !pending.is_empty() {
        progress(&pending, state, &mut layers, &mut success)?;
    }
    if !success {
        return Err(PyErr::value("Ollama pull did not finish"));
    }
    Ok(())
}
fn progress(
    bytes: &[u8],
    state: &Mutex<DownloadState>,
    layers: &mut std::collections::HashMap<String, (u64, u64)>,
    success: &mut bool,
) -> PyResult<()> {
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(());
    }
    let value: Value = serde_json::from_slice(bytes).map_err(|_| PyErr::value("invalid Ollama progress"))?;
    if value.get("error").is_some() {
        return Err(PyErr::value("Ollama pull failed"));
    }
    let status = value["status"].as_str().ok_or_else(|| PyErr::value("missing Ollama progress status"))?;
    if let (Some(total), Some(done)) = (value["total"].as_u64(), value["completed"].as_u64()) {
        let digest = value["digest"].as_str().unwrap_or("model");
        if digest.len() > 256 || (layers.len() >= 512 && !layers.contains_key(digest)) {
            return Err(PyErr::value("too many Ollama layers"));
        }
        layers.insert(digest.into(), (total, done.min(total)));
    }
    let mut state = state.lock().unwrap_or_else(|p| p.into_inner());
    let total: f64 = layers.values().map(|v| v.0 as f64).sum();
    let done: f64 = layers.values().map(|v| v.1 as f64).sum();
    if total > 0.0 {
        state.progress_pct = (done / total * 100.0).clamp(0.0, 99.9);
    }
    state.detail = status.chars().filter(|c| !c.is_control()).take(512).collect();
    if status == "success" {
        *success = true;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chunked_ndjson_updates_live_progress_and_rejects_concurrent_pull() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (sent, received) = std::sync::mpsc::channel();
        let (resume, wait) = std::sync::mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            let mut len = 0;
            loop {
                head.clear();
                reader.read_line(&mut head).unwrap();
                if head == "\r\n" {
                    break;
                }
                if head.to_lowercase().starts_with("content-length:") {
                    len = head.split(':').nth(1).unwrap().trim().parse::<usize>().unwrap();
                }
            }
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["model"], "moondream:latest");
            stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n").unwrap();
            let first = b"{\"status\":\"pulling\",\"digest\":\"a\",\"total\":100,\"completed\":50}\n";
            stream.write_all(format!("{:x}\r\n", first.len()).as_bytes()).unwrap();
            stream.write_all(first).unwrap();
            stream.write_all(b"\r\n").unwrap();
            sent.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(2)).unwrap();
            let last = b"{\"status\":\"success\"}\n";
            stream.write_all(format!("{:x}\r\n", last.len()).as_bytes()).unwrap();
            stream.write_all(last).unwrap();
            stream.write_all(b"\r\n0\r\n\r\n").unwrap();
        });
        let manager = DownloadManager::default();
        manager.start_at("ollama", "moondream:latest", address).unwrap();
        received.recv_timeout(Duration::from_secs(2)).unwrap();
        let until = Instant::now() + Duration::from_secs(2);
        while manager.snapshot().progress_pct != 50.0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(manager.snapshot().progress_pct, 50.0);
        assert_eq!(manager.start_at("ollama", "other", address).unwrap_err().kind, "Conflict");
        resume.send(()).unwrap();
        while manager.snapshot().status == "downloading" && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(manager.snapshot().status, "done");
        assert_eq!(manager.snapshot().progress_pct, 100.0);
        server.join().unwrap();
    }
}
