import test from 'node:test';
import assert from 'node:assert/strict';

// The civil-day rules are checked against UK time, where 25 Oct 2026 has 25 hours.
process.env.TZ = 'Europe/London';

const { createPeriodReadback, periodRange, MAX_PERIOD_DAYS } = await import('../app-server/period-readback.mjs');

const H = 3_600_000;
const M = 60_000;
const dayStart = date => { const [y, m, d] = date.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const nextDay = date => { const [y, m, d] = date.split('-').map(Number); return new Date(y, m - 1, d + 1).getTime(); };

// A synthetic tracker day: 2 h focused from 09:00, 30 m distraction, 1 h communication.
function trackerDay({ start, end }) {
  const at = hour => start + hour * H;
  const cards = [
    { start: at(9), end: at(10), app: 'code', category: 'focused_work' },
    { start: at(10), end: at(11), app: 'code', category: 'focused_work' },
    { start: at(11), end: at(11) + 30 * M, app: 'firefox', domain: 'youtube.com', category: 'distraction' },
    { start: at(13), end: at(14), app: 'thunderbird', category: 'useful_communication' },
  ].filter(card => card.end <= end).map((card, index) => ({
    id: `${start}-${index}`, start: card.start, end: card.end, durationMs: card.end - card.start,
    app: card.app, title: `${card.app} window`, category: card.category, screenshot: null, ocr: '',
    categorySource: 'decider', categoryConfidence: 0.9, sourceCategory: null,
    browser: card.domain ? { url: `https://${card.domain}/`, domain: card.domain, title: 't',
      audible: false, incognito: false, tabCount: 1 } : null,
    inputPulses: {}, dictations: [], observationIds: [1],
  }));
  const categories = {};
  for (const card of cards) categories[card.category] = (categories[card.category] ?? 0) + card.durationMs;
  const totalMs = cards.reduce((sum, card) => sum + card.durationMs, 0);
  return { start, end, totalMs, modelReviewedMs: totalMs, categories, cards };
}

function harness({ today = '2026-11-22', firstDay = '2026-10-15', now } = {}) {
  const calls = [];
  let clock = now ?? (dayStart(today) + 15 * H);
  const saved = [];
  const readback = createPeriodReadback({
    readDay: async range => { calls.push(range.start); return trackerDay(range); },
    readGoals: async day => ({ day, focusTargetMinutes: 240, distractionLimitMinutes: 60,
      focusCategoryKeys: ['focused_work'], distractionCategoryKeys: ['distraction'] }),
    firstDay: async () => firstDay,
    now: () => clock,
    store: { load: () => null, save: value => saved.push(value) },
  });
  return { readback, calls, saved, advance: ms => { clock += ms; } };
}

test('a week total equals the sum of its seven days', async () => {
  const { readback } = harness();
  const week = await readback.period({ period: 'week', date: '2026-11-11' });
  assert.equal(week.days.length, 7);
  assert.equal(week.days[0].date, '2026-11-09');
  assert.equal(week.days[6].date, '2026-11-15');
  const sum = key => week.days.reduce((total, day) => total + day[key], 0);
  assert.equal(week.totals.activeMs, sum('activeMs'));
  assert.equal(week.totals.focusedMs, sum('focusedMs'));
  assert.equal(week.totals.focusedMs, 7 * 2 * H);
  for (const category of week.totals.categories) {
    assert.equal(category.activeMs, week.days.reduce((total, day) => total + (day.categories[category.category] ?? 0), 0));
  }
  // Observed and inferred stay apart and never add up to more than the time observed.
  assert.equal(week.totals.focusedMs + week.totals.neutralMs + week.totals.distractedMs, week.totals.activeMs);
});

test('the week holding the UK clock change counts civil days, one of 25 hours', async () => {
  const range = periodRange('week', '2026-10-21');
  assert.deepEqual([range.startDate, range.endDate], ['2026-10-19', '2026-10-25']);
  assert.equal(range.to - range.from, 7 * 24 * H + H);
  const { readback, calls } = harness();
  const week = await readback.period({ period: 'week', date: '2026-10-25' });
  assert.equal(week.days.length, 7);
  assert.equal(week.days.at(-1).date, '2026-10-25');
  assert.equal(week.days.at(-1).hours, 25);
  assert.deepEqual(calls.slice(0, 7).sort(), week.days.map(day => dayStart(day.date)).sort());
  for (const day of week.days) assert.equal(day.to, nextDay(day.date));
  // The week after the change is back to 168 hours.
  const after = periodRange('week', '2026-10-26');
  assert.equal(after.to - after.from, 7 * 24 * H);
});

test('each day\'s hour cells sum to its focused time', async () => {
  const { readback } = harness();
  const week = await readback.period({ period: 'week', date: '2026-10-25' });
  for (const day of week.days) assert.equal(day.hourlyFocusedMs.reduce((a, b) => a + b, 0), day.focusedMs);
  assert.equal(week.heatmap.cells.length, 7);
  assert.equal(week.heatmap.cells[0].length, 24);
});

test('finished days come from the cache; today is read again once it is stale', async () => {
  const { readback, calls, advance } = harness();
  await readback.period({ period: 'week', date: '2026-11-18' });
  const first = calls.length;
  assert.ok(first >= 7);
  await readback.period({ period: 'week', date: '2026-11-18' });
  assert.equal(calls.length, first, 'a second read within a minute reads nothing');
  advance(5 * M);
  await readback.period({ period: 'week', date: '2026-11-18' });
  const reread = calls.slice(first).map(start => new Date(start).getDate()).sort((a, b) => a - b);
  assert.deepEqual(reread, [21, 22], 'only yesterday and today are read again');
});

test('a correction drops that day from the cache', async () => {
  const { readback, calls } = harness();
  await readback.period({ period: 'week', date: '2026-11-11' });
  const first = calls.length;
  readback.invalidate('2026-11-10');
  await readback.period({ period: 'week', date: '2026-11-11' });
  assert.deepEqual(calls.slice(first).map(start => new Date(start).getDate()), [10]);
});

test('finished days survive a restart through the store, today does not', async () => {
  const one = harness();
  await one.readback.period({ period: 'week', date: '2026-11-11' });
  const snapshot = one.saved.at(-1);
  assert.ok(snapshot && snapshot.version === 1);
  const calls = [];
  const two = createPeriodReadback({
    readDay: async range => { calls.push(range.start); return trackerDay(range); },
    readGoals: async day => ({ day, focusTargetMinutes: 240, distractionLimitMinutes: 60,
      focusCategoryKeys: [], distractionCategoryKeys: [] }),
    firstDay: async () => '2026-10-15', now: () => dayStart('2026-11-22') + 15 * H,
    store: { load: () => snapshot, save: () => {} },
  });
  await two.period({ period: 'week', date: '2026-11-11' });
  assert.equal(calls.length, 0);
});

test('the period bound is enforced and bad input is refused', async () => {
  const { readback } = harness();
  await assert.rejects(readback.period({ period: 'decade', date: '2026-11-11' }), /INVALID_PERIOD/);
  await assert.rejects(readback.period({ period: 'week', date: '2026-02-30' }), /INVALID_DATE/);
  await assert.rejects(readback.period({ period: 'week', date: '2026-11-30' }), /INVALID_DATE/, 'no future period');
  const longAgo = harness({ firstDay: '2020-01-01' });
  const all = await longAgo.readback.period({ period: 'all', date: '2026-11-22' });
  assert.equal(all.days.length, MAX_PERIOD_DAYS);
  assert.equal(all.days.at(-1).date, '2026-11-22');
});

test('all time starts at the first tracked day and has no previous period', async () => {
  const { readback } = harness();
  const all = await readback.period({ period: 'all', date: '2026-11-01' });
  assert.equal(all.days[0].date, '2026-10-15');
  assert.equal(all.days.at(-1).date, '2026-11-22');
  assert.equal(all.days.length, 39);
  assert.equal(all.previous, null);
});

test('a part-finished week is compared with the same weekdays of the week before', async () => {
  const { readback } = harness({ today: '2026-11-18' });
  const week = await readback.period({ period: 'week', date: '2026-11-18' });
  assert.equal(week.days.length, 3, 'Monday to today');
  assert.deepEqual([week.previous.startDate, week.previous.endDate], ['2026-11-09', '2026-11-11']);
  assert.equal(week.previous.totals.focusedMs, 3 * 2 * H);
});

test('month, streaks, switches and top apps', async () => {
  const { readback } = harness();
  const month = await readback.period({ period: 'month', date: '2026-10-20' });
  assert.equal(month.days.length, 31);
  assert.equal(month.days[0].date, '2026-10-01');
  assert.deepEqual([month.previous.startDate, month.previous.endDate], ['2026-09-01', '2026-09-30']);
  const day = month.days[20];
  assert.equal(day.longestFocusMs, 2 * H, 'two touching focused cards are one block');
  assert.equal(day.switches, 2);
  const [first] = month.apps;
  assert.equal(first.name, 'code');
  assert.equal(first.category, 'focused_work');
  assert.ok(month.apps.some(app => app.name === 'youtube.com' && app.kind === 'site'));
  assert.equal(month.focusTargetMs, 240 * M);
});

test('the renderer steps a week or month and never past today', async () => {
  const { stepPeriod, periodTitle, deltaText, isCurrentPeriod } = await import('../renderer/src/board/period/model.ts');
  assert.equal(stepPeriod('week', '2026-11-18', -1, '2026-11-22'), '2026-11-09');
  assert.equal(stepPeriod('week', '2026-11-18', 1, '2026-11-22'), null);
  assert.equal(stepPeriod('month', '2026-11-18', -1, '2026-11-22'), '2026-10-01');
  assert.equal(stepPeriod('month', '2026-10-05', 1, '2026-11-22'), '2026-11-01');
  assert.equal(stepPeriod('all', '2026-10-05', 1, '2026-11-22'), null);
  assert.equal(isCurrentPeriod('week', '2026-11-16', '2026-11-22'), true);
  assert.equal(periodTitle('week', '2026-10-26', '2026-11-01'), '26 Oct – 1 Nov 2026');
  assert.equal(periodTitle('month', '2026-11-01', '2026-11-30'), 'November 2026');
  assert.equal(deltaText(5 * H, 3 * H - 50 * M, 'week'), '+2h 50m vs last week');
  assert.equal(deltaText(H, 2 * H, 'month'), '−1h vs last month');
  assert.equal(deltaText(H, null, 'all'), null);
});

test('a year covers 1 Jan to today and compares with the same days of last year', async () => {
  const range = periodRange('year', '2026-06-10');
  assert.deepEqual([range.startDate, range.endDate], ['2026-01-01', '2026-12-31']);
  const { readback } = harness();
  const year = await readback.period({ period: 'year', date: '2026-11-22' });
  assert.equal(year.days[0].date, '2026-01-01');
  assert.equal(year.days.at(-1).date, '2026-11-22');
  assert.equal(year.days.length, 326);
  assert.deepEqual([year.previous.startDate, year.previous.endDate], ['2025-01-01', '2025-11-22']);
  assert.equal(year.totals.focusedMs, year.days.reduce((sum, day) => sum + day.focusedMs, 0));
});

test('weekday averages count tracked days only', async () => {
  const calls = [];
  const readback = createPeriodReadback({
    readDay: async range => { calls.push(range.start); const date = new Date(range.start).getDate();
      return date === 9 ? trackerDay(range) : { start: range.start, end: range.end, totalMs: 0, modelReviewedMs: 0, categories: {}, cards: [] }; },
    readGoals: async day => ({ day, focusTargetMinutes: 240, distractionLimitMinutes: 60, focusCategoryKeys: [], distractionCategoryKeys: [] }),
    firstDay: async () => '2026-10-15', now: () => dayStart('2026-11-22') + 15 * H,
  });
  const month = await readback.period({ period: 'month', date: '2026-11-10' });
  // 9 Nov is the only tracked Monday of the month's four: its 2 h stays 2 h, not an average over four Mondays.
  assert.equal(month.heatmap.weekdayCount[0], 1);
  assert.equal(month.heatmap.cells[0].reduce((a, b) => a + b, 0), 2 * H);
});

test('native period reads use the tracker endpoint without reading individual days', async () => {
  const calls = [];
  const response = { period: 'month', days: [] };
  const readback = createPeriodReadback({ trackerClient: {
    period: async input => { calls.push(input); return response; },
    day: () => { throw Error('unexpected day read'); },
    goals: () => { throw Error('unexpected goals read'); },
  } });
  assert.equal(await readback.period({ period: 'month', date: '2026-11-01' }), response);
  assert.deepEqual(calls, [{ period: 'month', date: '2026-11-01' }]);
  await assert.rejects(readback.period({ period: 'month', date: '2026-02-30' }), /INVALID_DATE/);
});
test('native period failures do not fan out into fallback work', async () => {
  const readback = createPeriodReadback({ trackerClient: {
    period: async () => { throw Error('TRACKER_TIMEOUT'); },
    day: () => { throw Error('unexpected fallback'); }, goals: () => {},
  } });
  await assert.rejects(readback.period({ period: 'all', date: '2026-11-01' }), /TRACKER_TIMEOUT/);
});
