import assert from 'node:assert/strict';
import test from 'node:test';
import { createControlIntake } from '../daemon/control-intake.mjs';

function fixture(drain) {
  const callbacks = [];
  const handles = [];
  const watch = (_path, callback) => {
    callbacks.push(callback);
    const handle = { closed: false, close() { this.closed = true; } };
    handles.push(handle);
    return handle;
  };
  const intake = createControlIntake({
    controlDir: '/control', configDir: '/config', watch, drain,
    reloadConfig: () => {}, onError: error => { throw error; },
  });
  return { intake, callbacks, handles };
}

test('handoff synchronously closes both watchers and ignores delayed callbacks', () => {
  let drains = 0;
  const { intake, callbacks, handles } = fixture(() => { drains += 1; });
  intake.start();
  callbacks[0]();
  assert.equal(drains, 1);
  intake.stop();
  assert.equal(intake.accepting, false);
  assert.equal(intake.handles.length, 0);
  assert.deepEqual(handles.map(handle => handle.closed), [true, true]);
  callbacks[0]();
  assert.equal(drains, 1);
});

test('a handoff raised during a drain prevents later work in that drain', () => {
  const consumed = [];
  let intake;
  ({ intake } = fixture((gate) => {
    consumed.push('handoff');
    intake.stop();
    if (gate.accepting()) consumed.push('late-command');
  }));
  intake.start();
  intake.drain();
  intake.drain();
  assert.deepEqual(consumed, ['handoff']);
});
