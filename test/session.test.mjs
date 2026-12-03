// test/session.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../daemon/session.mjs';

const idle = { active: false };
test('start -> active with absolute endsAt', () => {
  const s = reduce(idle, { cmd: 'start', profileId: 'deep-work', durationSec: 7200 }, 1000_000);
  assert.deepEqual(s, { active: true, profileId: 'deep-work', startedAt: 1000_000, endsAt: 1000_000 + 7200_000, kills: [] });
});
test('expire only when past endsAt', () => {
  const s = reduce(idle, { cmd: 'start', profileId: 'p', durationSec: 60 }, 0);
  assert.equal(reduce(s, { cmd: 'tick' }, 59_000).active, true);
  assert.equal(reduce(s, { cmd: 'tick' }, 61_000).active, false);
});
test('stop from active -> idle; start while active is ignored', () => {
  const s = reduce(idle, { cmd: 'start', profileId: 'p', durationSec: 60 }, 0);
  assert.equal(reduce(s, { cmd: 'stop' }, 10).active, false);
  assert.equal(reduce(s, { cmd: 'start', profileId: 'q', durationSec: 5 }, 10).profileId, 'p');
});
