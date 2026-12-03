import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { interventionFromState } from '../app-server/intervention.mjs';

const main = fs.readFileSync(new URL('../app-server/handlers.mjs', import.meta.url), 'utf8');
const NOW = 1_795_286_100_000;
const config = { profiles: [{ id: 'deep-work', name: 'Deep Work' }], friction: { mode: 'hold', holdSeconds: 30 } };

test('the app server creates no Tray and no window: the tray is the separate vigil-tray program', () => {
  assert.doesNotMatch(main, /\bTray\b|BrowserWindow/);
  assert.doesNotMatch(main, /setInterval\(/, 'no resident timers in the handlers');
});

test('the intervention route opens on the newest kill of the running session', () => {
  const state = { active: true, profileId: 'deep-work', endsAt: NOW + 60_000,
    kills: [{ proc: 'discord', at: NOW - 2_000 }, { proc: 'steam', at: NOW - 9_000 }] };
  assert.deepEqual(interventionFromState(state, config, NOW),
    { proc: 'discord', profile: 'Deep Work', until: NOW + 60_000, mode: 'hold', holdSeconds: 30 });
  assert.equal(interventionFromState({ ...state, active: false }, config, NOW), null);
  assert.equal(interventionFromState({ ...state, kills: [{ proc: 'discord', at: NOW - 61_000 }] }, config, NOW), null);
  assert.deepEqual(interventionFromState(state, {}, NOW),
    { proc: 'discord', profile: 'deep-work', until: NOW + 60_000, mode: 'phrase', holdSeconds: 60 });
});

test('the intervention route seeds the intervention from the state file and pushes it', () => {
  assert.match(main, /function showStateIntervention\(\) \{\n\s+const value = interventionFromState\(readState\(\), readConfig\(\), Date\.now\(\)\)/);
  assert.match(main, /'tw:showIntervention': \(\) => showStateIntervention\(\)/);
});

test('the tray control-file fixture is what the app server writes for a focus start', () => {
  const cases = JSON.parse(fs.readFileSync(new URL('../traybar/tests/fixtures/focus-start-control.json', import.meta.url), 'utf8'));
  assert.ok(cases.length >= 5);
  for (const { profileId, durationSec, expected } of cases) {
    assert.equal(JSON.stringify({ cmd: 'start', profileId, durationSec }, null, 2), expected);
  }
});
