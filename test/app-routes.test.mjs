import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CHANNELS, channelPath } from '../shared/app-channels.mjs';
import { createHandlers } from '../app-server/handlers.mjs';

const bridge = await import('../renderer/src/bridge.ts');
const { createHttpTw } = await import('../renderer/src/http-bridge.ts');

const WINDOW_ONLY = new Set(['winMin', 'winToggleMax', 'winClose']);
const source = fs.readFileSync(new URL('../renderer/src/bridge.ts', import.meta.url), 'utf8');
// Every preload method the renderer's bridges call, by `api.x` and by the
// method-name arrays they check with `preload[method]`.
const called = new Set([
  ...[...source.matchAll(/\bapi\.([A-Za-z]+)/g)].map(match => match[1]),
  ...[...source.matchAll(/for \(const method of \[([^\]]+)\]/g)]
    .flatMap(match => [...match[1].matchAll(/'([A-Za-z]+)'/g)].map(name => name[1])),
]);

function fakeFetch(answer = () => null) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, value: answer(url) }) };
  };
  return { fetch, requests };
}

test('routes: the renderer calls at least the known preload methods', () => {
  for (const name of ['readDay', 'correctReview', 'getState', 'saveActivityMarkdown', 'exportPng', 'onIntervention'])
    assert.ok(called.has(name), name);
});

test('routes: every bridge method the renderer calls has a channel and a server route', () => {
  const handlers = createHandlers({ emit() {} });
  const missing = [];
  for (const name of called) {
    if (WINDOW_ONLY.has(name) || name === 'onIntervention') continue;
    const entry = CHANNELS[name];
    if (!entry) { missing.push(`${name}: no channel`); continue; }
    if (typeof handlers[entry[0]] !== 'function') missing.push(`${name}: no route for ${entry[0]}`);
  }
  for (const [name, [channel]] of Object.entries(CHANNELS))
    if (typeof handlers[channel] !== 'function') missing.push(`${name}: no route for ${channel}`);
  assert.deepEqual(missing, []);
});

test('routes: the HTTP bridge offers every method the renderer calls, without window controls', () => {
  const tw = createHttpTw({ token: 't', fetch: fakeFetch().fetch, events: () => () => {} });
  const missing = [...called].filter(name => !WINDOW_ONLY.has(name) && typeof tw[name] !== 'function');
  assert.deepEqual(missing, []);
  for (const name of WINDOW_ONLY) assert.equal(tw[name], undefined, name);
  assert.doesNotThrow(() => bridge.connectRendererBridge(tw));
  assert.doesNotThrow(() => bridge.connectSystemBridge(tw));
  const shell = bridge.connectShellBridge(tw);
  assert.equal(shell.windowControls, false);
});

test('routes: the HTTP bridge posts the shaped body to the channel path with the token', async () => {
  const { fetch, requests } = fakeFetch(() => ({ ok: true }));
  const tw = createHttpTw({ token: 'secret-token', fetch, events: () => () => {} });
  await tw.start('deep', 1500);
  await tw.stop('ft', 'typed words', 'a reason');
  await tw.readDay({ date: '2026-11-22' });
  assert.deepEqual(requests.map(r => r.url), [
    channelPath('tw:start'), channelPath('tw:stop'), channelPath('tw:renderer:day')]);
  assert.deepEqual(requests[0].body, { profileId: 'deep', durationSec: 1500 });
  assert.deepEqual(requests[1].body, { frictionToken: 'ft', typedPhrase: 'typed words', reason: 'a reason' });
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.headers['x-vigil-token'], 'secret-token');
  assert.equal(requests[0].init.credentials, 'same-origin');
});

test('routes: an export answer becomes a browser download and reports saved', async () => {
  const downloads = [];
  const { fetch } = fakeFetch(() => ({ download: { name: 'vigil-day.md', type: 'text/markdown', base64: Buffer.from('# day').toString('base64') } }));
  const tw = createHttpTw({ token: 't', fetch, events: () => () => {}, download: file => downloads.push(file) });
  assert.deepEqual(await tw.saveActivityMarkdown({ from: 1, to: 2 }), { saved: true });
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'vigil-day.md');
  assert.equal(Buffer.from(downloads[0].bytes).toString(), '# day');
});

test('routes: attribution and rule methods serialize through the shared channel table', async () => {
  const { fetch, requests } = fakeFetch(() => null);
  const tw = createHttpTw({ token: null, fetch });
  const calls = [
    ['modelsHardware', 'tw:models:hardware', null], ['modelsDetect', 'tw:models:detect', null],
    ['modelsConfig', 'tw:models:config', null], ['modelsSaveConfig', 'tw:models:save-config', { mode: 'rules_only' }],
    ['modelsDownload', 'tw:models:download', { provider: 'ollama', model: 'qwen3-vl:4b' }],
    ['modelsDownloadStatus', 'tw:models:download-status', null], ['rulesList', 'tw:rules:list', null],
    ['rulesSave', 'tw:rules:save', []],
  ];
  for (const [name, , body] of calls) await tw[name](body);
  assert.deepEqual(requests.map(({ url, body }) => [url, body]), calls.map(([, channel, body]) => [channelPath(channel), body]));
});

test('routes: categories and journal serialize through the shared channel table', async () => {
  const { fetch, requests } = fakeFetch();
  const tw = createHttpTw({ token: null, fetch });
  const calls = [
    ['categoriesList', 'tw:categories:list', null],
    ['categoriesSave', 'tw:categories:save', { categories: [] }],
    ['journalRead', 'tw:journal:read', { day: '2026-12-02' }],
    ['journalSave', 'tw:journal:save', { day: '2026-12-02', mood: null, wins: '', friction: '', tomorrow: '', notes: '' }],
    ['journalList', 'tw:journal:list', { limit: 10, q: 'work' }],
    ['journalTemplatesList', 'tw:journal:templates', null],
    ['journalTemplateSave', 'tw:journal:template-save', { id: 'a', name: 'A', cadence: 'daily', fields: [] }],
    ['journalTemplateDelete', 'tw:journal:template-delete', { id: 'a' }],
    ['journalDelete', 'tw:journal:delete', { day: '2026-12-02', template_id: 'weekly-default' }],
    ['storageInfo', 'tw:storage:info', null],
  ];
  for (const [name, , body] of calls) await tw[name](body);
  assert.deepEqual(requests.map(({ url, body }) => [url, body]), calls.map(([, channel, body]) => [channelPath(channel), body]));
});

test('routes: model reads coalesce and overlapping writes are rejected without merging secrets', async t => {
  const { TrackerClient } = await import('../app-server/tracker-client.mjs');
  let resolveRead; let reads = 0;
  t.mock.method(TrackerClient.prototype, 'modelsHardware', () => { reads++; return new Promise(resolve => { resolveRead = resolve; }); });
  const handlers = createHandlers();
  const first = handlers['tw:models:hardware']();
  const second = handlers['tw:models:hardware']();
  await Promise.resolve();
  assert.equal(reads, 1); resolveRead({ hardware: 'fixture' });
  assert.deepEqual(await first, await second);
  let resolveWrite;
  t.mock.method(TrackerClient.prototype, 'modelsSaveConfig', () => new Promise(resolve => { resolveWrite = resolve; }));
  const write = handlers['tw:models:save-config']({ api_key: 'first-test-key' });
  await assert.rejects(handlers['tw:models:save-config']({ api_key: 'second-test-key' }), /MODEL_SETTINGS_BUSY/);
  resolveWrite({ has_api_key: true });
  assert.deepEqual(await write, { has_api_key: true });
});
