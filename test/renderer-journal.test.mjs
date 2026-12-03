import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildMetricHeatmap, cadenceResetLabel, dailyGoalFields, formatCadenceDate, goalHeatLevel, isCurrentCadence, stepCadenceDate, appendLine, blankField, canonicalTemplate, citeLine, dailyHabitFields, dayAnalytics, defaultTemplate, habitDays, habitHistory, diaryField, fieldValue, formatValue,
  journalBatchMarkdown, journalMarkdown, periodEnd, periodStart, periodTitle, periodTotals, retypeField, stepCadence, templateProblems, toggleHabitEntry, uniqueId, withFieldValue,
} from '../renderer/src/board/journal/model.ts'
import { createFixtureBridge, createFixtureSystem } from '../renderer/src/dev/mockBridge.ts'
import { sampleJournal, starterTemplates } from '../renderer/src/dev/journalFixtures.ts'
import { validateJournalTemplate } from '../shared/app-channels.mjs'

const [daily, weekly, monthly] = starterTemplates()
const entry = { day: '2026-12-02', mood: 4, wins: 'Shipped', friction: '', tomorrow: 'Plan', notes: 'Diary "quoted"\nline two', template_id: 'daily-default', cadence: 'daily', values: { focus: 75, deep_work: true, mode: 'Flow', gone: 'kept text', tags: ['A', 'B'] } }

test('starter templates match the tracker contract and the brief', () => {
  for (const template of starterTemplates()) assert.deepEqual(validateJournalTemplate(template), template)
  assert.deepEqual(daily.fields.map(f => f.type), ['rating', 'number', 'slider', 'boolean', 'boolean', 'boolean', 'select', 'textarea', 'textarea', 'text', 'textarea'])
  assert.deepEqual([daily.cadence, weekly.cadence, monthly.cadence], ['daily', 'weekly', 'monthly'])
  assert.equal(defaultTemplate(starterTemplates(), 'weekly').id, 'weekly-default')
})

test('periods are civil: Monday weeks, calendar months, DST and year ends', () => {
  assert.equal(periodStart('weekly', '2026-12-03'), '2026-11-30')
  assert.equal(periodEnd('weekly', '2026-12-03'), '2026-12-06')
  assert.equal(periodStart('weekly', '2026-11-30'), '2026-11-30')
  assert.equal(periodStart('weekly', '2026-12-06'), '2026-11-30')
  assert.equal(periodStart('monthly', '2026-03-29'), '2026-03-01')
  assert.equal(periodEnd('monthly', '2026-02-10'), '2026-02-28')
  assert.equal(periodStart('daily', '2026-03-29'), '2026-03-29')
  assert.equal(periodTitle('weekly', '2026-12-03'), 'Week of 30 Nov – 6 Dec 2026')
  assert.equal(periodTitle('monthly', '2026-12-03'), 'December 2026')
  assert.equal(periodTitle('daily', '2026-12-03'), 'Thursday 3 December 2026')
  assert.equal(stepCadence('2026-12-31', 'daily', 1), '2027-01-01')
  assert.equal(stepCadence('2026-03-26', 'weekly', 1), '2026-04-02')
  assert.equal(stepCadence('2026-01-31', 'monthly', 1), '2026-02-01')
  assert.equal(stepCadence('2026-01-15', 'monthly', -1), '2025-12-01')
})

test('legacy blocks read and write their own columns; custom blocks use values', () => {
  const mood = daily.fields.find(f => f.id === 'mood'), focus = daily.fields.find(f => f.id === 'focus'), notes = daily.fields.find(f => f.id === 'notes')
  assert.equal(fieldValue(entry, mood), 4)
  assert.equal(fieldValue(entry, focus), 75)
  assert.equal(withFieldValue(entry, mood, 2).mood, 2)
  assert.equal(withFieldValue(entry, notes, 'x').notes, 'x')
  assert.equal(withFieldValue(entry, focus, 40).values.focus, 40)
  assert.equal('focus' in withFieldValue(entry, focus, null).values, false, 'a cleared value is removed, not stored as null')
  assert.equal(entry.values.focus, 75, 'updates never mutate the entry')
  assert.equal(formatValue(focus, 75), '75%')
  assert.equal(formatValue(mood, 4), '4 / 5')
  assert.equal(formatValue({ type: 'number', unit: 'km' }, 5.25), '5.3 km')
  assert.equal(formatValue({ type: 'boolean' }, true), 'Yes')
  assert.equal(formatValue({ type: 'multiselect' }, ['A', 'B']), 'A, B')
})

test('new ids never take a legacy column or an existing id', () => {
  assert.equal(uniqueId('Did I train?', []), 'did_i_train')
  assert.equal(uniqueId('Notes', []), 'notes_2')
  assert.equal(uniqueId('Mood', ['mood_2']), 'mood_2_2')
  assert.equal(uniqueId('Sleep', ['sleep', 'sleep_2']), 'sleep_3')
  assert.equal(uniqueId('!!!', []), 'field')
  const rating = blankField('rating', 'Sleep', [])
  assert.deepEqual([rating.min, rating.max], [1, 5])
  const select = retypeField(rating, 'select')
  assert.deepEqual([select.id, select.options, select.min], ['sleep', ['Yes', 'No'], null])
})

test('template problems and the canonical form match what the tracker accepts', () => {
  assert.deepEqual(templateProblems(daily), [])
  const bad = { ...daily, name: ' ', fields: [{ ...blankField('select', 'Pick', []), options: ['a', 'A'] }, { ...blankField('slider', '', []), min: 5, max: 5 }] }
  assert.deepEqual(templateProblems(bad), ['Name the template.', 'Pick: choices must differ.', 'Every block needs a label.', 'A block: the dial needs min below max.'])
  const loose = { ...weekly, name: ' Week ', fields: [{ ...blankField('select', ' Pick ', []), options: [' a', 'b ', ''], unit: 'kg', min: 3 }, { ...blankField('text', 'Line', []), unit: 'x', placeholder: ' ' }] }
  const canonical = canonicalTemplate(loose)
  assert.equal(canonical.name, 'Week')
  assert.deepEqual(canonical.fields[0], { id: 'pick', label: 'Pick', type: 'select', placeholder: null, min: null, max: null, step: null, unit: null, options: ['a', 'b'] })
  assert.deepEqual([canonical.fields[1].unit, canonical.fields[1].placeholder], [null, null])
  const { updated_at_ms, ...write } = canonical
  assert.ok(validateJournalTemplate(write, true))
})

test('Markdown export is Obsidian-ready: YAML frontmatter, properties, observed totals and every value', () => {
  const md = journalMarkdown(entry, daily, { observedMinutes: 410, focusMinutes: 245.4, distractionMinutes: 35, switches: 58 })
  const [, front] = md.split('---\n')
  assert.match(front, /^date: 2026-12-02\ncadence: daily\ntemplate: "Daily Reflection"\n/)
  assert.match(front, /\nmood: 4\nsleep: null\nfocus: 75\ndeep_work: true\ndid_i_train: null\nno_phone_morning: null\nmode: "Flow"\ntomorrow: "Plan"\n/)
  assert.match(front, /\ntags: \["A", "B"\]/, 'values of removed blocks are still exported')
  assert.match(front, /observed_minutes: 410\nfocus_minutes: 245\ndistraction_minutes: 35\nswitches: 58\ntags: \[journal\]\n$/)
  assert.match(md, /# Daily Reflection — Wednesday 2 December 2026/)
  assert.match(md, /- \*\*Focus dial:\*\* 75%/)
  assert.match(md, /## Diary\n\nDiary "quoted"\nline two\n/)
  assert.match(md, /## gone\n\nkept text/)
  const weeklyMd = journalMarkdown({ ...entry, day: '2026-11-30', template_id: 'weekly-default', cadence: 'weekly', values: { score: 8 } }, weekly, null)
  assert.match(weeklyMd, /# Weekly Review — Week of 30 Nov – 6 Dec 2026/)
  assert.match(weeklyMd, /score: 8/)
  assert.match(weeklyMd, /Observed activity unavailable/)
  const batch = journalBatchMarkdown([{ ...entry, updated_at_ms: 1 }, { ...entry, day: '2026-12-01', updated_at_ms: 1 }], starterTemplates(), () => null)
  assert.equal(batch.match(/^---$/gm).length, 4)
})

test('citations land in the diary as one line per session', () => {
  assert.equal(diaryField(daily).id, 'notes')
  assert.equal(diaryField({ fields: [blankField('textarea', 'Log', []), blankField('text', 'x', [])] }).id, 'log')
  assert.equal(diaryField({ fields: [blankField('text', 'x', [])] }), undefined)
  const start = new Date(2026, 11, 2, 9, 0).toISOString(), end = new Date(2026, 11, 2, 10, 35).toISOString()
  const line = citeLine({ start, end, app: 'Code', domain: null, durationMinutes: 95 })
  assert.equal(line, '- 09:00–10:35 · Code (1h 35m)')
  assert.equal(citeLine({ start, end, app: 'Firefox', domain: 'github.com', durationMinutes: 0.5 }), '- 09:00–10:35 · github.com (<1m)')
  assert.equal(appendLine('', line), line)
  assert.equal(appendLine('Morning\n\n', line), `Morning\n${line}`)
})

test('day analytics come from the real blocks: totals, ribbon, targets, drivers and key sessions', async () => {
  const day = await createFixtureBridge().getDay('2026-12-02')
  const a = dayAnalytics(day)
  assert.equal(a.totals.observedMinutes, day.totals.activeMinutes)
  assert.equal(a.totals.switches, day.totals.contextSwitches)
  assert.ok(a.segments.length > 5 && a.segments.every(s => s.left >= 0 && s.left + s.width <= 100.0001))
  assert.ok(Math.abs(a.shares.reduce((n, s) => n + s.share, 0) - 1) < 1e-9)
  assert.equal(a.focused[0].name, 'Code')
  assert.ok(a.wasted.some(d => d.name === 'reddit.com' || d.name === 'youtube.com'))
  assert.ok(a.sessions.length <= 6 && a.sessions.every((s, i) => i === 0 || a.sessions[i - 1].start <= s.start))
  assert.equal(a.sessions.length, Math.min(6, a.sessions.length))
})

test('period totals add each civil day once across overlapping month summaries', () => {
  const day = (date, minutes) => ({ date, activeMs: minutes * 60000, focusedMs: minutes * 30000, distractedMs: 0, switches: 2 })
  const one = { days: [day('2026-11-29', 60), day('2026-11-30', 120)] }, two = { days: [day('2026-11-30', 120), day('2026-12-01', 30)] }
  assert.deepEqual(periodTotals([one, two], '2026-11-30', '2026-12-06'), { observedMinutes: 150, focusMinutes: 75, distractionMinutes: 0, switches: 4 })
  assert.equal(periodTotals([one], '2026-12-02', '2026-12-03'), null)
})

test('the fixture system keeps (day, template) entries, filters, search and template defaults', async () => {
  const system = createFixtureSystem()
  const { templates } = await system.journalTemplatesList()
  assert.equal(templates.length, 3)
  const saved = await system.journalSave({ day: '2026-12-02', mood: null, wins: '', friction: '', tomorrow: '', notes: '', template_id: 'weekly-default', values: { theme: 'Zebra' } })
  assert.equal(saved.cadence, 'weekly')
  assert.deepEqual((await system.journalList({ q: 'zebra' })).entries.map(e => e.template_id), ['weekly-default'])
  assert.ok((await system.journalList({ cadence: 'daily' })).entries.every(e => e.cadence === 'daily'))
  const next = await system.journalTemplateSave({ ...daily, id: 'mine', name: 'Mine', is_default: true })
  assert.deepEqual(next.templates.filter(t => t.cadence === 'daily' && t.is_default).map(t => t.id), ['mine'])
  const after = await system.journalTemplateDelete({ id: 'mine' })
  assert.deepEqual(after.templates.filter(t => t.cadence === 'daily' && t.is_default).map(t => t.id), ['daily-default'])
})

/* ---------- Habits ---------- */

const habitTemplate = (id, cadence, fields, extra = {}) => ({ id, name: id, cadence, description: '', is_default: false, updated_at_ms: 0, fields, ...extra })
const check = (id, label) => ({ id, label, type: 'boolean', placeholder: null, min: null, max: null, step: null, unit: null, options: null })
const day = (date, template_id, values, extra = {}) => ({ day: date, mood: null, wins: '', friction: '', tomorrow: '', notes: '', template_id, cadence: 'daily', values, ...extra })

test('habits are the checkbox blocks of daily templates: default first, once per id', () => {
  const templates = [
    habitTemplate('evening', 'daily', [check('read', 'Read 20 pages'), check('deep_work', 'Deep work (evening copy)')]),
    habitTemplate('weekly', 'weekly', [check('weekly_box', 'Weekly box')]),
    habitTemplate('main', 'daily', [{ ...check('mood', 'Mood'), type: 'rating', min: 1, max: 5 }, check('deep_work', 'Deep work'), check('train', 'Trained')], { is_default: true }),
  ]
  assert.deepEqual(dailyHabitFields(templates).map(f => [f.id, f.label, f.template_id]),
    [['deep_work', 'Deep work', 'main'], ['train', 'Trained', 'main'], ['read', 'Read 20 pages', 'evening']])
  assert.deepEqual(dailyHabitFields(starterTemplates()).map(f => f.id), ['deep_work', 'did_i_train', 'no_phone_morning'])
  assert.deepEqual(dailyHabitFields([habitTemplate('w', 'weekly', [check('x', 'X')])]), [])
})

test('habit days are civil and cross month, year and DST boundaries', () => {
  assert.deepEqual(habitDays('2027-01-02', 4), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
  assert.deepEqual(habitDays('2026-03-30', 3), ['2026-03-28', '2026-03-29', '2026-03-30'])
  assert.equal(habitDays('2026-12-03', 30)[0], '2026-11-04')
  assert.equal(habitDays('2026-12-03', 30).length, 30)
  assert.equal(new Set(habitDays('2026-11-02', 30)).size, 30)
})

test('habit history: per-day states, completion %, best streak and a non-punitive current streak', () => {
  const fields = dailyHabitFields([habitTemplate('main', 'daily', [check('a', 'Alpha'), check('b', 'Beta')], { is_default: true })])
  const entries = [
    day('2026-11-28', 'main', { a: true }), day('2026-11-29', 'main', { a: true, b: true }),
    day('2026-11-30', 'main', { a: false, b: true }), day('2026-12-01', 'main', { a: true, b: true }),
    day('2026-12-02', 'main', { a: true, b: true }), day('2026-12-03', 'main', { a: false }),
    day('2026-12-02', 'other', { a: false, b: false }),
  ]
  const history = habitHistory(fields, entries, '2026-12-03', 7)
  assert.deepEqual(history.days, ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'])
  const [a, b] = history.rows
  assert.deepEqual(a.days.map(d => d.done), [false, true, true, false, true, true, false])
  assert.equal(a.done, 4); assert.equal(a.rate, 57)
  assert.equal(a.streak, 2, 'today not ticked yet keeps the streak that ran to yesterday')
  assert.equal(a.best, 2)
  assert.deepEqual([b.done, b.streak, b.best], [4, 4, 4])
  assert.deepEqual(history.today, { done: 0, total: 2 })
  assert.equal(history.rate, 57)
  assert.deepEqual(history.streak, { days: 4, label: 'Beta' })
  assert.deepEqual(history.best, { days: 4, label: 'Beta' })
  // Ticking today extends the streak; missing yesterday too breaks it.
  const ticked = habitHistory(fields, [...entries.slice(0, 5), day('2026-12-02', 'main', { b: true }), day('2026-12-03', 'main', { a: true, b: true })], '2026-12-03', 7)
  assert.deepEqual(ticked.rows.map(r => r.streak), [1, 5])
  assert.deepEqual(ticked.today, { done: 2, total: 2 })
  const empty = habitHistory([], entries, '2026-12-03', 30)
  assert.deepEqual([empty.rows.length, empty.rate, empty.today.total, empty.streak.days], [0, 0, 0, 0])
})

test('the fixture month of check-ins reads as a real 30-day grid', () => {
  const today = '2026-12-03'
  const history = habitHistory(dailyHabitFields(starterTemplates()), sampleJournal(today), today, 30)
  assert.equal(history.rows.length, 3)
  for (const row of history.rows) { assert.ok(row.done > 8 && row.done < 30, `${row.id} ${row.done}`); assert.equal(row.days.at(-1).done, false) }
  assert.deepEqual(history.today, { done: 0, total: 3 })
  assert.ok(history.rate > 30 && history.rate < 90)
})

test('toggling a habit flips one checkbox and keeps every other value', () => {
  const template = starterTemplates()[0]
  const saved = { ...entry, updated_at_ms: 99 }
  const off = toggleHabitEntry(saved, '2026-12-02', template, 'deep_work')
  assert.equal(off.values.deep_work, false)
  assert.equal('updated_at_ms' in off, false)
  assert.deepEqual({ ...off, values: { ...off.values, deep_work: true } }, { ...entry })
  const on = toggleHabitEntry(off, '2026-12-02', template, 'deep_work')
  assert.equal(on.values.deep_work, true)
  assert.deepEqual([on.mood, on.wins, on.notes, on.tomorrow, on.values.focus, on.values.gone, on.values.tags], [4, 'Shipped', 'Diary "quoted"\nline two', 'Plan', 75, 'kept text', ['A', 'B']])
  const fresh = toggleHabitEntry(null, '2026-12-03', template, 'did_i_train')
  assert.deepEqual(fresh, { day: '2026-12-03', mood: null, wins: '', friction: '', tomorrow: '', notes: '', template_id: 'daily-default', cadence: 'daily', values: { did_i_train: true } })
  // An entry for another day is never reused.
  assert.deepEqual(toggleHabitEntry(saved, '2026-12-03', template, 'did_i_train').values, { did_i_train: true })
  assert.equal(entry.values.deep_work, true, 'the input is not mutated')
})

test('cadence date stepping and qualitative custom ranges', () => {
  assert.equal(stepCadenceDate('2026-01-31', 'monthly', 1), '2026-02-28')
  assert.equal(stepCadenceDate('2026-12-03', 'weekly', -1), '2026-11-26')
  assert.equal(formatCadenceDate('2026-12-03', 'weekly'), '30 Nov – 6 Dec')
  assert.equal(formatCadenceDate('2026-12-03', 'monthly'), 'December 2026')
  assert.equal(isCurrentCadence('2026-11-30', 'weekly', '2026-12-06'), true)
  assert.equal(cadenceResetLabel('monthly'), 'This month')
  assert.equal(goalHeatLevel(8, 8, 0, 12, 'higher'), 'hit')
  assert.equal(goalHeatLevel(1, 8, 0, 12, 'higher'), 'low')
  assert.equal(goalHeatLevel(3, 2, 0, 10, 'lower'), 'near')
  assert.equal(goalHeatLevel(null, 2, 0, 10, 'lower'), 'none')
  const sleep = dailyGoalFields(starterTemplates()).find(f => f.id === 'sleep')
  const cells = buildMetricHeatmap(sleep, [{ ...entry, day: '2026-12-02', values: { sleep: 8 } }], '2026-12-01', '2026-12-03', { goal: 8, direction: 'higher' })
  assert.deepEqual(cells.map(c => c.level), ['none', 'hit', 'none'])
  assert.deepEqual(buildMetricHeatmap(sleep, [], '2026-12-03', '2026-12-01', { goal: 8, direction: 'higher' }), [])
})
