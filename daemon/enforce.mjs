import fs from 'node:fs';
import { isAlwaysAllowedProc } from '../shared/config.mjs';

export function allowModeShouldBlock(row, allowedProcs = new Set(), passedProcs = new Set()) {
  if (!row?.desktopMatched) return false;
  const key = String(row.key ?? '').toLowerCase();
  return !allowedProcs.has(key) && !passedProcs.has(key) && !isAlwaysAllowedProc(key);
}

export function freezableCgroup(procCgroupLine) {
  const m = procCgroupLine.trim().match(/^0::(.+)$/m);
  if (!m) return null;
  const cg = m[1];
  // Freeze only leaf app scopes — freezing a shared slice would freeze the whole session.
  if (!/\/app\.slice\/app-[^/]+\.scope$/.test(cg)) return null;
  return `/sys/fs/cgroup${cg}`;
}

export function freezePid(pid) {
  try {
    const cg = freezableCgroup(fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8'));
    if (!cg) return { ok: false, reason: 'not-app-scope' };
    fs.writeFileSync(`${cg}/cgroup.freeze`, '1');
    return { ok: true, cgroup: cg };
  } catch (e) { return { ok: false, reason: e.code ?? 'err' }; }
}

export function thaw(cgroupPath) {
  try { fs.writeFileSync(`${cgroupPath}/cgroup.freeze`, '0'); return true; } catch { return false; }
}

export function killPid(pid, hard = false) {
  try { process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM'); return true; } catch { return false; }
}
