import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ACTION_CLASSES,
  createVigilActionDispatcher,
  normalizeAction,
  validateOwnerOnlyFile,
  validateOwnerOnlySocket,
} from '../daemon/vigil-actions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('shipped guard does not start the historical Vigil management dispatcher', () => {
  const guard = fs.readFileSync(path.join(ROOT, 'daemon/timewatcherd.mjs'), 'utf8');
  assert.doesNotMatch(guard, /createVigilActionDispatcher|actionDispatcher\.run\(|\.pollOnce\(/);
});

function tempFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-actions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const secretPath = path.join(root, 'guard.secret');
  const noncePath = path.join(root, 'nonce');
  const receiptsPath = path.join(root, 'receipts.json');
  fs.writeFileSync(secretPath, '0123456789abcdef0123456789abcdef', { mode: 0o600 });
  return { root, secretPath, noncePath, receiptsPath, socketPath: path.join(root, 'capture.sock') };
}

function action(actionClass, payload, extra = {}) {
  return {
    version: 1,
    id: 'act-0123456789abcdef',
    class: actionClass,
    expiresAt: Date.now() + 60_000,
    authority: 'enforce',
    payload,
    ...extra,
  };
}

function envelope(req, data, { requestId = req.headers['x-request-id'], status = 200, code = 'INVALID_REQUEST' } = {}) {
  const ok = status >= 200 && status < 300;
  return { ok, data: ok ? data : null, error: ok ? null : { code }, requestId };
}

test('normalizer accepts every exact typed action and rejects cross-class or hostile fields', () => {
  const valid = [
    action('focus_start', { profileId: 'deep-work', durationSec: 1800 }),
    action('focus_extend', { durationSec: 600 }),
    action('focus_stop', { reason: 'manual policy' }),
    action('profile_activate', { profileId: 'deep-work', durationSec: 1800 }),
    action('schedule_apply', { scheduleId: 'weekday', profileId: 'deep-work', enabled: true }),
    action('schedule_reschedule', { scheduleId: 'weekday', profileId: 'deep-work', days: [1, 2, 3], start: '09:30', durationMin: 50 }),
    action('domain_block', { profileId: 'deep-work', domain: 'example.com' }),
    action('app_close', { appKey: 'org.mozilla.firefoxdeveloperedition' }),
    action('app_freeze', { appKey: 'org.kde.kate' }),
    action('app_thaw', { appKey: 'org.kde.kate' }),
  ];
  assert.deepEqual(valid.map(row => normalizeAction(row).class), [...ACTION_CLASSES]);

  for (const row of [
    { ...valid[0], shell: 'rm -rf /' },
    { ...valid[0], payload: { ...valid[0].payload, pid: 1 } },
    action('goal_update', { goalId: 'x' }),
    action('domain_block', { profileId: 'deep-work', domain: 'https://example.com/path' }),
    action('app_close', { appKey: '../bin/bash' }),
    action('schedule_apply', { scheduleId: 'weekday', profileId: '', enabled: true }),
  ]) assert.throws(() => normalizeAction(row), /action|field|domain|identity|class/i);
});

test('owner-only secret and socket validation rejects permissive modes and non-sockets', async t => {
  const f = tempFixture(t);
  assert.equal(validateOwnerOnlyFile(f.secretPath).mode, 0o600);
  fs.appendFileSync(f.secretPath, 'x');
  assert.throws(() => validateOwnerOnlyFile(f.secretPath), /exactly 32 bytes/);
  fs.writeFileSync(f.secretPath, '0123456789abcdef0123456789abcdef', { mode: 0o600 });
  fs.chmodSync(f.secretPath, 0o640);
  assert.throws(() => validateOwnerOnlyFile(f.secretPath), /0600/);
  fs.chmodSync(f.secretPath, 0o600);
  const linkedSecret = path.join(f.root, 'linked.secret');
  fs.symlinkSync(f.secretPath, linkedSecret);
  assert.throws(() => validateOwnerOnlyFile(linkedSecret), /secret|symbolic|loop/i);

  fs.writeFileSync(f.socketPath, 'not a socket', { mode: 0o600 });
  assert.throws(() => validateOwnerOnlySocket(f.socketPath), /socket/);
  fs.unlinkSync(f.socketPath);
  const server = http.createServer((_req, res) => res.end('{}'));
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close());
  fs.chmodSync(f.socketPath, 0o600);
  assert.equal(validateOwnerOnlySocket(f.socketPath).mode, 0o600);
  fs.chmodSync(f.socketPath, 0o660);
  assert.throws(() => validateOwnerOnlySocket(f.socketPath), /owner-only/);
});

test('claim ack outcome uses authenticated strictly increasing nonces and executes once', async t => {
  const f = tempFixture(t);
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    seen.push({ path: req.url, body });
    const copy = { ...body }; delete copy.proof;
    const expected = crypto.createHmac('sha256', fs.readFileSync(f.secretPath)).update(JSON.stringify(copy)).digest('hex');
    assert.equal(body.proof, expected);
    res.setHeader('content-type', 'application/json');
    assert.match(req.headers['x-request-id'], /^[0-9a-f-]{36}$/i);
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: action('focus_start', { profileId: 'deep-work', durationSec: 1800 }) })));
    else {
      if (req.url === '/v1/guard/ack') {
        assert.equal(JSON.parse(fs.readFileSync(f.receiptsPath)).receipts['act-0123456789abcdef'].state, 'pre_ack');
      }
      res.end(JSON.stringify(envelope(req, { version: 1, ok: true })));
    }
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close());
  fs.chmodSync(f.socketPath, 0o600);

  let executions = 0;
  const dispatcher = createVigilActionDispatcher({ ...f, dispatcherId: 'vigil-guard',
    executors: { focus_start: async payload => {
      assert.equal(JSON.parse(fs.readFileSync(f.receiptsPath)).receipts['act-0123456789abcdef'].state, 'executing');
      executions += 1; return { profileId: payload.profileId };
    } } });
  assert.deepEqual(await dispatcher.pollOnce(), { status: 'executed', actionId: 'act-0123456789abcdef' });
  assert.equal(executions, 1);
  assert.deepEqual(seen.map(row => row.path), ['/v1/guard/claim', '/v1/guard/ack', '/v1/guard/outcome']);
  const nonces = seen.map(row => BigInt(row.body.nonce));
  assert.ok(nonces[0] < nonces[1] && nonces[1] < nonces[2]);
  assert.equal(JSON.parse(fs.readFileSync(f.receiptsPath)).receipts['act-0123456789abcdef'].state, 'complete');
});

test('pre_ack receipt survives ACK failure and same-action redelivery executes exactly once', async t => {
  const f = tempFixture(t);
  let claimed = action('focus_stop', { reason: 'policy' });
  let ackOk = false;
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: claimed })));
    else if (req.url === '/v1/guard/ack') res.end(JSON.stringify(envelope(req, { version: 1, ok: ackOk })));
    else res.end(JSON.stringify(envelope(req, { version: 1, ok: true })));
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
  let executions = 0;
  const dispatcher = createVigilActionDispatcher({ ...f, enabledClasses: ['focus_stop'],
    executors: { focus_stop: async () => { executions += 1; return {}; } } });
  assert.equal((await dispatcher.pollOnce()).status, 'ack_failed');
  assert.equal(JSON.parse(fs.readFileSync(f.receiptsPath)).receipts[claimed.id].state, 'pre_ack');
  ackOk = true;
  assert.equal((await dispatcher.pollOnce()).status, 'executed');
  assert.equal(executions, 1);
});

for (const invalidation of ['revocation', 'expiry']) {
  test(`server-ACKed pre_ack crash recovery terminally refuses ${invalidation} and advances`, async t => {
    const f = tempFixture(t);
    const recovered = action('app_close', { appKey: 'org.kde.kate' }, {
      id: 'recovered-000001', expiresAt: Date.now() + (invalidation === 'expiry' ? -1000 : 60_000),
    });
    const next = action('app_close', { appKey: 'firefox' }, { id: 'next-action-0001' });
    const queue = [recovered, next];
    const outcomes = [];
    // The service ACK committed, but the guard crashed before persisting executing.
    fs.writeFileSync(f.receiptsPath, JSON.stringify({ version: 1, receipts: {
      [recovered.id]: { state: 'pre_ack', class: recovered.class, recordedAt: Date.now() - 2000,
        expiresAt: recovered.expiresAt,
        fingerprint: crypto.createHash('sha256').update(JSON.stringify(recovered)).digest('hex') },
    } }), { mode: 0o600 });
    const server = http.createServer(async (req, res) => {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/guard/claim') {
        res.end(JSON.stringify(envelope(req, { version: 1, action: queue[0] ?? null })));
      } else if (req.url === '/v1/guard/ack' && body.actionId === recovered.id) {
        res.statusCode = 409;
        res.end(JSON.stringify(envelope(req, null, { status: 409, code: 'REVISION_CONFLICT' })));
      } else {
        if (req.url === '/v1/guard/outcome') {
          assert.equal(body.actionId, queue[0].id);
          outcomes.push(body.outcome);
          queue.shift();
        }
        res.end(JSON.stringify(envelope(req, { version: 1, ok: true })));
      }
    });
    await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
    t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
    const executions = [];
    const dispatcher = createVigilActionDispatcher({ ...f, rateLimitMs: { app_close: 0 },
      executors: { app_close: async payload => executions.push(payload.appKey) } });
    assert.deepEqual(await dispatcher.pollOnce(), { status: 'rejected', actionId: recovered.id });
    assert.deepEqual(executions, []);
    assert.deepEqual(outcomes, [{ status: 'failed', code: invalidation === 'expiry' ? 'expired' : 'executor_refused' }]);
    const receipt = JSON.parse(fs.readFileSync(f.receiptsPath)).receipts[recovered.id];
    assert.equal(receipt.state, 'complete');
    assert.equal(receipt.reported, true);
    assert.deepEqual(await dispatcher.pollOnce(), { status: 'executed', actionId: next.id });
    assert.deepEqual(executions, ['firefox']);
    assert.equal((await dispatcher.pollOnce()).status, 'idle');
  });
}

test('claimed expired disabled and malformed actions are ACKed and receive terminal outcomes', async t => {
  const f = tempFixture(t);
  const queue = [
    action('focus_stop', { reason: 'policy' }, { id: 'expired-00000001', expiresAt: Date.now() - 1 }),
    action('focus_start', { profileId: 'deep-work', durationSec: 300 }, { id: 'disabled-0000001' }),
    { ...action('focus_stop', { reason: 'policy' }, { id: 'malformed-000001' }), unexpected: true },
  ];
  const outcomes = [];
  let acknowledgements = 0;
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: queue.shift() ?? null })));
    else {
      if (req.url === '/v1/guard/ack') acknowledgements += 1;
      if (req.url === '/v1/guard/outcome') outcomes.push(body.outcome);
      res.end(JSON.stringify(envelope(req, { version: 1, ok: true })));
    }
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
  let executions = 0;
  const dispatcher = createVigilActionDispatcher({ ...f, enabledClasses: ['focus_stop'],
    executors: { focus_stop: async () => { executions += 1; } } });
  for (let i = 0; i < 3; i++) assert.equal((await dispatcher.pollOnce()).status, 'rejected');
  assert.equal(acknowledgements, 3);
  assert.deepEqual(outcomes.map(row => row.code), ['expired', 'class_disabled', 'executor_refused']);
  assert.equal(executions, 0);
});

test('pre-effect crash receipt becomes outcome_unknown and duplicate claims never re-execute', async t => {
  const f = tempFixture(t);
  const claimed = action('app_close', { appKey: 'org.kde.kate' });
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    calls.push({ path: req.url, body: JSON.parse(raw) });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: claimed })));
    else res.end(JSON.stringify(envelope(req, { version: 1, ok: true })));
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
  fs.writeFileSync(f.receiptsPath, JSON.stringify({ version: 1, receipts: {
    [claimed.id]: { state: 'executing', class: claimed.class, recordedAt: Date.now() - 1000 },
  } }), { mode: 0o600 });
  let executions = 0;
  const dispatcher = createVigilActionDispatcher({ ...f,
    executors: { app_close: async () => { executions += 1; return {}; } } });
  assert.deepEqual(await dispatcher.pollOnce(), { status: 'outcome_unknown', actionId: claimed.id });
  assert.equal(executions, 0);
  assert.equal(calls.at(-1).path, '/v1/guard/outcome');
  assert.equal(calls.at(-1).body.outcome.status, 'outcome_unknown');
});

test('complete receipt replays its terminal outcome without repeating the effect', async t => {
  const f = tempFixture(t);
  const claimed = action('app_close', { appKey: 'org.kde.kate' }, { expiresAt: Date.now() - 1000 });
  let replay;
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: claimed })));
    else if (req.url === '/v1/guard/ack') { res.statusCode = 409; res.end(JSON.stringify(envelope(req, null, { status: 409, code: 'REVISION_CONFLICT' }))); }
    else { if (req.url === '/v1/guard/outcome') replay = body.outcome; res.end(JSON.stringify(envelope(req, { version: 1, ok: true }))); }
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
  fs.writeFileSync(f.receiptsPath, JSON.stringify({ version: 1, receipts: {
    [claimed.id]: { state: 'complete', class: claimed.class, recordedAt: Date.now() - 1000,
      completedAt: Date.now() - 500, expiresAt: claimed.expiresAt, outcome: { status: 'succeeded' } },
  } }), { mode: 0o600 });
  let executions = 0;
  const dispatcher = createVigilActionDispatcher({ ...f, executors: { app_close: async () => { executions += 1; } } });
  assert.equal((await dispatcher.pollOnce()).status, 'duplicate');
  assert.equal(executions, 0);
  assert.deepEqual(replay, { status: 'succeeded' });
});

test('executor receives only normalized class payload and executor refusal is a terminal outcome', async t => {
  const f = tempFixture(t);
  const claimed = action('domain_block', { profileId: 'deep-work', domain: 'Sub.Example.COM.' });
  let outcome;
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: claimed })));
    else { if (req.url === '/v1/guard/outcome') outcome = body.outcome; res.end(JSON.stringify(envelope(req, { version: 1, ok: true }))); }
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
  const dispatcher = createVigilActionDispatcher({ ...f, executors: {
    domain_block: async payload => { assert.deepEqual(payload, { profileId: 'deep-work', domain: 'sub.example.com' }); throw new Error('profile identity mismatch'); },
  } });
  assert.equal((await dispatcher.pollOnce()).status, 'failed');
  assert.deepEqual(outcome, { status: 'failed', code: 'executor_refused' });
});

test('each action class dispatches only to its matching typed executor', async t => {
  const f = tempFixture(t);
  const queue = [
    action('focus_start', { profileId: 'p', durationSec: 60 }),
    action('focus_extend', { durationSec: 60 }),
    action('focus_stop', { reason: '' }),
    action('profile_activate', { profileId: 'p', durationSec: 60 }),
    action('schedule_apply', { scheduleId: 's', profileId: 'p', enabled: false }),
    action('schedule_reschedule', { scheduleId: 's', profileId: 'p', days: [0], start: '00:00', durationMin: 1 }),
    action('domain_block', { profileId: 'p', domain: 'example.com' }),
    action('app_close', { appKey: 'org.kde.kate' }),
    action('app_freeze', { appKey: 'org.kde.kate' }),
    action('app_thaw', { appKey: 'org.kde.kate' }),
  ].map((row, index) => ({ ...row, id: `action-${String(index).padStart(8, '0')}` }));
  const server = http.createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain */ }
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: queue.shift() ?? null })));
    else res.end(JSON.stringify(envelope(req, { version: 1, ok: true })));
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
  const seen = [];
  const executors = Object.fromEntries(ACTION_CLASSES.map(name => [name, async () => seen.push(name)]));
  const dispatcher = createVigilActionDispatcher({ ...f, executors, rateLimitMs: Object.fromEntries(ACTION_CLASSES.map(name => [name, 0])) });
  for (const _name of ACTION_CLASSES) assert.equal((await dispatcher.pollOnce()).status, 'executed');
  assert.deepEqual(seen, [...ACTION_CLASSES]);
});

test('per-class rate recheck records a terminal refusal without another effect', async t => {
  const f = tempFixture(t);
  const claimed = action('app_close', { appKey: 'org.kde.kate' });
  const server = http.createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain */ }
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/guard/claim') res.end(JSON.stringify(envelope(req, { version: 1, action: claimed })));
    else res.end(JSON.stringify(envelope(req, { version: 1, ok: true })));
  });
  await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
  t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
  fs.writeFileSync(f.receiptsPath, JSON.stringify({ version: 1, receipts: {
    earlier: { state: 'complete', class: 'app_close', completedAt: Date.now(), expiresAt: Date.now() + 60_000, outcome: { status: 'succeeded' } },
  } }), { mode: 0o600 });
  let executions = 0;
  const dispatcher = createVigilActionDispatcher({ ...f, rateLimitMs: { app_close: 60_000 },
    executors: { app_close: async () => { executions += 1; } } });
  assert.equal((await dispatcher.pollOnce()).status, 'rejected');
  assert.equal(executions, 0);
  assert.equal(JSON.parse(fs.readFileSync(f.receiptsPath)).receipts[claimed.id].outcome.code, 'rate_limited');
});

for (const variant of ['mismatched request id', 'non-2xx success body']) {
  test(`capture envelope rejects ${variant} before claiming an action`, async t => {
    const f = tempFixture(t);
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) { /* drain */ }
      res.setHeader('content-type', 'application/json');
      if (variant === 'mismatched request id') {
        res.end(JSON.stringify(envelope(req, { version: 1, action: null }, { requestId: crypto.randomUUID() })));
      } else {
        res.statusCode = 503;
        res.end(JSON.stringify({ ok: true, data: { version: 1, action: null }, error: null, requestId: req.headers['x-request-id'] }));
      }
    });
    await new Promise((resolve, reject) => server.listen(f.socketPath, err => err ? reject(err) : resolve()));
    t.after(() => server.close()); fs.chmodSync(f.socketPath, 0o600);
    const dispatcher = createVigilActionDispatcher({ ...f, executors: {} });
    await assert.rejects(dispatcher.pollOnce(), /response|rejected/i);
    assert.equal(fs.existsSync(f.receiptsPath), false);
  });
}
