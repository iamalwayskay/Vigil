// The browser page token: 64 hex characters in a 0600 file, shared with the
// tray, which opens the page with it in the URL fragment. Never logged.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const VALID = /^[a-f0-9]{64}$/;

export function tokenPath(env = process.env, home = os.homedir()) {
  return path.join(path.isAbsolute(env.XDG_CONFIG_HOME ?? '') ? env.XDG_CONFIG_HOME : path.join(home, '.config'), 'vigil', 'app-token');
}

export function readOrCreateToken(file) {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    if (VALID.test(value)) return value;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const value = crypto.randomBytes(32).toString('hex');
  const temp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, value); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.linkSync(temp, file); } // first writer wins; a racing tray keeps its own
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { fs.unlinkSync(temp); }
  const stored = fs.readFileSync(file, 'utf8').trim();
  if (!VALID.test(stored)) throw new Error('invalid page token file');
  return stored;
}

// The cookie carries a value derived from the token, never the token itself:
// cookies ignore ports, so any other local port could see it.
export function sessionValue(token) {
  return crypto.createHmac('sha256', String(token)).update('vigil-app-session-v1').digest('hex');
}
