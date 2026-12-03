import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareGuardHandoff, validateHandoffCommand } from '../daemon/handoff.mjs';

const HASH = 'a'.repeat(64);

test('prepare-handoff requires a fixed command and bound manifest hash', () => {
  assert.equal(validateHandoffCommand({ cmd: 'prepare-handoff', manifestHash: HASH }), HASH);
  assert.throws(() => validateHandoffCommand({ cmd: 'prepare-handoff', manifestHash: '../bad' }));
  assert.throws(() => validateHandoffCommand({ cmd: 'stop', manifestHash: HASH }));
});

test('handoff preserves the active session and emits no history entry', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-handoff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, 'config.json');
  const stateFile = path.join(root, 'state.json');
  const history = path.join(root, 'history.jsonl');
  fs.writeFileSync(config, '{}');
  fs.writeFileSync(stateFile, '{}');
  fs.writeFileSync(history, '{"type":"block"}\n');
  const beforeHistory = fs.readFileSync(history);
  const state = { active: true, profileId: 'deep', startedAt: 10, endsAt: 20, frozen: ['/cg/a'] };
  const calls = [];
  let persisted;
  let receipt;

  const result = await prepareGuardHandoff({
    command: { cmd: 'prepare-handoff', manifestHash: HASH },
    state,
    durableFiles: [config, stateFile, history, path.join(root, 'missing')],
    stopDispatcher: () => calls.push('dispatcher'),
    stopTimers: () => calls.push('timers'),
    releaseEnforcement: async () => calls.push('release'),
    persist: (next) => { calls.push('persist'); persisted = next; },
    writeReceipt: (next) => { calls.push('receipt'); receipt = next; },
  });

  assert.deepEqual(calls, ['dispatcher', 'timers', 'release', 'persist', 'receipt']);
  assert.deepEqual(persisted, { ...state, frozen: [] });
  assert.deepEqual(result.receipt.activeSession, { profileId: 'deep', startedAt: 10, endsAt: 20 });
  assert.equal(receipt.manifestHash, HASH);
  assert.equal(receipt.files.at(-1).missing, true);
  assert.deepEqual(fs.readFileSync(history), beforeHistory);
});

test('handoff rejects linked durable files before writing its receipt', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-handoff-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const linked = path.join(root, 'linked');
  fs.writeFileSync(source, 'state');
  fs.linkSync(source, linked);
  let wrote = false;
  await assert.rejects(prepareGuardHandoff({
    command: { cmd: 'prepare-handoff', manifestHash: HASH },
    state: { active: false },
    durableFiles: [source],
    stopDispatcher() {}, stopTimers() {}, async releaseEnforcement() {}, persist() {},
    writeReceipt() { wrote = true; },
  }), /unsafe handoff file/);
  assert.equal(wrote, false);
});
