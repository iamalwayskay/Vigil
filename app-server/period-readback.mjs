// Week, month and all-time reads for Summary. Each civil day is read with the
// same tracker day read the Day view uses, validated by the same rules, and
// reduced to a small summary; a period is the sum of its days' summaries, so a
// week's totals always equal the sum of its days. Finished days are cached in a
// bounded map (and a small file, so a restarted server does not reread them);
// today and yesterday are reread once they are a minute old, because the
// classifier still fills late rows after midnight.
import { validateDay, validateGoals } from './renderer-readback.mjs';

export const MAX_PERIOD_DAYS = 731;
const PERIODS = new Set(['week', 'month', 'year', 'all']);
const CATEGORIES = ['focused_work', 'useful_communication', 'administration', 'break',
  'personal', 'distraction', 'unclassified'];
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LIVE_TTL_MS = 60_000;
const READ_CONCURRENCY = 8;
const APPS_PER_DAY = 40;
const APPS_PER_PERIOD = 10;
// Two focused cards closer than this are one unbroken block (the tracker's own tick gaps).
const BLOCK_GAP_MS = 120_000;
const STORE_VERSION = 1;
const H = 3_600_000;

const reject = code => { throw new Error(code); };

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
const addDays = (date, days) => { const value = parseDate(date); value.setDate(value.getDate() + days); return formatDate(value); };
const dayRange = date => { const from = parseDate(date); return { start: from.getTime(),
  end: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1).getTime() }; };
const daysBetween = (first, last) => {
  const list = [];
  for (let date = first; date <= last && list.length <= MAX_PERIOD_DAYS; date = addDays(date, 1)) list.push(date);
  return list;
};
// Monday is 0.
const weekday = date => (parseDate(date).getDay() + 6) % 7;

/** The civil days a period covers. `all` needs the first tracked day. */
export function periodRange(period, date, { firstDay = date } = {}) {
  if (!PERIODS.has(period)) reject('INVALID_PERIOD');
  const anchor = parseDate(date);
  let startDate; let endDate;
  if (period === 'week') {
    startDate = addDays(date, -weekday(date));
    endDate = addDays(startDate, 6);
  } else if (period === 'month') {
    startDate = formatDate(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
    endDate = formatDate(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0));
  } else if (period === 'year') {
    startDate = `${anchor.getFullYear()}-01-01`;
    endDate = `${anchor.getFullYear()}-12-31`;
  } else {
    parseDate(firstDay);
    startDate = firstDay < date ? firstDay : date;
    endDate = date;
  }
  return { startDate, endDate, from: dayRange(startDate).start, to: dayRange(endDate).end };
}

function previousRange(period, startDate, count) {
  if (period === 'all') return null;
  if (period === 'week') {
    const first = addDays(startDate, -7);
    return { startDate: first, endDate: addDays(first, count - 1) };
  }
  const start = parseDate(startDate);
  if (period === 'year') {
    const first = `${start.getFullYear() - 1}-01-01`;
    const last = addDays(first, count - 1);
    return { startDate: first, endDate: last < `${start.getFullYear() - 1}-12-31` ? last : `${start.getFullYear() - 1}-12-31` };
  }
  const first = new Date(start.getFullYear(), start.getMonth() - 1, 1);
  const length = new Date(start.getFullYear(), start.getMonth(), 0).getDate();
  return { startDate: formatDate(first), endDate: formatDate(new Date(first.getFullYear(), first.getMonth(),
    Math.min(count, length))) };
}

function nextHourBoundary(ms) {
  const value = new Date(ms);
  value.setMinutes(60, 0, 0);
  return value.getTime();
}

/** One civil day reduced to what the period charts need. Exported for tests. */
export function summariseDay(date, day, goals, categorySpecs = null) {
  const categories = {};
  for (const [category, value] of Object.entries(day.categories ?? {})) {
    if (value) categories[category] = value;
  }
  const roleOf = id => {
    if (Array.isArray(categorySpecs)) {
      const spec = categorySpecs.find(item => item?.id === id);
      if (spec?.kind) return spec.kind;
    }
    if (id === 'focused_work') return 'focus';
    if (id === 'distraction') return 'distraction';
    return 'neutral';
  };
  let focusedMs = 0;
  let distractedMs = 0;
  for (const [category, value] of Object.entries(categories)) {
    const role = roleOf(category);
    if (role === 'focus') focusedMs += value;
    else if (role === 'distraction') distractedMs += value;
  }
  const hourlyFocusedMs = new Array(24).fill(0);
  const apps = new Map();
  const cards = [...day.cards].sort((left, right) => left.start - right.start);
  let switches = 0;
  let previousKey = null;
  let longestFocusMs = 0;
  let block = null;
  let openEnd = day.start;
  for (const card of cards) {
    // Cards may overlap when several sources describe one span; count each minute once.
    const start = Math.max(card.start, openEnd);
    const end = Math.max(start, card.end);
    openEnd = Math.max(openEnd, card.end);
    const domain = card.browser?.domain ?? null;
    const key = domain ? `site:${domain}` : `app:${card.app}`;
    if (previousKey !== null && key !== previousKey) switches += 1;
    previousKey = key;
    if (end > start) {
      const entry = apps.get(key) ?? { name: domain ?? card.app, kind: domain ? 'site' : 'app', activeMs: 0, byCategory: {} };
      entry.activeMs += end - start;
      entry.byCategory[card.category] = (entry.byCategory[card.category] ?? 0) + end - start;
      apps.set(key, entry);
    }
    if (roleOf(card.category) === 'focus') {
      for (let at = start; at < end;) {
        const until = Math.min(end, nextHourBoundary(at));
        hourlyFocusedMs[new Date(at).getHours()] += until - at;
        at = until;
      }
      if (block && card.start - block.end <= BLOCK_GAP_MS) block.end = Math.max(block.end, card.end);
      else block = { start: card.start, end: card.end };
      longestFocusMs = Math.max(longestFocusMs, block.end - block.start);
    } else if (end > start) {
      block = null;
    }
  }
  // The tracker's category total is the authority; the hour cells follow it exactly.
  const cellTotal = hourlyFocusedMs.reduce((sum, value) => sum + value, 0);
  if (cellTotal !== focusedMs && cellTotal > 0) {
    let assigned = 0; let largest = 0;
    for (let hour = 0; hour < 24; hour += 1) {
      hourlyFocusedMs[hour] = Math.round(hourlyFocusedMs[hour] * focusedMs / cellTotal);
      assigned += hourlyFocusedMs[hour];
      if (hourlyFocusedMs[hour] > hourlyFocusedMs[largest]) largest = hour;
    }
    hourlyFocusedMs[largest] += focusedMs - assigned;
  }
  return {
    date, from: day.start, to: day.end, hours: (day.end - day.start) / H,
    activeMs: day.totalMs, focusedMs, distractedMs, neutralMs: day.totalMs - focusedMs - distractedMs,
    categories, hourlyFocusedMs, longestFocusMs, switches,
    focusTargetMs: goals.focusTargetMinutes * 60_000,
    apps: [...apps.values()].sort((left, right) => right.activeMs - left.activeMs).slice(0, APPS_PER_DAY),
  };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function totalsOf(days) {
  const categories = Object.fromEntries(CATEGORIES.map(category => [category, 0]));
  const totals = { activeMs: 0, focusedMs: 0, neutralMs: 0, distractedMs: 0, switches: 0 };
  for (const day of days) {
    for (const key of Object.keys(totals)) totals[key] += day[key];
    for (const [category, value] of Object.entries(day.categories ?? {})) {
      categories[category] = (categories[category] ?? 0) + value;
    }
  }
  const active = days.filter(day => day.activeMs > 0);
  const orderedKeys = [...CATEGORIES, ...Object.keys(categories).filter(key => !CATEGORIES.includes(key))];
  return {
    ...totals,
    categories: orderedKeys.map(category => ({ category, activeMs: categories[category] ?? 0 })),
    daysWithData: active.length,
    switchesPerHour: totals.activeMs ? totals.switches / (totals.activeMs / H) : 0,
    medianLongestFocusMs: median(active.map(day => day.longestFocusMs)),
  };
}

function heatmapOf(days, period) {
  const cells = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const weekdayCount = new Array(7).fill(0);
  for (const day of days) {
    // Averages are over tracked days only; a day with nothing observed is not a zero.
    if (day.activeMs <= 0) continue;
    const row = weekday(day.date);
    weekdayCount[row] += 1;
    day.hourlyFocusedMs.forEach((value, hour) => { cells[row][hour] += value; });
  }
  const mode = period === 'week' ? 'sum' : 'average';
  if (mode === 'average') {
    cells.forEach((row, index) => { if (weekdayCount[index]) row.forEach((value, hour) => { row[hour] = Math.round(value / weekdayCount[index]); }); });
  }
  return { mode, cells, weekdayCount };
}

function appsOf(days, activeMs) {
  const merged = new Map();
  for (const day of days) {
    for (const app of day.apps) {
      const key = `${app.kind}:${app.name}`;
      const entry = merged.get(key) ?? { name: app.name, kind: app.kind, activeMs: 0, byCategory: {} };
      entry.activeMs += app.activeMs;
      for (const [category, value] of Object.entries(app.byCategory)) entry.byCategory[category] = (entry.byCategory[category] ?? 0) + value;
      merged.set(key, entry);
    }
  }
  return [...merged.values()].sort((left, right) => right.activeMs - left.activeMs).slice(0, APPS_PER_PERIOD)
    .map(app => {
      const [category, categoryMs] = Object.entries(app.byCategory).sort((left, right) => right[1] - left[1])[0] ?? ['unclassified', 0];
      return { name: app.name, kind: app.kind, activeMs: app.activeMs, share: activeMs ? app.activeMs / activeMs : 0,
        category, categoryShare: app.activeMs ? categoryMs / app.activeMs : 0 };
    });
}

function validSummary(value) {
  return value && typeof value === 'object' && DATE.test(value.date ?? '') && Number.isSafeInteger(value.activeMs) &&
    Array.isArray(value.hourlyFocusedMs) && value.hourlyFocusedMs.length === 24 && Array.isArray(value.apps);
}

export function createPeriodReadback({ trackerClient, readDay, readGoals, firstDay = async () => null, now = () => Date.now(),
  store = { load: () => null, save: () => {} }, maxEntries = MAX_PERIOD_DAYS + 62 } = {}) {
  readDay ??= trackerClient && (input => trackerClient.day(input));
  readGoals ??= trackerClient && (day => trackerClient.goals(day));
  if (![readDay, readGoals, firstDay].every(value => typeof value === 'function')) {
    throw new TypeError('invalid period readback dependencies');
  }
  // date -> { summary, readAt, finished }; Map order is the least-recently-used order.
  const cache = new Map();
  const inflight = new Map();
  let dirty = false;
  try {
    const saved = store.load();
    if (saved?.version === STORE_VERSION && saved.days && typeof saved.days === 'object') {
      for (const summary of Object.values(saved.days).slice(-maxEntries)) {
        if (validSummary(summary)) cache.set(summary.date, { summary, readAt: 0, finished: true });
      }
    }
  } catch { /* An unreadable cache file only costs a reread. */ }

  const todayOf = () => formatDate(new Date(now()));
  const remember = (date, entry) => {
    cache.delete(date);
    cache.set(date, entry);
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  };

  async function readOne(date, today) {
    const range = dayRange(date);
    const [rawDay, rawGoals] = await Promise.all([readDay(range), readGoals(date)]);
    const summary = summariseDay(date, validateDay(rawDay, range.start, range.end), validateGoals(rawGoals, date));
    const finished = date < addDays(today, -1);
    remember(date, { summary, readAt: now(), finished });
    if (finished) dirty = true;
    return summary;
  }

  async function summaries(dates) {
    const today = todayOf();
    const result = new Array(dates.length);
    const missing = [];
    dates.forEach((date, index) => {
      const entry = cache.get(date);
      if (entry && (entry.finished || now() - entry.readAt < LIVE_TTL_MS)) {
        remember(date, entry);
        result[index] = entry.summary;
      } else missing.push(index);
    });
    let next = 0;
    const worker = async () => {
      while (next < missing.length) {
        const index = missing[next++];
        const date = dates[index];
        let pending = inflight.get(date);
        if (!pending) {
          pending = readOne(date, today).finally(() => inflight.delete(date));
          inflight.set(date, pending);
        }
        result[index] = await pending;
      }
    };
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, missing.length) }, worker));
    if (dirty) {
      dirty = false;
      const days = {};
      for (const [date, entry] of cache) if (entry.finished) days[date] = entry.summary;
      try { store.save({ version: STORE_VERSION, days }); } catch { /* The memory cache still serves. */ }
    }
    return result;
  }

  return Object.freeze({
    async period({ period, date } = {}) {
      if (!PERIODS.has(period)) reject('INVALID_PERIOD');
      parseDate(date);
      if (typeof trackerClient?.period === 'function') return trackerClient.period({ period, date });
      const today = todayOf();
      if (date > today) reject('INVALID_DATE');
      let first = period === 'all' ? await firstDay() : date;
      if (period === 'all') {
        if (!DATE.test(first ?? '')) first = today;
        const earliest = addDays(today, -(MAX_PERIOD_DAYS - 1));
        if (first < earliest) first = earliest;
      }
      const range = periodRange(period, period === 'all' ? today : date, { firstDay: first });
      const through = range.endDate < today ? range.endDate : today;
      const dates = daysBetween(range.startDate, through);
      if (dates.length > MAX_PERIOD_DAYS) reject('RANGE_TOO_LONG');
      const previousDates = previousRange(period, range.startDate, dates.length);
      const [days, before] = await Promise.all([
        summaries(dates),
        previousDates ? summaries(daysBetween(previousDates.startDate, previousDates.endDate)) : null,
      ]);
      const totals = totalsOf(days);
      return {
        period, startDate: range.startDate, endDate: range.endDate, throughDate: through, today,
        from: range.from, to: range.to,
        days: days.map(({ apps, ...day }) => day),
        totals,
        previous: previousDates ? { ...previousDates, totals: totalsOf(before) } : null,
        heatmap: heatmapOf(days, period),
        apps: appsOf(days, totals.activeMs),
        focusTargetMs: days.at(-1)?.focusTargetMs ?? 0,
      };
    },
    invalidate(date) { cache.delete(date); },
  });
}
