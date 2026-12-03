//! A small blocking HTTP/1.x client for the local Unix sockets and the
//! ActivityWatch loopback port. Bounded: one request, a deadline, a size cap.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
}

/// The request bytes: `Connection: close`, optional JSON body and extra headers.
pub fn request_bytes(method: &str, path: &str, headers: &[(&str, &str)], body: Option<&[u8]>) -> Vec<u8> {
    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n");
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    if let Some(body) = body {
        head.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
    }
    head.push_str("\r\n");
    let mut bytes = head.into_bytes();
    bytes.extend_from_slice(body.unwrap_or_default());
    bytes
}

/// Parse a complete response (read until close). `None` when malformed,
/// chunked or larger than `max_body`.
pub fn parse_response(bytes: &[u8], max_body: usize) -> Option<Response> {
    let split = bytes.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&bytes[..split]).ok()?;
    let body = &bytes[split + 4..];
    let mut lines = head.split("\r\n");
    let mut status_line = lines.next()?.splitn(3, ' ');
    if !status_line.next()?.starts_with("HTTP/1.") {
        return None;
    }
    let status: u16 = status_line.next()?.parse().ok()?;
    let mut content_type = String::new();
    let mut length = None;
    for line in lines {
        let (name, value) = line.split_once(':')?;
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "content-type" => content_type = value.to_owned(),
            "content-length" => length = Some(value.parse::<usize>().ok()?),
            "transfer-encoding" => return None,
            _ => {}
        }
    }
    if body.len() > max_body || length.is_some_and(|n| n != body.len()) {
        return None;
    }
    Some(Response { status, content_type, body: body.to_vec() })
}

/// One request over a Unix socket or TCP stream, read until the peer closes.
pub fn exchange<S: std::io::Read + std::io::Write>(mut stream: S, request: &[u8], max_body: usize) -> Option<Response> {
    use std::io::Read;
    stream.write_all(request).ok()?;
    let mut bytes = Vec::new();
    stream.take((max_body + 16_384) as u64).read_to_end(&mut bytes).ok()?;
    parse_response(&bytes, max_body)
}

/// GET or POST over a Unix socket with a whole-request deadline.
pub fn unix_request(
    socket: &std::path::Path,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&[u8]>,
    timeout: std::time::Duration,
    max_body: usize,
) -> Option<Response> {
    let stream = std::os::unix::net::UnixStream::connect(socket).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    exchange(stream, &request_bytes(method, path, headers, body), max_body)
}

/// GET from ActivityWatch on 127.0.0.1.
pub fn loopback_get(port: u16, path: &str, timeout: std::time::Duration, max_body: usize) -> Option<Response> {
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let stream = std::net::TcpStream::connect_timeout(&address, timeout).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    exchange(stream, &request_bytes("GET", path, &[], None), max_body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_request_closes_the_connection() {
        assert_eq!(String::from_utf8(request_bytes("GET", "/api/capture-policy", &[], None)).unwrap(),
            "GET /api/capture-policy HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        let post = String::from_utf8(request_bytes("POST", "/v1/capture/pause", &[("x-request-id", "a")], Some(b"{}"))).unwrap();
        assert_eq!(post, "POST /v1/capture/pause HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nx-request-id: a\r\n\
            Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}");
    }

    #[test]
    fn responses_parse_with_length_and_bounds() {
        let ok = b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}";
        assert_eq!(parse_response(ok, 16), Some(Response { status: 200, content_type: "application/json".into(), body: b"{}".to_vec() }));
        let no_length = b"HTTP/1.1 404 Not Found\r\ncontent-type: text/plain\r\n\r\nnope";
        assert_eq!(parse_response(no_length, 16).unwrap().body, b"nope");
        assert_eq!(parse_response(ok, 1), None);
        assert_eq!(parse_response(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n", 64), None);
        assert_eq!(parse_response(b"garbage", 64), None);
        assert_eq!(parse_response(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n{}", 64), None);
    }
}
