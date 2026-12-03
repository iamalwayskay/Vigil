import { TrackerClient } from './tracker-client.mjs';

const KINDS = ['screen', 'window', 'idle', 'network', 'input'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export class LiveContextStatusError extends Error {
  constructor() { super('LIVE_CONTEXT_UNAVAILABLE'); this.name = 'LiveContextStatusError'; }
}
export function unavailableCaptureStatus() {
  return { available: false, writable: false, state: 'unavailable', recording: false,
    paused: false, mediaAdmissionClosed: true, sources: [], session: null, onboarding: [] };
}

export function createLiveContextStatus({ trackerClient = new TrackerClient(),
  serviceStatus = async () => 'unknown', now = Date.now } = {}) {
  const range = () => {
    const start = new Date(now()); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return { start: start.toISOString(), end: end.toISOString() };
  };
  return {
    async capture() {
      try {
        const status = await trackerClient.status();
        if (status?.available !== true || !object(status.sources)) throw new LiveContextStatusError();
        const sources = KINDS.map(kind => {
          const value = status.sources[kind === 'network' ? 'browser' : kind];
          const recording = value === true || (object(value) && value.recording === true);
          const configured = object(value) && typeof value.configured === 'boolean' ? value.configured : true;
          const phase = object(value) && typeof value.phase === 'string'
            ? value.phase : recording ? 'recording' : 'paused';
          const health = object(value) && (typeof value.health === 'string' || value.health === null)
            ? value.health : recording ? 'healthy' : 'stale';
          return { id: `live-${kind}`, kind, configured, recording, phase, capabilities: [],
            health, contextAvailable: recording || health === 'standby', lastGap: null };
        });
        const fresh = ['window', 'idle'].every(kind => sources.find(source => source.kind === kind).recording);
        return { available: true, writable: false, state: fresh ? 'running' : 'degraded',
          recording: sources.some(source => source.recording), paused: false, mediaAdmissionClosed: false,
          sources, session: { connected: true, fresh, locked: null, sleeping: false, loggedOut: false },
          onboarding: KINDS.map(kind => ({ kind, readiness: 'ready', canSetup: false,
            canStart: false, canRestore: false, sourceId: null })) };
      } catch { return unavailableCaptureStatus(); }
    },
    async classification() {
      const stats = await trackerClient.request('GET', `/api/classification?${new URLSearchParams(range())}`, undefined, { maxBytes: 4096 });
      if (!object(stats) || !['pending', 'failed', 'abstained', 'classified', 'failedAttempts']
        .every(key => Number.isSafeInteger(stats[key]) && stats[key] >= 0)) throw new LiveContextStatusError();
      const service = await serviceStatus('vigil-classifier.service');
      const running = service === 'active' || service === 'activating';
      return { ...stats, state: running ? 'running' : 'ready', inFlight: running ? 1 : 0, inFlightLimit: 1 };
    },
    async retryClassification() {
      const result = await trackerClient.request('POST', '/api/classification/retry', range(), { maxBytes: 4096 });
      if (!object(result) || !Number.isSafeInteger(result.cleared) || result.cleared < 0) throw new LiveContextStatusError();
      return result;
    },
  };
}
