import assert from 'node:assert/strict'
import test from 'node:test'
import { WIDGETS } from '../renderer/src/board/widgets/registry.ts'
import { TEMPLATES, templatePreference, dayRhythm, periodRhythm } from '../renderer/src/board/widgets/model.ts'
import { readDashboardPreference, writeDashboardPreference } from '../renderer/src/shell/preferences.ts'
import { parseRoute, routeHref } from '../renderer/src/shell/routes.ts'
import { applyDayCategories, applyPeriodTotals } from '../renderer/src/board/categories.tsx'
import { journalMarkdown, stepJournalDate } from '../renderer/src/board/journal/model.ts'
import { createFixtureBridge } from '../renderer/src/dev/mockBridge.ts'

const specs = [{ id: 'study', name: 'Study', kind: 'focus', color: 'teal', description: 'Read and learn', daily_target_minutes: 90 }]
test('ten registered widgets have components and all templates reference unique supported widgets', () => {
  assert.equal(WIDGETS.length, 10)
  assert.equal(new Set(WIDGETS.map(w => w.id)).size, 10)
  assert.ok(!WIDGETS.some(w => /focus/.test(w.id)), 'Overview has no focus widget')
  for (const w of WIDGETS) { assert.ok(w.component); assert.ok(w.scopes.length); assert.ok(w.description) }
  for (const template of TEMPLATES) {
    const preference = templatePreference(template.id)
    assert.equal(preference.widgets.length, 10)
    assert.equal(new Set(preference.widgets.map(w => w.id)).size, 10)
    assert.deepEqual(preference.widgets.filter(w => w.enabled).map(w => w.id), template.layout.map(([id]) => id))
    assert.equal(preference.widgets.find(w => w.id === 'category-donut').enabled, true)
    assert.equal(preference.widgets.find(w => w.id === 'journal-checkin').enabled, false)
  }
})
test('Overview templates: KPI tiles then rhythm lead, no template opens with Attention, half cards pair up, old layouts are not reused', () => {
  const classic = TEMPLATES.find(t => t.id === 'classic').layout
  assert.deepEqual(classic, [['kpi-strip', 'full'], ['rhythm-chart', 'full'], ['category-donut', 'half'], ['top-drivers', 'half'], ['habits', 'full'], ['recent-activity', 'full']])
  for (const template of TEMPLATES) {
    const main = template.layout.filter(([, span]) => span !== 'rail')
    assert.equal(main.filter(([, span]) => span === 'half').length % 2, 0, `${template.id} leaves a lone half card`)
    assert.deepEqual(template.layout.slice(0, 2).map(([id]) => id), ['kpi-strip', 'rhythm-chart'])
    assert.ok(!template.layout.some(([id]) => id === 'attention'), `${template.id} opens with no Attention box`)
  }
  assert.equal(templatePreference('classic').widgets.find(w => w.id === 'attention').enabled, false)
  assert.ok(!TEMPLATES.find(t => t.id === 'classic').layout.some(([id]) => id === 'targets'), 'Classic does not repeat the KPI targets')
  const values = new Map([['vigil.dashboard.v2', JSON.stringify(templatePreference('control'))], ['vigil.dashboard.v3', JSON.stringify(templatePreference('control'))]])
  assert.equal(readDashboardPreference({ getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) }).template, 'classic')
})
test('dashboard preferences survive reload and malformed or obsolete storage recovers safely', () => {
  const values = new Map(); const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) }
  const preference = templatePreference('control'); preference.pins = ['study']; preference.widgets.reverse()
  writeDashboardPreference(storage, preference); assert.deepEqual(readDashboardPreference(storage), preference)
  values.set('vigil.dashboard.v4', '{'); assert.equal(readDashboardPreference(storage).template, 'classic')
  values.set('vigil.dashboard.v4', JSON.stringify({ ...preference, widgets: [{ id: 'evil', enabled: true, span: 'full' }] }))
  assert.ok(readDashboardPreference(storage).widgets.every(w => w.id !== 'evil'))
})
test('every legacy hash maps to its named space and segment, with civil-date preservation', () => {
  for (const [legacy, space, tab] of [['review', 'timeline', 'review'], ['goals', 'summary', undefined], ['capture', 'settings', undefined], ['classification', 'settings', 'attribution'], ['data', 'settings', 'privacy'], ['privacy', 'settings', 'privacy'], ['health', 'settings', 'health']]) {
    const result = parseRoute(`#/${legacy}/2026-11-30`)
    assert.equal(result.id, space); assert.equal(result.tab, tab)
    assert.equal(result.date, space === 'settings' ? null : '2026-11-30')
    assert.deepEqual(parseRoute(routeHref(legacy, '2026-11-30')), result)
  }
  assert.equal(parseRoute('#/journal/2026-02-30').date, null)
  assert.deepEqual(parseRoute('#/settings?tab=bad'), { id: 'settings', date: null })
})
test('custom category metadata, roles and targets flow into day/review without changing observed time', async () => {
  const day = await createFixtureBridge().getDay('2026-12-02')
  day.categories.find(c => c.id === 'focused_work').id = 'study'
  const projected = applyDayCategories(day, specs)
  const study = projected.categories.find(c => c.id === 'study')
  assert.equal(study.name, 'Study'); assert.equal(study.color, 'teal'); assert.equal(study.daily_target_minutes, 90)
  assert.equal(projected.totals.focusMinutes, 264)
  assert.equal(projected.totals.activeMinutes, 410)
  assert.equal(projected.review.cards.find(c => c.id === 'focused').minutes, 264)
  const totals = applyPeriodTotals({ categories: [{ category: 'study', activeMs: 3600000 }, { category: 'unclassified', activeMs: 60000 }], focusedMs: 0, distractedMs: 0, neutralMs: 3660000 }, specs)
  assert.equal(totals.focusedMs, 3600000); assert.equal(totals.neutralMs, 60000)
})
test('rhythm bins retain observed minutes and category selection without double counting', async () => {
  const day = await createFixtureBridge().getDay('2026-12-02')
  for (const selected of ['observed', 'focused_work', 'distraction']) {
    const bins = dayRhythm(day, selected)
    assert.equal(bins.length, 24)
    assert.equal(Math.round(bins.reduce((n, b) => n + b.focus + b.neutral + b.distraction + b.selected, 0)), 410)
    if (selected === 'focused_work') assert.equal(Math.round(bins.reduce((n, b) => n + b.selected, 0)), 264)
  }
  const period = { days: [{ date: '2026-12-02', categories: { study: 3600000, unclassified: 60000 }, switches: 2, focusTargetMs: 5400000 }] }
  assert.equal(periodRhythm(period, specs, 'study')[0].selected, 60)
  assert.equal(periodRhythm(period, specs, 'observed')[0].focus, 60)
})
test('civil Journal navigation crosses month/year/DST without UTC day shifts', () => {
  assert.equal(stepJournalDate('2026-12-31', 1), '2027-01-01')
  assert.equal(stepJournalDate('2026-03-29', 1), '2026-03-30')
  assert.equal(stepJournalDate('2026-11-01', -1), '2026-10-31')
})
test('Journal markdown includes actual matching-day evidence and preserves user Markdown', async () => {
  const day = await createFixtureBridge().getDay('2026-12-02')
  const { starterTemplates } = await import('../renderer/src/dev/journalFixtures.ts')
  const { dayTotals } = await import('../renderer/src/board/journal/model.ts')
  const template = starterTemplates()[0]
  const entry = { day: day.date, mood: 4, wins: '**Shipped**', friction: 'Tabs', tomorrow: 'Study', notes: '- One\n- Two', template_id: template.id, cadence: 'daily', values: {} }
  const markdown = journalMarkdown(entry, template, dayTotals(day), day)
  assert.match(markdown, /Observed: 6h 50m/); assert.match(markdown, /Switches: 58/); assert.match(markdown, /4 \/ 5/)
  assert.match(markdown, /\*\*Shipped\*\*/); assert.match(markdown, /- One\n- Two/)
  const missing = journalMarkdown({ ...entry, day: '2026-12-01' }, template, null, day)
  assert.match(missing, /unavailable/); assert.doesNotMatch(missing, /6h 50m/)
})

test('rhythm civil-hour bins retain both repeated DST hours', () => {
  const old = process.env.TZ; process.env.TZ = 'Europe/London'
  try {
    const from = new Date(2026, 9, 25).getTime(), to = new Date(2026, 9, 26).getTime()
    const day = { fromMs: from, toMs: to, categories: [{ id: 'study', kind: 'focus' }], timeline: [{ start: new Date(from).toISOString(), end: new Date(to).toISOString(), windows: [{ categoryId: 'study', minutes: 1500 }] }] }
    const bins = dayRhythm(day, 'observed')
    assert.equal(bins[1].focus, 120)
    assert.equal(bins.reduce((n, b) => n + b.focus, 0), 1500)
  } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old }
})

test('overlapping observations are counted once by rhythm and ranked drivers', async () => {
  const { dayDrivers } = await import('../renderer/src/board/widgets/model.ts')
  const from = new Date(2026, 11, 2, 9).getTime()
  const card = (start, end, app) => ({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), windows: [{ app, domain: null, categoryId: 'study', minutes: (end - start) / 60000 }] })
  const day = { fromMs: from, toMs: from + 7200000, categories: [{ id: 'study', kind: 'focus' }], timeline: [card(from, from + 3600000, 'Editor'), card(from + 1800000, from + 5400000, 'Browser')] }
  assert.equal(dayRhythm(day, 'observed').reduce((n, b) => n + b.focus, 0), 90)
  assert.deepEqual(dayDrivers(day, 'app'), [{ name: 'Browser', minutes: 60 }, { name: 'Editor', minutes: 30 }])
})
test('KPI tiles follow the pinned order on Day and on a period that lists Distraction first', async () => {
  const React = (await import('react')).default
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { KpiStrip } = await import('../renderer/src/board/widgets/Widgets.tsx')
  const bridge = createFixtureBridge()
  const day = await bridge.getDay('2026-12-02')
  const period = await bridge.getPeriod('week', '2026-12-02')
  period.totals.categories = [...period.totals.categories].sort((a, b) => (a.category === 'distraction' ? -1 : b.category === 'distraction' ? 1 : 0))
  assert.equal(period.totals.categories[0].category, 'distraction')
  const labels = html => [...html.matchAll(/kpi-tile__label">([^<]+)</g)].map(m => m[1])
  const render = p => renderToStaticMarkup(React.createElement(KpiStrip, { day, period: p, categories: [], system: {}, selected: 'observed', onSelect() {}, pins: ['focused_work', 'distraction'] }))
  assert.deepEqual(labels(render(null)), ['Focused work', 'Distraction', 'Observed', 'Switches'])
  assert.deepEqual(labels(render(period)), ['Focused work', 'Distraction', 'Observed', 'Switches'])
})
test('the rhythm legend never names a series twice, whichever tile is selected', async () => {
  const React = (await import('react')).default
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { RhythmChart } = await import('../renderer/src/board/widgets/Widgets.tsx')
  const bridge = createFixtureBridge()
  const day = await bridge.getDay('2026-12-02')
  const period = await bridge.getPeriod('week', '2026-12-02')
  for (const p of [null, period]) for (const selected of ['observed', 'focused_work', 'distraction', 'switches']) {
    const html = renderToStaticMarkup(React.createElement(RhythmChart, { day, period: p, categories: [], system: {}, selected, onSelect() {}, pins: [] }))
    const legend = [...html.matchAll(/<span(?: class="is-dim")?><i[^>]*><\/i>([^<]+)<\/span>/g)].map(m => m[1])
    assert.ok(legend.length > 0, `${selected} has a legend`)
    assert.equal(new Set(legend).size, legend.length, `${p ? 'period' : 'day'} ${selected}: ${legend.join(' · ')}`)
  }
})

test('Habits widget is visible by default and old preferences preserve explicit visibility', () => {
  assert.ok(WIDGETS.find(w => w.id === 'habits').scopes.includes('period'))
  for (const template of TEMPLATES) assert.equal(templatePreference(template.id).widgets.find(w => w.id === 'habits').enabled, true)
  const old = templatePreference('classic'); old.widgets = old.widgets.filter(w => w.id !== 'habits')
  const storage = { getItem: () => JSON.stringify(old), setItem() {} }
  assert.equal(readDashboardPreference(storage).widgets.find(w => w.id === 'habits').enabled, true)
  old.widgets.push({ id: 'habits', enabled: false, span: 'half' })
  assert.equal(readDashboardPreference(storage).widgets.find(w => w.id === 'habits').enabled, false)
})

test('habit history has fourteen days and toggles preserve journal fields', async () => {
  const { dailyHabitFields, habitHistory, toggleHabitEntry } = await import('../renderer/src/board/journal/model.ts')
  const { starterTemplates } = await import('../renderer/src/dev/journalFixtures.ts')
  const templates = starterTemplates(), fields = dailyHabitFields(templates), template = templates.find(t => t.id === fields[0].template_id)
  const entry = { day: '2026-12-02', template_id: template.id, cadence: 'daily', notes: 'Keep this', values: { other: 'Keep this too' } }
  const changed = toggleHabitEntry(entry, entry.day, template, fields[0].id)
  assert.equal(changed.notes, entry.notes); assert.equal(changed.values.other, entry.values.other)
  const history = habitHistory(fields, [changed], entry.day, 14)
  assert.equal(history.rows[0].days.length, 14); assert.equal(history.today.done, 1)
  assert.equal(habitHistory(fields, [toggleHabitEntry(changed, entry.day, template, fields[0].id)], entry.day, 14).today.done, 0)
})
