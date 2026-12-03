import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { historyEntryOverlapsRange, parseHistoryLine, parseHistoryText } from '../shared/history.mjs';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'history');
const readFixture = (name) => fs.readFileSync(path.join(fixtures, name), 'utf8');
const fixtureCases = [
  ['block.json', 'block'],
  ['pass.json', 'pass'],
  ['site-pass.json', 'site-pass'],
  ['session.json', 'session'],
];

for (const [name, expectedType] of fixtureCases) {
  test(`parses ${name}`, () => {
    const original = JSON.parse(readFixture(name));
    const result = parseHistoryLine(readFixture(name));
    assert.equal(result.error, null);
    assert.equal(result.entry.type, expectedType);
    assert.equal(result.entry.startedAt, original.startedAt);
  });
}

test('normalises legacy-session.json', () => {
  const original = JSON.parse(readFixture('legacy-session.json'));
  const result = parseHistoryLine(readFixture('legacy-session.json'));
  assert.equal(result.error, null);
  assert.equal(result.entry.type, 'session');
  assert.equal(result.entry.startedAt, original.startedAt);
  assert.equal(result.entry.legacy, true);
});

test('preserves detail on session-detail.json', () => {
  const original = JSON.parse(readFixture('session-detail.json'));
  const result = parseHistoryLine(readFixture('session-detail.json'));
  assert.equal(result.error, null);
  assert.equal(result.entry.type, 'session');
  assert.equal(result.entry.startedAt, original.startedAt);
  assert.equal(result.entry.detail, original.detail);
});

test('rejects malformed.txt', () => {
  const result = parseHistoryLine(readFixture('malformed.txt'));
  assert.equal(result.entry, null);
  assert.equal(result.error, 'invalid-json');
});

test('counts malformed lines while ignoring blank lines', () => {
  const text = `\n${readFixture('block.json')}\n\n${readFixture('malformed.txt')}\n`;
  const result = parseHistoryText(text);
  assert.equal(result.invalid, 1);
  assert.deepEqual(result.entries.map((entry) => entry.type), ['block']);
});

test('limits newest entries after parsing', () => {
  const text = [readFixture('block.json'), readFixture('malformed.txt'), readFixture('pass.json')].join('\n');
  const result = parseHistoryText(text, 1);
  assert.equal(result.invalid, 1);
  assert.deepEqual(result.entries.map((entry) => entry.type), ['pass']);
});

test('does not rewrite input history text', () => {
  const text = `${readFixture('block.json')}\n\n${readFixture('pass.json')}\n`;
  const original = text.slice();
  parseHistoryText(text);
  assert.equal(text, original);
});

test('range matching uses overlap for sessions and half-open bounds for point events', () => {
  assert.equal(historyEntryOverlapsRange({ type: 'session', startedAt: 500, endedAt: 1500 }, 1000, 2000), true);
  assert.equal(historyEntryOverlapsRange({ type: 'session', startedAt: 500, endedAt: 1000 }, 1000, 2000), false);
  assert.equal(historyEntryOverlapsRange({ type: 'block', at: 1000 }, 1000, 2000), true);
  assert.equal(historyEntryOverlapsRange({ type: 'pass', at: 2000 }, 1000, 2000), false);
  assert.equal(historyEntryOverlapsRange({ type: 'session', startedAt: 500, endedAt: null }, 1000, 2000), false);
});

test('bounded history reads retain newest matching entries and report truncation', async t => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { readHistoryRange } = await import('../shared/history.mjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vigil-history-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const historyPath = path.join(root, 'history.jsonl');
  await fs.writeFile(historyPath, [1, 2, 3].map(at => JSON.stringify({ type: 'block', at })).join('\n') + '\n');
  const result = await readHistoryRange({ fromMs: 0, toMs: 4, maxRows: 2 }, { historyPath });
  assert.deepEqual(result.entries.map(entry => entry.at), [3, 2]);
  assert.deepEqual(result.truncated, { bytes: false, rows: true });
  const tail = await readHistoryRange({ fromMs: 0, toMs: 4, maxBytes: 35 }, { historyPath });
  assert.deepEqual(tail.entries.map(entry => entry.at), [3]);
  assert.equal(tail.truncated.bytes, true);
});
test('bounded history reads reject invalid limits before opening files', async () => {
  const { readHistoryRange } = await import('../shared/history.mjs');
  const open = () => { throw Error('must not open'); };
  await assert.rejects(readHistoryRange({ fromMs: 0, toMs: 1, maxBytes: 4194305 }, { open }), /invalid history range/);
  await assert.rejects(readHistoryRange({ fromMs: 0, toMs: 1, maxRows: 0 }, { open }), /invalid history range/);
});
