import assert from 'node:assert/strict'
import test from 'node:test'

const bridge = await import('../renderer/src/bridge.ts')

const capture = {
  available: true,
  writable: true,
  state: 'running',
  recording: true,
  paused: false,
  mediaAdmissionClosed: false,
  session: { locked: false, sleeping: false, connected: true, fresh: true, loggedOut: false },
  sources: [{
    id: '11111111-1111-4111-8111-111111111111', instance: '22222222-2222-4222-8222-222222222222',
    kind: 'window', configured: true, generation: 2, phase: 'recording', recording: true,
    capabilities: ['focused_window'], health: null, contextAvailable: true, lastGap: null,
  }],
  onboarding: [
    { kind: 'screen', readiness: 'ready', canSetup: true, canStart: false, canRestore: false, sourceId: null },
    { kind: 'window', readiness: 'ready', canSetup: false, canStart: false, canRestore: false, sourceId: null },
    { kind: 'idle', readiness: 'ready', canSetup: true, canStart: false, canRestore: false, sourceId: null },
    { kind: 'network', readiness: 'unavailable', canSetup: false, canStart: false, canRestore: false, sourceId: null },
    { kind: 'input', readiness: 'unsupported', canSetup: false, canStart: false, canRestore: false, sourceId: null },
  ],
}

const liveCapture = { ...capture, writable: false }

function preload(overrides = {}) {
  const calls = []
  const value = {
    getState: async () => ({
      state: { active: true, profileId: 'work', startedAt: 1_000, endsAt: 61_000, kills: [] },
      config: { profiles: [{ id: 'work', name: 'Work', emoji: '◎' }], friction: { mode: 'phrase', holdSeconds: 60 } },
      ps: null,
    }),
    start: async (...args) => { calls.push(['start', ...args]); return { ok: true } },
    beginStop: async () => ({ token: 'token-1', phrase: 'stay with the work' }),
    stop: async (...args) => { calls.push(['stop', ...args]); return { ok: true } },
    pass: async value => { calls.push(['pass', value]); return { ok: true } },
    popupDismiss: async () => { calls.push(['dismiss']); },
    onIntervention: listener => {
      value.interventionListener = listener
      return () => { value.interventionListener = null }
    },
    history: async value => ({ entries: [{ type: 'session', at: 50_000, reason: 'user' }], invalid: 0, value }),
    captureStatus: async () => capture,
    captureStart: async () => ({ ok: true, status: { ...capture, state: 'running' } }),
    captureStop: async () => ({ ok: true, status: { ...capture, state: 'stopped', recording: false } }),
    capturePause: async () => ({ ok: true, status: { ...capture, state: 'paused', recording: false, paused: true } }),
    captureResume: async () => ({ ok: true, status: capture }),
    captureSetupSource: async () => ({ ok: true, status: capture }),
    captureRevokeSource: async () => ({ ok: true, status: capture }),
    activityClassification: async () => ({ pending: 4, failed: 1, abstained: 2, classified: 9, state: 'ready', inFlight: 0, inFlightLimit: 1 }),
    activityRetryClassification: async () => ({ pending: 4, failed: 0, abstained: 2, classified: 9, state: 'ready', inFlight: 0, inFlightLimit: 1 }),
    saveActivityMarkdown: async value => { calls.push(['markdown', value]); return { saved: true } },
    trackerStatus: async () => ({ connected: true }),
    daemonStatus: async () => ({ status: 'active' }),
    restartDaemon: async () => ({ ok: true, out: '', err: null }),
    ...overrides,
  }
  return { value, calls }
}

test('system bridge exposes bounded focus, capture, classification, data and health actions', async () => {
  const { value, calls } = preload()
  const api = bridge.connectSystemBridge(value)
  assert.equal((await api.getFocus()).state.active, true)
  await api.startFocus('work', 1500)
  assert.equal((await api.beginFocusStop()).phrase, 'stay with the work')
  await api.stopFocus('token-1', 'stay with the work', 'Plan changed')
  assert.equal((await api.getHistory(20)).entries.length, 1)
  assert.equal((await api.getCapture()).sources[0].kind, 'window')
  await api.startCapture(); await api.pauseCapture(); await api.resumeCapture(); await api.stopCapture()
  await api.setupCaptureSource('screen'); await api.revokeCaptureSource('window')
  assert.equal((await api.getClassification()).classified, 9)
  assert.equal((await api.retryClassification()).failed, 0)
  assert.deepEqual(await api.exportMarkdown('2026-10-29'), { saved: true })
  assert.deepEqual(await api.getHealth(), { tracker: 'connected', daemon: 'active' })
  assert.deepEqual(await api.restartDaemon(), { ok: true })
  assert.deepEqual(calls.slice(0, 2), [
    ['start', 'work', 1500],
    ['stop', 'token-1', 'stay with the work', 'Plan changed'],
  ])
  assert.equal(calls.at(-1)[0], 'markdown')
  assert.equal(calls.at(-1)[1].to - calls.at(-1)[1].from, 86_400_000)
})

test('system bridge rejects unsafe focus, source and export requests before preload', async () => {
  const api = bridge.connectSystemBridge(preload().value)
  await assert.rejects(api.startFocus('bad\nprofile', 1500), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.startFocus('work', 30), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.stopFocus('', '', 'no'), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.setupCaptureSource('camera'), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.exportMarkdown('2026-02-30'), { code: 'INVALID_REQUEST' })
})

test('system bridge rejects malformed service projections', async () => {
  await assert.rejects(bridge.connectSystemBridge(preload({ captureStatus: async () => ({ available: true }) }).value).getCapture(), {
    code: 'INVALID_PRELOAD_RESPONSE',
  })
  await assert.rejects(bridge.connectSystemBridge(preload({ activityClassification: async () => ({ pending: -1 }) }).value).getClassification(), {
    code: 'INVALID_PRELOAD_RESPONSE',
  })
})

test('system bridge preserves a read-only live-writer capture projection', async () => {
  const api = bridge.connectSystemBridge(preload({ captureStatus: async () => liveCapture }).value)
  assert.equal((await api.getCapture()).writable, false)
})

test('system bridge delivers bounded interventions and grants a five-minute pass', async () => {
  const { value, calls } = preload()
  const api = bridge.connectSystemBridge(value)
  const received = []
  const unsubscribe = api.onIntervention(intervention => received.push(intervention))
  value.interventionListener({
    proc: 'discord', profile: 'Deep Work', until: 2_000,
    mode: 'phrase', holdSeconds: 60,
  })
  assert.deepEqual(received, [{
    proc: 'discord', profile: 'Deep Work', until: 2_000,
    mode: 'phrase', holdSeconds: 60,
  }])
  await api.requestPass('discord', 'token-1', 'stay with the work', 'Need the work channel')
  await api.dismissIntervention()
  unsubscribe()
  assert.deepEqual(calls.slice(-2), [
    ['pass', {
      proc: 'discord', durationSec: 300, reason: 'Need the work channel',
      frictionToken: 'token-1', typedPhrase: 'stay with the work',
    }],
    ['dismiss'],
  ])
  assert.equal(value.interventionListener, null)
})
