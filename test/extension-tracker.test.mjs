import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeTab } from '../extension/src/shared/privacy.mjs';
import { createTracker, TRACKER_ALARM } from '../extension/src/shared/tracker.mjs';
import { createBlocker } from '../extension/src/shared/blocker.mjs';
import { createApi } from '../extension/src/shared/browser-api.mjs';
import { DEFAULTS, normalizeSettings, requestServer } from '../extension/src/shared/storage.mjs';
const tick = () => new Promise((resolve) => setImmediate(resolve));
function event() { const listeners = new Set(); return { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f), fire: (...args) => { for (const f of listeners) f(...args); }, size: () => listeners.size }; }
function fixture() {
  const calls = [], requests = [], alarms = new Map(), stored = {}, rules = [];
  const state = { time: 10000, window: { id: 1, focused: true, incognito: false }, tab: { id: 2, windowId: 1, active: true, url: 'https://user:secret@example.com/page?q=secret#secret', title: 'Page', audible: true }, settings: { ...DEFAULTS, token: 'test-token' }, response: { ok: true, json: async () => ({ policy: { active: false } }) } };
  const raw = { tabs: { onActivated: event(), onUpdated: event() }, windows: { onFocusChanged: event(), WINDOW_ID_NONE: -1 }, alarms: { onAlarm: event() }, runtime: { getURL: (p) => `chrome-extension://id/${p}`, connectNative: () => { throw new Error('not installed'); } } };
  const api = { raw, call: async (ns, method, ...args) => {
    calls.push([ns, method, ...args]);
    if (ns === 'windows') return { ...state.window };
    if (ns === 'tabs' && method === 'query') return [{ ...state.tab }];
    if (ns === 'alarms' && method === 'create') alarms.set(args[0], args[1]);
    if (ns === 'alarms' && method === 'clear') alarms.delete(args[0]);
    if (ns === 'storage.local' && method === 'get') return { ...stored };
    if (ns === 'storage.local' && method === 'set') Object.assign(stored, args[0]);
    if (ns === 'declarativeNetRequest' && method === 'getDynamicRules') return [...rules];
    if (ns === 'declarativeNetRequest' && method === 'updateDynamicRules') rules.splice(0, rules.length, ...args[0].addRules);
  } };
  const fetchFn = async (url, options) => { requests.push({ url, options }); if (state.fetch) return state.fetch(url, options); return state.response; };
  return { api, state, calls, requests, alarms, stored, rules, fetchFn, tracker: createTracker({ api, getSettings: () => state.settings, now: () => state.time, fetchFn }) };
}
test('privacy drops private and every non-web scheme', () => {
  assert.equal(sanitizeTab({ incognito: true, url: 'https://example.com' }), null);
  for (const url of ['chrome://settings', 'about:blank', 'file:///secret', 'moz-extension://id', 'safari-web-extension://id', 'edge://settings', 'data:text/plain,secret', 'invalid']) assert.equal(sanitizeTab({ url }), null);
});
test('privacy strips credentials, query, fragment; domain-only strips title and path', () => {
  const tab = { url: 'https://user:pass@EXAMPLE.com/private?token=abc#secret', title: 'Private document', audible: true };
  assert.deepEqual(sanitizeTab(tab), { url: 'https://example.com/private', title: 'Private document', audible: true, incognito: false });
  assert.deepEqual(sanitizeTab(tab, { privacyMode: 'domain_only' }), { url: 'https://example.com/', title: 'example.com', audible: true, incognito: false });
});
test('ignored domain exact/subdomain boundaries', () => {
  const settings = { ignoredDomains: [' EXAMPLE.com '] };
  for (const url of ['https://example.com', 'https://mail.example.com']) assert.equal(sanitizeTab({ url }, settings), null);
  assert.ok(sanitizeTab({ url: 'https://notexample.com' }, settings));
});
test('settings restrict token destinations to loopback and validate values', () => {
  assert.equal(normalizeSettings().serverUrl, DEFAULTS.serverUrl);
  for (const serverUrl of ['https://evil.test', 'http://127.0.0.1.evil.test', 'http://user:pass@localhost', 'http://localhost/path', 'file:///tmp']) assert.throws(() => normalizeSettings({ serverUrl }));
  assert.equal(normalizeSettings({ trackingEnabled: 'yes' }).trackingEnabled, true);
  assert.equal(normalizeSettings({ trackingEnabled: false }).trackingEnabled, false);
});
test('API wrapper supports callback Chrome and Promise browser with one invocation', async () => {
  let count = 0;
  const callback = createApi({ tabs: { query: (_q, cb) => { count++; cb([1]); } }, runtime: {} }, false);
  assert.deepEqual(await callback.call('tabs', 'query', {}), [1]);
  const promise = createApi({ tabs: { query: async () => { count++; return [2]; } } }, true);
  assert.deepEqual(await promise.call('tabs', 'query', {}), [2]); assert.equal(count, 2);
  await assert.rejects(createApi({ runtime: { lastError: { message: 'closed' } }, tabs: { query: (_q, cb) => cb() } }, false).call('tabs', 'query', {}), /closed/);
});
test('heartbeat sends the specified authenticated sanitized body and rejects redirects', async () => {
  const f = fixture(); await f.tracker.start();
  assert.equal(f.requests.length, 1);
  const request = f.requests[0]; assert.equal(request.url, 'http://127.0.0.1:5609/api/browser/heartbeat');
  assert.equal(request.options.headers['X-Vigil-Token'], 'test-token'); assert.equal(request.options.redirect, 'error');
  assert.deepEqual(JSON.parse(request.options.body), { browser: 'Chromium', url: 'https://example.com/page', title: 'Page', audible: true, incognito: false, timestampMs: 10000, pulsetimeSec: 30 });
  assert.equal(f.alarms.get(TRACKER_ALARM).periodInMinutes, 1 / 3); await f.tracker.stop();
});
test('identical bursts deduplicate but alarm sends a later pulse', async () => {
  const f = fixture(); await f.tracker.start(); await f.tracker.refresh(); assert.equal(f.requests.length, 1);
  f.api.raw.tabs.onUpdated.fire(2, { status: 'complete' }, f.state.tab); await tick(); assert.equal(f.requests.length, 1);
  f.state.time += 20000; f.api.raw.alarms.onAlarm.fire({ name: TRACKER_ALARM }); await tick(); assert.equal(f.requests.length, 2);
  await f.tracker.stop();
});
test('unfocused, private and disabled tracking remove keepalive and send nothing', async () => {
  for (const kind of ['unfocused', 'private-window', 'private-tab', 'disabled', 'ignored']) {
    const f = fixture();
    if (kind === 'unfocused') f.state.window.focused = false;
    if (kind === 'private-window') f.state.window.incognito = true;
    if (kind === 'private-tab') f.state.tab.incognito = true;
    if (kind === 'disabled') f.state.settings.trackingEnabled = false;
    if (kind === 'ignored') f.state.settings.ignoredDomains = ['example.com'];
    await f.tracker.start(); assert.equal(f.requests.length, 0, kind);
    if (['unfocused', 'private-window', 'disabled'].includes(kind)) assert.equal(f.alarms.size, 0);
    await f.tracker.stop();
  }
});
test('WINDOW_ID_NONE aborts in-flight requests and clears alarms', async () => {
  const f = fixture(); await f.tracker.start(); f.state.time += 2000;
  let aborted = false;
  f.state.fetch = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(new Error('abort')); }));
  const pending = f.tracker.refresh(); await tick(); f.api.raw.windows.onFocusChanged.fire(-1); await pending;
  assert.equal(aborted, true); assert.equal(f.alarms.size, 0); assert.equal(f.tracker.getStatus().domain, null); await f.tracker.stop();
});
test('connection backoff is bounded and recovers without overlapping requests', async () => {
  const f = fixture(); f.state.response = { ok: false, status: 503 }; await f.tracker.start();
  for (let i = 0; i < 50; i++) await f.tracker.refresh(); assert.equal(f.requests.length, 1);
  f.state.time += 5000; await f.tracker.refresh(); assert.equal(f.requests.length, 2);
  f.state.response = { ok: true }; f.state.time += 10000; await f.tracker.refresh(); assert.equal(f.tracker.getStatus().connection, 'Connected');
  await f.tracker.stop(); assert.equal(f.api.raw.tabs.onActivated.size(), 0);
});
test('no-token requests never call fetch', async () => {
  let calls = 0; await assert.rejects(requestServer(DEFAULTS, '/api/browser/policy', { fetchFn: async () => { calls++; } }), /Pairing/); assert.equal(calls, 0);
});
test('HTTP blocker installs rules, sweeps violating tabs and preserves rules on outage', async () => {
  const f = fixture(); f.state.response = { ok: true, json: async () => ({ policy: { active: true, mode: 'block', sites: ['example.com'] } }) };
  const blocker = createBlocker({ api: f.api, getSettings: () => f.state.settings, fetchFn: f.fetchFn, now: () => f.state.time });
  await blocker.start(); assert.equal(f.rules.length, 1);
  assert.ok(f.calls.some(([ns, method, id, value]) => ns === 'tabs' && method === 'update' && id === 2 && value.url === 'chrome-extension://id/blocked.html'));
  f.state.response = { ok: false }; await blocker.sync(); assert.equal(f.rules.length, 1);
  await blocker.applyPolicy({ active: false }); assert.equal(f.rules.length, 0); await blocker.stop();
});
test('native policy and pairing work, malformed policy does not clear last rules', async () => {
  const f = fixture(), port = { onMessage: event(), onDisconnect: event(), disconnect() {} }; const tokens = [], hosts = [];
  f.api.raw.runtime.connectNative = (host) => { hosts.push(host); return port; };
  const blocker = createBlocker({ api: f.api, getSettings: () => f.state.settings, fetchFn: f.fetchFn, onToken: async (token) => tokens.push(token), now: () => f.state.time });
  await blocker.start(); port.onMessage.fire({ policy: { active: true, mode: 'allow', sites: [] }, token: 'new-test-token' }); await tick();
  assert.equal(hosts[0], 'com.vigil.bridge'); assert.deepEqual(tokens, ['new-test-token']); assert.equal(f.rules.length, 2);
  await assert.rejects(blocker.applyPolicy({ active: true })); assert.equal(f.rules.length, 2); await blocker.stop();
});
test('a burst while sending coalesces into one latest sample and never overlaps fetches', async () => {
  const f = fixture(); await f.tracker.start(); f.state.time += 2000;
  let active = 0, maxActive = 0, finish;
  f.state.fetch = (_url, { signal }) => new Promise((resolve, reject) => {
    active++; maxActive = Math.max(maxActive, active);
    finish = () => { active--; resolve({ ok: true }); };
    signal.addEventListener('abort', () => { active--; reject(new Error('abort')); }, { once: true });
  });
  const first = f.tracker.refresh(); await tick();
  f.state.tab.title = 'Latest';
  for (let i = 0; i < 100; i++) void f.tracker.refresh();
  await tick(); finish(); await first;
  assert.equal(maxActive, 1); assert.equal(f.requests.length, 3);
  assert.equal(JSON.parse(f.requests.at(-1).options.body).title, 'Latest'); await f.tracker.stop();
});
test('Safari uses HTTP directly without attempting a desktop native messaging host', async () => {
  const f = fixture(); let nativeCalls = 0;
  f.api.raw.runtime.connectNative = () => { nativeCalls++; throw new Error(); };
  const blocker = createBlocker({ api: f.api, engine: 'safari', getSettings: () => f.state.settings, fetchFn: f.fetchFn });
  await blocker.start(); assert.equal(nativeCalls, 0); assert.equal(blocker.getStatus().connection, 'Connected'); await blocker.stop();
});
test('legacy native host fallback is bounded and retries after disconnect', async () => {
  const f = fixture(), hosts = [], ports = [];
  f.api.raw.runtime.connectNative = (host) => { hosts.push(host); const port = { onMessage: event(), onDisconnect: event(), disconnect() {} }; ports.push(port); return port; };
  const blocker = createBlocker({ api: f.api, getSettings: () => f.state.settings, fetchFn: f.fetchFn, now: () => f.state.time });
  await blocker.start(); ports[0].onDisconnect.fire(); await tick();
  await blocker.sync(); assert.equal(hosts.length, 1);
  f.state.time += 60000; await blocker.sync(); assert.deepEqual(hosts, ['com.vigil.bridge', 'com.timewatcher.bridge']); await blocker.stop();
});
