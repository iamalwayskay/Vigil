import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registrationFiles } from '../scripts/package-vigil.mjs';
import { packageCandidate, temporaryRoot } from './fixtures/oss-package.mjs';

test('tracker and classifier templates use one native runtime and portable XDG roots', t => {
  const release = packageCandidate(temporaryRoot(t));
  const roots = { config: '/tmp/vigil-c', state: '/tmp/vigil-s', data: '/tmp/vigil-d', runtime: '/tmp/vigil-r', bin: '/tmp/vigil-bin' };
  const files = registrationFiles(release, roots);
  for (const [unit, command] of [['vigil-tracker.service', 'serve'], ['vigil-classifier.service', 'classify --limit 96']]) {
    const source = files.get(`${roots.config}/systemd/user/${unit}`);
    assert.match(source, new RegExp(`ExecStart=${release}/trackerd/trackerd ${command}`));
    assert.match(source, /NoNewPrivileges=yes/);
    assert.match(source, /ReadWritePaths=\/tmp\/vigil-d \/tmp\/vigil-s \/tmp\/vigil-c \/tmp\/vigil-r/);
    assert.doesNotMatch(source, /@\w+@|\/home\/kay|PYTHON|vigil-activity|watchdog|5602/);
  }
  const tracker = files.get(`${roots.config}/systemd/user/vigil-tracker.service`);
  assert.match(tracker, /^After=graphical-session.target$/m);
  assert.match(tracker, /VIGIL_TRACKER_SOCKET=\/tmp\/vigil-r\/vigil\/tracker.sock/);
  assert.match(tracker, /BindsTo=graphical-session.target/);
  assert.equal([...files.keys()].some(file => /vigil-(?:activity|browser|capture|tracker-watchdog)/.test(file)), false);
});
test('helper desktop authorization is present only when the optional native helper is packaged', t => {
  const release = packageCandidate(temporaryRoot(t));
  const roots = { config: '/tmp/vigil-c', state: '/tmp/vigil-s', data: '/tmp/vigil-d', runtime: '/tmp/vigil-r' };
  assert.equal(registrationFiles(release, roots).has('/tmp/vigil-d/applications/vigil-context-capture.desktop'), false);
  fs.mkdirSync(`${release}/trackerd/native`);
  fs.writeFileSync(`${release}/trackerd/native/vigil-context-capture`, 'helper');
  assert.match(registrationFiles(release, roots).get('/tmp/vigil-d/applications/vigil-context-capture.desktop'), /org.kde.KWin.ScreenShot2/);
});
