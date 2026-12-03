import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDesktopEntry, execMatchKey, buildSnapshot } from '../daemon/appregistry.mjs';
import * as registryModule from '../daemon/appregistry.mjs';

test('guard resolves exact desktop identities to protected-process-aware executable targets', () => {
  const registry = [
    { desktopId: 'org.kde.kate.desktop', ...parseDesktopEntry('[Desktop Entry]\nName=Kate\nExec=kate -b %U\n') },
    { desktopId: 'firefoxdeveloperedition.desktop', ...parseDesktopEntry('[Desktop Entry]\nName=Firefox Developer Edition\nExec=/opt/firefox/firefox %u\n') },
    { desktopId: 'unsafe.desktop', ...parseDesktopEntry('[Desktop Entry]\nName=Unsafe\nExec=gnome-shell\n') },
  ];
  const procs = [
    { pid: 20, comm: 'kate', exe: '/usr/bin/kate', argv: ['kate'] },
    { pid: 30, comm: 'firefox', exe: '/opt/firefox/firefox', argv: ['firefox'] },
    { pid: 40, comm: 'gnome-shell', exe: '/usr/bin/gnome-shell', argv: ['kate'] },
  ];
  assert.equal(typeof registryModule.resolveDesktopTarget, 'function');
  assert.deepEqual(registryModule.resolveDesktopTarget('org.kde.kate.desktop', procs, registry).pids, [20]);
  assert.equal(registryModule.resolveDesktopTarget('org.kde.kate', procs, registry).key, 'kate');
  assert.deepEqual(registryModule.resolveDesktopTarget('firefoxdeveloperedition.desktop', procs, registry).pids, [30]);
  for (const id of ['kate', 'Kate', 'unsafe.desktop', 'missing.desktop']) {
    assert.throws(() => registryModule.resolveDesktopTarget(id, procs, registry));
  }
});

test('parseDesktopEntry extracts fields and skips NoDisplay', () => {
  const e = parseDesktopEntry(`[Desktop Entry]\nName=Spotify\nExec=spotify %U\nIcon=spotify-client\nType=Application\n`);
  assert.equal(e.name, 'Spotify');
  assert.equal(e.execKey, 'spotify');
  assert.equal(parseDesktopEntry(`[Desktop Entry]\nName=X\nExec=x\nNoDisplay=true\n`), null);
});

test('execMatchKey strips wrappers and field codes', () => {
  assert.equal(execMatchKey('env FOO=1 /usr/bin/discord --start %U'), 'discord');
  assert.equal(execMatchKey('"/opt/App Name/app" %f'), 'app');
});

test('buildSnapshot groups pids and joins registry', () => {
  const procs = [
    { pid: 10, comm: 'spotify', exe: '/snap/spotify/x/spotify', argv: ['spotify'] },
    { pid: 11, comm: 'spotify', exe: '/snap/spotify/x/spotify', argv: ['spotify', '--type=renderer'] },
    { pid: 12, comm: 'weirdproc', exe: null, argv: ['./weirdproc'] },
  ];
  const registry = [{ name: 'Spotify', execKey: 'spotify', icon: '/x/spotify.png', wmClass: null }];
  const rows = buildSnapshot(procs, registry);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { key: 'spotify', displayName: 'Spotify', icon: '/x/spotify.png', pids: [10, 11], desktopMatched: true });
  assert.equal(rows[1].desktopMatched, false);
});

// -- extras --

test('parseDesktopEntry skips Hidden and non-Application types', () => {
  assert.equal(parseDesktopEntry(`[Desktop Entry]\nName=Y\nExec=y\nHidden=true\n`), null);
  assert.equal(parseDesktopEntry(`[Desktop Entry]\nName=Z\nType=Link\nURL=http://z\n`), null);
});

test('parseDesktopEntry only reads the [Desktop Entry] group', () => {
  const e = parseDesktopEntry(`[Desktop Entry]\nName=App\nExec=app\n[Desktop Action new]\nName=Other\nExec=other --new\n`);
  assert.equal(e.name, 'App');
  assert.equal(e.execKey, 'app');
});

test('execMatchKey handles flatpak', () => {
  assert.equal(execMatchKey('/usr/bin/flatpak run --branch=stable --arch=x86_64 --command=obsidian md.obsidian.Obsidian'), 'obsidian');
  assert.equal(execMatchKey('flatpak run com.spotify.Client @@u %U @@'), 'com.spotify.client');
});

test('execMatchKey handles sh -c wrappers', () => {
  assert.equal(execMatchKey('sh -c "/usr/bin/thing --flag"'), 'thing');
});

test('buildSnapshot filters protected and helper noise', () => {
  const procs = [
    { pid: 1, comm: 'gnome-shell', exe: '/usr/bin/gnome-shell', argv: ['gnome-shell'] },
    { pid: 2, comm: 'pipewire', exe: '/usr/bin/pipewire', argv: ['pipewire'] },
    { pid: 3, comm: 'chrome_crashpad', exe: '/opt/chrome/chrome_crashpad_handler', argv: ['chrome_crashpad_handler'] },
    { pid: 4, comm: 'evolution-alarm', exe: '/usr/libexec/evolution-alarm-helper', argv: ['evolution-alarm-helper'] },
    { pid: 5, comm: 'chrome', exe: '/opt/chrome/chrome', argv: ['chrome', '--type=zygote'] },
    { pid: 6, comm: 'chrome', exe: '/opt/chrome/chrome', argv: ['chrome'] },
  ];
  const rows = buildSnapshot(procs, []);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].pids, [6]);
  assert.equal(rows[0].key, 'chrome');
});

test('buildSnapshot ignores generic exec keys and uses unique-token fallback', () => {
  const procs = [
    { pid: 30, comm: 'gsettings', exe: '/usr/bin/gsettings', argv: ['gsettings', 'monitor', 'x'] },
    { pid: 31, comm: 'chrome', exe: '/opt/google/chrome/chrome', argv: ['chrome'] },
  ];
  const registry = [
    { name: 'Theme: Dark', execKey: 'gsettings', icon: null, wmClass: null },
    { name: 'Google Chrome', execKey: 'google-chrome-stable', icon: '/i/c.png', wmClass: null },
  ];
  const rows = buildSnapshot(procs, registry);
  const chrome = rows.find(r => r.key === 'chrome');
  assert.equal(chrome.displayName, 'Google Chrome');
  assert.equal(chrome.desktopMatched, true);
  const gs = rows.find(r => r.key === 'gsettings');
  assert.equal(gs.desktopMatched, false);   // "Theme: Dark" never claims the gsettings proc
});

test('buildSnapshot joins on StartupWMClass and Name, sorts matched first', () => {
  const procs = [
    { pid: 20, comm: 'zed', exe: '/usr/bin/zed', argv: ['zed'] },
    { pid: 21, comm: 'MyEditor', exe: '/opt/med/MyEditor', argv: ['MyEditor'] },
    { pid: 22, comm: 'aaa-unknown', exe: '/x/aaa-unknown', argv: ['aaa-unknown'] },
  ];
  const registry = [
    { name: 'MyEditor', execKey: 'launcher-script', icon: null, wmClass: null },       // joins by lowercased Name
    { name: 'Zed Editor', execKey: 'zed-wrapped', icon: '/i/zed.png', wmClass: 'zed' }, // joins by WMClass
  ];
  const rows = buildSnapshot(procs, registry);
  assert.deepEqual(rows.map(r => r.displayName), ['MyEditor', 'Zed Editor', 'aaa-unknown']);
  assert.deepEqual(rows.map(r => r.desktopMatched), [true, true, false]);
});
