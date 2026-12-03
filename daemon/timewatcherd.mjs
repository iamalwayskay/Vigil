import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { PATHS, ensureDirs, writeAtomic, readJson } from '../shared/paths.mjs';
import { DEFAULT_CONFIG, sanitizeDomain, validateConfig, isProtectedProc } from '../shared/config.mjs';
import { listUserProcs, matchesTarget } from './procs.mjs';
import { allowModeShouldBlock, freezableCgroup, freezePid, thaw, killPid } from './enforce.mjs';
import { reduce } from './session.mjs';
import { dueSchedule } from './schedule.mjs';
import { loadRegistry, buildSnapshot, resolveDesktopTarget } from './appregistry.mjs';
import { prepareGuardHandoff } from './handoff.mjs';
import { createControlIntake } from './control-intake.mjs';

ensureDirs();
let config = loadConfig();
let state = readJson(PATHS.state, { active: false });
let frozen = new Set(state.frozen ?? []);   // cgroup paths frozen this session (persisted as state.frozen)
let pendingKill = new Map();                // pid -> ticks survived (SIGKILL escalation)
let lastNotify = new Map();                 // key -> ts (rate limit)
let hostsQueue = Promise.resolve();         // serializes tw-hosts ops — a stale block can't land after unblock
let handoffInFlight = false;
let enforcementTimer;
let hostsTimer;
let controlIntake;

function loadConfig() {
  const cfg = readJson(PATHS.config, null);
  if (!cfg) { writeAtomic(PATHS.config, DEFAULT_CONFIG); return DEFAULT_CONFIG; }
  const { errors } = validateConfig(cfg);
  if (errors.length) { console.error('[tw] config invalid, using defaults:', errors.join('; ')); return DEFAULT_CONFIG; }
  return cfg;
}
const profile = () => config.profiles.find(p => p.id === state.profileId);
const profileMode = () => (profile()?.mode === 'allow' ? 'allow' : 'block');

// Session targets = live config profile ∪ the snapshot taken at session start.
// Adds during a session take effect immediately; removals defer to the next
// session (prevents mid-session self-sabotage while keeping "block more" instant).
function sessionApps() {
  const byProc = new Map();
  for (const a of state.sessionApps ?? []) byProc.set(a.proc.toLowerCase(), a);
  for (const a of profile()?.apps ?? []) if (!byProc.has(a.proc.toLowerCase())) byProc.set(a.proc.toLowerCase(), a);
  return [...byProc.values()];
}
function sessionSites() {
  return [...new Set([...(state.sessionSites ?? []), ...(profile()?.sites ?? [])])];
}

function appendHistory(entry) {
  try { fs.appendFileSync(PATHS.history, JSON.stringify(entry) + '\n'); }
  catch (e) { console.error('[tw] history append failed:', e.message); }
}

function hostsExec(args, what) {
  hostsQueue = hostsQueue.then(() => new Promise(res => {
    execFile('sudo', ['-n', '/usr/local/sbin/tw-hosts', ...args], (err) => {
      if (err) console.error(`[tw] ${what} failed:`, err.message);
      res();
    });
  }));
}
function hostsBlock() {
  // hosts can only enumerate-and-deny — in allow mode the sites list is an
  // ALLOWLIST, so blocking it via hosts would be exactly backwards. The browser
  // extension is the sole site enforcer for allow-mode profiles.
  if (profileMode() === 'allow') return;
  const now = Date.now();
  const passed = new Set(Object.entries(state.sitePasses ?? {})
    .filter(([, v]) => now < v.until).map(([d]) => d));
  const sites = sessionSites().filter((s) => !passed.has(s.toLowerCase()));
  if (!sites.length) { hostsExec(['unblock'], 'hosts unblock (all passed)'); return; }
  hostsExec(['block', ...sites], 'hosts block');
}
function hostsUnblock() { hostsExec(['unblock'], 'hosts unblock'); }

async function releaseEnforcementForHandoff() {
  hostsUnblock();
  await hostsQueue;
  for (const cgroup of frozen) {
    thaw(cgroup);
    try {
      if (fs.readFileSync(`${cgroup}/cgroup.freeze`, 'utf8').trim() !== '0') {
        throw new Error(`guard-owned cgroup remained frozen: ${cgroup}`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  frozen.clear();
  pendingKill.clear();
}

function requestHandoff(command) {
  if (handoffInFlight) return;
  handoffInFlight = true;
  controlIntake.stop();
  const noncePath = process.env.VIGIL_ACTION_NONCE ?? path.join(PATHS.stateDir, 'vigil-action-nonce');
  const receiptsPath = process.env.VIGIL_ACTION_RECEIPTS ?? path.join(PATHS.stateDir, 'vigil-action-receipts.json');
  void prepareGuardHandoff({
    command,
    state,
    durableFiles: [PATHS.config, PATHS.state, PATHS.history, noncePath, receiptsPath],
    stopDispatcher: () => {},
    stopTimers: () => {
      clearInterval(enforcementTimer);
      clearInterval(hostsTimer);
    },
    releaseEnforcement: releaseEnforcementForHandoff,
    persist: (next) => { state = persist(next); },
    writeReceipt: (receipt) => writeAtomic(path.join(PATHS.stateDir, 'handoff-receipt.json'), receipt),
  }).then(() => process.exit(0), (error) => {
    console.error('[vigil] prepare-handoff failed:', error);
    process.exit(1);
  });
}

function notify(title, body) {
  if (config.notifications === 'quiet' && title === 'Blocked') return; // popup covers blocks; quiet mode silences toasts
  const key = title + body;
  if (Date.now() - (lastNotify.get(key) ?? 0) < 60_000) return;
  lastNotify.set(key, Date.now());
  execFile('notify-send', ['-a', 'Vigil', title, body], () => {});
}

// -- temporary passes ("I need it" overrides, granted via the popup) -----------
function passActive(proc, now) {
  const p = (state.passes ?? {})[proc.toLowerCase()];
  return !!p && now < p.until;
}
function prunePasses(now) {
  let changed = false;
  for (const map of [state.passes ?? {}, state.sitePasses ?? {}]) {
    for (const [k, v] of Object.entries(map)) {
      if (now >= v.until) { delete map[k]; changed = true; }
    }
  }
  return changed;
}

function enforceTick() {
  controlIntake.drain(); // fs.watch is only a latency optimization
  try { scheduleTick(); } catch (e) { console.error('[tw] schedule failed:', e); }
  try { enforceTickBody(); } catch (e) { console.error('[tw] tick failed:', e); }
}

function scheduleTick() {
  if (state.active) return; // never preempt a running session
  const due = dueSchedule(Date.now(), config.schedules, state.scheduleFired ?? {});
  if (!due) return;
  if (!config.profiles.some((p) => p.id === due.profileId)) return;
  startSession(due.profileId, Math.round((due.endMs - Date.now()) / 1000), 'schedule', due);
}

function startSession(profileId, durationSec, startedBy, due = null) {
  // Re-read config from disk: a save + immediate start can race the fs.watch
  // hot-reload, and the snapshot below must not capture a stale profile.
  config = loadConfig();
  const next = reduce(state, { cmd: 'start', profileId, durationSec }, Date.now());
  if (next === state) return;
  state = next;
  const prof = config.profiles.find((p) => p.id === profileId);
  state.sessionApps = structuredClone(prof?.apps ?? []);   // snapshot: removals defer to next session
  state.sessionSites = [...(prof?.sites ?? [])];
  state.passes = {};
  state.startedBy = startedBy;
  if (due) state.scheduleFired = { ...(state.scheduleFired ?? {}), [due.scheduleId]: due.startMs };
  persist(state);
  hostsBlock();
  notify('Focus started', `${prof?.name ?? profileId} — until ${new Date(state.endsAt).toTimeString().slice(0, 5)}`);
}

function enforceTickBody() {
  if (!state.active) return;                                     // idle → zero writes
  if (Date.now() >= state.endsAt) return endSession('expired');  // expiry read from OLD state → history keeps startedAt/profileId
  const now = Date.now();
  const targets = sessionApps();
  const procs = listUserProcs();
  const perTarget = new Map();     // aggregated: one event per target per tick
  const matchedLive = new Set();   // pids still matched this tick (pendingKill GC / pid-reuse guard)
  let passesChanged = prunePasses(now);

  if (profileMode() === 'allow') {
    // Allowlist mode: the apps list means "these may run". Kill any OTHER
    // desktop-matched GUI app. Only registry-matched apps are ever touched —
    // background/system processes are structurally out of reach here, plus
    // The central selector excludes protected identities, browser access, and live passes.
    const allowed = new Set(targets.map((t) => t.proc.toLowerCase()));
    const passed = new Set(Object.entries(state.passes ?? {})
      .filter(([, pass]) => now < pass.until)
      .map(([proc]) => proc.toLowerCase()));
    for (const row of buildSnapshot(procs, loadRegistry())) {
      const key = row.key.toLowerCase();
      if (!allowModeShouldBlock(row, allowed, passed)) continue;
      for (const pid of row.pids) {
        matchedLive.add(pid);
        const seen = pendingKill.get(pid) ?? 0;
        pendingKill.set(pid, seen + 1);
        killPid(pid, seen >= 3);
        bump(perTarget, row.key, seen >= 3 ? 'killed-hard' : 'killed', now);
      }
    }
  } else {
  for (const t of targets) {
    if (passActive(t.proc, now)) continue;                       // temporary override granted
    for (const p of procs) {
      if (!matchesTarget(p, t.proc)) continue;
      if (t.mode === 'freeze') {
        let cg = null;
        try { cg = freezableCgroup(fs.readFileSync(`/proc/${p.pid}/cgroup`, 'utf8')); } catch { /* proc gone */ }
        if (cg && frozen.has(cg)) continue;           // already frozen — no re-freeze, no duplicate log
        const r = freezePid(p.pid);
        if (r.ok) {
          frozen.add(r.cgroup);
          bump(perTarget, t.proc, 'frozen', now);
          continue;
        }
        // not freezable — fall through to kill
      }
      matchedLive.add(p.pid);
      const seen = pendingKill.get(p.pid) ?? 0;       // ticks this pid has already survived
      pendingKill.set(p.pid, seen + 1);
      killPid(p.pid, seen >= 3);                      // SIGKILL after 3 ticks of surviving SIGTERM
      bump(perTarget, t.proc, seen >= 3 ? 'killed-hard' : 'killed', now);
    }
  }
  }
  for (const pid of [...pendingKill.keys()]) if (!matchedLive.has(pid)) pendingKill.delete(pid);
  const events = [...perTarget.values()];
  if (events.length || passesChanged) {
    if (events.length) {
      state.kills = [...events.reverse(), ...(state.kills ?? [])].slice(0, 50);
      state.frozen = [...frozen];
      for (const e of events) appendHistory({ type: 'block', ...e, sessionId: state.startedAt, profileId: state.profileId });
    }
    persist(state);
    for (const e of events) notify('Blocked', `Vigil closed ${e.proc} — focus session active`);
  }
}
function bump(map, proc, how, at) {
  const e = map.get(proc) ?? { proc, how, at, count: 0 };
  e.count += 1; e.how = how;
  map.set(proc, e);
}

function endSession(reason, detail = '') {
  hostsUnblock();
  for (const cg of frozen) thaw(cg);
  frozen.clear(); pendingKill.clear();
  if (state.startedAt) appendHistory({
    type: 'session', profileId: state.profileId, startedAt: state.startedAt,
    endedAt: Date.now(), reason, ...(detail ? { detail } : {}), startedBy: state.startedBy ?? 'user',
  });
  const fired = state.scheduleFired; // survives sessions — prevents same-window refire
  state = persist({ active: false, ...(fired ? { scheduleFired: fired } : {}) });
  notify('Session ended', reason === 'expired' ? 'Nice work.' : `(${reason})`);
}
function persist(s) { writeAtomic(PATHS.state, s); return s; }

function saveConfig(next) {
  const checked = validateConfig(next);
  if (checked.errors.length) throw new Error(`refusing invalid config: ${checked.errors.join('; ')}`);
  writeAtomic(PATHS.config, next);
  config = next;
}

function existingProfile(profileId) {
  const found = config.profiles.find(candidate => candidate.id === profileId);
  if (!found) throw new Error('profile identity mismatch');
  return found;
}

function existingSchedule(scheduleId, profileId) {
  const found = config.schedules.find(candidate => candidate.id === scheduleId);
  if (!found || found.profileId !== profileId) throw new Error('schedule/profile identity mismatch');
  return found;
}

function endTime(start, durationMin) {
  const [hours, minutes] = start.split(':').map(Number);
  const end = (hours * 60 + minutes + durationMin) % (24 * 60);
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

function exactDesktopApp(appKey) {
  return resolveDesktopTarget(appKey, listUserProcs(), loadRegistry());
}

function guardExecutors() {
  return {
    focus_start({ profileId, durationSec }) {
      existingProfile(profileId);
      if (state.active) throw new Error('focus session already active');
      startSession(profileId, durationSec, 'vigil');
    },
    focus_extend({ durationSec }) {
      if (!state.active) throw new Error('no active focus session');
      state.endsAt = Math.min(state.endsAt + durationSec * 1000, Date.now() + 86_400_000);
      persist(state);
      hostsBlock();
    },
    focus_stop({ reason }) {
      if (!state.active) throw new Error('no active focus session');
      endSession('vigil', reason);
    },
    profile_activate({ profileId, durationSec }) {
      existingProfile(profileId);
      if (state.active) throw new Error('focus session already active');
      startSession(profileId, durationSec, 'vigil');
    },
    schedule_apply({ scheduleId, profileId, enabled }) {
      existingProfile(profileId);
      existingSchedule(scheduleId, profileId);
      saveConfig({ ...config, schedules: config.schedules.map(schedule =>
        schedule.id === scheduleId ? { ...schedule, enabled } : schedule) });
    },
    schedule_reschedule({ scheduleId, profileId, days, start, durationMin }) {
      existingProfile(profileId);
      existingSchedule(scheduleId, profileId);
      const end = endTime(start, durationMin);
      if (end === start) throw new Error('schedule duration cannot span exactly 24 hours');
      saveConfig({ ...config, schedules: config.schedules.map(schedule =>
        schedule.id === scheduleId ? { ...schedule, days, start, end } : schedule) });
    },
    domain_block({ profileId, domain }) {
      const selected = existingProfile(profileId);
      if (selected.mode === 'allow') throw new Error('domain block requires a blocking profile');
      const canonical = sanitizeDomain(domain);
      if (!canonical || canonical !== domain) throw new Error('domain is not canonical');
      if ((selected.sites ?? []).includes(canonical)) return;
      saveConfig({ ...config, profiles: config.profiles.map(candidate =>
        candidate.id === profileId ? { ...candidate, sites: [...(candidate.sites ?? []), canonical] } : candidate) });
      if (state.active && state.profileId === profileId) hostsBlock();
    },
    app_close({ appKey }) {
      const row = exactDesktopApp(appKey);
      let closed = false;
      for (const pid of row.pids) closed = killPid(pid, false) || closed;
      if (!closed) throw new Error('application was no longer running');
    },
    app_freeze({ appKey }) {
      if (!state.active) throw new Error('freeze requires an active focus session');
      const row = exactDesktopApp(appKey);
      const groups = row.pids.map(pid => freezePid(pid)).filter(result => result.ok).map(result => result.cgroup);
      if (!groups.length) throw new Error('application has no fixed app-scope cgroup');
      for (const cgroup of groups) frozen.add(cgroup);
      state.frozen = [...frozen];
      persist(state);
    },
    app_thaw({ appKey }) {
      const row = exactDesktopApp(appKey);
      const groups = new Set();
      for (const pid of row.pids) {
        try {
          const cgroup = freezableCgroup(fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8'));
          if (cgroup) groups.add(cgroup);
        } catch { /* process exited */ }
      }
      let changed = false;
      for (const cgroup of groups) if (frozen.has(cgroup) && thaw(cgroup)) { frozen.delete(cgroup); changed = true; }
      if (!changed) throw new Error('application has no guard-owned frozen app scope');
      state.frozen = [...frozen];
      persist(state);
    },
  };
}

// Defensive sweep: thaw any app-scope cgroup left frozen (crash while the frozen set was memory-only).
function thawAllAppScopes(dir = '/sys/fs/cgroup/user.slice') {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const full = path.join(dir, e.name);
    if (dir.endsWith('/app.slice') && /^app-[^/]+\.scope$/.test(e.name)) {
      try { if (fs.readFileSync(`${full}/cgroup.freeze`, 'utf8').trim() === '1') thaw(full); } catch { /* skip */ }
    } else thawAllAppScopes(full);
  }
}

// -- control-file protocol: GUI writes control/<ts>.json, daemon consumes+deletes --
// Only non-dot *.json files are commands; writeAtomic tmp files are dot-prefixed
// so a mid-write file can never be parsed and consumed before the GUI's rename
// (v1 regression: daemon ate .tmp files → ENOENT crash dialogs in the GUI).
const CONTROL_RE = /^[^.].*\.json$/;
function drainControl(gate) {
  if (!gate.accepting()) return;
  for (const f of fs.readdirSync(PATHS.controlDir).sort()) {
    if (!gate.accepting()) return;
    if (!CONTROL_RE.test(f)) {
      // not a command file — reap only if stale garbage (>10s)
      const full = path.join(PATHS.controlDir, f);
      try { if (Date.now() - fs.statSync(full).mtimeMs > 10_000) fs.unlinkSync(full); } catch { /* gone */ }
      continue;
    }
    try {
      const full = path.join(PATHS.controlDir, f);
      const cmd = readJson(full, null);
      if (!cmd) {
        let stale = false;
        try { stale = Date.now() - fs.statSync(full).mtimeMs > 10_000; } catch { /* gone */ }
        if (stale) try { fs.unlinkSync(full); } catch { /* gone */ }
        continue;
      }
      try { fs.unlinkSync(full); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (cmd.cmd === 'prepare-handoff') {
        requestHandoff(cmd);
        return;
      }
      if (cmd.cmd === 'start') startSession(cmd.profileId, cmd.durationSec, 'user');
      if (cmd.cmd === 'stop' && state.active) endSession('stopped', cmd.reason ?? '');
      if (cmd.cmd === 'pass' && state.active && typeof cmd.proc === 'string') {
        const dur = Math.min(Math.max(Number(cmd.durationSec) || 300, 60), 3600);
        state.passes = state.passes ?? {};
        state.passes[cmd.proc.toLowerCase()] = { until: Date.now() + dur * 1000, reason: String(cmd.reason ?? '') };
        persist(state);
        appendHistory({ type: 'pass', proc: cmd.proc, durationSec: dur, reason: String(cmd.reason ?? ''),
          at: Date.now(), sessionId: state.startedAt, profileId: state.profileId });
        notify('Pass granted', `${cmd.proc} allowed for ${Math.round(dur / 60)} min`);
      }
      if (cmd.cmd === 'allow-site' && state.active && typeof cmd.domain === 'string') {
        // session-scoped site grant (extension policy hole/extension); reason required upstream
        state.sitePasses = state.sitePasses ?? {};
        state.sitePasses[cmd.domain.toLowerCase()] = { until: state.endsAt, reason: String(cmd.reason ?? '') };
        persist(state);
        if (profileMode() === 'block') hostsBlock(); // re-assert minus the passed domain
        appendHistory({ type: 'site-pass', domain: cmd.domain.toLowerCase(), reason: String(cmd.reason ?? ''),
          at: Date.now(), sessionId: state.startedAt, profileId: state.profileId });
        notify('Site allowed', `${cmd.domain} until session end`);
      }
      if (cmd.cmd === 'ps-snapshot') writePsSnapshot();
    } catch (e) { console.error(`[tw] control file ${f} failed:`, e); }
  }
}
function writePsSnapshot() {
  writeAtomic(PATHS.psSnapshot, { at: Date.now(), rows: buildSnapshot(listUserProcs(), loadRegistry()) });
}

// -- resume-after-crash/reboot --
if (state.active && Date.now() >= state.endsAt) {
  for (const cg of state.frozen ?? []) thaw(cg);
  thawAllAppScopes();
  endSession('expired-while-down');
} else if (state.active) hostsBlock();  // re-assert immediately

controlIntake = createControlIntake({
  controlDir: PATHS.controlDir,
  configDir: PATHS.configDir,
  watch: (target, callback) => fs.watch(target, callback),
  drain: drainControl,
  reloadConfig: () => { config = loadConfig(); },
  onError: error => console.error('[tw] drain failed:', error),
});
controlIntake.start();

enforcementTimer = setInterval(enforceTick, 2000);
hostsTimer = setInterval(() => state.active && hostsBlock(), 30_000);
controlIntake.drain(); // catch commands written while daemon was down

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  if (handoffInFlight) return;
  if (state.active) endSession('daemon-stopped');
  process.exit(0);
});
