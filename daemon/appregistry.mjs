// .desktop registry + proc↔app matcher — the picker backend (Task 9).
// The daemon (not the GUI) enumerates processes and joins them against installed
// .desktop entries, so what the picker shows == what the enforcer can see.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROTECTED_PROCS, isProtectedProc } from '../shared/config.mjs';
import { matchesTarget } from './procs.mjs';

const HOME = os.homedir();
const APP_DIRS = [
  '/usr/share/applications',
  '/usr/local/share/applications',
  path.join(HOME, '.local/share/applications'),
  '/var/lib/snapd/desktop/applications',
];

// -- Exec line → match key ----------------------------------------------------

function tokenizeExec(exec) {
  // Split on whitespace, honoring double/single quotes and dropping %X field codes.
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(exec))) {
    const tok = m[1] ?? m[2] ?? m[3];
    if (/^%[a-zA-Z%]$/.test(tok)) continue; // %u %U %f %F %i %c %k ...
    tokens.push(tok);
  }
  return tokens;
}

export function execMatchKey(exec) {
  if (!exec) return null;
  const tokens = tokenizeExec(exec);
  let i = 0;
  while (i < tokens.length) {
    const base = path.basename(tokens[i]);
    if (base === 'env') {
      i++;
      while (i < tokens.length && (tokens[i].includes('=') || tokens[i].startsWith('-'))) i++;
      continue;
    }
    if (base === 'sh' || base === 'bash') {
      i++;
      if (tokens[i] === '-c' && tokens[i + 1]) return execMatchKey(tokens[i + 1]);
      continue;
    }
    if (base === 'flatpak') {
      const cmd = tokens.find(t => t.startsWith('--command='));
      if (cmd) return path.basename(cmd.slice('--command='.length)).toLowerCase();
      const appId = tokens.slice(i + 1).find(t => t !== 'run' && !t.startsWith('-') && !t.startsWith('@'));
      return appId ? appId.toLowerCase() : null;
    }
    break;
  }
  const tok = tokens[i];
  return tok ? path.basename(tok).toLowerCase() : null;
}

// -- .desktop parsing ----------------------------------------------------------

export function parseDesktopEntry(text) {
  const fields = {};
  let inMain = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) { inMain = line === '[Desktop Entry]'; continue; }
    if (!inMain || !line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const k = line.slice(0, eq).trim();
    if (!(k in fields)) fields[k] = line.slice(eq + 1).trim();
  }
  if (fields.NoDisplay === 'true' || fields.Hidden === 'true') return null;
  if (fields.Type && fields.Type !== 'Application') return null;
  if (!fields.Name || !fields.Exec) return null;
  return {
    name: fields.Name,
    icon: fields.Icon ?? null,
    exec: fields.Exec,
    execKey: execMatchKey(fields.Exec),
    wmClass: fields.StartupWMClass ?? null,
  };
}

// -- Icon resolution -----------------------------------------------------------

const ICON_THEME_DIRS = [
  '/usr/share/icons/hicolor',
  path.join(HOME, '.local/share/icons/hicolor'),
  '/var/lib/snapd/desktop/icons/hicolor',
];
const ICON_SIZES = ['256x256', '128x128', '64x64', '48x48', 'scalable'];

export function resolveIcon(icon) {
  if (!icon) return null;
  if (path.isAbsolute(icon)) return fs.existsSync(icon) ? icon : null;
  for (const theme of ICON_THEME_DIRS)
    for (const size of ICON_SIZES)
      for (const ext of ['png', 'svg']) {
        const p = path.join(theme, size, 'apps', `${icon}.${ext}`);
        if (fs.existsSync(p)) return p;
      }
  for (const dir of ['/usr/share/pixmaps', path.join(HOME, '.local/share/icons')])
    for (const ext of ['png', 'svg', 'xpm']) {
      const p = path.join(dir, `${icon}.${ext}`);
      if (fs.existsSync(p)) return p;
    }
  return null;
}

// -- Registry (30s mtime-based cache) -------------------------------------------

let cache = null;           // { at, mtimes: Map<dir, ms>, entries }
const CACHE_MS = 30_000;

function dirMtimes() {
  const m = new Map();
  for (const d of APP_DIRS) {
    try { m.set(d, fs.statSync(d).mtimeMs); } catch { m.set(d, 0); }
  }
  return m;
}

function scanRegistry() {
  const entries = [];
  const seen = new Set(); // basename dedupe: user dirs override system dirs (scan order reversed)
  for (const dir of [...APP_DIRS].reverse()) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.desktop') || seen.has(f)) continue;
      seen.add(f);
      let text;
      try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      const e = parseDesktopEntry(text);
      if (!e) continue;
      entries.push({ desktopId: f, name: e.name, execKey: e.execKey, icon: resolveIcon(e.icon), wmClass: e.wmClass });
    }
  }
  return entries;
}

export function loadRegistry() {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_MS) return cache.entries;
  const mtimes = dirMtimes();
  if (cache && [...mtimes].every(([d, t]) => cache.mtimes.get(d) === t)) {
    cache.at = now;
    return cache.entries;
  }
  cache = { at: now, mtimes, entries: scanRegistry() };
  return cache.entries;
}

// -- Snapshot build --------------------------------------------------------------

function procKey(p) {
  const src = (p.exe && path.basename(p.exe)) || (p.argv[0] && path.basename(p.argv[0])) || p.comm;
  return src ? src.toLowerCase() : null;
}

function isNoise(p, key) {
  if (!key || PROTECTED_PROCS.has(key) || PROTECTED_PROCS.has(p.comm)) return true;
  if (key.endsWith('-helper') || p.comm.endsWith('-helper')) return true;
  if (key.startsWith('chrome_crashpad') || p.comm.startsWith('chrome_crashpad')) return true;
  if (p.argv.some(a => a === '--type=zygote' || a.startsWith('--zygote'))) return true;
  return false;
}

// Generic tools that appear as Exec= in launcher-style .desktop files (theme togglers,
// URL handlers…). Joining a running proc to such an entry produces lies like a
// `gsettings` proc showing up as "Theme: Dark" — never index these as app identities.
const GENERIC_EXEC_KEYS = new Set([
  'gsettings', 'xdg-open', 'gio', 'dbus-send', 'gapplication', 'systemctl',
  'gnome-terminal', 'kgx', 'xterm', 'python3', 'python', 'node', 'java', 'wine', 'mono',
]);

// KDE supplies a desktop-file identity, optionally without its .desktop suffix.
// Authorization resolves that exact entry, never the picker's heuristic joins.
export function resolveDesktopTarget(appId, procs, registry) {
  const desktopId = appId.endsWith('.desktop') ? appId : `${appId}.desktop`;
  const entries = registry.filter(entry => entry.desktopId === desktopId);
  const entry = entries.length === 1 ? entries[0] : null;
  const key = entry?.execKey;
  if (!key || GENERIC_EXEC_KEYS.has(key) || isProtectedProc(key)) throw new Error('application is not an exact desktop-registry target');
  const pids = procs.filter(proc => ![proc.comm, proc.exe && path.basename(proc.exe), proc.argv[0] && path.basename(proc.argv[0])]
    .some(value => value && isProtectedProc(value)) && matchesTarget(proc, key)).map(proc => proc.pid);
  if (!pids.length) throw new Error('application was no longer running');
  return { key, pids: pids.sort((a, b) => a - b) };
}

export function buildSnapshot(procs, registry) {
  const byExecKey = new Map(), byWmClass = new Map(), byName = new Map(), byToken = new Map();
  for (const e of registry) {
    if (e.execKey && !GENERIC_EXEC_KEYS.has(e.execKey)) {
      if (!byExecKey.has(e.execKey)) byExecKey.set(e.execKey, e);
      // token index: "google-chrome-stable" → chrome procs (exe basename "chrome") still join
      for (const t of e.execKey.split(/[-_.]/)) {
        if (t.length < 4) continue;
        byToken.set(t, byToken.has(t) && byToken.get(t) !== e ? null : e); // null = ambiguous
      }
    }
    if (e.wmClass && !byWmClass.has(e.wmClass.toLowerCase())) byWmClass.set(e.wmClass.toLowerCase(), e);
    if (e.name && !byName.has(e.name.toLowerCase())) byName.set(e.name.toLowerCase(), e);
  }
  const groups = new Map(); // key -> pids[]
  for (const p of procs) {
    const key = procKey(p);
    if (isNoise(p, key)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p.pid);
  }
  const rows = [];
  for (const [key, pids] of groups) {
    const entry = byExecKey.get(key) ?? byWmClass.get(key) ?? byName.get(key)
      ?? (key.length >= 4 ? byToken.get(key) ?? null : null); // unique-token fallback (null if ambiguous)
    rows.push({
      key,
      displayName: entry?.name ?? key,
      icon: entry?.icon ?? null,
      pids: pids.sort((a, b) => a - b),
      desktopMatched: !!entry,
    });
  }
  const alpha = (a, b) => a.displayName.localeCompare(b.displayName);
  return [
    ...rows.filter(r => r.desktopMatched).sort(alpha),
    ...rows.filter(r => !r.desktopMatched).sort(alpha),
  ];
}
