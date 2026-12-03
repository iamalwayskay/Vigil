#!/usr/bin/env node
// Repository-owned release construction and reversible XDG registration.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const mkdir = dir => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const TRACKER_START_ORDER = ['vigil-tracker.service', 'vigil-classifier.timer', 'vigil-app.socket', 'vigil-tray.service'];
const TRACKER_STOP_ORDER = [...TRACKER_START_ORDER].reverse().flatMap(unit =>
  unit === 'vigil-app.socket' ? [unit, 'vigil-app.service'] : [unit]).concat('vigil-classifier.service');
const RETIRED_UNITS = ['vigil-activity.service', 'vigil-browser.socket', 'vigil-browser.service',
  'vigil-tracker-watchdog.timer', 'vigil-tracker-watchdog.service'];
const RETIRED_STOP_ORDER = [...RETIRED_UNITS.filter(unit => !unit.endsWith('.service')),
  ...RETIRED_UNITS.filter(unit => unit.endsWith('.service')).reverse()];
const REQUIRED_RUNTIME_MEMBERS = [
  'vigil', 'classify', 'LICENSE', 'app/package.json', 'app/renderer/dist/index.html',
  'app/daemon/timewatcherd.mjs', 'app/assets/icon.png', 'trackerd/trackerd', 'tray/vigil-tray',
  'systemd/vigil-tracker.service.in', 'systemd/vigil-classifier.service.in',
  'systemd/vigil-classifier.timer.in', 'systemd/vigil-app.service.in',
  'systemd/vigil-app.socket.in', 'systemd/vigil-tray.service.in',
];
const TRACKER_UNITS = ['vigil-tracker.service', 'vigil-classifier.service'];
const TRACKER_EXECUTABLES = ['@RELEASE@/trackerd/trackerd'];
function safePath(file) {
  if (!/^\/[A-Za-z0-9_./+-]+$/.test(file) || path.resolve(file) !== file) throw Error('unsafe package path');
  let at = '/';
  for (const component of file.split('/').filter(Boolean)) {
    at = path.join(at, component);
    if (fs.existsSync(at) && fs.lstatSync(at).isSymbolicLink()) throw Error('linked package path');
  }
}
export function resolveDependencyRoot(file) {
  const resolved = fs.realpathSync(file);
  if (!path.isAbsolute(resolved) || !fs.statSync(resolved).isDirectory()) throw Error('invalid dependency root');
  return resolved;
}
export function trayPresent(release) {
  return fs.existsSync(path.join(release, 'systemd/vigil-tray.service.in'));
}
const APP_SERVER_RUNTIME_MEMBERS = ['app/app-server/server.mjs', 'app/app-server/handlers.mjs', 'app/app-server/http-server.mjs',
  'app/app-server/open.mjs', 'app/shared/app-channels.mjs'];
export function appServerPresent(release) {
  const socket = fs.existsSync(path.join(release, 'systemd/vigil-app.socket.in'));
  const service = fs.existsSync(path.join(release, 'systemd/vigil-app.service.in'));
  if (socket !== service) throw Error('incomplete app server unit pair');
  return socket;
}
function appServerCommand(release) {
  const lines = fs.readFileSync(path.join(release, 'systemd/vigil-app.service.in'), 'utf8').match(/^ExecStart=.*$/gm) ?? [];
  const argv = lines.length === 1 ? lines[0].slice('ExecStart='.length).trim().split(/\s+/) : [];
  if (argv[0] !== '/usr/bin/node' || argv[1] !== '@RELEASE@/app/app-server/server.mjs' || argv.length !== 2) throw Error('invalid app server unit command');
  const socket = fs.readFileSync(path.join(release, 'systemd/vigil-app.socket.in'), 'utf8').match(/^ListenStream=.*$/gm) ?? [];
  if (socket.length !== 1 || socket[0] !== 'ListenStream=127.0.0.1:5610') throw Error('app server socket must be 127.0.0.1:5610 only');
  return argv.map(token => token.replaceAll('@RELEASE@', release));
}
function trackerStartOrder() { return TRACKER_START_ORDER; }
function trayCommand(release) {
  const lines = fs.readFileSync(path.join(release, 'systemd/vigil-tray.service.in'), 'utf8').match(/^ExecStart=.*$/gm) ?? [];
  const argv = lines.length === 1 ? lines[0].slice('ExecStart='.length).trim().split(/\s+/) : [];
  if (argv[0] !== '@RELEASE@/tray/vigil-tray') throw Error('invalid tray unit command');
  return argv.map(token => token.replaceAll('@RELEASE@', release));
}
function trackerUnitCommand(release, unit) {
  const lines = fs.readFileSync(path.join(release, `systemd/${unit}.in`), 'utf8').match(/^ExecStart=.*$/gm) ?? [];
  const argv = lines.length === 1 ? lines[0].slice('ExecStart='.length).trim().split(/\s+/) : [];
  if (!TRACKER_EXECUTABLES.includes(argv[0])) throw Error(`invalid tracker unit command: ${unit}`);
  return argv;
}
// The rendered argv of each tracker unit, used to verify what systemd loaded.
export function trackerCommands(release) {
  const commands = new Map(TRACKER_UNITS.map(unit => [unit, trackerUnitCommand(release, unit).map(token => token.replaceAll('@RELEASE@', release))]));
  if (new Set([...commands.values()].map(argv => argv[0])).size !== 1) throw Error('mixed tracker unit commands');
  return commands;
}
function validateRuntimeMembers(root) {
  trackerCommands(root); trayCommand(root); appServerCommand(root);
  for (const banned of ['electron', 'app/electron']) if (fs.existsSync(path.join(root, banned))) throw Error(`release ships Electron: ${banned}`);
  for (const member of [...REQUIRED_RUNTIME_MEMBERS, ...APP_SERVER_RUNTIME_MEMBERS]) {
    const file = path.join(root, member);
    let stat;
    try { stat = fs.lstatSync(file); } catch { throw Error(`required runtime member missing: ${member}`); }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw Error(`invalid runtime member: ${member}`);
  }
}
function atomic(file, bytes, mode = 0o600) {
  safePath(file); mkdir(path.dirname(file));
  const temp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(temp, 'wx', mode);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
  const dir = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}
function pressured() {
  return ['io', 'memory'].some(kind => {
    try {
      const value = Number(fs.readFileSync(`/proc/pressure/${kind}`, 'utf8').match(/^full avg10=(\S+)/m)?.[1]);
      return !Number.isFinite(value) || value >= 5;
    } catch { return true; }
  });
}
async function run(command, args, { gate = false, ...options } = {}) {
  if (gate && pressured()) throw Error('packaging paused: I/O or memory pressure');
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: REPO, stdio: 'inherit', detached: gate, ...options });
    let pressure = false;
    const timer = gate ? setInterval(() => {
      if (pressured()) { pressure = true; try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ } }
    }, 1000) : null;
    child.on('error', reject);
    child.on('exit', code => { clearInterval(timer); code === 0 && !pressure ? resolve() : reject(Error(pressure ? 'packaging paused: pressure' : `${command} failed (${code})`)); });
  });
}
async function fileHash(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function inventory(root, relative = '') {
  const files = [];
  for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
    const member = path.join(relative, name);
    if (member === 'RELEASE.json') continue;
    const file = path.join(root, member), stat = fs.lstatSync(file);
    if (stat.isDirectory()) files.push(...await inventory(root, member));
    else if (stat.isFile() && stat.nlink === 1) files.push({ path: member, mode: stat.mode & 0o7777, size: stat.size, sha256: await fileHash(file) });
    else throw Error(`release integrity: unsafe member ${member}`);
  }
  return files;
}
export async function sealRelease(candidate, releases) {
  safePath(candidate); safePath(releases); mkdir(releases);
  try {
    validateRuntimeMembers(candidate);
    const manifest = JSON.stringify({ schemaVersion: 1, product: 'Vigil', files: await inventory(candidate) }, null, 2) + '\n';
    const destination = path.join(releases, digest(manifest));
    atomic(path.join(candidate, 'RELEASE.json'), manifest);
    if (fs.existsSync(destination)) {
      await verifyRelease(destination);
      if (candidate === destination || path.dirname(candidate) === '/') throw Error('unsafe duplicate release candidate');
      fs.rmSync(candidate, { recursive: true });
      return destination;
    }
    fs.renameSync(candidate, destination);
    return destination;
  } catch (error) {
    if (path.basename(candidate).startsWith('.building-') && fs.existsSync(candidate)) fs.rmSync(candidate, { recursive: true });
    throw error;
  }
}
export async function verifyRelease(release) {
  safePath(release);
  validateRuntimeMembers(release);
  const bytes = fs.readFileSync(path.join(release, 'RELEASE.json'));
  const manifest = JSON.parse(bytes);
  if (path.basename(release) !== digest(bytes) || manifest.schemaVersion !== 1 || manifest.product !== 'Vigil' ||
      JSON.stringify(await inventory(release)) !== JSON.stringify(manifest.files)) throw Error('release integrity mismatch');
  return manifest;
}
export function registrationFiles(release, roots) {
  const { config, state, data, runtime } = roots;
  for (const value of [release, config, state, data, runtime]) safePath(value);
  const environment = `Environment=VIGIL_GUARD_LAYOUT=vigil\nEnvironment=XDG_CONFIG_HOME=${config}\nEnvironment=XDG_STATE_HOME=${state}\nEnvironment=XDG_DATA_HOME=${data}\nEnvironment=XDG_RUNTIME_DIR=${runtime}\n`;
  const desktop = `[Desktop Entry]\nType=Application\nName=Vigil\nComment=Local activity and focus\nExec=${release}/vigil\nIcon=${release}/app/assets/icon.png\nTerminal=false\nStartupWMClass=Vigil\nCategories=Utility;\n`;
  const captureDesktop = `[Desktop Entry]\nType=Application\nName=Vigil Capture Helper\nExec=${release}/trackerd/native/vigil-context-capture\nNoDisplay=true\nX-KDE-DBUS-Restricted-Interfaces=org.kde.KWin.ScreenShot2\n`;
  const guard = fs.readFileSync(path.join(release, 'app/daemon/vigil.service'), 'utf8')
    .replace(/^ExecStart=.*$/m, `ExecStart=/usr/bin/node ${release}/app/daemon/timewatcherd.mjs`)
    .replace(/^Environment=VIGIL_ACTION_SECRET=.*$/m, `Environment=VIGIL_ACTION_SECRET=${state}/vigil/vigil-actions.secret`)
    .replace('[Service]\n', `[Service]\n${environment}`);
  const unit = name => fs.readFileSync(path.join(release, `systemd/${name}.in`), 'utf8')
    .replaceAll('@RELEASE@', release)
    .replaceAll('@DATA_DIR@', data)
    .replaceAll('@STATE_DIR@', state)
    .replaceAll('@CONFIG_DIR@', config)
    .replaceAll('@RUNTIME_DIR@', runtime);
  return new Map([
    [`${config}/systemd/user/vigil.service`, guard],
    ...[...TRACKER_UNITS, 'vigil-classifier.timer', 'vigil-app.socket', 'vigil-app.service', 'vigil-tray.service']
      .map(name => [`${config}/systemd/user/${name}`, unit(name)]),
    [`${data}/applications/vigil.desktop`, desktop],
    ...(fs.existsSync(path.join(release, 'trackerd/native/vigil-context-capture'))
      ? [[`${data}/applications/vigil-context-capture.desktop`, captureDesktop]] : []),
    [`${roots.bin ?? `${data}/vigil/bin`}/vigil`, `#!/usr/bin/env bash\nset -euo pipefail\nexec "${release}/vigil" "$@"\n`],
  ]);
}
export function releaseBinding(release, roots) {
  return { release, releaseDigest: path.basename(release), registrations: [...registrationFiles(release, roots)].map(([file, body]) => ({ file, sha256: digest(body) })) };
}
function registrationMode(file) { return file.endsWith('/bin/vigil') ? 0o700 : 0o600; }
export async function stagePackage({ root, release }) {
  // A stage is deliberately not an alternate way to mutate the login manager.
  safePath(root);
  if (root === '/' || (fs.existsSync(root) && fs.readdirSync(root).length)) throw Error('requires a new empty staging root');
  await verifyRelease(release);
  const roots = { root, config: `${root}/config`, state: `${root}/state`, data: `${root}/data`, runtime: `${root}/run`, bin: `${root}/bin` };
  const files = registrationFiles(release, roots);
  const journal = { schemaVersion: 1, release, ...roots, files: [...files].map(([file, body]) => ({ file, sha256: digest(body) })), links: [] };
  for (const [target, unit] of [
    ['default.target', 'vigil.service'],
    ...trackerStartOrder(release).map(unit => ['graphical-session.target', unit]),
  ]) {
    journal.links.push({ file: `${roots.config}/systemd/user/${target}.wants/${unit}`, target: `../${unit}` });
  }
  mkdir(root);
  atomic(`${root}/package-stage.json`, JSON.stringify(journal));
  for (const dir of [roots.config, roots.data, roots.runtime, `${roots.state}/vigil`, `${roots.data}/vigil`]) mkdir(dir);
  for (const [file, body] of files) atomic(file, body, registrationMode(file));
  for (const link of journal.links) { mkdir(path.dirname(link.file)); fs.symlinkSync(link.target, link.file); }
  return roots;
}
export async function rollbackStage(root) {
  safePath(root);
  const journal = JSON.parse(fs.readFileSync(`${root}/package-stage.json`, 'utf8'));
  if (journal.root !== root || journal.schemaVersion !== 1) throw Error('invalid stage journal');
  for (const [key, suffix] of [['config', 'config'], ['state', 'state'], ['data', 'data'], ['runtime', 'run'], ['bin', 'bin']]) {
    if (journal[key] !== `${root}/${suffix}`) throw Error('stage journal roots changed');
  }
  const expected = registrationFiles(journal.release, journal);
  if (JSON.stringify([...expected.keys()]) !== JSON.stringify(journal.files.map(item => item.file))) throw Error('stage journal paths changed');
  for (const row of journal.files) if (fs.existsSync(row.file) && digest(fs.readFileSync(row.file)) !== row.sha256) throw Error(`rollback conflict: ${row.file}`);
  const expectedLinks = [
    'default.target.wants/vigil.service',
    ...trackerStartOrder(journal.release).map(unit => `graphical-session.target.wants/${unit}`),
  ];
  if (journal.links.length !== expectedLinks.length) throw Error('stage journal links changed');
  for (const [index, row] of journal.links.entries()) {
    if (row.file !== `${journal.config}/systemd/user/${expectedLinks[index]}` || row.target !== `../${path.basename(row.file)}`) throw Error('stage journal links changed');
    if (fs.existsSync(row.file) && fs.readlinkSync(row.file) !== row.target) throw Error(`rollback conflict: ${row.file}`);
  }
  for (const row of journal.links) if (fs.existsSync(row.file)) fs.unlinkSync(row.file);
  for (const row of journal.files) if (fs.existsSync(row.file)) fs.unlinkSync(row.file);
  // Evidence and the immutable release survive uninstall/rollback.
}
const executeFile = promisify(execFile);
async function serviceControl(args) {
  try { return (await executeFile('/usr/bin/systemctl', ['--user', ...args], { timeout: 15_000, maxBuffer: 65536 })).stdout.trim(); }
  catch (error) {
    if (['is-active', 'is-enabled'].includes(args[0]) && [1, 3, 4].includes(error.code)) return error.stdout.trim();
    throw error;
  }
}
function packageJournal(roots) { return `${roots.state}/vigil/package/transaction.json`; }
function saveJournal(roots, journal) { atomic(packageJournal(roots), JSON.stringify(journal, null, 2)); }
async function quiesceGuard(roots) {
  const state = `${roots.state}/vigil/guard/state.json`;
  if (fs.existsSync(state) && JSON.parse(fs.readFileSync(state, 'utf8')).active) {
    throw Error('finish the active focus session before replacing the guard');
  }
}
async function verifyLoadedUnit(control, unit, ...expected) {
  const command = await control(['show', unit, '--property=ExecStart', '--value']);
  const tokens = command.split(/[\s;]+/).map(token => token.replace(/^(?:path|argv\[\])=/, ''));
  if (!expected.every(token => tokens.includes(token))) throw Error(`loaded release mismatch: ${unit}`);
}
function savedFile(file) {
  safePath(file);
  if (!fs.existsSync(file)) return null;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.size > 1024 * 1024) throw Error(`unsafe previous registration: ${file}`);
  return { bytes: fs.readFileSync(file).toString('base64'), mode: stat.mode & 0o777 };
}
function transactionRows(release, roots) {
  return [...registrationFiles(release, roots), ...RETIRED_UNITS.map(unit => [`${roots.config}/systemd/user/${unit}`, null])]
    .map(([file, body]) => ({ file, before: savedFile(file), afterHash: body === null ? null : digest(body), body }));
}
function expectedTransactionPaths(release, roots, schemaVersion) {
  return [...registrationFiles(release, roots).keys(),
    ...(schemaVersion >= 3 ? RETIRED_UNITS.map(unit => `${roots.config}/systemd/user/${unit}`) : [])];
}
function verifyTransactionRows(rows, { requirePublished = false } = {}) {
  for (const row of rows) {
    safePath(row.file);
    if (!fs.existsSync(row.file)) {
      if (row.afterHash !== null && (requirePublished || row.before)) throw Error(`registration missing: ${row.file}`);
      continue;
    }
    const actual = digest(fs.readFileSync(row.file));
    const beforeHash = row.before ? digest(Buffer.from(row.before.bytes, 'base64')) : null;
    if (requirePublished && row.afterHash === null) throw Error(`retired registration returned: ${row.file}`);
    if (actual !== row.afterHash && actual !== beforeHash) throw Error(`rollback conflict: ${row.file}`);
  }
}
function publishTransactionRows(rows) {
  for (const row of rows) {
    if (row.body === null) {
      if (fs.existsSync(row.file)) fs.unlinkSync(row.file);
    } else atomic(row.file, row.body, registrationMode(row.file));
  }
}
function restoreTransactionRows(rows) {
  for (const row of rows) {
    if (row.before) atomic(row.file, Buffer.from(row.before.bytes, 'base64'), row.before.mode);
    else if (fs.existsSync(row.file)) fs.unlinkSync(row.file);
  }
}
async function unitStates(control, units) {
  const result = {};
  for (const unit of units) result[unit] = {
    active: await control(['is-active', unit]) === 'active',
    enabled: await control(['is-enabled', unit]) === 'enabled',
  };
  return result;
}
async function stopUnits(control, units, states) {
  for (const unit of units) {
    if (states[unit]?.active ||
      unit.endsWith('.service') && (states[unit.replace(/\.service$/, '.socket')]?.active ||
        states[unit.replace(/\.service$/, '.timer')]?.active)) await control(['stop', unit]);
    if (states[unit]?.enabled) await control(['disable', unit]);
  }
}
async function startTracker(control, release) {
  const order = trackerStartOrder(release);
  for (const unit of order) await control(['enable', unit]);
  for (const unit of order) {
    await control(['start', unit]);
    if (await control(['is-active', unit]) !== 'active') throw Error(`${unit} did not remain active`);
  }
}
async function restoreUnits(control, states) {
  const order = ['vigil.service', ...TRACKER_START_ORDER, 'vigil-classifier.service', 'vigil-app.service', ...RETIRED_UNITS];
  for (const unit of order) if (states[unit]?.enabled) await control(['enable', unit]);
  for (const unit of order) if (states[unit]?.active) await control(['start', unit]);
}
export async function activatePackage({ release, roots, control = serviceControl, quiesce = quiesceGuard }) {
  await verifyRelease(release);
  for (const dir of Object.values(roots)) safePath(dir);
  await quiesce(roots);
  const journalFile = packageJournal(roots);
  const previous = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile)) : null;
  if (previous && !['active', 'rolled-back'].includes(previous.phase)) throw Error('package transaction exists; rollback before replacement');
  if (previous?.phase === 'active') verifyTransactionRows(previous.files, { requirePublished: true });
  const units = [...RETIRED_STOP_ORDER, ...TRACKER_STOP_ORDER, 'vigil.service'];
  const states = await unitStates(control, units);
  const files = transactionRows(release, roots);
  const journal = { schemaVersion: 3, phase: 'prepared', ...releaseBinding(release, roots), roots, states, previous,
    files: files.map(({ body: _body, ...row }) => row) };
  saveJournal(roots, journal);
  try {
    mkdir(`${roots.state}/vigil`); mkdir(`${roots.data}/vigil`);
    await stopUnits(control, units, states);
    publishTransactionRows(files);
    await control(['daemon-reload']);
    await verifyLoadedUnit(control, 'vigil.service', `${release}/app/daemon/timewatcherd.mjs`);
    for (const [unit, argv] of trackerCommands(release)) await verifyLoadedUnit(control, unit, ...argv);
    await verifyLoadedUnit(control, 'vigil-tray.service', ...trayCommand(release));
    await verifyLoadedUnit(control, 'vigil-app.service', ...appServerCommand(release));
    await control(['enable', 'vigil.service']);
    await control(['start', 'vigil.service']);
    if (await control(['is-active', 'vigil.service']) !== 'active') throw Error('guard did not remain active');
    await startTracker(control, release);
    journal.phase = 'active'; saveJournal(roots, journal);
    return { status: 'active', release, journal: journalFile };
  } catch (error) {
    await rollbackPackage({ roots, control, quiesce });
    throw error;
  }
}
export async function rollbackPackage({ roots, control = serviceControl, quiesce = quiesceGuard }) {
  const journal = JSON.parse(fs.readFileSync(packageJournal(roots), 'utf8'));
  if (![2, 3].includes(journal.schemaVersion) || JSON.stringify(journal.roots) !== JSON.stringify(roots)) throw Error('package journal roots changed');
  if (journal.phase === 'rolled-back') return { status: 'already-rolled-back' };
  await verifyRelease(journal.release);
  const binding = releaseBinding(journal.release, roots);
  if (journal.releaseDigest !== binding.releaseDigest || JSON.stringify(journal.registrations) !== JSON.stringify(binding.registrations)) throw Error('package release binding changed');
  if (JSON.stringify(expectedTransactionPaths(journal.release, roots, journal.schemaVersion)) !== JSON.stringify(journal.files.map(row => row.file))) throw Error('package journal paths changed');
  verifyTransactionRows(journal.files, { requirePublished: journal.phase === 'active' });
  await quiesce(roots);
  journal.phase = 'rollback-intent'; saveJournal(roots, journal);
  const units = [...TRACKER_STOP_ORDER, 'vigil.service', ...(journal.schemaVersion >= 3 ? RETIRED_STOP_ORDER : [])];
  await stopUnits(control, units, await unitStates(control, units));
  restoreTransactionRows(journal.files);
  await control(['daemon-reload']);
  await restoreUnits(control, journal.states);
  journal.phase = 'rolled-back'; saveJournal(roots, journal);
  if (journal.previous?.phase === 'active') saveJournal(roots, journal.previous);
  return { status: 'rolled-back', evidence: 'retained' };
}
async function copyTree(source, target) {
  if (pressured()) throw Error('packaging paused: pressure');
  if (path.basename(source) === '__pycache__' || source.endsWith('.pyc')) return;
  const stat = fs.lstatSync(source);
  if (stat.isDirectory()) {
    mkdir(target);
    for (const name of fs.readdirSync(source).sort()) await copyTree(path.join(source, name), path.join(target, name));
  } else if (stat.isFile()) {
    mkdir(path.dirname(target));
    fs.copyFileSync(source, target, fs.constants.COPYFILE_FICLONE);
    fs.chmodSync(target, stat.mode & 0o111 ? 0o700 : 0o600);
  } else throw Error(`non-file package input: ${source}`);
}
// Release trackerd: two Cargo jobs, nice 10, idle I/O, stopped on pressure.
// Only the copy inside the release candidate is stripped.
export async function buildTrackerd(target, { runner = run, cargoTarget = path.join(REPO, 'trackerd/target') } = {}) {
  await runner('/usr/bin/ionice', [
    '-c3', '/usr/bin/nice', '-n', '10', process.env.CARGO ?? 'cargo',
    'build', '--release', '--locked', '--manifest-path', path.join(REPO, 'trackerd/Cargo.toml'), '--target-dir', cargoTarget,
  ], { gate: true, env: { ...process.env, CARGO_BUILD_JOBS: '2' } });
  const binary = path.join(target, 'trackerd');
  safePath(binary); mkdir(target);
  fs.copyFileSync(path.join(cargoTarget, 'release/trackerd'), binary);
  fs.chmodSync(binary, 0o700);
  await runner('/usr/bin/strip', ['--strip-all', binary], { gate: true });
}
// Release vigil-tray: same bounded build as trackerd.
export async function buildTray(target, { runner = run, cargoTarget = path.join(REPO, 'traybar/target') } = {}) {
  await runner('/usr/bin/ionice', [
    '-c3', '/usr/bin/nice', '-n', '10', process.env.CARGO ?? 'cargo',
    'build', '--release', '--locked', '--manifest-path', path.join(REPO, 'traybar/Cargo.toml'), '--target-dir', cargoTarget,
  ], { gate: true, env: { ...process.env, CARGO_BUILD_JOBS: '2' } });
  const binary = path.join(target, 'vigil-tray');
  safePath(binary); mkdir(target);
  fs.copyFileSync(path.join(cargoTarget, 'release/vigil-tray'), binary);
  fs.chmodSync(binary, 0o700);
  await runner('/usr/bin/strip', ['--strip-all', binary], { gate: true });
}
export async function buildNativeHelper({ runner = run, probe = executeFile, nativeDir = path.join(REPO, 'trackerd/native') } = {}) {
  if (!fs.existsSync(path.join(nativeDir, 'Makefile'))) return;
  try {
    await probe('pkg-config', ['--exists', 'Qt6Core', 'Qt6Gui', 'Qt6DBus'], { timeout: 5000, maxBuffer: 65536 });
  } catch (error) {
    if (error.code === 1 || error.code === 'ENOENT') return;
    throw error;
  }
  await runner('/usr/bin/ionice', ['-c3', '/usr/bin/nice', '-n', '10', 'make', '-j2', '-C', nativeDir], { gate: true });
}
export function releaseScripts() {
  const head = '#!/usr/bin/env bash\nset -euo pipefail\nrelease_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"\n';
  return {
    // Opens http://127.0.0.1:5610/ in the default browser (no Electron).
    vigil: `${head}export VIGIL_GUARD_LAYOUT=vigil\nexec /usr/bin/node "$release_dir/app/app-server/open.mjs" "$@"\n`,
    classify: `${head}exec /usr/bin/ionice -c3 /usr/bin/nice -n 15 "$release_dir/trackerd/trackerd" classify "$@"\n`,
  };
}
async function build() {
  if (pressured()) throw Error('packaging paused: pressure');
  const releases = path.join(REPO, 'release'); mkdir(releases);
  let candidate = fs.mkdtempSync(path.join(releases, `.building-${process.pid}-`));
  try {
    for (const name of ['app-server', 'shared', 'daemon', 'assets', 'LICENSES', 'helper', 'extension', 'package.json']) await copyTree(path.join(REPO, name), path.join(candidate, 'app', name));
    await copyTree(path.join(REPO, 'renderer', 'dist'), path.join(candidate, 'app', 'renderer', 'dist'));
    await buildTrackerd(path.join(candidate, 'trackerd'));
    await buildTray(path.join(candidate, 'tray'));
    for (const unit of [...TRACKER_UNITS, 'vigil-classifier.timer', 'vigil-app.socket', 'vigil-app.service', 'vigil-tray.service']) {
      await copyTree(path.join(REPO, 'systemd', `${unit}.in`), path.join(candidate, 'systemd', `${unit}.in`));
    }
    await copyTree(path.join(REPO, 'LICENSE'), path.join(candidate, 'LICENSE'));
    await buildNativeHelper();
    const helper = path.join(REPO, 'trackerd/native/vigil-context-capture');
    if (fs.existsSync(helper)) await copyTree(helper, path.join(candidate, 'trackerd/native/vigil-context-capture'));
    const scripts = releaseScripts();
    atomic(path.join(candidate, 'vigil'), scripts.vigil, 0o700);
    atomic(path.join(candidate, 'classify'), scripts.classify, 0o700);
    const release = await sealRelease(candidate, releases);
    candidate = null;
    return { release, manifest: path.join(release, 'RELEASE.json') };
  } finally {
    if (candidate && fs.existsSync(candidate)) fs.rmSync(candidate, { recursive: true });
  }
}
async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--root', '--release'].includes(args[i]) || !args[i + 1]) throw Error('usage: package-vigil build | stage --root NEW_ROOT --release RELEASE | rollback --root ROOT | verify --release RELEASE | activate --release RELEASE | uninstall');
    options[args[i].slice(2)] = args[i + 1];
  }
  if (mode === 'build') return build();
  if (mode === 'activate' || mode === 'uninstall') {
    const home = os.homedir();
    const roots = { config: process.env.XDG_CONFIG_HOME ?? `${home}/.config`, state: process.env.XDG_STATE_HOME ?? `${home}/.local/state`, data: process.env.XDG_DATA_HOME ?? `${home}/.local/share`, runtime: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`, bin: `${home}/.local/bin` };
    if (options.root) throw Error('activation does not accept a staging root');
    if (mode === 'uninstall') return rollbackPackage({ roots });
    if (path.dirname(options.release ?? '') !== `${REPO}/release` || !/^[a-f0-9]{64}$/.test(path.basename(options.release ?? ''))) throw Error('activate an explicit canonical release digest only');
    return activatePackage({ release: options.release, roots });
  }
  if (mode === 'stage') {
    if (!options.root || options.root === '/' || (fs.existsSync(options.root) && fs.readdirSync(options.root).length)) throw Error('requires a new empty staging root');
    return stagePackage(options);
  }
  if (mode === 'rollback' && options.root) return rollbackStage(options.root);
  if (mode === 'verify' && options.release) return verifyRelease(options.release);
  throw Error('unknown package operation');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(value => process.stdout.write(`${JSON.stringify(value ?? { status: 'removed-registrations-data-retained' })}\n`)).catch(error => { process.stderr.write(`vigil package: ${error.message}\n`); process.exitCode = 1; });
}
