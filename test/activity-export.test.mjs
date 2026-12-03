import test from 'node:test';
import assert from 'node:assert/strict';
import { exportTrackerMarkdown } from '../app-server/activity-export.mjs';
const from = Date.UTC(2026, 11, 2);
const day = () => ({ from, to: from + 86400000, projects: [],
  totals: { activeMs: 60000, focusedMs: 60000, distractionMs: 0, switches: 0 },
  cards: [{ id: '1-2', startedAt: from, endedAt: from + 60000, activeMs: 60000,
    displayName: '<script>*work*</script>', category: 'focused_work', projectId: null }] });
test('Markdown export escapes evidence text and includes observed totals', () => {
  const output = exportTrackerMarkdown(day());
  assert.match(output, /Active: 1m/);
  assert.ok(output.includes('&lt;script&gt;\\*work\\*&lt;/script&gt;'));
  assert.doesNotMatch(output, /<script>/);
});
test('Markdown rejects out-of-range or duplicate evidence and inconsistent totals', () => {
  for (const mutate of [d => d.cards.push(d.cards[0]), d => { d.cards[0].startedAt = from - 1; },
    d => { d.totals.activeMs = 1; }, d => { d.cards[0].category = 'fake'; }]) {
    const value = day(); mutate(value);
    assert.throws(() => exportTrackerMarkdown(value), /invalid TrackerClient/);
  }
});
