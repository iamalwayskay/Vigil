// Controls the retained screenshot/OCR/input writer. The collector's browser,
// foreground-window and presence streams are intentionally outside this scope.
const EDITABLE = new Set(['screen', 'input']);
const MODES = new Set(['running', 'paused', 'stopped']);

function validatePolicy(value) {
  if (!value || !MODES.has(value.mode) || typeof value.screen !== 'boolean' ||
      typeof value.input !== 'boolean' || typeof value.pending !== 'boolean' ||
      value.scope !== 'screenshots_ocr_input' || !value.applied ||
      !MODES.has(value.applied.mode) || typeof value.applied.screen !== 'boolean' ||
      typeof value.applied.input !== 'boolean') throw Error('INVALID_CAPTURE_POLICY');
  return value;
}

export function createTrackerControl({ client, liveStatus }) {
  let tail = Promise.resolve();
  let pending = false;
  const read = async () => validatePolicy(await client.request('GET', '/api/capture-policy'));
  const project = async policy => {
    const live = await liveStatus();
    if (!live.available) return { ...live, writable: true, controlScope: policy.scope, pending: policy.pending };
    const active = policy.applied.mode === 'running';
    const sources = live.sources.map(source => {
      if (!EDITABLE.has(source.kind)) return source;
      const configured = policy[source.kind];
      const enabled = active && policy.applied[source.kind];
      return { ...source, configured, recording: enabled && source.recording,
        phase: enabled ? source.phase : policy.applied.mode === 'paused' ? 'paused' : 'stopped',
        health: enabled ? source.health : 'permission_revoked' };
    });
    return { ...live, writable: true, controlScope: 'screenshots_ocr_input',
      state: policy.pending ? 'pausing' : policy.applied.mode === 'running' ? live.state : policy.applied.mode,
      paused: policy.applied.mode === 'paused', pending: policy.pending,
      // Collector streams can still record while retained media is paused.
      recording: sources.some(source => source.recording),
      mediaAdmissionClosed: !active || !policy.applied.screen,
      sources,
      onboarding: live.onboarding.map(source => ({ ...source,
        readiness: EDITABLE.has(source.kind) ? 'ready' : 'unsupported',
        canSetup: EDITABLE.has(source.kind) && !policy[source.kind],
        canRestore: EDITABLE.has(source.kind) && !policy[source.kind],
        canStart: policy.mode !== 'running' && EDITABLE.has(source.kind) && policy[source.kind],
      })),
    };
  };
  const change = patch => {
    if (pending) return Promise.reject(Error('CAPTURE_CONTROL_BUSY'));
    pending = true;
    const task = tail.then(async () => {
      const before = await read();
      const next = { mode: before.mode, screen: before.screen, input: before.input, ...patch };
      const value = validatePolicy(await client.request('PUT', '/api/capture-policy', next, { maxBytes: 4096 }));
      return { ok: true, status: await project(value) };
    }).finally(() => { pending = false; });
    tail = task.catch(() => {});
    return task;
  };
  const sourceChange = (kind, enabled) => EDITABLE.has(kind)
    ? change({ [kind]: enabled }) : Promise.reject(Error('SOURCE_CONTROL_UNSUPPORTED'));
  return Object.freeze({
    status: async () => project(await read()),
    start: () => change({ mode: 'running' }),
    resume: () => change({ mode: 'running' }),
    pause: () => change({ mode: 'paused' }),
    stop: () => change({ mode: 'stopped' }),
    setup: kind => sourceChange(kind, true),
    revoke: kind => sourceChange(kind, false),
  });
}
