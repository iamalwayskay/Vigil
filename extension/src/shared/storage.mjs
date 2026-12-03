import { normalizeDomains } from './rules.mjs';
export const DEFAULTS = Object.freeze({ serverUrl: 'http://127.0.0.1:5609', token: '', trackingEnabled: true,
  privacyMode: 'full_sanitized', ignoredDomains: [], browserName: '' });
export function normalizeSettings(value = {}) {
  const s = { ...DEFAULTS };
  try {
    const url = new URL(value.serverUrl ?? s.serverUrl);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    s.serverUrl = url.origin;
  } catch { throw new Error('Server must be a loopback HTTP address with an optional port.'); }
  s.token = typeof value.token === 'string' ? value.token.trim().slice(0, 4096) : '';
  if (/[\r\n\x00]/.test(s.token)) throw new Error('Invalid pairing token.');
  s.trackingEnabled = typeof value.trackingEnabled === 'boolean' ? value.trackingEnabled : true;
  s.privacyMode = value.privacyMode === 'domain_only' ? 'domain_only' : 'full_sanitized';
  s.ignoredDomains = normalizeDomains(value.ignoredDomains);
  s.browserName = typeof value.browserName === 'string' ? value.browserName.trim().slice(0, 64) : '';
  return s;
}
export async function loadSettings(api) {
  const { settings } = await api.call('storage.local', 'get', 'settings');
  try { return normalizeSettings(settings); } catch { return { ...DEFAULTS }; }
}
export async function saveSettings(api, patch) {
  const settings = normalizeSettings({ ...await loadSettings(api), ...patch });
  await api.call('storage.local', 'set', { settings });
  return settings;
}
export async function requestServer(settings, path, { fetchFn = globalThis.fetch, body, signal } = {}) {
  const safe = normalizeSettings(settings);
  if (!safe.token) throw new Error('Pairing required');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timeout = setTimeout(abort, 4000);
  try {
    const response = await fetchFn(safe.serverUrl + path, { method: body ? 'POST' : 'GET',
      headers: { 'X-Vigil-Token': safe.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: controller.signal,
      credentials: 'omit', redirect: 'error', cache: 'no-store' });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'Pairing rejected' : 'Vigil unavailable');
    return response;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
}
