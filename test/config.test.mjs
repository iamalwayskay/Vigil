import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, DEFAULT_CONFIG, sanitizeDomain, isProtectedProc, isAlwaysAllowedProc } from '../shared/config.mjs';

test('default config validates', () => {
  assert.deepEqual(validateConfig(DEFAULT_CONFIG).errors, []);
});

test('rejects protected process names', () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.profiles[0].apps.push({ proc: 'gnome-shell', mode: 'kill' });
  assert.ok(validateConfig(cfg).errors[0].includes('protected'));
});

test('sanitizeDomain', () => {
  assert.equal(sanitizeDomain('https://www.YouTube.com/watch?v=x'), 'youtube.com');
  assert.equal(sanitizeDomain('reddit.com'), 'reddit.com');
  assert.equal(sanitizeDomain('bad domain!'), null);
  assert.equal(sanitizeDomain('localhost'), null); // never block single-label hosts
});

for (const proc of ['vigil', 'vigild', 'vigil-capture', 'vigil-intelligence', 'vigil-guard']) {
  test(`protects future identity ${proc}`, () => {
    assert.equal(isProtectedProc(proc), true);
    assert.equal(isAlwaysAllowedProc(proc.toUpperCase()), true);
  });
}

for (const proc of ['timewatcher', 'timewatcherd']) {
  test(`keeps migration identity ${proc} protected`, () => {
    assert.equal(isProtectedProc(proc.toUpperCase()), true);
    assert.equal(isAlwaysAllowedProc(proc), true);
  });
}

test('configuration edits cannot remove an active profile or change its enforcement mode', async () => {
  const { activeProfileChangeErrors, DEFAULT_CONFIG } = await import('../shared/config.mjs');
  const current = structuredClone(DEFAULT_CONFIG);
  const profileId = current.profiles[0].id;
  const removed = structuredClone(current); removed.profiles = removed.profiles.filter(profile => profile.id !== profileId);
  assert.equal(activeProfileChangeErrors(current, removed, {active:true, profileId}).length, 1);
  const changed = structuredClone(current); changed.profiles[0].mode = 'allow';
  assert.equal(activeProfileChangeErrors(current, changed, {active:true, profileId}).length, 1);
  assert.deepEqual(activeProfileChangeErrors(current, changed, {active:false}), []);
  const renamed = structuredClone(current); renamed.profiles[0].name = 'Renamed';
  assert.deepEqual(activeProfileChangeErrors(current, renamed, {active:true, profileId}), []);
});
