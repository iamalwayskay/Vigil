import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

test('the app server serves the compiled friend renderer rather than the retired static UI', () => {
  const main = read('app-server/server.mjs');
  assert.match(main, /staticDir: path\.join\(APP_DIR, 'renderer', 'dist'\)/);
  assert.doesNotMatch(main, /'ui'/);
});

test('release construction includes the compiled renderer and builds it before launch or packaging', () => {
  const packager = read('scripts/package-vigil.mjs');
  const pkg = JSON.parse(read('package.json'));
  assert.match(packager, /path\.join\(REPO, 'renderer', 'dist'\)/);
  assert.match(packager, /await buildTrackerd/);
  assert.match(packager, /path\.join\(REPO, 'systemd',/);
  assert.match(pkg.scripts.app, /pnpm renderer:build/);
  assert.match(pkg.scripts.package, /pnpm renderer:build/);
});

test('the browser tab hides window controls; a preload with them still gets them', async () => {
  const titlebar = read('renderer/src/shell/Titlebar.tsx');
  assert.match(titlebar, /className="vigil-titlebar"/);
  assert.match(titlebar, /\{shell\.windowControls && <>[\s\S]*aria-label="Maximize window"[\s\S]*aria-label="Close window"[\s\S]*<\/>\}/);
  const { connectShellBridge } = await import('../renderer/src/bridge.ts');
  const call = async () => ({ maximized: true });
  assert.equal(connectShellBridge({ trackerStatus: call }).windowControls, false);
  assert.equal(connectShellBridge({ trackerStatus: call, winMin: call, winToggleMax: call, winClose: call }).windowControls, true);
});

test('desktop shell has one type family and an explicit dark theme', () => {
  const theme = read('renderer/src/theme/plinth.css');
  const app = read('renderer/src/app.css');
  assert.match(theme, /\[data-theme=['"]dark['"]\]/);
  assert.match(theme, /--pl-display:\s*var\(--pl-body\)/);
  assert.match(app, /\.vigil-titlebar/);
  assert.match(app, /-webkit-app-region:\s*drag/);
});
