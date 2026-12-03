import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { installationPlan, install } from '../extension/host/install-host.mjs';
import { buildPolicy, hostPaths, encodeMessage } from '../extension/host/vigil-bridge.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const extension = path.join(root, 'extension');
execFileSync(process.execPath, [path.join(extension, 'scripts/build.mjs')]);
for (const engine of ['chromium', 'firefox', 'safari']) {
  test(`${engine}: valid manifest, assets, modules, no personal key or legacy strings`, async () => {
    const dir = path.join(extension, 'dist', engine);
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3); assert.equal(manifest.name, 'Vigil'); assert.equal(manifest.key, undefined);
    const files = [...Object.values(manifest.icons), manifest.action.default_popup, manifest.action.default_icon, manifest.options_ui.page, ...(manifest.background.scripts ?? []), ...(manifest.background.service_worker ? [manifest.background.service_worker] : [])];
    for (const file of files) await fs.access(path.join(dir, file));
    async function walk(folder) {
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) { await walk(file); continue; }
        if (!/\.(?:mjs|json|html|css)$/.test(file)) continue;
        const text = await fs.readFile(file, 'utf8');
        assert.doesNotMatch(text, /\/home\/kay|Time Watcher|innerHTML/);
        for (const match of text.matchAll(/(?:from\s+|import\s*)['"](\.[^'"]+)['"]/g)) await fs.access(path.resolve(folder, match[1]));
        for (const match of text.matchAll(/(?:src|href)="([^"#]+)"/g)) if (!match[1].includes(':')) await fs.access(path.resolve(folder, match[1]));
      }
    }
    await walk(dir);
    if (engine === 'firefox') { assert.equal(manifest.browser_specific_settings.gecko.id, 'vigil@vigil.local'); assert.equal(manifest.background.service_worker, undefined); }
    else assert.equal(manifest.background.service_worker, 'background.mjs');
  });
}
test('build cleans stale output, remains reproducible and has no runtime dependencies', async () => {
  const file = path.join(extension, 'dist/chromium/manifest.json'), before = await fs.readFile(file, 'utf8');
  const stale = path.join(extension, 'dist/chromium/stale.txt'); await fs.writeFile(stale, 'stale');
  execFileSync(process.execPath, [path.join(extension, 'scripts/build.mjs')]);
  await assert.rejects(fs.access(stale)); assert.equal(await fs.readFile(file, 'utf8'), before);
  const pkg = JSON.parse(await fs.readFile(path.join(extension, 'package.json'), 'utf8')); assert.equal(pkg.dependencies, undefined);
});
test('all OS installer plans stay in isolated root and use engine-specific allowlists', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'vigil-host-'));
  try {
    for (const platform of ['linux', 'darwin', 'win32']) {
      const plan = installationPlan({ platform, root: temporary, chromiumId: 'a'.repeat(32) });
      for (const { file, manifest } of plan.manifests) {
        assert.ok(file.startsWith(temporary + path.sep)); assert.ok(manifest.path.startsWith(temporary + path.sep));
        assert.notEqual(Boolean(manifest.allowed_origins), Boolean(manifest.allowed_extensions));
      }
      if (platform === 'win32') assert.equal(plan.registry.length, 3);
    }
    await install({ root: temporary, dryRun: true }); assert.deepEqual(await fs.readdir(temporary), []);
    const plan = await install({ root: temporary, chromiumId: 'a'.repeat(32) });
    for (const { file } of plan.manifests) assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).name, 'com.vigil.bridge');
    await fs.access(plan.script); await fs.access(plan.launcher);
    const output = execFileSync(process.execPath, [path.join(extension, 'host/install-host.mjs'), '--dry-run', '--root', path.join(temporary, 'dry')], { encoding: 'utf8' });
    assert.match(output, /"dryRun": true/); await assert.rejects(fs.access(path.join(temporary, 'dry')));
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
});
test('installer rejects invalid origins; Windows paths are native, macOS/Linux honor config roots', () => {
  assert.throws(() => installationPlan({ chromiumId: 'evil/..' }));
  assert.throws(() => installationPlan({ firefoxId: '../../evil' }));
  const win = installationPlan({ platform: 'win32', home: 'C:\\Users\\Test', env: {}, node: 'C:\\Program Files\\nodejs\\node.exe', chromiumId: 'b'.repeat(32) });
  assert.ok(win.launcher.startsWith('C:\\Users\\Test\\'));
  assert.match(win.launcherText, /"C:\\Program Files\\nodejs\\node.exe"/);
  assert.equal(hostPaths({ platform: 'linux', home: '/tmp/test', env: {} }).config, '/tmp/test/.config/vigil/guard/config.json');
  assert.equal(hostPaths({ platform: 'darwin', home: '/tmp/test', env: {} }).token, '/tmp/test/Library/Application Support/vigil/app-token');
});
test('native policy matches session snapshots, live profiles and expiring passes', () => {
  const config = { profiles: [{ id: 'work', sites: ['example.com', 'video.test'], mode: 'block' }] };
  const state = { active: true, profileId: 'work', sessionSites: ['social.test'], sitePasses: { 'example.com': { until: 200 } } };
  assert.deepEqual(buildPolicy(state, config, 100).sites, ['social.test', 'video.test']);
  assert.deepEqual(buildPolicy(state, config, 300).sites, ['social.test', 'example.com', 'video.test']);
  assert.deepEqual(buildPolicy({ active: false }, config), { active: false });
});
test('native host frames stdout, reads private test roots only and rejects huge input', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'vigil-protocol-'));
  let child;
  try {
    const paths = hostPaths({ env: { XDG_CONFIG_HOME: path.join(temp, 'config'), XDG_STATE_HOME: path.join(temp, 'state') }, platform: 'linux', home: temp });
    await fs.mkdir(path.dirname(paths.state), { recursive: true }); await fs.mkdir(path.dirname(paths.config), { recursive: true });
    await fs.writeFile(paths.state, JSON.stringify({ active: false })); await fs.writeFile(paths.config, '{}');
    await fs.writeFile(paths.token, 'fixture-token', { mode: 0o600 });
    child = spawn(process.execPath, [path.join(extension, 'host/vigil-bridge.mjs')], { env: { ...process.env, XDG_CONFIG_HOME: path.join(temp, 'config'), XDG_STATE_HOME: path.join(temp, 'state') }, stdio: ['pipe', 'pipe', 'pipe'] });
    let received = Buffer.alloc(0); const messages = [];
    const first = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('host timeout')), 3000);
      child.stdout.on('data', (chunk) => { received = Buffer.concat([received, chunk]); while (received.length >= 4 && received.length >= 4 + received.readUInt32LE(0)) { const size = received.readUInt32LE(0); messages.push(JSON.parse(received.subarray(4, 4 + size))); received = received.subarray(4 + size); clearTimeout(timeout); resolve(); } });
    });
    await first; assert.deepEqual(messages[0], { policy: { active: false }, token: 'fixture-token' });
    const frame = encodeMessage({ cmd: 'policy' }); child.stdin.write(frame.subarray(0, 2)); child.stdin.write(frame.subarray(2));
    const exit = new Promise((resolve) => child.once('exit', resolve));
    const bad = Buffer.alloc(4); bad.writeUInt32LE(1000000); child.stdin.end(bad);
    await exit; assert.equal(child.exitCode, 0);
    assert.equal(await fs.readFile(paths.state, 'utf8'), '{"active":false}');
  } finally { child?.kill(); await fs.rm(temp, { recursive: true, force: true }); }
});
