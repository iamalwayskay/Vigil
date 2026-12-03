/**
 * Development-only Journal fixtures: the tracker's three starter templates
 * (copied from `trackerd/src/journal.rs` builtin_templates, plus two habit
 * checkboxes on the daily one for the Habits preview), two weeks of written
 * entries and a month of habit check-ins relative to today, so Day, Habits,
 * Table and Templates have data in the preview. Never imported by production code.
 */
import type { JournalEntry, JournalField, JournalTemplate } from '../bridge.ts'
import { shiftDate } from '../board/day/format.ts'

const field = (id: string, label: string, type: JournalField['type'], extra: Partial<JournalField> = {}): JournalField =>
  ({ id, label, type, placeholder: null, min: null, max: null, step: null, unit: null, options: null, ...extra })

export function starterTemplates(): JournalTemplate[] {
  return [
    { id: 'daily-default', name: 'Daily Reflection', cadence: 'daily', description: 'A quick check-in, then a free diary.', is_default: true, updated_at_ms: 0, fields: [
      field('mood', 'Energy / discipline', 'rating', { min: 1, max: 5 }),
      field('sleep', 'Sleep', 'number', { min: 0, max: 12, unit: 'h' }),
      field('focus', 'Focus dial', 'slider', { min: 0, max: 100, step: 5, unit: '%' }),
      field('deep_work', 'Hit my deep-work target', 'boolean'),
      field('did_i_train', 'Trained', 'boolean'),
      field('no_phone_morning', 'No phone before noon', 'boolean'),
      field('mode', 'Mode', 'select', { options: ['Flow', 'Steady', 'Scattered', 'Tired'] }),
      field('wins', 'What went well', 'textarea', { placeholder: 'Shipped, finished, learned…' }),
      field('friction', 'Where time was wasted', 'textarea', { placeholder: 'What pulled you off track?' }),
      field('tomorrow', 'Tomorrow’s one move', 'text', { placeholder: 'The first thing to do' }),
      field('notes', 'Diary', 'textarea', { placeholder: 'Anything else. Markdown works.' }),
    ] },
    { id: 'weekly-default', name: 'Weekly Review', cadence: 'weekly', description: 'Look back on the week and set the next one.', is_default: true, updated_at_ms: 0, fields: [
      field('score', 'Week score', 'rating', { min: 1, max: 10 }),
      field('energy', 'Energy', 'slider', { min: 0, max: 100, step: 5, unit: '%' }),
      field('wins', 'Biggest wins', 'textarea'),
      field('friction', 'Biggest time leaks', 'textarea'),
      field('tomorrow', 'Next week’s focus', 'textarea'),
      field('notes', 'Notes', 'textarea'),
    ] },
    { id: 'monthly-default', name: 'Monthly Reset', cadence: 'monthly', description: 'Score the month, cut what drained it, pick what is next.', is_default: true, updated_at_ms: 0, fields: [
      field('score', 'Month score', 'rating', { min: 1, max: 10 }),
      field('wins', 'Highlights', 'textarea'),
      field('friction', 'Habits to cut', 'textarea'),
      field('tomorrow', 'Priorities for next month', 'textarea'),
      field('notes', 'Notes', 'textarea'),
    ] },
  ]
}

const DAYS: [number, number, number, string, string, string, string][] = [
  // [days ago, mood, focus %, mode, wins, friction, tomorrow]; habits are in HABITS
  [1, 4, 75, 'Flow', 'Finished the tray status menu and its tests.', 'Twenty minutes of keyboard forums after lunch.', 'Start with the cutover checklist'],
  [2, 3, 55, 'Steady', 'Paired on the cutover plan; good notes.', 'Inbox in small bites all afternoon.', 'Batch email at 11 and 16'],
  [3, 2, 30, 'Scattered', 'Fixed the DST bug in the ribbon.', 'Video essays ran long, twice.', 'Phone in the other room until noon'],
  [4, 5, 90, 'Flow', 'Four hours on the read model with no switches.', 'Nothing worth naming.', 'Write the migration test'],
  [5, 3, 60, 'Steady', 'Reviewed three pull requests.', 'Meetings split the morning.', 'Block 09:00–11:00'],
  [7, 4, 70, 'Flow', 'Shipped the evidence panel.', 'News tab open all day.', 'Close the news tab first'],
  [8, 2, 25, 'Tired', 'Rested; short walk.', 'Slept badly, drifted between tabs.', 'Bed by 23:00'],
  [9, 4, 80, 'Flow', 'Prototype of the Journal table.', 'A long chat that could have been async.', 'Template editor'],
]

// Habit check-ins for days ago 1–29 (character i is day i + 1); today is left open.
const HABITS: Record<'deep_work' | 'did_i_train' | 'no_phone_morning', string> = {
  deep_work: '10011110111011101101110110111',
  did_i_train: '10100101001010010100101001010',
  no_phone_morning: '11110011111001111111100111011',
}
const habitsAgo = (ago: number) => Object.fromEntries(Object.entries(HABITS).map(([id, days]) => [id, days[ago - 1] === '1']))

export function sampleJournal(today: string): JournalEntry[] {
  const written = new Map(DAYS.map(row => [row[0], row]))
  const entries: JournalEntry[] = []
  for (let ago = 1; ago <= 29; ago++) {
    const row = written.get(ago)
    const base = { day: shiftDate(today, -ago), updated_at_ms: Date.now() - ago * 86_400_000, template_id: 'daily-default', cadence: 'daily' as const }
    if (!row) { entries.push({ ...base, mood: null, wins: '', friction: '', tomorrow: '', notes: '', values: { ...habitsAgo(ago), sleep: 5.5 + (ago % 7) * 0.5 } }); continue }
    const [, mood, focus, mode, wins, friction, tomorrow] = row
    entries.push({ ...base, mood, wins, friction, tomorrow,
      notes: ago === 1 ? 'Calm day. The **sessions** view finally reads like a diary.\n\n- 09:00–10:35 · Code (1h 35m)' : '',
      values: { focus, mode, sleep: 5.5 + (ago % 7) * 0.5, ...habitsAgo(ago) } })
  }
  const [y, m, d] = today.split('-').map(Number)
  const weekday = (new Date(y!, m! - 1, d!).getDay() + 6) % 7
  entries.push({
    day: shiftDate(today, -weekday - 7), updated_at_ms: Date.now() - 6 * 86_400_000, template_id: 'weekly-default', cadence: 'weekly',
    mood: null, wins: 'Evidence panel shipped; read model done.', friction: 'Video essays on two evenings, about 3h.',
    tomorrow: 'Journal studio and the cutover checklist.', notes: '', values: { score: 7, energy: 65 },
  })
  return entries
}
