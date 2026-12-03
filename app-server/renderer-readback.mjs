import { createHash } from 'node:crypto';
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CARD = /^\d+-\d+$/;
const SCREEN = /^\/screens\/[A-Za-z0-9._+-]+\.webp$/;
const CATEGORIES = ['focused_work', 'useful_communication', 'administration', 'break',
  'personal', 'distraction', 'unclassified'];
const validCategory = value => typeof value === 'string' && /^[a-z0-9_-]{1,64}$/.test(value);
const MAX_RANGE_MS = 129_600_000;

const reject = code => { throw new Error(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const boundedText = (value, max) => typeof value === 'string' && value.length <= max &&
  !/[\u0000-\u001f\u007f]/.test(value);
const nullableBoundedText = (value, max) => value === null || boundedText(value, max);
const exactKeys = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key)) &&
  keys.every(key => Object.hasOwn(value, key));

const VALID_CATEGORY_SOURCES = new Set([
  'decider', 'decision_router', 'reviewed', 'rule', 'rule:builtin', 'rule:user', 'rule:learned',
  'rules_only', 'vision', 'vision_http', 'vision_command', 'api', 'subscription', 'ai', 'auto',
]);

function validBrowser(value) {
  if (value === null) return true;
  if (!exactKeys(value, ['url', 'domain', 'title', 'audible', 'incognito', 'tabCount']) ||
      !nullableBoundedText(value.url, 2048) || !nullableBoundedText(value.domain, 255) ||
      !nullableBoundedText(value.title, 255) || !(value.audible === null || typeof value.audible === 'boolean') ||
      !(value.incognito === null || typeof value.incognito === 'boolean') ||
      !(value.tabCount === null || Number.isInteger(value.tabCount) && value.tabCount >= 0 && value.tabCount <= 10_000)) return false;
  if (value.url !== null) {
    try {
      const parsed = new URL(value.url);
      const host = parsed.hostname.toLowerCase();
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
          host !== value.domain && host.replace(/^www\./, '') !== value.domain) return false;
    } catch { return false; }
  }
  return true;
}

function validContextEvidence(card) {
  const geometry = card.windowGeometry;
  if (!boundedText(card.focusedOutput ?? '', 255) || !(geometry === undefined ||
      exactKeys(geometry, ['x', 'y', 'width', 'height']) &&
      [geometry.x, geometry.y, geometry.width, geometry.height].every(value => value === null || Number.isSafeInteger(value))) ||
      !validBrowser(card.browser ?? null)) return false;
  const media = card.media ?? null;
  if (media !== null && (!exactKeys(media, ['playing', 'player', 'title', 'source']) ||
      typeof media.playing !== 'boolean' || !nullableBoundedText(media.player, 255) ||
      !nullableBoundedText(media.title, 512) || !nullableBoundedText(media.source, 64))) return false;
  const presence = card.presence ?? [];
  if (!Array.isArray(presence) || presence.length > 32 || presence.some(row =>
    !exactKeys(row, ['status', 'source', 'reason']) || !['afk', 'not-afk'].includes(row.status) ||
    !nullableBoundedText(row.source, 64) || !nullableBoundedText(row.reason, 128))) return false;
  return VALID_CATEGORY_SOURCES.has(card.categorySource) &&
    (card.categoryConfidence === null || typeof card.categoryConfidence === 'number' &&
      Number.isFinite(card.categoryConfidence) && card.categoryConfidence >= 0 && card.categoryConfidence <= 1) &&
    nullableBoundedText(card.sourceCategory, 512);
}

function parseDate(value) {
  const match = typeof value === 'string' ? DATE.exec(value) : null;
  if (!match) reject('INVALID_DATE');
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1 ||
      date.getDate() !== Number(match[3])) reject('INVALID_DATE');
  return date;
}

const formatDate = value => [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'),
  String(value.getDate()).padStart(2, '0')].join('-');

export function navigateCivilDay({ date, direction } = {}, now = () => new Date()) {
  if (![-1, 0, 1].includes(direction)) reject('INVALID_DIRECTION');
  if (direction === 0) return {date: formatDate(now())};
  const value = parseDate(date);
  value.setDate(value.getDate() + direction);
  return {date: formatDate(value)};
}

function rangeFor(date) {
  const from = parseDate(date);
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
  return {start: from.getTime(), end: to.getTime()};
}

export function validateGoals(value, date) {
  if (!object(value) || value.day !== date || !Number.isInteger(value.focusTargetMinutes) ||
      value.focusTargetMinutes < 0 || value.focusTargetMinutes > 1440 ||
      !Number.isInteger(value.distractionLimitMinutes) || value.distractionLimitMinutes < 0 ||
      value.distractionLimitMinutes > 1440 || !Array.isArray(value.focusCategoryKeys) ||
      !Array.isArray(value.distractionCategoryKeys) ||
      [...value.focusCategoryKeys, ...value.distractionCategoryKeys].some(row => !validCategory(row))) {
    reject('INVALID_TRACKER_GOALS');
  }
  return value;
}

function validateCoverage(value, gaps, start, end) {
  if (!object(value) || !['complete', 'partial', 'unavailable'].includes(value.status) ||
      !integer(value.observedMs) || !integer(value.gapMs) || !integer(value.basisPoints) ||
      value.basisPoints > 10_000 || value.observedMs + value.gapMs !== end - start ||
      !Array.isArray(gaps) || gaps.length > 10_000) reject('INVALID_TRACKER_DAY');
  let gapMs = 0;
  let previousEnd = start;
  for (const gap of gaps) {
    if (!exactKeys(gap, ['start', 'end', 'durationMs']) || !integer(gap.start) ||
        !integer(gap.end) || !integer(gap.durationMs) || gap.start < start || gap.end > end ||
        gap.start < previousEnd || gap.end <= gap.start || gap.durationMs !== gap.end - gap.start) {
      reject('INVALID_TRACKER_DAY');
    }
    gapMs += gap.durationMs;
    previousEnd = gap.end;
  }
  const expectedBasisPoints = Math.round(value.observedMs * 10_000 / (end - start));
  const expectedStatus = value.observedMs === 0 ? 'unavailable' : value.gapMs === 0 ? 'complete' : 'partial';
  if (gapMs !== value.gapMs || value.basisPoints !== expectedBasisPoints || value.status !== expectedStatus) {
    reject('INVALID_TRACKER_DAY');
  }
}

function unionMs(cards, start, end) {
  const spans = cards
    .map(card => [Math.max(start, card.start), Math.min(end, card.end)])
    .sort((left, right) => left[0] - right[0]);
  let total = 0;
  let openStart = null;
  let openEnd = null;
  for (const [left, right] of spans) {
    if (openEnd === null) { openStart = left; openEnd = right; continue; }
    if (left <= openEnd) openEnd = Math.max(openEnd, right);
    else { total += openEnd - openStart; openStart = left; openEnd = right; }
  }
  return openEnd === null ? 0 : total + (openEnd - openStart);
}

export function validateDay(value, start, end) {
  if (!object(value) || value.start !== start || value.end !== end || end - start > MAX_RANGE_MS ||
      !integer(value.totalMs) || !integer(value.modelReviewedMs) || value.modelReviewedMs > value.totalMs ||
      !object(value.categories) || !Array.isArray(value.cards) || value.cards.length > 10_000) {
    reject('INVALID_TRACKER_DAY');
  }
  let total = 0;
  for (const [category, duration] of Object.entries(value.categories)) {
    if (!validCategory(category) || !integer(duration)) reject('INVALID_TRACKER_DAY');
    total += duration;
  }
  if (total !== value.totalMs) reject('INVALID_TRACKER_DAY');
  const ids = new Set();
  for (const card of value.cards) {
    if (!object(card) || !CARD.test(card.id ?? '') || ids.has(card.id) || !integer(card.start) ||
        !integer(card.end) || card.start < start || card.end > end || card.end <= card.start ||
        card.durationMs !== card.end - card.start || typeof card.app !== 'string' || !card.app ||
        typeof card.title !== 'string' || !card.title || card.title.length > 4096 ||
        /[\u0000-\u001f\u007f]/.test(card.title) || !validCategory(card.category) ||
        !(card.screenshot === null || card.screenshot === '/screens/' || SCREEN.test(card.screenshot)) || typeof card.ocr !== 'string' ||
        !(card.foregroundOcr === undefined || typeof card.foregroundOcr === 'string') ||
        !object(card.inputPulses) || !Array.isArray(card.dictations) ||
        !validContextEvidence(card) ||
        !(card.observationIds === undefined || Array.isArray(card.observationIds) && card.observationIds.length <= 128 &&
          card.observationIds.every(id => Number.isSafeInteger(id) && id > 0))) reject('INVALID_TRACKER_DAY');
    ids.add(card.id);
  }
  // Total time is the union of card spans, not their sum: cards overlap whenever
  // several sources describe the same wall-clock span, and a day must not count
  // one minute twice.
  if (unionMs(value.cards, start, end) !== value.totalMs) reject('INVALID_TRACKER_DAY');
  if ((value.coverage === undefined) !== (value.gaps === undefined)) reject('INVALID_TRACKER_DAY');
  if (value.coverage !== undefined) validateCoverage(value.coverage, value.gaps, start, end);
  return value;
}

function how(source) {
  if (source === 'reviewed') return 'you';
  if (['decider', 'decision_router', 'vision', 'vision_http', 'vision_command', 'api', 'subscription', 'ai'].includes(source)) return 'ai';
  if (source === 'rule' || source === 'rules_only' || String(source).startsWith('rule:')) return 'rule';
  return 'none';
}

function screenshotTime(pathname) {
  const match = /\/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z\.webp$/.exec(pathname ?? '');
  if (!match) return null;
  return Date.UTC(...match.slice(1).map(Number).map((value, index) => index === 1 ? value - 1 : value));
}

function projectedCoverage(day) {
  if (day.coverage !== undefined) {
    return {status: day.coverage.status, basisPoints: day.coverage.basisPoints};
  }
  const intervals = [...day.cards]
    .sort((left, right) => left.start - right.start)
    .reduce((merged, card) => {
      const previous = merged.at(-1);
      if (previous && card.start <= previous.end) previous.end = Math.max(previous.end, card.end);
      else merged.push({start: card.start, end: card.end});
      return merged;
    }, []);
  const observedMs = intervals.reduce((sum, row) => sum + row.end - row.start, 0);
  const span = day.end - day.start;
  return {
    status: observedMs === 0 ? 'unavailable' : observedMs === span ? 'complete' : 'partial',
    basisPoints: Math.round(observedMs * 10_000 / span),
  };
}

function projectDay(day, goals) {
  const focusedMs = goals.focusCategoryKeys.reduce((sum, id) => sum + (day.categories[id] ?? 0), 0);
  const distractionMs = goals.distractionCategoryKeys.reduce((sum, id) => sum + (day.categories[id] ?? 0), 0);
  return {
    from: day.start, to: day.end,
    coverage: projectedCoverage(day),
    totals: {activeMs: day.totalMs, focusedMs, distractionMs,
      switches: Math.max(0, day.cards.length - 1)},
    targets: [
      {id: 'focus', direction: 'minimum', kind: 'category_minutes', label: 'Focused work',
        actual: focusedMs, target: goals.focusTargetMinutes * 60_000, unit: 'milliseconds',
        status: focusedMs >= goals.focusTargetMinutes * 60_000 ? 'met' : 'missed'},
      {id: 'distraction', direction: 'maximum', kind: 'category_minutes', label: 'Distraction budget',
        actual: distractionMs, target: goals.distractionLimitMinutes * 60_000, unit: 'milliseconds',
        status: distractionMs <= goals.distractionLimitMinutes * 60_000 ? 'met' : 'missed'},
    ],
    categories: [...new Set([...CATEGORIES, ...Object.keys(day.categories)])].map(category => ({category, activeMs: day.categories[category] ?? 0})),
    projects: [],
    cards: day.cards.map(card => ({
      evidenceRevision: createHash('sha256').update(JSON.stringify(card)).digest('hex'),
      id: card.id, startedAt: card.start, endedAt: card.end, activeMs: card.durationMs,
      // The renderer card contract bounds the display title at 255 characters;
      // the window row below keeps the full title (4096).
      applicationId: card.app, displayName: card.title.slice(0, 255), category: card.category, projectId: null,
      evidenceIds: SCREEN.test(card.screenshot ?? '') ? [card.screenshot] : [],
      categoryLocked: card.categorySource === 'reviewed', autoCategoryId: card.category,
      windows: [{app: card.app, title: card.title, minutes: Math.round(card.durationMs / 60_000),
        domain: card.browser?.domain ?? null, categoryId: card.category,
        how: how(card.categorySource), private: card.browser?.incognito === true}],
    })),
    review: {activities: day.cards.length,
      awaitingClassification: day.cards.filter(card => card.category === 'unclassified').length},
    devices: [{id: 'this-device', name: 'This workstation', kind: 'desktop', online: true,
      lastSeen: null, activeMinutes: Math.round(day.totalMs / 60_000)}],
  };
}

function cardEvidence(card) {
  const pulses = card.inputPulses;
  const keyboard = integer(pulses.keys) ? pulses.keys : 0;
  const mouse = ['pointerButtons', 'pointerMotion', 'scroll']
    .reduce((sum, key) => sum + (integer(pulses[key]) ? pulses[key] : 0), 0);
  const dictations = card.dictations.filter(row => object(row) && typeof row.text === 'string' && row.text.trim());
  return {
    screens: SCREEN.test(card.screenshot ?? '') ? [{id: card.screenshot, monitorId: 'all-displays-composite',
      monitorName: 'Both displays (composite)', role: 'primary', capturedAt: screenshotTime(card.screenshot),
      width: null, height: null, state: 'ready', reason: null}] : [],
    ocr: card.ocr ? {state: 'ready', text: card.ocr.slice(0, 12_000), engine: 'RapidOCR', model: null,
      confidenceBasisPoints: null, reason: null} : {state: 'unavailable', text: null, engine: null,
      model: null, confidenceBasisPoints: null, reason: 'No OCR text was retained for this activity block.'},
    foregroundOcr: card.foregroundOcr ? {state: 'ready', text: card.foregroundOcr.slice(0, 12_000),
      engine: 'RapidOCR', model: null, confidenceBasisPoints: null, reason: null} : null,
    input: card.inputAvailable === false
      ? {state: 'unavailable', keyboard: null, mouse: null, source: 'Input recording was disabled or unavailable for this block'}
      : {state: 'ready', keyboard, mouse, source: 'Vigil input pulses'},
    dictation: dictations.length ? {state: 'ready', text: dictations.map(row => row.text.trim()).join('\n').slice(0, 12_000),
      source: 'Local dictation history', reason: null} : null,
    context: {
      browser: card.browser ?? null,
      media: card.media ?? null,
      presence: card.presence ?? [],
      focusedOutput: card.focusedOutput ?? '',
      windowGeometry: card.windowGeometry ?? {x: null, y: null, width: null, height: null},
      classification: {
        source: card.categorySource,
        confidenceBasisPoints: card.categoryConfidence === null ? null : Math.round(card.categoryConfidence * 10_000),
        sourceCategory: card.sourceCategory,
        observationIds: card.observationIds ?? [],
      },
    },
    gaps: SCREEN.test(card.screenshot ?? '') ? [] : [{source: 'screen', reason: 'No screenshot was retained for this group.'}],
  };
}

export function createRendererReadback({readDay, readGoals, writeGoals, writeCorrection,
  today = () => formatDate(new Date())} = {}) {
  if (![readDay, readGoals, writeGoals, writeCorrection].every(value => typeof value === 'function')) {
    throw new TypeError('invalid renderer readback dependencies');
  }
  const days = new Map();
  const goals = new Map();
  const cardFor = (date, cardId) => {
    if (!DATE.test(date ?? '') || !CARD.test(cardId ?? '')) reject('INVALID_CARD');
    const card = days.get(date)?.cards.find(row => row.id === cardId);
    if (!card) reject('CARD_NOT_FOUND');
    return card;
  };
  return Object.freeze({
    async day({date, fromMs, toMs} = {}) {
      const range = rangeFor(date);
      if (range.start !== fromMs || range.end !== toMs) reject('INVALID_RANGE');
      const [rawDay, rawGoals] = await Promise.all([readDay(range), readGoals(date)]);
      const day = validateDay(rawDay, fromMs, toMs);
      const plan = validateGoals(rawGoals, date);
      days.set(date, day); goals.set(date, plan);
      return projectDay(day, plan);
    },
    async evidence({date, cardId} = {}) { return cardEvidence(cardFor(date, cardId)); },
    async correct({date, cardId, categoryId, window, rating} = {}) {
      const category = categoryId ?? window?.categoryId;
      if (rating !== undefined || !validCategory(category)) reject('CATEGORY_REQUIRED');
      const card = cardFor(date, cardId);
      if (!Array.isArray(card.observationIds) || !card.observationIds.length) {
        reject('NO_CORRECTABLE_EVIDENCE');
      }
      const result = await writeCorrection({date, cardId, category,
        observationIds: card.observationIds});
      days.delete(date);
      return result;
    },
    async saveTargets({date, focusHours, distractionBudgetMinutes} = {}) {
      if (!DATE.test(date ?? '') || typeof focusHours !== 'number' || !Number.isFinite(focusHours) || focusHours < 0.5 || focusHours > 24 ||
          !Number.isInteger(distractionBudgetMinutes) || distractionBudgetMinutes < 0 || distractionBudgetMinutes > 1440) {
        reject('INVALID_TARGETS');
      }
      parseDate(date);
      const current = goals.get(date) ?? validateGoals(await readGoals(date), date);
      await writeGoals({day: date, focusTargetMinutes: Math.round(focusHours * 60),
        distractionLimitMinutes: distractionBudgetMinutes,
        focusCategoryKeys: current.focusCategoryKeys, distractionCategoryKeys: current.distractionCategoryKeys});
      goals.delete(date);
      return {focusHours, distractionBudgetMinutes};
    },
  });
}
