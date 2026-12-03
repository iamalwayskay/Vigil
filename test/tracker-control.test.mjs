import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrackerControl } from '../app-server/tracker-control.mjs';

function fixture() {
  let policy = { mode: 'running', screen: true, input: true, pending: false,
    applied: { mode: 'running', screen: true, input: true }, scope: 'screenshots_ocr_input' };
  const calls = [];
  const client = { request: async (method, endpoint, body) => {
    calls.push([method, endpoint, body]);
    if (method === 'PUT') policy = { ...policy, ...body, pending: true };
    return policy;
  } };
  const kinds = ['screen', 'window', 'idle', 'network', 'input'];
  const liveStatus = async () => ({ available: true, writable: false, state: 'running',
    sources: kinds.map(kind => ({ id: `live-${kind}`, kind, configured: true, recording: true, phase: 'recording' })),
    onboarding: kinds.map(kind => ({ kind, canSetup: false, canStart: false, canRestore: false, readiness: 'ready', sourceId: null })),
  });
  return { api: createTrackerControl({ client, liveStatus }), calls,
    apply: () => { policy.applied = { mode: policy.mode, screen: policy.screen, input: policy.input }; policy.pending = false; } };
}

test('tracker controls preserve collector scope and expose supported source permissions', async () => {
  const { api } = fixture();
  const status = await api.status();
  assert.equal(status.writable, true);
  assert.equal(status.controlScope, 'screenshots_ocr_input');
  assert.equal(status.onboarding.find(x => x.kind === 'network').readiness, 'unsupported');
  await assert.rejects(api.revoke('network'), /SOURCE_CONTROL_UNSUPPORTED/);
});

test('source changes are saved pending and acknowledged at the next capture cycle', async () => {
  const { api, apply, calls } = fixture();
  const result = await api.revoke('screen');
  assert.equal(result.status.pending, true);
  assert.equal(result.status.sources.find(x => x.kind === 'screen').recording, true);
  apply();
  const current = await api.status();
  assert.equal(current.sources.find(x => x.kind === 'screen').recording, false);
  assert.equal(current.sources.find(x => x.kind === 'input').recording, true);
  assert.equal(calls.find(x => x[0] === 'PUT')[1], '/api/capture-policy');
});

test('pause controls retained capture and does not falsely mark independent streams stopped', async () => {
  const { api, apply } = fixture();
  await api.pause(); apply();
  const status = await api.status();
  assert.equal(status.paused, true);
  assert.equal(status.sources.find(x => x.kind === 'screen').recording, false);
  assert.equal(status.sources.find(x => x.kind === 'network').recording, true);
  assert.equal(status.recording, true);
});

test('status outages never infer recording from retained evidence', async () => {
  const api = createTrackerControl({
    client: { request: async () => ({mode:'running', screen:true, input:true, pending:false,
      applied:{mode:'running',screen:true,input:true},scope:'screenshots_ocr_input'}) },
    liveStatus: async () => ({ available: false, recording: false, state: 'unavailable', sources: [] }),
  });
  const status = await api.status();
  assert.equal(status.available, false);
  assert.equal(status.recording, false);
  assert.equal(status.state, 'unavailable');
});
