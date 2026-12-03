import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const focus = await import('../app-server/focus-control.mjs').catch(() => ({}));

test('hold friction cannot complete before its main-process deadline', () => {
  assert.equal(typeof focus.createFrictionChallenge, 'function');
  assert.equal(typeof focus.frictionSatisfied, 'function');
  const challenge = focus.createFrictionChallenge({
    token: 'token-1', phrase: 'keep working', mode: 'hold', holdSeconds: 3, issuedAt: 1_000,
  });
  assert.equal(focus.frictionSatisfied(challenge, { frictionToken: 'token-1', typedPhrase: '' }, 3_999), false);
  assert.equal(focus.frictionSatisfied(challenge, { frictionToken: 'token-1', typedPhrase: '' }, 4_000), true);
});

test('phrase friction stays bound to the issued token and normalized phrase', () => {
  const challenge = focus.createFrictionChallenge({
    token: 'token-2', phrase: 'Keep  Working', mode: 'phrase', holdSeconds: 60, issuedAt: 1_000,
  });
  assert.equal(focus.frictionSatisfied(challenge, { frictionToken: 'wrong', typedPhrase: 'keep working' }, 2_000), false);
  assert.equal(focus.frictionSatisfied(challenge, { frictionToken: 'token-2', typedPhrase: ' keep   working ' }, 2_000), true);
});

test('focus start refuses an inactive guard without writing a control command', async () => {
  assert.equal(typeof focus.startFocusRequest, 'function');
  let writes = 0;
  const result = await focus.startFocusRequest(
    { profileId: 'deep-work', durationSec: 3_000 },
    {
      readConfig: () => ({ profiles: [{ id: 'deep-work' }] }),
      serviceStatus: async () => 'inactive',
      writeControl: () => { writes += 1; },
    },
  );
  assert.deepEqual(result, {
    ok: false,
    errors: ['Focus guard is inactive. Open Health and restart the guard before starting a session.'],
  });
  assert.equal(writes, 0);
});

test('focus start writes one validated command when the guard is active', async () => {
  const written = [];
  const result = await focus.startFocusRequest(
    { profileId: 'deep-work', durationSec: 3_000 },
    {
      readConfig: () => ({ profiles: [{ id: 'deep-work' }] }),
      serviceStatus: async () => 'active',
      writeControl: command => written.push(command),
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(written, [{ cmd: 'start', profileId: 'deep-work', durationSec: 3_000 }]);
});

test('every app-server focus start uses the guard-gated request path', () => {
  const main = fs.readFileSync(new URL('../app-server/handlers.mjs', import.meta.url), 'utf8');
  assert.match(main, /const requestFocusStart/);
  assert.match(main, /'tw:start'[^\n]+requestFocusStart/);
  assert.doesNotMatch(main, /click:\s*\(\)\s*=>\s*writeControl\(\{\s*cmd:\s*'start'/);
});
