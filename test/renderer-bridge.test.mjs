import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const bridge = await import('../renderer/src/bridge.ts')

const DATE = '2026-10-22'

function rawDay(from, to) {
  const start = from + 9 * 3_600_000
  return {
    from,
    to,
    timezone: 'Europe/Berlin',
    coverage: { status: 'complete', basisPoints: 10_000 },
    totals: { activeMs: 3_600_000, focusedMs: 1_800_000, distractionMs: 900_000, switches: 4 },
    targets: [
      { id: 'focus', direction: 'minimum', kind: 'category_minutes', label: 'Focused work', actual: 1_800_000, target: 7_200_000, unit: 'milliseconds', status: 'missed' },
      { id: 'distract', direction: 'maximum', kind: 'category_minutes', label: 'Distraction budget', actual: 900_000, target: 1_800_000, unit: 'milliseconds', status: 'met' },
    ],
    categories: [
      { category: 'focused_work', activeMs: 1_800_000 },
      { category: 'useful_communication', activeMs: 900_000 },
      { category: 'distraction', activeMs: 900_000 },
    ],
    cards: [
      {
        id: 'card-b', startedAt: start + 30 * 60_000, endedAt: start + 60 * 60_000,
        activeMs: 30 * 60_000, applicationId: 'firefox', displayName: 'Second card',
        category: 'useful_communication',
      },
      {
        id: 'card-a', startedAt: start, endedAt: start + 30 * 60_000,
        activeMs: 30 * 60_000, applicationId: 'code', displayName: 'First card',
        category: 'focused_work',
        evidenceIds: ['/screens/20261022T090000Z.webp'],
        windows: [{ app: 'Code', title: 'Day.tsx', minutes: 30, categoryId: 'focused_work', how: 'rule' }],
      },
    ],
  }
}

function preload(overrides = {}) {
  const calls = []
  const base = {
    async readDay(request) {
      calls.push(['readDay', request])
      return rawDay(request.fromMs, request.toMs)
    },
    async readPeriod(request) {
      calls.push(['readPeriod', request])
      return null
    },
    async navigateDay(request) {
      calls.push(['navigateDay', request])
      return { date: request.direction === 0 ? '2026-10-22' : '2026-10-21' }
    },
    async readEvidence(request) {
      calls.push(['readEvidence', request])
      return {
        screens: [
          { id: 'screen-1', monitorId: 'DP-1', monitorName: 'Primary', role: 'primary', observedAt: Date.now(), width: 1920, height: 1080, state: 'ready' },
        ],
        ocr: { state: 'ready', text: 'function bridge()', engine: 'rapidocr', model: 'PP-OCRv4', confidenceBasisPoints: 9100 },
        input: { state: 'ready', keyboard: 12, mouse: 3, source: 'kde' },
        dictation: { state: 'ready', text: 'ship the slice', source: 'test' },
        context: {
          browser: { url: 'https://example.com/path', domain: 'example.com', title: 'Example',
            audible: true, incognito: false, tabCount: 2 },
          media: { playing: true, player: 'firefox', title: 'Example video', source: 'mpris' },
          presence: [{ status: 'not-afk', source: 'media-playback', reason: null }],
          focusedOutput: 'DP-2',
          windowGeometry: { x: -1920, y: 0, width: 1920, height: 1080 },
          classification: { source: 'decider', confidenceBasisPoints: 9100,
            sourceCategory: 'Work', observationIds: [11] },
        },
      }
    },
    async readScreenshot() {
      return { dataUrl: 'data:image/webp;base64,AAAA', width: 1920, height: 1080 }
    },
    async correctReview(request) {
      calls.push(['correctReview', request])
      return { revision: 2 }
    },
    async saveTargets(targets) {
      calls.push(['saveTargets', targets])
      return targets
    },
    async setZoom({ zoom }) {
      calls.push(['setZoom', zoom])
      return { zoom }
    },
    async exportPng(request) {
      calls.push(['exportPng', request])
      return { saved: true }
    },
  }
  return { calls, value: { ...base, ...overrides } }
}

test('renderer bridge rejects a missing or partial preload instead of mocking', async () => {
  assert.throws(() => bridge.connectRendererBridge(undefined), { code: 'BRIDGE_UNAVAILABLE' })
  assert.throws(() => bridge.connectRendererBridge({ readDay: async () => ({}) }), { code: 'BRIDGE_UNAVAILABLE' })
  const { value } = preload()
  assert.doesNotThrow(() => bridge.connectRendererBridge(value))
})

test('getDay normalises the Vigil activity projection and asks preload for the civil range', async () => {
  const { calls, value } = preload()
  const api = bridge.connectRendererBridge(value)
  const day = await api.getDay(DATE)
  const range = bridge.civilDay(DATE)
  assert.deepEqual(calls[0], ['readDay', { date: DATE, ...range }])
  assert.equal(day.date, DATE)
  assert.equal(day.fromMs, range.fromMs)
  assert.equal(day.toMs, range.toMs)
  assert.deepEqual(day.totals, {
    activeMinutes: 60, focusMinutes: 30, distractionMinutes: 15,
    neutralMinutes: 15, contextSwitches: 4,
  })
  assert.deepEqual(day.targets, { focusHours: 2, distractionBudgetMinutes: 30 })
  assert.equal(day.categories.find(row => row.id === 'focused_work').kind, 'focus')
  assert.equal(day.timeline.length, 2)
  assert.deepEqual(day.timeline.map(row => row.id), ['card-b', 'card-a'])
  assert.equal(day.timeline[1].windows[0].title, 'Day.tsx')
  assert.equal(day.timeline[1].hasScreenshot, true)
  assert.equal(day.review.activities, 2)
  assert.equal(day.review.cards.length, 3)
  assert.equal(day.review.cards.reduce((sum, card) => sum + card.minutes, 0), day.totals.activeMinutes)
  assert.match(day.summary.text, /Observed 60m/)
  assert.equal(day.coverage.status, 'complete')
})

test('getDay propagates a preload failure and never returns fixture-shaped sample data', async () => {
  const { value } = preload({ readDay: async () => { throw new Error('capture unavailable') } })
  const api = bridge.connectRendererBridge(value)
  await assert.rejects(api.getDay(DATE), /capture unavailable/)
})

test('getDay refuses a response that is not the requested 00:00–24:00 civil day', async () => {
  const { value } = preload({
    readDay: async request => ({ ...rawDay(request.fromMs, request.toMs), to: request.toMs - 3_600_000 }),
  })
  await assert.rejects(bridge.connectRendererBridge(value).getDay(DATE), {
    code: 'INVALID_PRELOAD_RESPONSE',
  })
})

test('evidence always presents a primary and second-display slot', async () => {
  const { value } = preload()
  const api = bridge.connectRendererBridge(value)
  const evidence = await api.getCardEvidence(DATE, 'card-a')
  assert.equal(evidence.screens.length, 2)
  assert.equal(evidence.screens[0].role, 'primary')
  assert.equal(evidence.screens[0].state, 'ready')
  assert.equal(evidence.screens[1].role, 'secondary')
  assert.equal(evidence.screens[1].state, 'missing')
  assert.equal(evidence.ocr.state, 'ready')
  assert.match(evidence.ocr.text, /function bridge/)
  assert.equal(evidence.input.keyboard, 12)
  assert.equal(evidence.dictation.text, 'ship the slice')
  assert.equal(evidence.context.browser.domain, 'example.com')
  assert.equal(evidence.context.media.playing, true)
  assert.equal(evidence.context.presence[0].source, 'media-playback')
  assert.equal(evidence.context.windowGeometry.x, -1920)
  assert.equal(evidence.context.classification.confidenceBasisPoints, 9100)
})

test('normalizeEvidence keeps both real monitors and exposes OCR/input/dictation when present', () => {
  const evidence = bridge.normalizeEvidence({
    screens: [
      { id: 'a', monitorId: 'DP-1', monitorName: 'Primary', role: 'primary', observedAt: 1, state: 'ready' },
      { id: 'b', monitorId: 'DP-2', monitorName: 'Second', role: 'secondary', observedAt: 2, state: 'ready' },
    ],
    ocr: { state: 'ready', text: 'screen text', model: 'PP-OCRv4' },
    foregroundOcr: { state: 'ready', text: 'focused window text', model: 'PP-OCRv4' },
    input: { state: 'ready', keyboard: 3, mouse: 1 },
    dictation: { state: 'unavailable', reason: 'no microphone' },
    gaps: [{ source: 'screen', reason: 'paused' }],
  })
  assert.deepEqual(evidence.screens.map(screen => screen.monitorId), ['DP-1', 'DP-2'])
  assert.equal(evidence.ocr.text, 'screen text')
  assert.equal(evidence.foregroundOcr.text, 'focused window text')
  assert.equal(evidence.input.mouse, 1)
  assert.equal(evidence.dictation.state, 'unavailable')
  assert.deepEqual(evidence.gaps, [{ source: 'screen', reason: 'paused' }])
})

test('an all-display composite is shown once instead of inventing two independent captures', () => {
  const evidence = bridge.normalizeEvidence({
    screens: [{ id: '/screens/all.webp', monitorId: 'all-displays-composite',
      monitorName: 'Both displays (composite)', role: 'primary', observedAt: 1, state: 'ready' }],
    ocr: { state: 'unavailable', reason: 'not processed' },
  })
  assert.equal(evidence.screens.length, 1)
  assert.equal(evidence.screens[0].monitorName, 'Both displays (composite)')
})

test('date navigation is validated and delegated to preload', async () => {
  const { calls, value } = preload()
  const api = bridge.connectRendererBridge(value)
  assert.equal(await api.navigateDay(DATE, -1), '2026-10-21')
  assert.deepEqual(calls[0], ['navigateDay', { date: DATE, direction: -1 }])
  await assert.rejects(api.navigateDay(null, -1), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.navigateDay(DATE, 2), { code: 'INVALID_REQUEST' })
})

test('review corrections, targets, zoom and PNG export validate before touching preload', async () => {
  const { calls, value } = preload()
  const api = bridge.connectRendererBridge(value)
  await api.correctReview({ date: DATE, cardId: 'card-a', rating: 'focused' })
  await api.saveTargets({ date: '2026-10-29', focusHours: 6, distractionBudgetMinutes: 60 })
  assert.equal(await api.setZoom(4), 4)
  const png = 'data:image/png;base64,iVBORw0KGgo='
  assert.deepEqual(await api.exportPng({ date: DATE, dataUrl: png, width: 1200, height: 2048 }), { saved: true })
  assert.deepEqual(calls.map(call => call[0]), ['correctReview', 'saveTargets', 'setZoom', 'exportPng'])

  await assert.rejects(api.correctReview({ date: DATE, cardId: 'card-a' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.correctReview({ date: DATE, cardId: 'card-a', rating: 'excellent' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.saveTargets({ date: '2026-10-29', focusHours: 0, distractionBudgetMinutes: 60 }), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.saveTargets({ date: '2026-10-29', focusHours: 6, distractionBudgetMinutes: 1441 }), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.setZoom(3), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.exportPng({ date: DATE, dataUrl: 'https://example.test/a.png', width: 1200, height: 2048 }), { code: 'INVALID_REQUEST' })
  await assert.rejects(api.exportPng({ date: DATE, dataUrl: png, width: 1000, height: 2048 }), { code: 'INVALID_REQUEST' })
})

test('screenshots must resolve to bounded image data URLs', async () => {
  const { value } = preload()
  const api = bridge.connectRendererBridge(value)
  assert.deepEqual(await api.getScreenshot(DATE, 'screen-1'), {
    dataUrl: 'data:image/webp;base64,AAAA', width: 1920, height: 1080,
  })
  const bad = preload({ readScreenshot: async () => ({ dataUrl: 'https://example.test/a.png', width: 1, height: 1 }) })
  await assert.rejects(bridge.connectRendererBridge(bad.value).getScreenshot(DATE, 'screen-1'), {
    code: 'INVALID_PRELOAD_RESPONSE',
  })
})

test('desktop shell reports whether the local tracker data service is connected', async () => {
  const shell = bridge.connectShellBridge({
    trackerStatus: async () => ({ connected: true }),
    winMin: async () => {},
    winToggleMax: async () => ({ maximized: true }),
    winClose: async () => {},
  })
  assert.equal(await shell.trackingHealth(), 'connected')
  assert.equal(await shell.toggleMaximizeWindow(), true)
})

test('civilDay is 23/25 hours across DST and rejects impossible dates', () => {
  const previous = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    const spring = bridge.civilDay('2026-03-08')
    const autumn = bridge.civilDay('2026-11-01')
    assert.equal((spring.toMs - spring.fromMs) / 3_600_000, 23)
    assert.equal((autumn.toMs - autumn.fromMs) / 3_600_000, 25)
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
  assert.throws(() => bridge.civilDay('2026-02-30'), { code: 'INVALID_REQUEST' })
  assert.throws(() => bridge.civilDay('22-10-2026'), { code: 'INVALID_REQUEST' })
})

test('bridge source contains no fixture import or HTTP client', async () => {
  const source = await readFile(new URL('../renderer/src/bridge.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /from\s+['"][^'"]*(?:fixture|mock)/i)
  assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|from\s+['"]hono['"]/i)
})

test('category colours retain focus, communication and administration meaning', () => {
  const range = bridge.civilDay(DATE)
  const day = bridge.normalizeDay(rawDay(range.fromMs, range.toMs), DATE)
  assert.equal(day.categories.find(row => row.id === 'focused_work').color, 'blue')
  assert.equal(day.categories.find(row => row.id === 'useful_communication').color, 'aqua')
  assert.equal(day.categories.find(row => row.id === 'distraction').color, 'orange')
})

test('review preserves the amount over budget and treats zero as a real limit', () => {
  const range = bridge.civilDay(DATE)
  const raw = rawDay(range.fromMs, range.toMs)
  raw.targets[1].target = 0
  const day = bridge.normalizeDay(raw, DATE)
  assert.equal(day.review.cards.find(row => row.id === 'distracted').detail, '15m over budget')
  raw.targets[1].target = 10 * 60_000
  assert.equal(bridge.normalizeDay(raw, DATE).review.cards.find(row => row.id === 'distracted').detail, '5m over budget')
})

test('rounded categories and summary components conserve the displayed total', () => {
  const range = bridge.civilDay(DATE)
  const raw = rawDay(range.fromMs, range.toMs)
  raw.totals = { activeMs: 2_310_000, focusedMs: 1_090_000, distractionMs: 70_000, switches: 1 }
  raw.categories = [{category:'focused_work',activeMs:1_090_000},{category:'distraction',activeMs:70_000},{category:'unclassified',activeMs:1_150_000}]
  const day = bridge.normalizeDay(raw, DATE)
  assert.equal(day.categories.reduce((sum, category) => sum + category.minutes, 0), day.totals.activeMinutes)
  assert.equal(day.totals.focusMinutes + day.totals.distractionMinutes + day.totals.neutralMinutes, day.totals.activeMinutes)
  assert.equal(day.totals.activeMinutes, 39)
})

test('recent-hour zoom reaches the same bounded preload path as full-day zoom', async () => {
  const { value, calls } = preload()
  const api = bridge.connectRendererBridge(value)
  assert.equal(await api.setZoom(24), 24)
  assert.deepEqual(calls.at(-1), ['setZoom', 24])
  await assert.rejects(api.setZoom(25), {code:'INVALID_REQUEST'})
})

test('getPeriod validates the request and the server period shape', async () => {
  const { value } = preload({ readPeriod: async () => ({ period: 'week', startDate: '2026-11-16', endDate: '2026-11-22',
    throughDate: '2026-11-22', today: '2026-11-22', days: [], focusTargetMs: 0, apps: [], previous: null,
    totals: { activeMs: 0, focusedMs: 0, neutralMs: 0, distractedMs: 0, switches: 0, daysWithData: 0, switchesPerHour: 0, medianLongestFocusMs: 0, categories: [] },
    heatmap: { mode: 'sum', cells: Array.from({ length: 7 }, () => new Array(24).fill(0)), weekdayCount: new Array(7).fill(0) } }) })
  const api = bridge.connectRendererBridge(value)
  const week = await api.getPeriod('week', '2026-11-18')
  assert.equal(week.period, 'week')
  await assert.rejects(api.getPeriod('decade', '2026-11-18'), /period/)
  await assert.rejects(api.getPeriod('month', '2026-11-18'), /another period/)
})
