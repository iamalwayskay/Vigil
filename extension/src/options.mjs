import { createApi } from './shared/browser-api.mjs';
import { loadSettings, saveSettings, normalizeSettings } from './shared/storage.mjs';
import { normalizeDomains } from './shared/rules.mjs';
const api = createApi(), $ = (id) => document.getElementById(id);
let loaded = false;
function values() {
  const ignoredDomains = $('ignored').value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  if (normalizeDomains(ignoredDomains).length !== new Set(ignoredDomains.map((s) => s.toLowerCase().replace(/\.$/, ''))).size) throw new Error('Use domain names only, such as example.com.');
  return normalizeSettings({ serverUrl: `http://127.0.0.1:${$('port').value}`, token: $('token').value,
    privacyMode: document.querySelector('input[name=privacy]:checked').value, ignoredDomains });
}
$('settings').addEventListener('submit', async (event) => {
  event.preventDefault(); if (!loaded) return;
  try {
    const { serverUrl, token, privacyMode, ignoredDomains } = values();
    await saveSettings(api, { serverUrl, token, privacyMode, ignoredDomains }); $('status').textContent = 'Settings saved';
  } catch (error) { $('status').textContent = error.message; }
});
$('test').addEventListener('click', async () => {
  if (!loaded || !$('settings').reportValidity()) return;
  $('test').disabled = true; $('status').textContent = 'Connecting…';
  try {
    const result = await api.call('runtime', 'sendMessage', { cmd: 'test', settings: values() });
    $('status').textContent = result?.connected ? 'Connected to Vigil' : result?.error ?? 'Vigil unavailable';
  } catch (error) { $('status').textContent = error.message; }
  finally { $('test').disabled = false; }
});
loadSettings(api).then((settings) => {
  $('port').value = new URL(settings.serverUrl).port || '80'; $('token').value = settings.token;
  document.querySelector(`input[value="${settings.privacyMode}"]`).checked = true;
  $('ignored').value = settings.ignoredDomains.join('\n'); $('status').textContent = ''; loaded = true;
}).catch(() => { $('status').textContent = 'Settings unavailable. Reopen this page from the extension.'; });
