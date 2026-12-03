import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveContextStatus, unavailableCaptureStatus } from '../app-server/live-context-status.mjs';

const now = () => new Date(2026, 11, 2, 12).getTime();
const stats = { pending: 3, failed: 1, abstained: 2, classified: 10, failedAttempts: 1,
  failureCountAvailable: true, failureTrackingSince: '2026-12-01T00:00:00Z' };
test('tracker status reports only explicit source recording observations', async () => {
  const client = { status: async () => ({ available: true, collector: 'native', sources: {
    screen: { recording: true }, window: true, idle: true, browser: false, input: { recording: false },
  } }) };
  const result = await createLiveContextStatus({ trackerClient: client }).capture();
  assert.equal(result.state, 'running');
  assert.deepEqual(result.sources.filter(s => s.recording).map(s => s.kind), ['screen', 'window', 'idle']);
  assert.equal(result.writable, false);
});
test('tracker status preserves explicit browser standby and unconfigured states', async () => {
  const client = { status: async () => ({ available: true, collector: 'native', sources: {
    screen: true, window: true, idle: true, input: true,
    browser: { recording: false, configured: true, phase: 'recording', health: 'standby' },
  } }) };
  const result = await createLiveContextStatus({ trackerClient: client }).capture();
  const browser = result.sources.find(s => s.kind === 'network');
  assert.equal(browser.recording, false);
  assert.equal(browser.configured, true);
  assert.equal(browser.phase, 'recording');
  assert.equal(browser.health, 'standby');
  assert.equal(browser.contextAvailable, true);
});
test('unreachable and malformed status never reports recording', async () => {
  for (const status of [async () => { throw Error('offline'); }, async () => null,
    async () => ({ available: false, sources: {} }), async () => ({ available: true, sources: [] })]) {
    assert.deepEqual(await createLiveContextStatus({ trackerClient: { status } }).capture(), unavailableCaptureStatus());
  }
  const stale = await createLiveContextStatus({ trackerClient: {
    status: async () => ({ available: true, sources: {} }),
  } }).capture();
  assert.equal(stale.recording, false);
  assert.equal(stale.state, 'degraded');
});
test('classification reads durable counts and only the Vigil classifier unit', async () => {
  const calls = [];
  const serviceCalls = [];
  const status = createLiveContextStatus({ now,
    trackerClient: { request: async (...args) => { calls.push(args); return stats; } },
    serviceStatus: async unit => { serviceCalls.push(unit); return 'activating'; },
  });
  assert.deepEqual(await status.classification(), { ...stats, state: 'running', inFlight: 1, inFlightLimit: 1 });
  assert.deepEqual(serviceCalls, ['vigil-classifier.service']);
  const url = new URL(calls[0][1], 'http://localhost');
  assert.equal(url.pathname, '/api/classification');
  assert.equal(new Date(url.searchParams.get('start')).getHours(), 0);
  assert.equal(new Date(url.searchParams.get('end')).getDate(), 3);
});
test('classification retry clears tracker failures before callers launch the worker', async () => {
  const calls = [];
  const status = createLiveContextStatus({ now, trackerClient: {
    request: async (...args) => { calls.push(args); return { cleared: 3 }; },
  } });
  assert.deepEqual(await status.retryClassification(), { cleared: 3 });
  assert.deepEqual(calls[0].slice(0, 2), ['POST', '/api/classification/retry']);
  assert.ok(calls[0][2].start && calls[0][2].end);
});
test('invalid classification counts and retry responses fail closed', async () => {
  const status = createLiveContextStatus({ trackerClient: { request: async () => ({ pending: -1 }) } });
  await assert.rejects(status.classification(), /LIVE_CONTEXT_UNAVAILABLE/);
  await assert.rejects(status.retryClassification(), /LIVE_CONTEXT_UNAVAILABLE/);
});
