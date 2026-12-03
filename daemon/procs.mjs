import fs from 'node:fs';
import path from 'node:path';
import { isProtectedProc } from '../shared/config.mjs';

const MY_UID = process.getuid();

export function listUserProcs() {
  const out = [];
  for (const ent of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(ent)) continue;
    const pid = Number(ent);
    try {
      const st = fs.statSync(`/proc/${pid}`);
      if (st.uid !== MY_UID) continue;
      const argvRaw = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (!argvRaw) continue;                       // kernel thread / zombie
      const argv = argvRaw.split('\0').filter(Boolean);
      const comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
      let exe = null;
      try { exe = fs.readlinkSync(`/proc/${pid}/exe`); } catch { /* permission or gone */ }
      out.push({ pid, comm, exe, argv });
    } catch { /* proc exited mid-scan — normal, skip */ }
  }
  return out;
}

// Case-insensitive throughout: process identities vary in case across packaging
// (comm=Discord, exe=.../Discord vs a user typing "discord"). Regression: v1
// shipped case-sensitive and Discord escaped a session.
const lc = (s) => (s == null ? null : String(s).toLowerCase());

export function matchesTarget(p, target) {
  if (isProtectedProc(target)) return false;
  const t = lc(target);
  if (lc(p.comm) === t) return true;
  const exeBase = p.exe ? lc(path.basename(p.exe)) : null;
  const argv0Base = p.argv[0] ? lc(path.basename(p.argv[0])) : null;
  return exeBase === t || argv0Base === t;
}
