import { createApi } from './shared/browser-api.mjs';
import { saveSettings } from './shared/storage.mjs';
const api = createApi(), $ = (id) => document.getElementById(id);
let timer, loading = false;
async function refresh() {
  if (loading || document.hidden) return;
  loading = true;
  try {
    const state = await api.call('runtime', 'sendMessage', { cmd: 'status' });
    if (!state || state.error) throw new Error();
    $('tracking').checked = state.trackingEnabled; $('tracking').disabled = false;
    $('domain').textContent = !state.trackingEnabled ? 'Tracking paused' : state.domain ?? 'Private/Ignored';
    $('connection').textContent = state.connection;
    $('guard').textContent = state.guard.policy?.active ? 'Focus session active' : state.guard.policy ? 'Inactive' : 'Unavailable';
  } catch { $('connection').textContent = 'Extension unavailable'; }
  finally { loading = false; if (!document.hidden) timer = setTimeout(refresh, 2000); }
}
$('tracking').addEventListener('change', async () => {
  $('tracking').disabled = true;
  try { await saveSettings(api, { trackingEnabled: $('tracking').checked }); $('status').textContent = $('tracking').checked ? 'Tracking enabled' : 'Tracking paused'; }
  catch { $('status').textContent = 'Could not save. Try again.'; }
  finally { $('tracking').disabled = false; }
});
$('options').addEventListener('click', (event) => { event.preventDefault(); void api.call('runtime', 'openOptionsPage').catch(() => { location.href = 'options.html'; }); });
document.addEventListener('visibilitychange', () => { clearTimeout(timer); if (!document.hidden) void refresh(); });
void refresh();
