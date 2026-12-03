import { createApi } from './shared/browser-api.mjs';
const api = createApi(), $ = (id) => document.getElementById(id);
$('back').addEventListener('click', () => { if (history.length > 1) history.back(); else location.replace('about:blank'); });
$('close').addEventListener('click', async () => {
  try { const tab = await api.call('tabs', 'getCurrent'); if (tab?.id != null) await api.call('tabs', 'remove', tab.id); else location.replace('about:blank'); }
  catch { location.replace('about:blank'); }
});
async function refresh() {
  try {
    const policy = await api.call('runtime', 'sendMessage', { cmd: 'policy' });
    $('status').textContent = policy?.active === false ? 'Focus session ended. You can go back.' : policy?.active ? (policy.profileName ? `Focus: ${policy.profileName}` : 'Focus session active') : 'Focus status unavailable';
  } catch { $('status').textContent = 'Focus status unavailable'; }
}
api.raw?.storage?.onChanged.addListener((changes) => { if (changes.policy && !document.hidden) void refresh(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
void refresh();
