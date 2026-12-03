export const APP_IDENTITIES = Object.freeze([
  'timewatcher', 'timewatcherd', 'vigil', 'vigild',
  'vigil-capture', 'vigil-intelligence', 'vigil-guard',
]);

export const ALWAYS_ALLOWED_PROCS = new Set([
  'google-chrome', 'chrome', 'chromium', 'firefox', 'electron',
  ...APP_IDENTITIES,
]);

const ALWAYS_ALLOWED_LOWER = new Set(
  [...ALWAYS_ALLOWED_PROCS].map((name) => name.toLowerCase()),
);

export function isAlwaysAllowedProc(name) {
  return ALWAYS_ALLOWED_LOWER.has(String(name ?? '').toLowerCase());
}

export const PROTECTED_PROCS = new Set([
  ...APP_IDENTITIES, 'gnome-shell', 'gnome-session-binary', 'systemd',
  'dbus-daemon', 'Xwayland', 'pipewire', 'wireplumber', 'gdm', 'gdm3', 'ssh', 'sshd',
  'node', 'bash', 'sh', 'sudo', 'login', 'gnome-terminal-server', 'ghostty',
]);

export const DEFAULT_CONFIG = {
  version: 1,
  profiles: [{
    id: 'deep-work', name: 'Deep Work', emoji: '🎯',
    apps: [{ proc: 'spotify', mode: 'kill' }],
    sites: ['youtube.com', 'reddit.com', 'x.com'],
  }],
  friction: { mode: 'phrase', holdSeconds: 60 },  // 'phrase' | 'hold' | 'none'
  notifications: 'normal',                         // 'normal' | 'quiet'
  schedules: [],
};

// Accepts a bare domain or full URL; returns canonical registrable-ish domain or null.
export function sanitizeDomain(input) {
  let s = String(input).trim().toLowerCase();
  try { if (s.includes('/') || s.includes(':')) s = new URL(s.includes('://') ? s : `https://${s}`).hostname; } catch { return null; }
  s = s.replace(/^www\./, '');
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s)) return null;
  return s;
}

// Case-insensitive protected check — process identities vary in case (Discord vs discord).
export function isProtectedProc(name) {
  return PROTECTED_LOWER.has(String(name ?? '').toLowerCase());
}
const PROTECTED_LOWER = new Set([...PROTECTED_PROCS].map((p) => p.toLowerCase()));

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateConfig(cfg) {
  const errors = [];
  if (cfg?.version !== 1) errors.push('version must be 1');
  if (!Array.isArray(cfg?.profiles) || cfg.profiles.length === 0) errors.push('need >=1 profile');
  const seen = new Set();
  for (const p of cfg?.profiles ?? []) {
    if (!p.id || seen.has(p.id)) errors.push(`profile id missing/duplicate: ${p.id}`);
    seen.add(p.id);
    if (p.mode !== undefined && !['block', 'allow'].includes(p.mode)) errors.push(`profile ${p.id}: mode must be block or allow`);
    for (const a of p.apps ?? []) {
      if (isProtectedProc(a.proc)) errors.push(`"${a.proc}" is protected and cannot be blocked`);
      if (!['kill', 'freeze'].includes(a.mode)) errors.push(`bad mode for ${a.proc}`);
      if (!/^[A-Za-z0-9._+-]{1,64}$/.test(a.proc ?? '')) errors.push(`bad proc name: ${a.proc}`);
    }
    for (const s of p.sites ?? []) if (sanitizeDomain(s) === null) errors.push(`bad domain: ${s}`);
  }
  if (!['phrase', 'hold', 'none'].includes(cfg?.friction?.mode)) errors.push('bad friction mode');
  if (!['normal', 'quiet'].includes(cfg?.notifications)) errors.push('bad notifications value');
  if (!Array.isArray(cfg?.schedules)) errors.push('schedules must be an array');
  else {
    const sids = new Set();
    const profileIds = new Set((cfg?.profiles ?? []).map((p) => p.id));
    for (const s of cfg.schedules) {
      if (!s.id || sids.has(s.id)) errors.push(`schedule id missing/duplicate: ${s.id}`);
      sids.add(s.id);
      if (!profileIds.has(s.profileId)) errors.push(`schedule ${s.id}: unknown profile ${s.profileId}`);
      if (!Array.isArray(s.days) || !s.days.length || s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
        errors.push(`schedule ${s.id}: days must be 0-6`);
      if (!HHMM_RE.test(s.start ?? '') || !HHMM_RE.test(s.end ?? '')) errors.push(`schedule ${s.id}: times must be HH:MM`);
      if (s.start === s.end) errors.push(`schedule ${s.id}: start equals end`);
      if (typeof s.enabled !== 'boolean') errors.push(`schedule ${s.id}: enabled must be boolean`);
    }
  }
  return { errors };
}

// Active enforcement must not be weakened through configuration editing.
export function activeProfileChangeErrors(current, next, state) {
  if (state?.active !== true) return [];
  const before = current?.profiles?.find(profile => profile.id === state.profileId);
  const after = next?.profiles?.find(profile => profile.id === state.profileId);
  if (!before || !after) return ['Stop the active focus session before removing its profile'];
  if ((before.mode ?? 'block') !== (after.mode ?? 'block')) {
    return ['Stop the active focus session before changing its rule mode'];
  }
  return [];
}
