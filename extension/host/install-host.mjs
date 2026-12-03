#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
const source = fileURLToPath(new URL('vigil-bridge.mjs', import.meta.url));
const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
export function installationPlan({ platform = process.platform, home = os.homedir(), env = process.env, root, chromiumId, firefoxId = 'vigil@vigil.local', node = process.execPath } = {}) {
  if (!['linux', 'darwin', 'win32'].includes(platform)) throw new Error('Supported platforms: linux, darwin, win32');
  if (chromiumId && !/^[a-p]{32}$/.test(chromiumId)) throw new Error('Chromium ID must be 32 letters a–p.');
  if (!/^[a-zA-Z0-9@._{}-]+$/.test(firefoxId)) throw new Error('Invalid Firefox extension ID.');
  // --root is an isolated staging root, never a prefix that permits writes to live paths.
  const p = platform === 'win32' && !root ? path.win32 : path;
  const base = root ? path.resolve(root) : platform === 'linux' ? (env.XDG_DATA_HOME || p.join(home, '.local', 'share')) : platform === 'darwin' ? p.join(home, 'Library', 'Application Support') : env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
  const hostDir = p.join(base, 'vigil', 'native-host');
  const script = p.join(hostDir, 'vigil-bridge.mjs');
  const launcher = p.join(hostDir, platform === 'win32' ? 'vigil-bridge.cmd' : 'vigil-bridge');
  const config = root ? p.join(base, 'config') : env.XDG_CONFIG_HOME || p.join(home, '.config');
  const manifests = [];
  const add = (browser, dir, firefox = false) => {
    if (!firefox && !chromiumId) return;
    manifests.push({ browser, file: p.join(dir, 'com.vigil.bridge.json'), manifest: {
      name: 'com.vigil.bridge', description: 'Vigil read-only focus policy and local pairing bridge', path: launcher, type: 'stdio',
      ...(firefox ? { allowed_extensions: [firefoxId] } : { allowed_origins: [`chrome-extension://${chromiumId}/`] }),
    } });
  };
  if (platform === 'linux') {
    for (const [name, dir] of [['Chrome', 'google-chrome'], ['Chromium', 'chromium'], ['Brave', 'BraveSoftware/Brave-Browser']]) add(name, p.join(config, dir, 'NativeMessagingHosts'));
    add('Firefox', p.join(root ? base : home, '.mozilla', 'native-messaging-hosts'), true);
  } else if (platform === 'darwin') {
    const support = root ? base : p.join(home, 'Library', 'Application Support');
    for (const [name, dir] of [['Chrome', 'Google/Chrome'], ['Brave', 'BraveSoftware/Brave-Browser']]) add(name, p.join(support, dir, 'NativeMessagingHosts'));
    add('Firefox', p.join(support, 'Mozilla', 'NativeMessagingHosts'), true);
  } else {
    add('Chrome', p.join(hostDir, 'chrome')); add('Brave', p.join(hostDir, 'brave')); add('Firefox', p.join(hostDir, 'firefox'), true);
  }
  const launcherText = platform === 'win32' ? `@echo off\r\n"${node}" "${script}" %*\r\n` : `#!/bin/sh\nexec ${shellQuote(node)} ${shellQuote(script)} "$@"\n`;
  const registry = platform === 'win32' ? manifests.map(({ browser, file }) => {
    const vendor = browser === 'Firefox' ? 'Mozilla' : browser === 'Brave' ? 'BraveSoftware\\Brave-Browser' : 'Google\\Chrome';
    return `reg add "HKCU\\Software\\${vendor}\\NativeMessagingHosts\\com.vigil.bridge" /ve /t REG_SZ /d "${file}" /f`;
  }) : [];
  return { platform, hostDir, script, launcher, launcherText, manifests, registry };
}
async function atomic(file, content, mode) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${process.pid}`;
  const handle = await fs.open(temp, 'wx', mode);
  try { await handle.writeFile(content); await handle.chmod(mode); await handle.sync(); } finally { await handle.close(); }
  await fs.rename(temp, file);
}
export async function install(options = {}) {
  const plan = installationPlan(options);
  if (!options.dryRun) {
    await atomic(plan.script, await fs.readFile(source), 0o600);
    await atomic(plan.launcher, plan.launcherText, 0o700);
    for (const { file, manifest } of plan.manifests) await atomic(file, JSON.stringify(manifest, null, 2) + '\n', 0o600);
  }
  return plan;
}
async function main(args) {
  const options = {};
  const names = { '--root': 'root', '--platform': 'platform', '--chromium-id': 'chromiumId', '--firefox-id': 'firefoxId', '--node': 'node' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dry-run') options.dryRun = true;
    else if (names[args[i]] && args[i + 1]) options[names[args[i]]] = args[++i];
    else throw new Error(`Unknown or incomplete option: ${args[i]}`);
  }
  const plan = await install(options);
  console.log(JSON.stringify({ dryRun: Boolean(options.dryRun), host: plan.launcher, manifests: plan.manifests.map(({ browser, file }) => ({ browser, file })), registryInstructions: plan.registry }, null, 2));
  if (!options.chromiumId) console.log('Firefox manifest only. Add --chromium-id <extension ID> for Chromium browsers.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
