import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { temporaryRoot as fixture, packageCandidate as candidate } from './fixtures/oss-package.mjs';
import { sealRelease, verifyRelease, stagePackage, rollbackStage, activatePackage, rollbackPackage,
  registrationFiles, releaseScripts } from '../scripts/package-vigil.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootsFor = root => ({ config: `${root}/config`, state: `${root}/state`, data: `${root}/data`, runtime: `${root}/run`, bin: `${root}/bin` });
const retiredUnits = ['vigil-activity.service', 'vigil-browser.socket', 'vigil-browser.service',
  'vigil-tracker-watchdog.timer', 'vigil-tracker-watchdog.service'];
function controller(roots, { fail = null } = {}) {
  const active = new Set(), enabled = new Set(), calls = [];
  let failed = false;
  const control = async args => {
    calls.push(args);
    const [op, unit] = args;
    if (fail === unit && op === 'start' && !failed) { failed = true; throw Error('injected start failure'); }
    if (op === 'is-active') return active.has(unit) ? 'active' : 'inactive';
    if (op === 'is-enabled') return enabled.has(unit) ? 'enabled' : 'disabled';
    if (op === 'start') active.add(unit);
    if (op === 'stop') active.delete(unit);
    if (op === 'enable') enabled.add(unit);
    if (op === 'disable') enabled.delete(unit);
    if (op === 'show') return fs.readFileSync(`${roots.config}/systemd/user/${unit}`, 'utf8').match(/^ExecStart=(.*)$/m)[1];
    return '';
  };
  return { control, active, enabled, calls };
}
test('release integrity rejects modified members before staging', async t => {
  const root = fixture(t);
  const release = await sealRelease(candidate(root), `${root}/release`);
  assert.equal((await verifyRelease(release)).product, 'Vigil');
  fs.writeFileSync(`${release}/app/package.json`, 'changed');
  await assert.rejects(stagePackage({ root: `${root}/stage`, release }), /release integrity/);
  assert.equal(fs.existsSync(`${root}/stage`), false);
});
test('identical releases share their digest and incomplete runtime cannot seal', async t => {
  const root = fixture(t);
  const first = await sealRelease(candidate(root, 'one'), `${root}/release`);
  assert.equal(await sealRelease(candidate(root, 'two'), `${root}/release`), first);
  const incomplete = candidate(root, '.building-missing');
  fs.unlinkSync(`${incomplete}/trackerd/trackerd`);
  await assert.rejects(sealRelease(incomplete, `${root}/release`), /required runtime member missing/);
  assert.equal(fs.existsSync(incomplete), false);
});
test('staging creates only consolidated registrations and rollback retains data', async t => {
  const root = fixture(t);
  const release = await sealRelease(candidate(root), `${root}/release`);
  const stage = `${root}/stage`;
  const roots = await stagePackage({ root: stage, release });
  assert.equal(fs.readlinkSync(`${roots.config}/systemd/user/graphical-session.target.wants/vigil-tracker.service`), '../vigil-tracker.service');
  for (const [file, body] of registrationFiles(release, roots)) {
    assert.equal(fs.readFileSync(file, 'utf8'), body);
    assert.doesNotMatch(body, /cutover|awatcher|5602|python|\/home\/kay/);
  }
  fs.writeFileSync(`${roots.data}/vigil/evidence`, 'retained');
  await rollbackStage(stage);
  assert.equal(fs.readFileSync(`${roots.data}/vigil/evidence`, 'utf8'), 'retained');
  assert.equal(fs.existsSync(`${roots.config}/systemd/user/vigil-tracker.service`), false);
});
test('staging rejects occupied roots and rollback rejects journal redirection', async t => {
  const root = fixture(t);
  await assert.rejects(stagePackage({ root: '/', release: '' }), /new empty staging root|unsafe package path/);
  fs.writeFileSync(`${root}/occupied`, 'keep');
  await assert.rejects(stagePackage({ root, release: '' }), /new empty staging root/);
  const release = await sealRelease(candidate(root), `${root}/release`);
  await stagePackage({ root: `${root}/stage`, release });
  const file = `${root}/stage/package-stage.json`;
  const journal = JSON.parse(fs.readFileSync(file));
  journal.files[0].file = `${root}/outside`;
  fs.writeFileSync(file, JSON.stringify(journal));
  await assert.rejects(rollbackStage(`${root}/stage`), /journal paths changed/);
});
test('activation and rollback use injected service control and preserve evidence', async t => {
  const root = fixture(t), roots = rootsFor(`${root}/install`);
  const release = await sealRelease(candidate(root), `${root}/release`);
  const manager = controller(roots);
  assert.equal((await activatePackage({ release, roots, control: manager.control })).status, 'active');
  assert.ok(manager.active.has('vigil-tracker.service'));
  assert.ok(manager.active.has('vigil-app.socket'));
  fs.writeFileSync(`${roots.data}/vigil/evidence`, 'retained');
  await rollbackPackage({ roots, control: manager.control });
  assert.equal(manager.active.size, 0);
  assert.equal(manager.enabled.size, 0);
  assert.equal(fs.readFileSync(`${roots.data}/vigil/evidence`, 'utf8'), 'retained');
});
test('failed activation restores previous registration bytes and service states', async t => {
  const root = fixture(t), roots = rootsFor(`${root}/install`);
  const release = await sealRelease(candidate(root), `${root}/release`);
  const file = `${roots.config}/systemd/user/vigil.service`;
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'previous unit');
  const manager = controller(roots, { fail: 'vigil-tracker.service' });
  manager.active.add('vigil.service'); manager.enabled.add('vigil.service');
  await assert.rejects(activatePackage({ release, roots, control: manager.control }), /injected start failure/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'previous unit');
  assert.deepEqual([...manager.active], ['vigil.service']);
});
for (const fail of [null, 'vigil-tracker.service']) {
  test(`retired units are journaled and restored after ${fail ? 'failed activation' : 'rollback'}`, async t => {
    const root = fixture(t), roots = rootsFor(`${root}/install`);
    const release = await sealRelease(candidate(root), `${root}/release`);
    const manager = controller(roots, { fail });
    fs.mkdirSync(`${roots.config}/systemd/user`, { recursive: true });
    for (const [index, unit] of retiredUnits.entries()) {
      fs.writeFileSync(`${roots.config}/systemd/user/${unit}`, `previous ${unit}`, { mode: 0o640 });
      if (index !== 1) manager.active.add(unit);
      if (index !== 2) manager.enabled.add(unit);
    }
    const previousActive = new Set(manager.active), previousEnabled = new Set(manager.enabled);
    if (fail) {
      await assert.rejects(activatePackage({ release, roots, control: manager.control }), /injected start failure/);
    } else {
      await activatePackage({ release, roots, control: manager.control });
      const journal = JSON.parse(fs.readFileSync(`${roots.state}/vigil/package/transaction.json`));
      for (const unit of retiredUnits) {
        assert.equal(manager.active.has(unit), false);
        assert.equal(manager.enabled.has(unit), false);
        assert.equal(fs.existsSync(`${roots.config}/systemd/user/${unit}`), false);
        assert.deepEqual(journal.states[unit], { active: previousActive.has(unit), enabled: previousEnabled.has(unit) });
        assert.equal(journal.files.find(row => row.file.endsWith(`/${unit}`)).afterHash, null);
        assert.equal(registrationFiles(release, roots).has(`${roots.config}/systemd/user/${unit}`), false);
      }
      assert.ok(manager.calls.findIndex(([op, unit]) => op === 'disable' && unit === 'vigil-browser.socket') <
        manager.calls.findIndex(([op, unit]) => op === 'stop' && unit === 'vigil-browser.service'));
      await rollbackPackage({ roots, control: manager.control });
    }
    assert.deepEqual(manager.active, previousActive);
    assert.deepEqual(manager.enabled, previousEnabled);
    for (const unit of retiredUnits) {
      const file = `${roots.config}/systemd/user/${unit}`;
      assert.equal(fs.readFileSync(file, 'utf8'), `previous ${unit}`);
      assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    }
  });
}
test('retirement closes services triggered after the initial state snapshot', async t => {
  const root = fixture(t), roots = rootsFor(`${root}/install`);
  const release = await sealRelease(candidate(root), `${root}/release`);
  const manager = controller(roots);
  const triggers = ['vigil-browser.socket', 'vigil-tracker-watchdog.timer'];
  for (const unit of triggers) manager.active.add(unit);
  const control = async args => {
    // Simulate a last activation racing the initial inactive service snapshot.
    if (args[0] === 'stop' && triggers.includes(args[1])) manager.active.add(args[1].replace(/\.(socket|timer)$/, '.service'));
    return manager.control(args);
  };
  await activatePackage({ release, roots, control });
  for (const unit of retiredUnits) assert.equal(manager.active.has(unit), false);
  for (const unit of triggers) {
    const service = unit.replace(/\.(socket|timer)$/, '.service');
    assert.ok(manager.calls.findIndex(([op, name]) => op === 'stop' && name === unit) <
      manager.calls.findIndex(([op, name]) => op === 'stop' && name === service));
  }
});
test('missing retired units are ignored and recreated retired registrations block rollback', async t => {
  const root = fixture(t), roots = rootsFor(`${root}/install`);
  const release = await sealRelease(candidate(root), `${root}/release`);
  const manager = controller(roots);
  const control = args => retiredUnits.includes(args[1]) && ['is-active', 'is-enabled'].includes(args[0])
    ? Promise.resolve('not-found') : manager.control(args);
  await activatePackage({ release, roots, control });
  assert.equal(manager.calls.some(([, unit]) => retiredUnits.includes(unit)), false);
  const file = `${roots.config}/systemd/user/${retiredUnits[0]}`;
  fs.writeFileSync(file, 'unexpected registration');
  await assert.rejects(rollbackPackage({ roots, control }), /retired registration returned/);
  fs.unlinkSync(file);
  await rollbackPackage({ roots, control });
  assert.equal(manager.active.size, 0);
  assert.equal(manager.enabled.size, 0);
});
test('rollback remains compatible with pre-retirement version 2 journals', async t => {
  const root = fixture(t), roots = rootsFor(`${root}/install`);
  const release = await sealRelease(candidate(root), `${root}/release`);
  const manager = controller(roots);
  await activatePackage({ release, roots, control: manager.control });
  const file = `${roots.state}/vigil/package/transaction.json`;
  const journal = JSON.parse(fs.readFileSync(file));
  journal.schemaVersion = 2;
  journal.files = journal.files.filter(row => !retiredUnits.includes(path.basename(row.file)));
  for (const unit of retiredUnits) delete journal.states[unit];
  fs.writeFileSync(file, JSON.stringify(journal));
  await rollbackPackage({ roots, control: manager.control });
  assert.equal(manager.active.size, 0);
  assert.equal(manager.enabled.size, 0);
});
test('rollback refuses edited registrations and activation preserves active focus sessions', async t => {
  const root = fixture(t), roots = rootsFor(`${root}/install`);
  const release = await sealRelease(candidate(root), `${root}/release`);
  const manager = controller(roots);
  fs.mkdirSync(`${roots.state}/vigil/guard`, { recursive: true });
  fs.writeFileSync(`${roots.state}/vigil/guard/state.json`, '{"active":true}');
  await assert.rejects(activatePackage({ release, roots, control: manager.control }), /active focus session/);
  assert.equal(manager.calls.length, 0);
  fs.writeFileSync(`${roots.state}/vigil/guard/state.json`, '{"active":false}');
  await activatePackage({ release, roots, control: manager.control });
  fs.writeFileSync(`${roots.config}/systemd/user/vigil.service`, 'edited');
  await assert.rejects(rollbackPackage({ roots, control: manager.control }), /rollback conflict/);
});
test('upgrades can roll back to a previously activated release', async t => {
  const root = fixture(t), roots = rootsFor(`${root}/install`);
  const a = await sealRelease(candidate(root, 'A'), `${root}/release`);
  const next = candidate(root, 'B'); fs.writeFileSync(`${next}/app/package.json`, 'new version');
  const b = await sealRelease(next, `${root}/release`);
  const manager = controller(roots);
  await activatePackage({ release: a, roots, control: manager.control });
  await activatePackage({ release: b, roots, control: manager.control });
  await rollbackPackage({ roots, control: manager.control });
  assert.equal(fs.readFileSync(`${roots.config}/systemd/user/vigil-tracker.service`, 'utf8'),
    registrationFiles(a, roots).get(`${roots.config}/systemd/user/vigil-tracker.service`));
  assert.ok(manager.active.has('vigil-tracker.service'));
});
test('Electron members and non-loopback app sockets are refused', async t => {
  const root = fixture(t);
  const electron = candidate(root, 'electron'); fs.mkdirSync(`${electron}/electron`);
  await assert.rejects(sealRelease(electron, `${root}/release`), /ships Electron/);
  const remote = candidate(root, 'remote');
  const socket = `${remote}/systemd/vigil-app.socket.in`;
  fs.writeFileSync(socket, fs.readFileSync(socket, 'utf8').replaceAll('127.0.0.1', '0.0.0.0'));
  await assert.rejects(sealRelease(remote, `${root}/release`), /127.0.0.1:5610 only/);
});
test('wrappers use the native classifier and local Node browser launcher', () => {
  assert.match(releaseScripts().classify, /trackerd\/trackerd" classify/);
  assert.match(releaseScripts().vigil, /\/usr\/bin\/node .*app-server\/open.mjs/);
  assert.doesNotMatch(Object.values(releaseScripts()).join(''), /python|electron|cutover/);
});
test('packaging and service templates contain no developer home paths or donor runtime', () => {
  for (const name of ['scripts/package-vigil.mjs', 'systemd/vigil-tracker.service.in', 'systemd/vigil-classifier.service.in']) {
    const source = fs.readFileSync(path.join(repo, name), 'utf8');
    assert.doesNotMatch(source, /\/home\/kay|vigil-capture|awatcher|cutover\/current|tracker\/\.venv/);
    if (name.startsWith('systemd/')) assert.doesNotMatch(source, /vigil-activity|vigil-browser|vigil-tracker-watchdog/);
  }
});

test('the packager builds trackerd at bounded priority and strips only the release copy', async t => {
  const root = fixture(t);
  const { buildTrackerd } = await import('../scripts/package-vigil.mjs');
  const cargoTarget = `${root}/cargo-target`;
  fs.mkdirSync(`${cargoTarget}/release`, { recursive: true });
  fs.writeFileSync(`${cargoTarget}/release/trackerd`, 'built binary', { mode: 0o755 });
  const calls = [];
  const runner = async (command, args, options) => { calls.push({ command, args, options }); };
  await buildTrackerd(`${root}/tracker`, { runner, cargoTarget });
  assert.equal(calls.length, 2);
  const [cargo, strip] = calls;
  assert.equal(cargo.command, '/usr/bin/ionice');
  assert.deepEqual(cargo.args.slice(0, 4), ['-c3', '/usr/bin/nice', '-n', '10']);
  assert.deepEqual(cargo.args.slice(5), ['build', '--release', '--locked', '--manifest-path', path.join(repo, 'trackerd/Cargo.toml'), '--target-dir', cargoTarget]);
  assert.equal(cargo.options.gate, true);
  assert.equal(cargo.options.env.CARGO_BUILD_JOBS, '2');
  assert.deepEqual(strip, { command: '/usr/bin/strip', args: ['--strip-all', `${root}/tracker/trackerd`], options: { gate: true } });
  assert.equal(fs.readFileSync(`${root}/tracker/trackerd`, 'utf8'), 'built binary');
  assert.equal(fs.statSync(`${root}/tracker/trackerd`).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(`${cargoTarget}/release/trackerd`, 'utf8'), 'built binary', 'the cargo output is not modified');
});

test('the packager builds vigil-tray at bounded priority and strips only the release copy', async t => {
  const root = fixture(t);
  const { buildTray } = await import('../scripts/package-vigil.mjs');
  const cargoTarget = `${root}/cargo-target`;
  fs.mkdirSync(`${cargoTarget}/release`, { recursive: true });
  fs.writeFileSync(`${cargoTarget}/release/vigil-tray`, 'built tray', { mode: 0o755 });
  const calls = [];
  await buildTray(`${root}/tray`, { runner: async (command, args, options) => { calls.push({ command, args, options }); }, cargoTarget });
  const [cargo, strip] = calls;
  assert.deepEqual(cargo.args.slice(0, 4), ['-c3', '/usr/bin/nice', '-n', '10']);
  assert.deepEqual(cargo.args.slice(5), ['build', '--release', '--locked', '--manifest-path', path.join(repo, 'traybar/Cargo.toml'), '--target-dir', cargoTarget]);
  assert.equal(cargo.options.env.CARGO_BUILD_JOBS, '2');
  assert.deepEqual(strip, { command: '/usr/bin/strip', args: ['--strip-all', `${root}/tray/vigil-tray`], options: { gate: true } });
  assert.equal(fs.statSync(`${root}/tray/vigil-tray`).mode & 0o777, 0o700);
  const packager = fs.readFileSync(path.join(repo, 'scripts/package-vigil.mjs'), 'utf8');
  assert.match(packager, /await buildTray\(path\.join\(candidate, 'tray'\)\)/);
});
test('the native helper builds at bounded priority only when its Makefile and Qt packages exist', async t => {
  const root = fixture(t), nativeDir = `${root}/native`;
  const { buildNativeHelper } = await import('../scripts/package-vigil.mjs');
  const calls = [], probes = [];
  const runner = async (...args) => { calls.push(args); };
  const probe = async (...args) => { probes.push(args); };
  await buildNativeHelper({ nativeDir, runner, probe });
  assert.equal(probes.length, 0);
  fs.mkdirSync(nativeDir); fs.writeFileSync(`${nativeDir}/Makefile`, 'all:');
  await buildNativeHelper({ nativeDir, runner, probe });
  assert.deepEqual(probes, [['pkg-config', ['--exists', 'Qt6Core', 'Qt6Gui', 'Qt6DBus'], { timeout: 5000, maxBuffer: 65536 }]]);
  assert.deepEqual(calls, [['/usr/bin/ionice', ['-c3', '/usr/bin/nice', '-n', '10', 'make', '-j2', '-C', nativeDir], { gate: true }]]);
  for (const code of [1, 'ENOENT']) {
    await buildNativeHelper({ nativeDir, runner, probe: async () => { throw Object.assign(Error('unavailable'), { code }); } });
  }
  assert.equal(calls.length, 1);
  await assert.rejects(buildNativeHelper({ nativeDir, runner, probe: async () => { throw Error('unexpected failure'); } }), /unexpected failure/);
  const packager = fs.readFileSync(path.join(repo, 'scripts/package-vigil.mjs'), 'utf8');
  assert.ok(packager.indexOf('await buildNativeHelper();') < packager.indexOf('if (fs.existsSync(helper)) await copyTree'));
});
