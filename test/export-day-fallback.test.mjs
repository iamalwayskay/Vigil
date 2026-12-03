import assert from 'node:assert/strict';
import test from 'node:test';

const exports = await import('../app-server/export-day.mjs').catch(() => ({}));
const activityExport = await import('../app-server/activity-export.mjs').catch(() => ({}));

test('Markdown export uses the TrackerClient day projection', async () => {
  assert.equal(typeof exports.readMarkdownDay, 'function');
  const from = new Date(2026, 9, 29).getTime();
  const to = new Date(2026, 9, 30).getTime();
  const projected = { from, to, cards: [], totals: {}, coverage: {}, targets: [], categories: [], projects: [] };
  const requests = [];
  const result = await exports.readMarkdownDay({ from, to }, {
    rendererReadback: { day: async request => { requests.push(request); return projected; } },
  });
  assert.deepEqual(result, { source: 'tracker', day: projected });
  assert.deepEqual(requests, [{ date: '2026-10-29', fromMs: from, toMs: to }]);
});

test('TrackerClient day projection produces bounded Markdown without the Rust schema', async () => {
  assert.equal(typeof activityExport.exportTrackerMarkdown, 'function');
  const from = Date.UTC(2026, 9, 29);
  const to = Date.UTC(2026, 9, 30);
  const value = activityExport.exportTrackerMarkdown({
    from,
    to,
    totals: { activeMs: 600_000, focusedMs: 600_000, distractionMs: 0, switches: 0 },
    projects: [],
    cards: [{
      id: '1-1', startedAt: from, endedAt: from + 600_000, activeMs: 600_000,
      applicationId: 'code', displayName: 'Vigil implementation', category: 'focused_work', projectId: null,
    }],
  });
  assert.match(value, /^# Vigil activity — 2026-10-29$/m);
  assert.match(value, /Vigil implementation/);
  assert.match(value, /Focused work/);
});

test('Markdown export propagates tracker validation failures', async () => {
  const from = new Date(2026, 9, 29).getTime();
  const to = new Date(2026, 9, 30).getTime();
  const error = new Error('INVALID_REQUEST');
  await assert.rejects(exports.readMarkdownDay({ from, to }, {
    rendererReadback: { day: async () => { throw error; } },
  }), error);
});
