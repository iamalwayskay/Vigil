#!/usr/bin/env node
// Read-only native messaging host. No imports from the application checkout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export function hostPaths({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const config = env.XDG_CONFIG_HOME || (platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.config'));
  const state = env.XDG_STATE_HOME || (platform === 'win32' ? env.LOCALAPPDATA || config : platform === 'darwin' ? config : path.join(home, '.local', 'state'));
  return { config: path.join(config, 'vigil', 'guard', 'config.json'), state: path.join(state, 'vigil', 'guard', 'state.json'), token: path.join(config, 'vigil', 'app-token') };
}
function readJson(file) {
  try { if (fs.statSync(file).size > 1048576) return {}; return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
export function buildPolicy(state, config, now = Date.now()) {
  if (!state?.active) return { active: false };
  const profile = (Array.isArray(config?.profiles) ? config.profiles : []).find((p) => p.id === state.profileId);
  if (!profile) return { active: false };
  const mode = profile.mode === 'allow' ? 'allow' : 'block';
  const list = (value) => Array.isArray(value) ? value.filter((s) => typeof s === 'string').slice(0, 1000) : [];
  const sites = [...new Set([...list(state.sessionSites), ...list(profile.sites)])];
  const passes = Object.entries(state.sitePasses ?? {}).filter(([, v]) => now < v?.until).map(([domain]) => domain);
  return { active: true, mode, sites: mode === 'block' ? sites.filter((s) => !passes.includes(s)) : [...new Set([...sites, ...passes])], profileName: profile.name ?? state.profileId, endsAt: state.endsAt };
}
function readToken(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || stat.nlink !== 1) return undefined;
    if (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077))) return undefined;
    const token = fs.readFileSync(file, 'utf8').trim();
    return token && !/[\r\n\x00]/.test(token) ? token : undefined;
  } catch { return undefined; }
}
export function encodeMessage(value) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}
export function runHost({ paths = hostPaths(), input = process.stdin, output = process.stdout } = {}) {
  let last = '', buffer = Buffer.alloc(0), closed = false, blocked = false, pending;
  const watchers = [];
  function write(message) {
    if (blocked) { pending = message; return; }
    blocked = !output.write(encodeMessage(message));
  }
  function push(force = false) {
    if (closed) return;
    const policy = buildPolicy(readJson(paths.state), readJson(paths.config));
    const token = readToken(paths.token);
    const message = { policy, ...(token ? { token } : {}) }, key = JSON.stringify(message);
    if (!force && key === last) return;
    last = key; write(message);
  }
  function close() {
    if (closed) return;
    closed = true; clearInterval(timer); watchers.forEach((watcher) => watcher.close());
    input.removeListener('data', data); output.removeListener('drain', drain);
    output.end();
  }
  function drain() { blocked = false; if (pending) { const next = pending; pending = null; write(next); } }
  function data(chunk) {
    if (closed) return;
    // A single bounded request is enough; reject oversized frames before accumulating them.
    if (buffer.length + chunk.length > 65540) { close(); return; }
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (!length || length > 65536) { close(); return; }
      if (buffer.length < 4 + length) return;
      try { JSON.parse(buffer.subarray(4, 4 + length).toString('utf8')); } catch { close(); return; }
      buffer = buffer.subarray(4 + length); push(true);
    }
  }
  // Directory watches survive atomic replacement; one bounded timer covers missing dirs
  // and expiring temporary site passes even when no file changes.
  for (const dir of new Set(Object.values(paths).map((file) => path.dirname(file)))) {
    try { const watcher = fs.watch(dir, () => push()); watcher.on('error', () => {}); watchers.push(watcher); } catch { /* directory not created yet */ }
  }
  const timer = setInterval(() => push(), 2000);
  input.on('data', data); input.on('end', close); input.on('error', close);
  output.on('drain', drain); output.on('error', close);
  push(true);
  return close;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) runHost();
