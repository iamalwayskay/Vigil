import { buildRules, normalizePolicy, violates } from './rules.mjs';
import { requestServer } from './storage.mjs';
export const POLICY_ALARM = 'vigil-policy';
export function createBlocker({ api, getSettings, onToken = async () => {}, engine = 'chromium', fetchFn = globalThis.fetch, now = Date.now, legacyFallback = true }) {
  let policy = null, port = null, nativeReady = false, nativeAttempt = 0, retryAt = 0, failures = 0;
  let syncing = false, applying = false, pendingPolicy, stopped = false, connection = 'Not checked';
  let reconnectAt = 0, sweeping = false, sweepAgain = false;
  const listeners = [];
  const listen = (event, fn) => { event.addListener(fn); listeners.push(() => event.removeListener(fn)); };
  async function sweep(current, tabs) {
    if (!current?.active) return;
    if (sweeping) { sweepAgain = true; return; }
    sweeping = true;
    try {
      do {
        sweepAgain = false;
        for (const tab of tabs ?? await api.call('tabs', 'query', {})) {
          if (stopped) return;
          if (tab.incognito || !violates(current, tab.url)) continue;
          // Do not put the original URL (possibly credentials/search secrets) into extension history.
          try { await api.call('tabs', 'update', tab.id, { url: api.raw.runtime.getURL('blocked.html') }); } catch { /* tab closed */ }
        }
        tabs = undefined; current = policy;
      } while (sweepAgain && current?.active && !stopped);
    } finally { sweeping = false; }
  }
  async function applyPolicy(value) {
    pendingPolicy = normalizePolicy(value);
    if (applying) return;
    applying = true;
    try {
      while (pendingPolicy && !stopped) {
        const next = pendingPolicy; pendingPolicy = null;
        if (JSON.stringify(next) === JSON.stringify(policy)) continue;
        const existing = await api.call('declarativeNetRequest', 'getDynamicRules');
        await api.call('declarativeNetRequest', 'updateDynamicRules', {
          removeRuleIds: existing.map((rule) => rule.id), addRules: buildRules(next, engine),
        });
        policy = next;
        await api.call('storage.local', 'set', { policy });
        await sweep(policy);
      }
    } finally { applying = false; }
  }
  function connect() {
    if (stopped || port || now() < reconnectAt || engine === 'safari') return;
    const host = legacyFallback && nativeAttempt % 2 ? 'com.timewatcher.bridge' : 'com.vigil.bridge';
    nativeAttempt++;
    try {
      const current = api.raw.runtime.connectNative(host); port = current;
      current.onMessage.addListener((message) => {
        if (port !== current || stopped) return;
        nativeReady = true; connection = 'Native host';
        if (typeof message?.token === 'string') void onToken(message.token).catch(() => {});
        if (message?.policy) void applyPolicy(message.policy).catch(() => { connection = 'Policy unavailable'; });
      });
      current.onDisconnect.addListener(() => {
        void api.raw.runtime.lastError; // consume optional Chrome error without logging secrets
        if (port !== current) return;
        port = null; nativeReady = false; connection = 'Host disconnected';
        reconnectAt = now() + 60000;
        void sync();
      });
    } catch { port = null; reconnectAt = now() + 60000; }
  }
  async function sync() {
    if (syncing || stopped) return;
    connect();
    if (nativeReady || now() < retryAt) return;
    syncing = true;
    try {
      const response = await requestServer(getSettings(), '/api/browser/policy', { fetchFn });
      const message = await response.json();
      if (!nativeReady && !stopped) await applyPolicy(message.policy ?? message);
      connection = nativeReady ? 'Native host' : 'Connected'; retryAt = 0; failures = 0;
    } catch {
      connection = getSettings().token ? 'Policy unavailable' : 'Pairing required';
      retryAt = now() + Math.min(300000, 5000 * 2 ** Math.min(failures++, 6));
      // Keep the last installed rules through outages. Unknown never means inactive.
    } finally { syncing = false; }
  }
  return {
    getStatus: () => ({ policy, connection }), applyPolicy, sync,
    sweepTab: (tab) => sweep(policy, tab ? [tab] : undefined),
    async settingsChanged() { retryAt = 0; await sync(); },
    async start({ registerListeners = true } = {}) {
      if (registerListeners) {
        listen(api.raw.alarms.onAlarm, (event) => { if (event.name === POLICY_ALARM) void sync(); });
        listen(api.raw.tabs.onUpdated, (_id, change, tab) => { if (change.url) void sweep(policy, [tab]).catch(() => {}); });
        listen(api.raw.tabs.onActivated, () => { void sweep(policy).catch(() => {}); void sync(); });
      }
      const stored = await api.call('storage.local', 'get', 'policy');
      if (stored.policy) { try { await applyPolicy(stored.policy); } catch { connection = 'Policy unavailable'; } }
      await api.call('alarms', 'create', POLICY_ALARM, { periodInMinutes: 0.5 });
      await sync();
    },
    async stop() { stopped = true; listeners.forEach((remove) => remove()); port?.disconnect(); await api.call('alarms', 'clear', POLICY_ALARM); },
  };
}
