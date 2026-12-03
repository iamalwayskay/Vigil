import { sanitizeTab } from './privacy.mjs';
import { requestServer } from './storage.mjs';
export const TRACKER_ALARM = 'vigil-heartbeat';
export const HEARTBEAT_SECONDS = 20;
export function createTracker({ api, getSettings, browserName = 'Chromium', fetchFn = globalThis.fetch, now = Date.now }) {
  let running = false, pending = false, stopped = false, revision = 0, alarm = false;
  let lastKey = '', lastSent = -Infinity, failures = 0, retryAt = 0, controller;
  let status = { connection: 'Not checked', domain: null, tracking: false };
  const listeners = [];
  const listen = (event, fn) => { event.addListener(fn); listeners.push(() => event.removeListener(fn)); };
  async function setAlarm(enabled) {
    if (enabled === alarm) return;
    alarm = enabled;
    if (enabled) {
      // Browsers may clamp this to their platform floor (Chrome 121+: 30s).
      await api.call('alarms', 'create', TRACKER_ALARM, { periodInMinutes: HEARTBEAT_SECONDS / 60 });
    } else await api.call('alarms', 'clear', TRACKER_ALARM);
  }
  async function sample(version) {
    const settings = getSettings();
    const win = await api.call('windows', 'getLastFocused');
    if (version !== revision || stopped) return;
    const eligible = settings.trackingEnabled && win?.focused === true && win.incognito !== true;
    await setAlarm(eligible);
    if (!eligible) { status = { ...status, domain: null, tracking: false }; lastKey = ''; return; }
    const [tab] = await api.call('tabs', 'query', { active: true, windowId: win.id });
    if (version !== revision || stopped) return;
    const clean = sanitizeTab(tab, settings);
    status = { ...status, domain: clean ? new URL(clean.url).hostname : null, tracking: false };
    if (!clean) { lastKey = ''; return; }
    if (!settings.token) { status.connection = 'Pairing required'; return; }
    const key = JSON.stringify(clean);
    const timestamp = now();
    if (key === lastKey && timestamp - lastSent < 1000) { status.tracking = true; return; }
    if (timestamp < retryAt) return;
    controller = new AbortController();
    try {
      await requestServer(settings, '/api/browser/heartbeat', { fetchFn, signal: controller.signal,
        body: { browser: settings.browserName || browserName, ...clean, timestampMs: timestamp, pulsetimeSec: 30 } });
      if (version !== revision || stopped) return;
      lastKey = key; lastSent = timestamp; failures = 0; retryAt = 0;
      status = { ...status, connection: 'Connected', tracking: true };
    } catch (error) {
      if (version !== revision || stopped) return;
      retryAt = now() + Math.min(300000, 5000 * 2 ** Math.min(failures++, 6));
      status = { ...status, connection: error.message === 'Pairing rejected' ? error.message : 'Vigil unavailable', tracking: false };
    } finally { controller = null; }
  }
  async function refresh() {
    revision++; pending = true; controller?.abort();
    if (running || stopped) return;
    running = true;
    try {
      while (pending && !stopped) {
        pending = false;
        try { await sample(revision); } catch { status = { connection: 'Browser unavailable', domain: null, tracking: false }; }
      }
    } finally { running = false; }
  }
  function handleFocusChanged(id) {
    if (id === (api.raw.windows.WINDOW_ID_NONE ?? -1)) {
      revision++; controller?.abort(); status = { ...status, domain: null, tracking: false };
      void setAlarm(false).catch(() => {});
    } else void refresh();
  }
  function handleTabUpdated(_id, change, tab) {
    if (tab?.active && ['url', 'title', 'audible'].some((key) => Object.hasOwn(change, key))) void refresh();
  }
  return {
    getStatus: () => ({ ...status }),
    refresh,
    handleFocusChanged,
    handleTabUpdated,
    async settingsChanged() { retryAt = 0; lastKey = ''; return refresh(); },
    async start({ registerListeners = true } = {}) {
      if (registerListeners) {
        listen(api.raw.tabs.onActivated, () => void refresh());
        listen(api.raw.tabs.onUpdated, handleTabUpdated);
        listen(api.raw.windows.onFocusChanged, handleFocusChanged);
        listen(api.raw.alarms.onAlarm, (event) => { if (event.name === TRACKER_ALARM) void refresh(); });
      }
      // Clear an alarm left behind by a terminated worker before restoring from real focus.
      await api.call('alarms', 'clear', TRACKER_ALARM);
      await refresh();
    },
    async stop() { stopped = true; revision++; controller?.abort(); listeners.forEach((remove) => remove()); await setAlarm(false); },
  };
}
