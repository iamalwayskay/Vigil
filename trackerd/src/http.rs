//! Minimal blocking HTTP/1.1 client for loopback services, with the error
//! classes urllib raises, plus the URL quoting helpers Python uses.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

use crate::py::{PyErr, PyResult};

/// Upper bound on one response body. Python reads without a bound; a day of
/// collector events is a few megabytes, so this only stops a runaway peer.
pub const MAX_RESPONSE_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct Response {
    pub status: u16,
    pub reason: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }
}

pub struct Target {
    pub host: String,
    pub port: u16,
    pub request_target: String,
}

pub fn parse_http_url(url: &str) -> PyResult<Target> {
    let rest = url
        .strip_prefix("http://")
        .ok_or_else(|| PyErr::new("URLError", format!("<urlopen error unknown url type: {}>", url.split(':').next().unwrap_or(""))))?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let mut path = rest[end..].to_string();
    if let Some(index) = path.find('#') {
        path.truncate(index);
    }
    if path.is_empty() || path.starts_with('?') {
        path.insert(0, '/');
    }
    let authority = authority.rsplit_once('@').map(|(_, host)| host).unwrap_or(authority);
    let (host, port) = if let Some(stripped) = authority.strip_prefix('[') {
        let (host, tail) = stripped.split_once(']').ok_or_else(|| PyErr::value("Invalid IPv6 URL"))?;
        let port = tail.strip_prefix(':').filter(|p| !p.is_empty()).map(|p| p.parse::<u16>()).transpose();
        (host.to_string(), port.map_err(|_| PyErr::new("InvalidURL", "nonnumeric port"))?.unwrap_or(80))
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) if !port.is_empty() => {
                (host.to_string(), port.parse::<u16>().map_err(|_| PyErr::new("InvalidURL", format!("nonnumeric port: '{port}'")))?)
            }
            Some((host, _)) => (host.to_string(), 80),
            None => (authority.to_string(), 80),
        }
    };
    if host.is_empty() {
        return Err(PyErr::new("URLError", "<urlopen error no host given>"));
    }
    Ok(Target { host, port, request_target: path })
}

fn connect(target: &Target, timeout: Duration) -> PyResult<TcpStream> {
    let addresses: Vec<SocketAddr> = (target.host.as_str(), target.port)
        .to_socket_addrs()
        .map_err(|error| PyErr::new("URLError", format!("<urlopen error {error}>")))?
        .collect();
    let mut last = None;
    for address in addresses {
        match TcpStream::connect_timeout(&address, timeout) {
            Ok(stream) => {
                stream.set_read_timeout(Some(timeout)).ok();
                stream.set_write_timeout(Some(timeout)).ok();
                stream.set_nodelay(true).ok();
                return Ok(stream);
            }
            Err(error) => last = Some(error),
        }
    }
    let error = last.map(|e| e.to_string()).unwrap_or_else(|| "no address".into());
    // urllib wraps connection failures (refused, timed out) in URLError.
    Err(PyErr::new("URLError", format!("<urlopen error {error}>")))
}

fn io_error(error: std::io::Error) -> PyErr {
    match error.kind() {
        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => PyErr::new("TimeoutError", "timed out"),
        _ => PyErr::from(error),
    }
}

fn read_line(reader: &mut impl BufRead) -> PyResult<String> {
    let mut line = Vec::new();
    reader.by_ref().take(65_537).read_until(b'\n', &mut line).map_err(io_error)?;
    if line.len() > 65_536 {
        return Err(PyErr::new("LineTooLong", "got more than 65536 bytes"));
    }
    Ok(String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']).to_string())
}

/// Send one request and read the whole response (any status).
pub fn request(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<&[u8]>,
    timeout: Duration,
) -> PyResult<Response> {
    let target = parse_http_url(url)?;
    let mut stream = connect(&target, timeout)?;
    let host_header = if target.port == 80 { target.host.clone() } else { format!("{}:{}", target.host, target.port) };
    let mut head = format!("{method} {} HTTP/1.1\r\nAccept-Encoding: identity\r\nHost: {host_header}\r\n", target.request_target);
    let mut has_agent = false;
    let mut has_type = false;
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("user-agent") {
            has_agent = true;
        }
        if name.eq_ignore_ascii_case("content-type") {
            has_type = true;
        }
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    if let Some(body) = body {
        if !has_type {
            head.push_str("Content-Type: application/x-www-form-urlencoded\r\n");
        }
        head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    if !has_agent {
        head.push_str("User-Agent: Python-urllib/3.12\r\n");
    }
    head.push_str("Connection: close\r\n\r\n");
    stream.write_all(head.as_bytes()).map_err(io_error)?;
    if let Some(body) = body {
        stream.write_all(body).map_err(io_error)?;
    }
    stream.flush().map_err(io_error)?;
    let mut reader = BufReader::with_capacity(16 * 1024, stream);
    let status_line = read_line(&mut reader)?;
    if status_line.is_empty() {
        return Err(PyErr::new("RemoteDisconnected", "Remote end closed connection without response"));
    }
    let mut parts = status_line.splitn(3, ' ');
    let version = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/") {
        return Err(PyErr::new("BadStatusLine", status_line.clone()));
    }
    let status: u16 = parts
        .next()
        .and_then(|code| code.parse().ok())
        .filter(|code| (100..=999).contains(code))
        .ok_or_else(|| PyErr::new("BadStatusLine", status_line.clone()))?;
    let reason = parts.next().unwrap_or("").to_string();
    let mut response_headers = Vec::new();
    loop {
        let line = read_line(&mut reader)?;
        if line.is_empty() {
            break;
        }
        if response_headers.len() > 100 {
            return Err(PyErr::new("HTTPException", "got more than 100 headers"));
        }
        if let Some((name, value)) = line.split_once(':') {
            response_headers.push((name.trim().to_string(), value.trim().to_string()));
        }
    }
    let mut response = Response { status, reason, headers: response_headers, body: Vec::new() };
    if method == "HEAD" || status == 204 || status == 304 || (100..200).contains(&status) {
        return Ok(response);
    }
    let chunked = response.header("transfer-encoding").map(|v| v.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
    if chunked {
        loop {
            let size_line = read_line(&mut reader)?;
            let size_text = size_line.split(';').next().unwrap_or("").trim();
            let size = usize::from_str_radix(size_text, 16).map_err(|_| PyErr::new("IncompleteRead", "bad chunk size"))?;
            if size == 0 {
                while !read_line(&mut reader)?.is_empty() {}
                break;
            }
            if response.body.len() + size > MAX_RESPONSE_BYTES {
                return Err(PyErr::new("OSError", "response too large"));
            }
            let start = response.body.len();
            response.body.resize(start + size, 0);
            reader.read_exact(&mut response.body[start..]).map_err(|_| PyErr::new("IncompleteRead", "incomplete chunk"))?;
            read_line(&mut reader)?;
        }
    } else if let Some(length) = response.header("content-length").and_then(|v| v.trim().parse::<usize>().ok()) {
        if length > MAX_RESPONSE_BYTES {
            return Err(PyErr::new("OSError", "response too large"));
        }
        response.body.resize(length, 0);
        let mut filled = 0;
        while filled < length {
            let read = reader.read(&mut response.body[filled..]).map_err(io_error)?;
            if read == 0 {
                return Err(PyErr::new("IncompleteRead", format!("IncompleteRead({filled} bytes read, {} more expected)", length - filled)));
            }
            filled += read;
        }
    } else {
        reader.by_ref().take(MAX_RESPONSE_BYTES as u64 + 1).read_to_end(&mut response.body).map_err(io_error)?;
        if response.body.len() > MAX_RESPONSE_BYTES {
            return Err(PyErr::new("OSError", "response too large"));
        }
    }
    Ok(response)
}

/// `urllib.request.urlopen`: non-2xx statuses raise HTTPError (code kept).
pub fn urlopen(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<&[u8]>,
    timeout: Duration,
) -> PyResult<Response> {
    let response = request(method, url, headers, body, timeout)?;
    if !(200..300).contains(&response.status) {
        return Err(http_error(&response));
    }
    Ok(response)
}

pub fn http_error(response: &Response) -> PyErr {
    let mut error = PyErr::new("HTTPError", format!("HTTP Error {}: {}", response.status, response.reason));
    error.code = Some(response.status);
    error
}

fn always_safe(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-' | b'~')
}

/// `urllib.parse.quote(text, safe='')`.
pub fn quote(text: &str, safe: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if always_safe(byte) || safe.as_bytes().contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// `urllib.parse.quote_plus(text)`.
pub fn quote_plus(text: &str) -> String {
    if !text.contains(' ') {
        return quote(text, "");
    }
    quote(text, " ").replace(' ', "+")
}

/// `urllib.parse.urlencode(pairs)` for string values.
pub fn urlencode(pairs: &[(&str, String)]) -> String {
    pairs.iter().map(|(key, value)| format!("{}={}", quote_plus(key), quote_plus(value))).collect::<Vec<_>>().join("&")
}

/// `urllib.parse.unquote(text)` (UTF-8, errors='replace').
pub fn unquote(text: &str) -> String {
    if !text.contains('%') {
        return text.to_string();
    }
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 3 <= bytes.len() {
            let (high, low) = (bytes[index + 1], bytes[index + 2]);
            if high.is_ascii_hexdigit() && low.is_ascii_hexdigit() {
                let digit = |b: u8| (b as char).to_digit(16).unwrap_or(0) as u8;
                out.push(digit(high) * 16 + digit(low));
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `urllib.parse.parse_qs(query)` keeping only the first value of each name
/// in first-seen order (callers only read `[0]`).
pub fn parse_qs_first(query: &str) -> Vec<(String, String)> {
    let mut result: Vec<(String, String)> = Vec::new();
    for part in query.split('&') {
        if part.is_empty() {
            continue;
        }
        let Some((name, value)) = part.split_once('=') else {
            continue;
        };
        if value.is_empty() {
            continue;
        }
        let name = unquote(&name.replace('+', " "));
        let value = unquote(&value.replace('+', " "));
        if !result.iter().any(|(existing, _)| *existing == name) {
            result.push((name, value));
        }
    }
    result
}

pub fn query_get<'a>(query: &'a [(String, String)], name: &str) -> Option<&'a str> {
    query.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_matches_python() {
        assert_eq!(
            urlencode(&[("start", "2026-11-12T00:00:00Z".into()), ("end", "2026-11-13T00:00:00.5Z".into()), ("limit", "-1".into())]),
            "start=2026-11-12T00%3A00%3A00Z&end=2026-11-13T00%3A00%3A00.5Z&limit=-1"
        );
        assert_eq!(quote("aw-watcher-window_host", ""), "aw-watcher-window_host");
        assert_eq!(quote("a b/é", ""), "a%20b%2F%C3%A9");
        assert_eq!(unquote("a%20b%2F%C3%A9%zz%"), "a b/é%zz%");
        assert_eq!(
            parse_qs_first("start=1&end=&x&start=2&limit=1+0"),
            vec![("start".to_string(), "1".to_string()), ("limit".to_string(), "1 0".to_string())]
        );
    }
}
