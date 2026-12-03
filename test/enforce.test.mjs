// test/enforce.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { allowModeShouldBlock, freezableCgroup } from '../daemon/enforce.mjs';

test('only app scopes are freezable', () => {
  assert.equal(
    freezableCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-spotify-1234.scope'),
    '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-spotify-1234.scope');
  assert.equal(freezableCgroup('0::/user.slice/user-1000.slice/session-2.scope'), null);
  assert.equal(freezableCgroup('0::/user.slice/user-1000.slice/user@1000.service/session.slice/org.gnome.Shell@wayland.service'), null);
});

test('allow mode ignores non-desktop rows', () => {
  assert.equal(allowModeShouldBlock({ key: 'spotify', desktopMatched: false }), false);
});

test('allow mode ignores explicitly allowed rows', () => {
  assert.equal(allowModeShouldBlock({ key: 'spotify', desktopMatched: true }, new Set(['spotify'])), false);
});

test('allow mode ignores passed rows', () => {
  assert.equal(allowModeShouldBlock({ key: 'spotify', desktopMatched: true }, new Set(), new Set(['spotify'])), false);
});

test('allow mode ignores mixed-case Vigil identities', () => {
  assert.equal(allowModeShouldBlock({ key: 'Vigil-Capture', desktopMatched: true }), false);
});

test('allow mode blocks ordinary unlisted desktop rows', () => {
  assert.equal(allowModeShouldBlock({ key: 'spotify', desktopMatched: true }), true);
});
