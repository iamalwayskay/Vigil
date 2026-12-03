// The local Vigil app server: the renderer bundle plus POST /api/<channel>
// JSON and one Server-Sent Events stream. Loopback only; every API request
// needs the page token (header) or its session cookie with the exact page
// Origin, and a Host of 127.0.0.1:<port>, localhost:<port> or vigil.localhost:<port>
// (the fixed name address; browsers resolve *.localhost to loopback).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { channelPath } from '../shared/app-channels.mjs';
import { sessionValue } from './token.mjs';
import http from 'node:http';

const MAX_BODY = 16 * 1024 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json', '.ico': 'image/x-icon', '.webp': 'image/webp' };
const SECURITY = {
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

const equal = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const cookieValue = (header, name) => {
  for (const part of String(header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
};

export function createAppServer({ handlers, token, staticDir, idleMs = 600_000, checkMs = 30_000,
  onIdle = () => process.exit(0), onStreams = () => {}, now = Date.now }) {
  const routes = new Map();
  for (const [channel, handler] of Object.entries(handlers)) routes.set(channelPath(channel), [channel, handler]);
  const session = sessionValue(token);
  const sessionCookie = `vigil_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;
  const streams = new Set();
  let last = now();

  const send = (res, status, body, headers = {}) => {
    const bytes = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, { ...SECURITY, 'cache-control': 'no-store',
      'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', ...headers });
    res.end(bytes);
  };

  const server = http.createServer(async (req, res) => {
    last = now();
    const port = server.address()?.port;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`, `vigil.localhost:${port}`];
    const host = String(req.headers.host ?? '');
    if (!hosts.includes(host)) return send(res, 403, 'forbidden host');
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${host}`) return send(res, 403, 'forbidden origin');
    const fetchSite = req.headers['sec-fetch-site'];
    const url = new URL(req.url ?? '/', `http://${host}`);

    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
      // Typing the address or using a bookmark is a top-level navigation the
      // browser marks Sec-Fetch-Site: none. Only then does the page get its
      // session cookie; a link from another site (cross-site) never does.
      const typed = fetchSite === 'none' && req.headers['sec-fetch-mode'] === 'navigate';
      return serveStatic(url.pathname, res, typed ? { 'set-cookie': sessionCookie } : {});
    }
    if (fetchSite !== undefined && !['same-origin', 'none'].includes(fetchSite)) return send(res, 403, 'forbidden site');
    const headerToken = req.headers['x-vigil-token'];
    const cookie = cookieValue(req.headers.cookie, 'vigil_session');
    const byHeader = typeof headerToken === 'string' && equal(headerToken, token);
    const byCookie = !byHeader && cookie !== null && equal(cookie, session);
    if (!byHeader && !byCookie) return send(res, 401, 'unauthorized');
    // A cookie-only write must come from the page itself.
    if (byCookie && req.method !== 'GET' && origin === undefined) return send(res, 403, 'origin required');

    if (url.pathname === '/api/events' && req.method === 'GET') return openStream(req, res);
    if (req.method !== 'POST') return send(res, 405, 'method not allowed');
    if (url.pathname === '/api/session') {
      return send(res, 200, { ok: true }, {
        'set-cookie': sessionCookie });
    }
    const route = routes.get(url.pathname);
    if (!route) return send(res, 404, 'unknown channel');
    let arg;
    try { arg = await readJson(req); } catch (error) { return send(res, error.message === 'TOO_LARGE' ? 413 : 400, 'bad request'); }
    try {
      const value = await route[1](arg ?? undefined);
      send(res, 200, { ok: true, value: value === undefined ? null : value });
    } catch (error) {
      send(res, 200, { ok: false, error: String(error?.message ?? error).slice(0, 200) });
    } finally { last = now(); }
  });

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BODY) { reject(new Error('TOO_LARGE')); req.destroy(); return; }
        chunks.push(chunk);
      });
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try { resolve(text ? JSON.parse(text) : null); } catch { reject(new Error('BAD_JSON')); }
      });
      req.on('error', reject);
    });
  }

  function serveStatic(pathname, res, extra = {}) {
    let relative;
    try { relative = decodeURIComponent(pathname); } catch { return send(res, 400, 'bad path'); }
    if (relative.includes('\0')) return send(res, 400, 'bad path');
    const root = path.resolve(staticDir);
    let file = path.resolve(root, `.${relative}`);
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) return send(res, 404, 'not found');
    try { if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html'); }
    catch { if (path.extname(file)) return send(res, 404, 'not found'); file = path.join(root, 'index.html'); } // client routes fall back to the app
    let bytes;
    try { bytes = fs.readFileSync(file); } catch { return send(res, 404, 'not found'); }
    const immutable = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, { ...SECURITY, 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', ...extra });
    res.end(bytes);
  }

  function openStream(req, res) {
    res.writeHead(200, { ...SECURITY, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': open\n\n');
    streams.add(res); onStreams(streams.size);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); streams.delete(res); last = now(); onStreams(streams.size); });
  }

  const timer = setInterval(() => {
    if (streams.size === 0 && now() - last >= idleMs) onIdle();
  }, checkMs);
  timer.unref?.();

  return {
    server,
    streams: () => streams.size,
    emit(event, data) {
      const frame = `event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`;
      for (const res of streams) res.write(frame);
    },
    close() {
      clearInterval(timer);
      for (const res of streams) res.end();
      server.close(); server.closeAllConnections?.();
    },
  };
}
