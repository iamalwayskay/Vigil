import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER_DIR = path.join(ROOT, 'renderer', 'src');
const UI_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.css', '.html']);
const FORBIDDEN = [
  ['innerHTML', /\.innerHTML\b|\binnerHTML\s*=|dangerouslySetInnerHTML/],
];

function uiFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return uiFiles(file);
    return UI_EXTENSIONS.has(path.extname(entry.name)) ? [file] : [];
  });
}

test('broad tracker verification uses idle I/O priority and bounded parallelism', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['test:trackerd'], /CARGO_BUILD_JOBS=\$\{CARGO_BUILD_JOBS:-2\}/);
  assert.match(pkg.scripts['test:trackerd'], /ionice -c3 cargo test/);
});

test('renderer source excludes forbidden DOM patterns', () => {
  for (const file of uiFiles(RENDERER_DIR)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const [name, pattern] of FORBIDDEN) {
      assert.doesNotMatch(source, pattern, `${path.relative(ROOT, file)} contains forbidden ${name}`);
    }
  }
});

test('the shared channel table is the one fixed renderer bridge', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'shared', 'app-channels.mjs'), 'utf8');
  const http = fs.readFileSync(path.join(ROOT, 'renderer', 'src', 'http-bridge.ts'), 'utf8');
  assert.equal((preload.match(/export const CHANNELS = /g) ?? []).length, 1);
  for (const method of ['captureStatus', 'captureSetupSource', 'captureRevokeSource', 'captureStart', 'captureStop', 'capturePause', 'captureResume']) {
    assert.match(preload, new RegExp(`\\b${method}\\s*:`), `missing fixed ${method} bridge method`);
  }
  assert.match(http, /tw\.onCapture = /);
  assert.doesNotMatch(preload, /pairing|browserProfiles|EnrollBrowser|BrowserTitle|RevokeBrowser/i);
  assert.doesNotMatch(preload,
    /captureTimeline|\bday\s*:|reviewRequest|ask|insights|goals\s*:|management|privacyNetwork|localData/i);
  for (const method of ['readDay', 'navigateDay', 'readEvidence', 'readScreenshot', 'correctReview', 'saveTargets', 'setZoom', 'exportPng']) {
    assert.match(preload, new RegExp(`\\b${method}\\s*:`), `missing fixed friend-renderer ${method} bridge method`);
  }
  for (const method of ['saveSummaryPng']) {
    assert.match(preload, new RegExp(`\\b${method}\\s*:`));
  }
  assert.doesNotMatch(preload, /reviewRequest|captureRequest|genericRequest/);
});

test('capture IPC remains a fixed main-process surface with no window lifecycle side effects', () => {
  const main = fs.readFileSync(path.join(ROOT, 'app-server', 'handlers.mjs'), 'utf8');
  for (const channel of ['status', 'setup-source', 'revoke-source', 'start', 'stop', 'pause', 'resume']) {
    assert.match(main, new RegExp(`'tw:capture:${channel}':`));
  }
  assert.doesNotMatch(main,
    /tw:capture:timeline|tw:day|tw:review:|tw:evidence:|tw:local-data:|tw:management:|tw:privacy:network|tw:data:/);
  assert.doesNotMatch(main,
    /create(?:Review|Management|Evidence|LocalData)Readback|saveExport|evidenceIpc/);
  assert.doesNotMatch(main, /'tw:capture:(?:request|http|fetch|socket)/i);
  assert.doesNotMatch(main, /tw:capture:(?:browser|enroll)|pairing|browserProfiles/i);
  assert.doesNotMatch(main, /MUTATION_TIMEOUT_MS/);
  assert.match(main, /trackerControl\.pause\(\)/);
  assert.doesNotMatch(main, /captureClients\.mutation\.(?:setup|start|stop|pause|resume)/);
  // The tray menu, its pause item and status line moved to traybar/src/menu.rs
  // and traybar/src/capture.rs, with their tests there. No window lifecycle here.
  assert.doesNotMatch(main, /BrowserWindow|win\.on\(/);
});

test('Vigil ships no observation extension or native-host runtime', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'capture-extension')), false);
  for (const relative of [
    'app-server/handlers.mjs', 'app-server/http-server.mjs', 'shared/app-channels.mjs']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    assert.doesNotMatch(source, /\/v1\/browser\/profiles|pairing code|enroll-browser|browser-profiles/i,
      relative);
  }
});

test('the app server listens on loopback only, through its socket unit', () => {
  const server = fs.readFileSync(path.join(ROOT, 'app-server', 'server.mjs'), 'utf8');
  const socket = fs.readFileSync(path.join(ROOT, 'systemd', 'vigil-app.socket.in'), 'utf8');
  assert.match(server, /listen\(Number\(process\.env\.VIGIL_APP_PORT\) \|\| APP_PORT, '127\.0\.0\.1'\)/);
  assert.match(server, /listen\(\{ fd: 3 \}\)/);
  assert.deepEqual(socket.match(/^ListenStream=.*$/gm), ['ListenStream=127.0.0.1:5610']);
  assert.doesNotMatch(server, /0\.0\.0\.0|'::'|localhost/);
});

function parseDesktop(relative) {
  return Object.fromEntries(fs.readFileSync(path.join(ROOT, relative), 'utf8')
    .split(/\r?\n/).filter(line => line && !line.startsWith('[') && !line.startsWith('#'))
    .map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
}

function parseUnit(relative) {
  return Object.fromEntries(fs.readFileSync(path.join(ROOT, relative), 'utf8')
    .split(/\r?\n/).filter(line => line && !line.startsWith('[') && !line.startsWith('#'))
    .map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
}

test('interventions reach the one renderer page over its event stream', () => {
  const main = fs.readFileSync(path.join(ROOT, 'app-server/handlers.mjs'), 'utf8');
  assert.doesNotMatch(main, /BrowserWindow|popup\.html/);
  assert.match(main, /emit\('tw:intervention', intervention\)/);
});

test('package exposes Vigil as the product identity', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'vigil');
  assert.equal(pkg.productName, 'Vigil');
});

test('the app server reads guard status through the Vigil guard unit and logs as vigil-app', () => {
  const main = fs.readFileSync(path.join(ROOT, 'app-server/handlers.mjs'), 'utf8')
    + fs.readFileSync(path.join(ROOT, 'app-server/server.mjs'), 'utf8');
  assert.match(main, /systemctl', \['--user', 'is-active', PATHS\.guardService\]/);
  assert.match(main, /systemctl', \['--user', 'restart', PATHS\.guardService\]/);
  assert.match(main, /\[vigil-app\] uncaught:/);
  assert.doesNotMatch(main, /\[tw-gui\]/);
});

test('Vigil desktop identity launches one KDE Wayland application', () => {
  const desktop = parseDesktop('assets/vigil.desktop');
  assert.equal(desktop.Type, 'Application');
  assert.equal(desktop.Name, 'Vigil');
  assert.equal(desktop.Exec, '@RELEASE@/vigil');
  assert.equal(desktop.StartupWMClass, 'Vigil');
  assert.equal(desktop.Terminal, 'false');

  const legacy = parseDesktop('assets/timewatcher.desktop');
  assert.equal(legacy.Hidden, 'true');
  assert.equal(legacy.NoDisplay, 'true');
  assert.doesNotMatch(legacy.Exec ?? '', /\.local\/bin\/timewatcher/);
});

test('Vigil guard service has no donor conflict or capture socket', () => {
  const source = fs.readFileSync(path.join(ROOT, 'daemon/vigil.service'), 'utf8');
  assert.doesNotMatch(source, /Conflicts=|VIGIL_CAPTURE_SOCKET/);
  assert.match(source, /Environment=VIGIL_GUARD_LAYOUT=vigil/);
});


test('Vigil launcher is rendered with an explicit release at activation', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts/vigil-launcher'), 'utf8');
  assert.doesNotMatch(source, /VIGIL_APP_ROOT|\$\{?HOME\}?|~\//);
  assert.match(source,
    /exec "@RELEASE@\/vigil" "\$@"/);
});

test('disabled beta capabilities start no guard or capture background worker', () => {
  const guard = fs.readFileSync(path.join(ROOT, 'daemon/timewatcherd.mjs'), 'utf8');
  assert.doesNotMatch(guard, /createVigilActionDispatcher|actionDispatcher\.run\(/);
});

test('launching the packaged runtime never performs migration', () => {
  const paths = fs.readFileSync(path.join(ROOT, 'shared/paths.mjs'), 'utf8');
  const launcher = fs.readFileSync(path.join(ROOT, 'scripts/vigil-launcher'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'app-server/handlers.mjs'), 'utf8');
  assert.match(paths, /guardService:\s*GUARD_LAYOUT === 'legacy'\s*\?\s*'timewatcher\.service'/);
  assert.match(launcher, /@RELEASE@\/vigil/);
  assert.doesNotMatch(launcher, /install|cutover|migrat|\bcp\b|\brsync\b/i);
  assert.match(main, /PATHS\.guardService/);
  assert.doesNotMatch(main, /vigil-cutover|copyFile|renameSync\([^)]*timewatcher/i);
});

test('shipped desktop runtime never reads browser profile or History databases', () => {
  for (const base of ['app-server', 'daemon', 'shared']) {
    for (const file of uiFiles(path.join(ROOT, base))) {
      const relative = path.relative(ROOT, file);
      const source = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(source, /recentSites|tw:recentSites|Recently visited|places\.sqlite|cookies\.sqlite|sqlite3/i,
        relative);
      assert.doesNotMatch(source, /\/History\b/, relative);
    }
  }
});

test('current guard notifications use Vigil while legacy labels stay scoped', () => {
  const daemon = fs.readFileSync(path.join(ROOT, 'daemon/timewatcherd.mjs'), 'utf8');
  assert.match(daemon, /notify-send', \['-a', 'Vigil'/);
  assert.match(daemon, /`Vigil closed \$\{e\.proc\}/);
  assert.doesNotMatch(daemon, /Time Watcher|TimeWatcher/);
});

test('guard handoff closes control intake before durable handoff work', () => {
  const daemon = fs.readFileSync(path.join(ROOT, 'daemon/timewatcherd.mjs'), 'utf8');
  assert.match(daemon, /handoffInFlight = true;\s*controlIntake\.stop\(\);/);
  assert.match(daemon, /drain: drainControl/);
  assert.doesNotMatch(daemon, /fs\.watch\(PATHS\.(?:controlDir|configDir)/);
});
