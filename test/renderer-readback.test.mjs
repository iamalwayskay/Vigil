import test from 'node:test';
import assert from 'node:assert/strict';

import { createRendererReadback, navigateCivilDay } from '../app-server/renderer-readback.mjs';

const DAY = '2026-10-29';
const FROM = new Date(2026, 9, 29).getTime();
const TO = new Date(2026, 9, 30).getTime();
const CARD = `${FROM}-0`;

function trackerDay() {
  return {
    start: FROM, end: TO, totalMs: 3_600_000, modelReviewedMs: 3_000_000,
    categories: { focused_work: 3_000_000, unclassified: 600_000 },
    focusCategories: [{ name: 'Focused work', durationMs: 3_000_000 }],
    cards: [{ id: CARD, start: FROM, end: FROM + 3_600_000, durationMs: 3_600_000,
      app: 'chatgpt', title: 'Vigil — Codex', category: 'focused_work',
      screenshot: '/screens/20261029T010000Z.webp',
      ocr: '[Display 1]\nVigil\n\n[Display 2]\nTerminal', categorySource: 'decider',
      foregroundOcr: 'Vigil — Codex\nFocused editor text',
      categoryConfidence: 0.93, sourceCategory: 'Focused work', focusedOutput: 'DP-2',
      windowGeometry: { x: 0, y: 0, width: 3840, height: 1080 },
      browser: { url: 'https://chatgpt.com/c/abc', domain: 'chatgpt.com', title: 'Vigil — Codex',
        audible: false, incognito: false, tabCount: 4 },
      media: { playing: false, player: 'firefox', title: null, source: 'mpris' },
      presence: [{ status: 'not-afk', source: 'input-recovery', reason: null }],
      inputPulses: { keys: 12, pointerButtons: 3, pointerMotion: 7, scroll: 2 },
      observationIds: [11, 12],
      dictations: [{ timestamp: FROM + 1000, text: 'finish Vigil' }] }],
  };
}

function fixture(overrides = {}) {
  const calls = { days: [], goals: [], savedGoals: [], corrections: [] };
  const reader = createRendererReadback({
    readDay: async range => { calls.days.push(range); return trackerDay(); },
    readGoals: async day => { calls.goals.push(day); return { day, focusTargetMinutes: 480,
      distractionLimitMinutes: 90, focusCategoryKeys: ['focused_work'],
      distractionCategoryKeys: ['distraction'] }; },
    writeGoals: async input => { calls.savedGoals.push(input); return input; },
    writeCorrection: async input => { calls.corrections.push(input); return { ok: true }; },
    today: () => DAY,
    ...overrides,
  });
  return { reader, calls };
}

test('renderer readback projects the proven localhost tracker day without losing titles or intervals', async () => {
  const { reader, calls } = fixture();
  const value = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  assert.deepEqual(calls.days, [{ start: FROM, end: TO }]);
  assert.deepEqual(calls.goals, [DAY]);
  assert.equal(value.from, FROM); assert.equal(value.to, TO);
  assert.deepEqual(value.totals, { activeMs: 3_600_000, focusedMs: 3_000_000,
    distractionMs: 0, switches: 0 });
  assert.deepEqual(value.cards[0].windows, [{ app: 'chatgpt', title: 'Vigil — Codex',
    minutes: 60, domain: 'chatgpt.com', categoryId: 'focused_work', how: 'ai', private: false }]);
  assert.equal(value.cards[0].displayName, 'Vigil — Codex');
  assert.deepEqual(value.cards[0].evidenceIds, ['/screens/20261029T010000Z.webp']);
  assert.equal(value.review.awaitingClassification, 0);
  assert.deepEqual(value.coverage, { status: 'partial', basisPoints: 417 });
});

test('renderer readback keeps long window titles and bounds the card display name at 255 characters', async () => {
  const longTitle = 'w'.repeat(4096);
  const { reader } = fixture({ readDay: async () => {
    const day = trackerDay(); day.cards[0].title = longTitle; return day;
  } });
  const value = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  assert.equal(value.cards[0].displayName, longTitle.slice(0, 255));
  assert.equal(value.cards[0].windows[0].title, longTitle);
});

test('renderer readback rejects a tracker title past the 4096 character bound or with a control character', async () => {
  const rejectTitle = title => fixture({ readDay: async () => {
    const day = trackerDay(); day.cards[0].title = title; return day;
  } }).reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  await assert.rejects(rejectTitle('x'.repeat(4097)), /INVALID_TRACKER_DAY/);
  await assert.rejects(rejectTitle('Vigil\u0001Codex'), /INVALID_TRACKER_DAY/);
});

test('renderer readback preserves tracker coverage derived from raw watcher gaps', async () => {
  const { reader } = fixture({ readDay: async () => ({
    ...trackerDay(),
    coverage: { status: 'partial', observedMs: 82_800_000, gapMs: 3_600_000,
      basisPoints: 9_583 },
    gaps: [{ start: FROM + 7_200_000, end: FROM + 10_800_000, durationMs: 3_600_000 }],
  }) });

  const value = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });

  assert.deepEqual(value.coverage, { status: 'partial', basisPoints: 9_583 });
});

test('renderer evidence exposes the real all-display composite, OCR, input and dictation', async () => {
  const { reader } = fixture();
  await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  const value = await reader.evidence({ date: DAY, cardId: CARD });
  assert.deepEqual(value.screens, [{ id: '/screens/20261029T010000Z.webp',
    monitorId: 'all-displays-composite', monitorName: 'Both displays (composite)',
    role: 'primary', capturedAt: FROM + 3_600_000, width: null, height: null, state: 'ready', reason: null }]);
  assert.deepEqual(value.ocr, { state: 'ready', text: '[Display 1]\nVigil\n\n[Display 2]\nTerminal',
    engine: 'RapidOCR', model: null, confidenceBasisPoints: null, reason: null });
  assert.deepEqual(value.foregroundOcr, { state: 'ready', text: 'Vigil — Codex\nFocused editor text',
    engine: 'RapidOCR', model: null, confidenceBasisPoints: null, reason: null });
  assert.deepEqual(value.input, { state: 'ready', keyboard: 12, mouse: 12,
    source: 'Vigil input pulses' });
  assert.deepEqual(value.dictation, { state: 'ready', text: 'finish Vigil',
    source: 'Local dictation history', reason: null });
  assert.deepEqual(value.context, {
    browser: { url: 'https://chatgpt.com/c/abc', domain: 'chatgpt.com', title: 'Vigil — Codex',
      audible: false, incognito: false, tabCount: 4 },
    media: { playing: false, player: 'firefox', title: null, source: 'mpris' },
    presence: [{ status: 'not-afk', source: 'input-recovery', reason: null }],
    focusedOutput: 'DP-2', windowGeometry: { x: 0, y: 0, width: 3840, height: 1080 },
    classification: { source: 'decider', confidenceBasisPoints: 9300,
      sourceCategory: 'Focused work', observationIds: [11, 12] },
  });
});

test('renderer category corrections use the selected tracker card and never invent rating semantics', async () => {
  const { reader, calls } = fixture();
  await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  await reader.correct({ date: DAY, cardId: CARD, categoryId: 'distraction' });
  assert.deepEqual(calls.corrections, [{ date: DAY, cardId: CARD, category: 'distraction',
    observationIds: [11, 12] }]);
  await assert.rejects(reader.correct({ date: DAY, cardId: CARD, rating: 'neutral' }), /CATEGORY_REQUIRED/);
});

test('renderer target edits write the tracker goal schema used by the localhost app', async () => {
  const { reader, calls } = fixture();
  assert.deepEqual(await reader.saveTargets({ date: '2026-10-29', focusHours: 8, distractionBudgetMinutes: 90 }),
    { focusHours: 8, distractionBudgetMinutes: 90 });
  assert.deepEqual(calls.savedGoals, [{ day: DAY, focusTargetMinutes: 480,
    distractionLimitMinutes: 90, focusCategoryKeys: ['focused_work'],
    distractionCategoryKeys: ['distraction'] }]);
});

test('civil-day navigation remains local-calendar based across month boundaries', () => {
  assert.deepEqual(navigateCivilDay({ date: '2026-10-01', direction: -1 }, () => new Date(2026, 9, 29)),
    { date: '2026-09-30' });
  assert.deepEqual(navigateCivilDay({ date: null, direction: 0 }, () => new Date(2026, 9, 29)),
    { date: DAY });
});

test('renderer readback rejects unsafe or unbounded browser evidence', async () => {
  for (const browser of [
    { url: 'file:///etc/passwd', domain: null, title: 'bad', audible: false, incognito: false, tabCount: 1 },
    { url: 'https://user:secret@example.com/', domain: 'example.com', title: 'bad', audible: false, incognito: false, tabCount: 1 },
    { url: 'https://example.com/', domain: 'other.example', title: 'bad', audible: false, incognito: false, tabCount: 1 },
  ]) {
    const { reader } = fixture({ readDay: async () => {
      const day = trackerDay(); day.cards[0].browser = browser; return day;
    } });
    await assert.rejects(reader.day({ date: DAY, fromMs: FROM, toMs: TO }), /INVALID_TRACKER_DAY/);
  }
});

test('target writes bind to their explicit date after another day is read', async () => {
  const { reader, calls } = fixture({ readGoals: async day => ({ day, focusTargetMinutes: 480,
    distractionLimitMinutes: 90, focusCategoryKeys: ['focused_work'], distractionCategoryKeys: ['distraction'] }) });
  await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  await reader.saveTargets({ date: '2026-10-28', focusHours: 7, distractionBudgetMinutes: 80 });
  assert.equal(calls.savedGoals[0].day, '2026-10-28');
  await assert.rejects(reader.saveTargets({ focusHours: 7, distractionBudgetMinutes: 80 }), /INVALID_TARGETS/);
});

test('evidence revisions change for updated input and OCR on the same card', async () => {
  let keys = 12;
  const { reader } = fixture({ readDay: async () => {
    const raw = trackerDay(); raw.cards[0].inputPulses.keys = keys; return raw;
  } });
  const first = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  const stable = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  assert.equal(first.cards[0].evidenceRevision, stable.cards[0].evidenceRevision);
  keys = 13;
  const changed = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  assert.equal(first.cards[0].id, changed.cards[0].id);
  assert.notEqual(first.cards[0].evidenceRevision, changed.cards[0].evidenceRevision);
});

test('renderer readback accepts a day whose cards overlap and counts time once', async () => {
  const overlapping = () => {
    const day = trackerDay();
    const first = day.cards[0];
    const second = { ...first, id: `${FROM + 1_800_000}-1`,
      start: FROM + 1_800_000, end: FROM + 3_600_000, durationMs: 1_800_000,
      app: 'discord', title: '#general | Discord', screenshot: '/screens/',
      observationIds: [13] };
    return { ...day, cards: [first, second] };
  };
  const { reader } = fixture({ readDay: async () => overlapping() });
  const value = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  assert.equal(value.totals.activeMs, 3_600_000);

  // The same overlapping day summed per card would claim two hours.
  const doubleCounted = overlapping();
  doubleCounted.totalMs = 5_400_000;
  doubleCounted.categories = { focused_work: 4_800_000, unclassified: 600_000 };
  const { reader: rejected } = fixture({ readDay: async () => doubleCounted });
  await assert.rejects(() => rejected.day({ date: DAY, fromMs: FROM, toMs: TO }),
    /INVALID_TRACKER_DAY/);
});

test('custom category IDs survive projection and corrections; unsafe IDs are refused', async () => {
  const raw = trackerDay(); raw.categories = { study: 3_000_000, unclassified: 600_000 }; raw.cards[0].category = 'study';
  const { reader, calls } = fixture({ readDay: async () => raw });
  const day = await reader.day({ date: DAY, fromMs: FROM, toMs: TO });
  assert.equal(day.categories.find(row => row.category === 'study').activeMs, 3_000_000);
  assert.equal(day.cards[0].category, 'study');
  await reader.correct({ date: DAY, cardId: CARD, categoryId: 'study' });
  assert.equal(calls.corrections[0].category, 'study');
  await assert.rejects(reader.correct({ date: DAY, cardId: CARD, categoryId: '../bad' }), /CATEGORY_REQUIRED/);
});
