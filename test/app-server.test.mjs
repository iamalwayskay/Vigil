import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../app-server/http-server.mjs';
import { readOrCreateToken, sessionValue } from '../app-server/token.mjs';

const TOKEN = 'a'.repeat(64);
const WRONG = 'b'.repeat(64);

async function start(options = {}) {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-app-static-'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Vigil</title><div id="root"></div>');
  const calls = [];
  const handlers = {
    'tw:getState': async arg => { calls.push(['tw:getState', arg]); return { state: { active: false } }; },
    'tw:renderer:day': async arg => { calls.push(['tw:renderer:day', arg]); return { date: arg?.date }; },
    ...(options.handlers ?? {}),
  };
  const app = createAppServer({ handlers, token: TOKEN, staticDir, idleMs: 60_000, ...options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  return { app, port, calls, close: () => { app.close(); fs.rmSync(staticDir, { recursive: true, force: true }); } };
}

function request(port, { method = 'POST', pathname = '/api/getState', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body === undefined ? (method === 'POST' ? 'null' : undefined) : JSON.stringify(body));
  });
}

test('app server: api request without a token is refused with 401', async () => {
  const s = await start();
  try {
    const res = await request(s.port);
    assert.equal(res.status, 401);
    assert.equal(s.calls.length, 0);
  } finally { s.close(); }
});

test('app server: api request with a wrong token is refused with 401', async () => {
  const s = await start();
  try {
    const res = await request(s.port, { headers: { 'x-vigil-token': WRONG } });
    assert.equal(res.status, 401);
    assert.equal(s.calls.length, 0);
  } finally { s.close(); }
});

test('app server: api request from a foreign Origin is refused with 403, even with the token', async () => {
  const s = await start();
  try {
    for (const origin of ['http://evil.example', 'http://127.0.0.1:3000', `http://127.0.0.1:${s.port}.evil.example`, 'null']) {
      const res = await request(s.port, { headers: { 'x-vigil-token': TOKEN, origin } });
      assert.equal(res.status, 403, origin);
    }
    assert.equal(s.calls.length, 0);
  } finally { s.close(); }
});

test('app server: a Host other than 127.0.0.1 or localhost on its port is refused with 403', async () => {
  const s = await start();
  try {
    for (const host of ['evil.example', `evil.example:${s.port}`, '127.0.0.1', `127.0.0.1:${s.port + 1}`, `0.0.0.0:${s.port}`]) {
      const api = await request(s.port, { headers: { host, 'x-vigil-token': TOKEN } });
      assert.equal(api.status, 403, host);
      const page = await request(s.port, { method: 'GET', pathname: '/', headers: { host } });
      assert.equal(page.status, 403, `page ${host}`);
    }
    assert.equal(s.calls.length, 0);
  } finally { s.close(); }
});

test('app server: the token reaches the channel handler with the JSON body as its argument', async () => {
  const s = await start();
  try {
    const res = await request(s.port, { pathname: '/api/renderer/day', body: { date: '2026-11-22' },
      headers: { 'x-vigil-token': TOKEN, origin: `http://127.0.0.1:${s.port}` } });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, value: { date: '2026-11-22' } });
    assert.deepEqual(s.calls, [['tw:renderer:day', { date: '2026-11-22' }]]);
    const local = await request(s.port, { headers: { host: `localhost:${s.port}`, 'x-vigil-token': TOKEN } });
    assert.equal(local.status, 200);
    const unknown = await request(s.port, { pathname: '/api/nope', headers: { 'x-vigil-token': TOKEN } });
    assert.equal(unknown.status, 404);
  } finally { s.close(); }
});

test('app server: the session cookie is HttpOnly SameSite=Strict, is not the raw token, and works from the page', async () => {
  const s = await start();
  try {
    const origin = `http://127.0.0.1:${s.port}`;
    const session = await request(s.port, { pathname: '/api/session', headers: { 'x-vigil-token': TOKEN, origin } });
    assert.equal(session.status, 200);
    const cookie = String(session.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.equal(cookie.includes(TOKEN), false);
    const pair = cookie.split(';')[0];
    assert.equal(pair.split('=')[1], sessionValue(TOKEN));
    const ok = await request(s.port, { headers: { cookie: pair, origin, 'sec-fetch-site': 'same-origin' } });
    assert.equal(ok.status, 200);
    const forged = await request(s.port, { headers: { cookie: `vigil_session=${sessionValue(WRONG)}`, origin } });
    assert.equal(forged.status, 401);
  } finally { s.close(); }
});

test('app server: a cookie-only POST without the exact page Origin is refused', async () => {
  const s = await start();
  try {
    const pair = `vigil_session=${sessionValue(TOKEN)}`;
    assert.equal((await request(s.port, { headers: { cookie: pair } })).status, 403);
    assert.equal((await request(s.port, { headers: { cookie: pair, origin: 'http://127.0.0.1:8384' } })).status, 403);
    assert.equal((await request(s.port, { headers: { cookie: pair, origin: `http://127.0.0.1:${s.port}`, 'sec-fetch-site': 'same-site' } })).status, 403);
    assert.equal(s.calls.length, 0);
  } finally { s.close(); }
});

test('app server: serves the renderer page without a token, with no-referrer and frame denial', async () => {
  const s = await start();
  try {
    const res = await request(s.port, { method: 'GET', pathname: '/' });
    assert.equal(res.status, 200);
    assert.match(res.body, /id="root"/);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.match(String(res.headers['content-security-policy']), /frame-ancestors 'none'/);
    assert.equal((await request(s.port, { method: 'GET', pathname: '/../package.json' })).status === 200, false);
  } finally { s.close(); }
});

test('app server: exits through onIdle after the idle period with no requests and no event stream', async () => {
  let idle = 0;
  const s = await start({ idleMs: 150, checkMs: 25, onIdle: () => { idle += 1; } });
  try {
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.ok(idle >= 1, 'onIdle was not called');
  } finally { s.close(); }
});

test('app server: an open event stream keeps it alive and receives pushed events', async () => {
  let idle = 0;
  const s = await start({ idleMs: 150, checkMs: 25, onIdle: () => { idle += 1; } });
  const received = [];
  const req = http.request({ host: '127.0.0.1', port: s.port, method: 'GET', path: '/api/events',
    headers: { host: `127.0.0.1:${s.port}`, 'x-vigil-token': TOKEN, accept: 'text/event-stream' } });
  try {
    const res = await new Promise((resolve, reject) => { req.on('response', resolve); req.on('error', reject); req.end(); });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /text\/event-stream/);
    res.on('data', chunk => received.push(chunk.toString()));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(s.app.streams(), 1);
    s.app.emit('tw:intervention', { proc: 'steam' });
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(idle, 0, 'idle exit while a stream was open');
    assert.match(received.join(''), /event: tw:intervention\ndata: \{"proc":"steam"\}\n\n/);
  } finally { req.destroy(); s.close(); }
});

test('app server: the token file is created once with mode 0600 and reused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-app-token-'));
  try {
    const file = path.join(dir, 'vigil', 'app-token');
    const first = readOrCreateToken(file);
    assert.match(first, /^[a-f0-9]{64}$/);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(readOrCreateToken(file), first);
    assert.notEqual(sessionValue(first), first);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('app server: the release launcher opens the fixed loopback address with the token only in the fragment', async () => {
  const { appUrl } = await import('../app-server/open.mjs');
  assert.equal(appUrl('f'.repeat(64)), `http://vigil.localhost:5610/#token=${'f'.repeat(64)}`);
  assert.equal(appUrl('f'.repeat(64), true), `http://vigil.localhost:5610/#intervention&token=${'f'.repeat(64)}`);
});

test('app server: a typed address or bookmark gets the session cookie; a link from another site does not', async () => {
  const s = await start();
  try {
    const typed = await request(s.port, { method: 'GET', pathname: '/', headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' } });
    assert.match(String(typed.headers['set-cookie']), /vigil_session=.*HttpOnly.*SameSite=Strict/);
    const cookie = String(typed.headers['set-cookie']).split(';')[0];
    const api = await request(s.port, { headers: { cookie, origin: `http://127.0.0.1:${s.port}` }, body: '{}' });
    assert.notEqual(api.status, 401);
    const linked = await request(s.port, { method: 'GET', pathname: '/', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } });
    assert.equal(linked.headers['set-cookie'], undefined);
    const plain = await request(s.port, { method: 'GET', pathname: '/' });
    assert.equal(plain.headers['set-cookie'], undefined);
  } finally { s.close(); }
});

test('app server: the fixed name address vigil.localhost is accepted, gets the typed-navigation cookie, and foreign hosts stay refused', async () => {
  const s = await start();
  try {
    const host = `vigil.localhost:${s.port}`;
    const typed = await request(s.port, { method: 'GET', pathname: '/', headers: { host, 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' } });
    assert.equal(typed.status, 200);
    assert.match(String(typed.headers['set-cookie']), /vigil_session=.*HttpOnly.*SameSite=Strict/);
    const cookie = String(typed.headers['set-cookie']).split(';')[0];
    const api = await request(s.port, { headers: { host, cookie, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }, body: '{}' });
    assert.notEqual(api.status, 401);
    assert.notEqual(api.status, 403);
    const mixed = await request(s.port, { headers: { host, cookie, origin: `http://127.0.0.1:${s.port}` }, body: '{}' });
    assert.equal(mixed.status, 403);
    for (const bad of [`evil.localhost:${s.port}`, `vigil.localhost.evil.com:${s.port}`, `vigil.localhost:${s.port + 1}`, 'vigil.localhost']) {
      const res = await request(s.port, { headers: { host: bad, 'x-vigil-token': TOKEN } });
      assert.equal(res.status, 403, bad);
    }
    const evil = await request(s.port, { headers: { host, 'x-vigil-token': TOKEN, origin: 'http://evil.example' } });
    assert.equal(evil.status, 403);
  } finally { s.close(); }
});

test('app server: attribution mutations require authentication and preserve typed JSON', async () => {
  const calls = [];
  const s = await start({ handlers: {
    'tw:models:save-config': async value => { calls.push(value); return { mode: value.mode, has_api_key: true }; },
    'tw:rules:save': async value => { calls.push(value); return value; },
  } });
  try {
    const config = { mode: 'api', api_key: 'test-only' };
    assert.equal((await request(s.port, { pathname: '/api/models/save-config', body: config })).status, 401);
    assert.equal(calls.length, 0);
    const headers = { 'x-vigil-token': TOKEN, origin: `http://127.0.0.1:${s.port}` };
    const answer = await request(s.port, { pathname: '/api/models/save-config', headers, body: config });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.includes('test-only'), false);
    assert.deepEqual(calls[0], config);
    const rules = [{ priority: 100, match_app: 'Code', category: ['focused_work'] }];
    const saved = await request(s.port, { pathname: '/api/rules/save', headers, body: rules });
    assert.equal(saved.status, 200);
    assert.deepEqual(JSON.parse(saved.body).value, rules);
  } finally { s.close(); }
});
