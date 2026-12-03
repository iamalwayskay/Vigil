import { createApi } from './shared/browser-api.mjs';
import { ENGINE } from './shared/engine.mjs';
import { loadSettings, saveSettings, requestServer } from './shared/storage.mjs';
import { createTracker, TRACKER_ALARM } from './shared/tracker.mjs';
import { createBlocker, POLICY_ALARM } from './shared/blocker.mjs';
const api = createApi();
let settings, tracker, blocker;
const getSettings = () => settings;
// Register all MV3 event listeners synchronously at top level so sleeping event pages / service workers always wake up.
const ready = loadSettings(api).then(async (loaded) => {
  settings = loaded;
  tracker = createTracker({ api, getSettings, browserName: { chromium: 'Chromium', firefox: 'Firefox', safari: 'Safari' }[ENGINE] });
  blocker = createBlocker({ api, getSettings, engine: ENGINE, onToken: async (token) => {
    if (settings.token !== token) settings = await saveSettings(api, { token });
  } });
  await Promise.all([tracker.start({ registerListeners: false }), blocker.start({ registerListeners: false })]);
});
const wake = (fn) => void ready.then(fn).catch(() => {});
api.raw.runtime.onStartup?.addListener(() => wake(() => Promise.all([tracker.refresh(), blocker.sync()])));
api.raw.runtime.onInstalled?.addListener(() => wake(() => Promise.all([tracker.refresh(), blocker.sync()])));
api.raw.tabs.onActivated.addListener(() => wake(() => { void tracker.refresh(); void blocker.sweepTab().catch(() => {}); void blocker.sync(); }));
api.raw.tabs.onUpdated.addListener((id, change, tab) => wake(() => {
  tracker.handleTabUpdated(id, change, tab);
  if (change?.url) void blocker.sweepTab(tab).catch(() => {});
}));
api.raw.windows.onFocusChanged.addListener((id) => wake(() => tracker.handleFocusChanged(id)));
api.raw.alarms.onAlarm.addListener((event) => wake(() => {
  if (event.name === TRACKER_ALARM) return tracker.refresh();
  if (event.name === POLICY_ALARM) return blocker.sync();
}));
async function message(message) {
  await ready;
  if (message?.cmd === 'status') return { ...tracker.getStatus(), guard: blocker.getStatus(), trackingEnabled: settings.trackingEnabled };
  if (message?.cmd === 'policy') return blocker.getStatus().policy;
  if (message?.cmd === 'test') {
    const response = await requestServer(message.settings ?? settings, '/api/browser/policy');
    await response.json();
    return { connected: true };
  }
  return undefined;
}
api.raw.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== api.raw.runtime.id) return false;
  message(msg).then(reply, () => reply({ error: 'Vigil unavailable. Check the server and pairing token.' }));
  return true;
});
api.raw.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  wake(async () => {
    settings = await loadSettings(api);
    await Promise.all([tracker.settingsChanged(), blocker.settingsChanged()]);
  });
});
void ready.catch(() => {});
