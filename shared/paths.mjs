import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const xdgHome = (value, fallback) => path.isAbsolute(value ?? '') ? value : path.join(HOME, fallback);
const CONFIG_HOME = xdgHome(process.env.XDG_CONFIG_HOME, '.config');
const STATE_HOME = xdgHome(process.env.XDG_STATE_HOME, '.local/state');
const GUARD_LAYOUT = process.env.VIGIL_GUARD_LAYOUT ?? 'vigil';
if (!['legacy', 'vigil'].includes(GUARD_LAYOUT)) {
  throw new Error(`unsupported VIGIL_GUARD_LAYOUT: ${GUARD_LAYOUT}`);
}
const CONFIG_DIR = GUARD_LAYOUT === 'legacy'
  ? path.join(HOME, '.config/timewatcher')
  : path.join(CONFIG_HOME, 'vigil/guard');
const STATE_DIR = GUARD_LAYOUT === 'legacy'
  ? path.join(HOME, '.local/state/timewatcher')
  : path.join(STATE_HOME, 'vigil/guard');

export const PATHS = {
  configDir: CONFIG_DIR,
  stateDir: STATE_DIR,
  config: path.join(CONFIG_DIR, 'config.json'),
  state: path.join(STATE_DIR, 'state.json'),
  controlDir: path.join(STATE_DIR, 'control'),   // GUI drops one-shot command files here
  history: path.join(STATE_DIR, 'history.jsonl'),
  psSnapshot: path.join(STATE_DIR, 'ps.json'),   // daemon-produced app-picker snapshot
  guardService: GUARD_LAYOUT === 'legacy' ? 'timewatcher.service' : 'vigil.service',
};

export function ensureDirs() {
  for (const d of [CONFIG_DIR, STATE_DIR, PATHS.controlDir]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  }
}

export function writeAtomic(file, obj) {
  // Atomic vs concurrent readers (same-fs rename); fsync for power-loss durability.
  // Dot-prefixed tmp name: the daemon's control-drain ignores dotfiles, so a
  // half-written command file can never be parsed and consumed before rename.
  const tmp = path.join(path.dirname(file), `.tmp-${process.pid}-${path.basename(file)}`);
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeSync(fd, JSON.stringify(obj, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* best-effort tmp cleanup */ }
    throw e;
  }
}

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
