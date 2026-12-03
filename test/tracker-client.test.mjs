import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { TrackerClient } from '../app-server/tracker-client.mjs';
import { tokenPath } from '../app-server/token.mjs';

test('cross-platform tracker defaults and strict environment URL', () => {
  const getuid = process.getuid;
  try {
    process.getuid = () => { throw new Error('getuid called'); };
    for (const platform of ['win32', 'darwin']) {
      const client = new TrackerClient({platform, env: {VIGIL_TRACKER_PORT:'5601'}});
      assert.equal(client.base.href, 'http://127.0.0.1:5601/');
      assert.equal(client.socketPath, null);
    }
    assert.equal(new TrackerClient({platform:'linux', env:{XDG_RUNTIME_DIR:'/tmp/vigil-test'}}).socketPath, '/tmp/vigil-test/vigil/tracker.sock');
    assert.equal(new TrackerClient({env:{VIGIL_TRACKER_URL:'http://127.0.0.1:5602/'}}).base.port, '5602');
    for (const url of ['http://localhost:5600/', 'http://127.0.0.1/', 'http://127.0.0.1:0/', 'http://127.0.0.1:5600/path', 'https://127.0.0.1:5600/']) {
      assert.throws(() => new TrackerClient({env:{VIGIL_TRACKER_URL:url}}), /INVALID_TRACKER_BASE/);
    }
  } finally { process.getuid = getuid; }
});

test('dashboard and MCP default token path uses the home directory or absolute XDG config', () => {
  assert.equal(tokenPath({HOME:'/wrong'}), path.join(os.homedir(), '.config', 'vigil', 'app-token'));
  assert.equal(tokenPath({XDG_CONFIG_HOME:'/tmp/config'}, '/home/test'), path.join('/tmp/config', 'vigil', 'app-token'));
  assert.equal(tokenPath({XDG_CONFIG_HOME:'relative'}, '/home/test'), path.join('/home/test', '.config', 'vigil', 'app-token'));
});

async function fixture(t, route) {
  const server = http.createServer(route);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return new TrackerClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, timeoutMs: 1000 });
}

test('tracker client exposes only bounded localhost day, goals, correction and screenshot operations', async t => {
  const seen = [];
  const client = await fixture(t, (request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      seen.push([request.method, request.url, Buffer.concat(chunks).toString()]);
      if (request.url.startsWith('/screens/')) {
        response.setHeader('content-type', 'image/webp'); response.end(Buffer.from('RIFFxxxxWEBPframe')); return;
      }
      response.setHeader('content-type', 'application/json'); response.end('{}');
    });
  });
  await client.day({ start: 1, end: 2 });
  await client.goals('2026-10-29');
  await client.saveGoals({ day: '2026-10-29', focusTargetMinutes: 480,
    distractionLimitMinutes: 90, focusCategoryKeys: ['focused_work'],
    distractionCategoryKeys: ['distraction'] });
  await client.correct({ date: '2026-10-29', cardId: '1-0', category: 'focused_work', observationIds: [1, 2] });
  assert.equal((await client.screenshot('/screens/frame.webp')).toString(), 'RIFFxxxxWEBPframe');
  assert.deepEqual(seen.map(row => row.slice(0, 2)), [
    ['GET', '/api/day?start=1&end=2'],
    ['GET', '/api/goals?day=2026-10-29'],
    ['PUT', '/api/goals'],
    ['PUT', '/api/corrections'],
    ['GET', '/screens/frame.webp'],
  ]);
});

test('tracker client uses the private Unix socket without a listening TCP port', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-tracker-client-'));
  const socketPath = path.join(root, 'tracker.sock');
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({path: request.url}));
  });
  await new Promise(resolve => server.listen(socketPath, resolve));
  t.after(() => new Promise(resolve => server.close(() => {
    fs.rmSync(root, {recursive: true, force: true});
    resolve();
  })));

  const client = new TrackerClient({socketPath});
  assert.deepEqual(await client.day({start: 1, end: 2}), {path: '/api/day?start=1&end=2'});
});

test('tracker client refuses remote hosts, path traversal and oversized day ranges', async () => {
  assert.throws(() => new TrackerClient({ baseUrl: 'https://example.com' }), /INVALID_TRACKER_BASE/);
  const client = new TrackerClient({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 10 });
  await assert.rejects(client.day({ start: 1, end: 129_600_002 }), /INVALID_REQUEST/);
  await assert.rejects(client.screenshot('/screens/..%2Fsecret.webp'), /INVALID_REQUEST/);
});

test('cold historical day reads have a longer bounded deadline than control reads', async t => {
  const server = http.createServer((request, response) => {
    setTimeout(() => {
      response.setHeader('content-type', 'application/json');
      response.end('{}');
    }, 50);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new TrackerClient({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    timeoutMs: 10,
  });

  await client.day({start: 1, end: 2});
  await assert.rejects(client.goals('2026-10-29'), /TRACKER_TIMEOUT/);
});

test('tracker client status, period and rules use the consolidated API', async t => {
  const calls = [];
  const client = await fixture(t, (request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      calls.push([request.method, request.url, Buffer.concat(chunks).toString()]);
      response.setHeader('content-type', 'application/json'); response.end(request.url === '/api/rules' ? '[]' : '{}');
    });
  });
  await client.status();
  await client.period({ period: 'week', date: '2026-12-02' });
  await client.rules();
  await client.saveRules([]);
  assert.deepEqual(calls, [
    ['GET', '/api/status', ''], ['GET', '/api/period?period=week&date=2026-12-02', ''],
    ['GET', '/api/rules', ''], ['PUT', '/api/rules', '[]'],
  ]);
  await assert.rejects(client.period({ period: 'forever', date: '2026-12-02' }), /INVALID_REQUEST/);
  await assert.rejects(client.period({ period: 'all', date: 'yesterday' }), /INVALID_REQUEST/);
});

const { createFixtureSystem } = await import('../renderer/src/dev/mockBridge.ts');

test('model methods use the frozen routes and never return the write-only key', async t => {
  const fixtures = createFixtureSystem();
  const config = await fixtures.modelsConfig();
  const hardware = await fixtures.modelsHardware();
  const detection = await fixtures.modelsDetect();
  const status = await fixtures.modelsDownloadStatus();
  const seen = [];
  const client = await fixture(t, (request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      seen.push([request.method, request.url, chunks.length ? JSON.parse(Buffer.concat(chunks)) : null]);
      const value = request.url.endsWith('/hardware') ? hardware : request.url.endsWith('/detect') ? detection :
        request.url.endsWith('/download') ? status : { ...config, api_key: 'must-never-reach-the-browser', has_api_key: true };
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(value));
    });
  });
  assert.deepEqual(await client.modelsHardware(), hardware);
  assert.deepEqual(await client.modelsDetect(), detection);
  assert.equal((await client.modelsConfig()).api_key, undefined);
  const saved = await client.modelsSaveConfig({ ...config, api_key: 'test-secret' });
  assert.equal(saved.api_key, undefined);
  assert.equal(saved.has_api_key, true);
  await client.modelsDownload({ provider: 'ollama', model: 'qwen3-vl:4b' });
  await client.modelsDownloadStatus();
  assert.deepEqual(seen.map(([method, route]) => [method, route]), [
    ['GET', '/api/models/hardware'], ['GET', '/api/models/detect'], ['GET', '/api/models/config'],
    ['PUT', '/api/models/config'], ['POST', '/api/models/download'], ['GET', '/api/models/download'],
  ]);
  assert.equal(seen[3][2].api_key, 'test-secret');
  assert.equal(seen[3][2].has_api_key, undefined);
});

test('settings validation rejects malformed requests before transport without echoing secrets', async () => {
  const client = new TrackerClient();
  client.request = () => { throw Error('transport must not run'); };
  const config = await createFixtureSystem().modelsConfig();
  for (const patch of [
    { mode: 'unknown' }, { schedule: { interval_minutes: 0, idle_only: false, quiet_hours: null } },
    { timeout_seconds: Infinity }, { decider_url: 'https://outside.example' },
    { api_url: 'https://secret@provider.example' }, { api_key: 'secret\0value' }, { ocr_command: 'shell string' },
  ]) {
    await assert.rejects(client.modelsSaveConfig({ ...config, ...patch }), error => error.message === 'INVALID_MODEL_SETTINGS');
  }
  await assert.rejects(client.modelsDownload({ provider: 'hf_gguf', model: 'some-model' }), /INVALID_MODEL_SETTINGS/);
  await assert.rejects(client.modelsDownload({ provider: 'ollama', model: '--bad model' }), /INVALID_MODEL_SETTINGS/);
  await assert.rejects(client.saveRules({ rules: [] }), /INVALID_RULES/);
  await assert.rejects(client.saveRules([{ priority: 1, category: [] }]), /INVALID_RULES/);
});

test('model responses are bounded and shape checked', async t => {
  const client = await fixture(t, (_request, response) => response.end(JSON.stringify({ invalid: true })));
  for (const method of ['modelsHardware', 'modelsDetect', 'modelsConfig', 'modelsDownloadStatus']) {
    await assert.rejects(client[method](), /INVALID_MODEL_SETTINGS/);
  }
  client.request = async (_method, _route, _body, limits) => {
    assert.equal(limits.maxBytes, 1024 * 1024);
    assert.ok(limits.timeoutMs <= 10_000);
    return [];
  };
  assert.deepEqual(await client.rules(), []);
});

test('a response that trickles data still hits the total request deadline', async t => {
  const client = await fixture(t, (_request, response) => {
    response.setHeader('content-type', 'application/json');
    const timer = setInterval(() => response.write(' '), 5);
    response.on('close', () => clearInterval(timer));
  });
  client.timeoutMs = 30;
  await assert.rejects(client.modelsConfig(), /TRACKER_TIMEOUT/);
});
