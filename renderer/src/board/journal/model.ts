/**
 * Journal Studio model: pure helpers shared by Day, Table and Templates.
 * Entries are keyed by (period start, template); weekly entries start on
 * Monday and monthly ones on the 1st, in civil days (never UTC).
 */
import type { JournalCadence, JournalEntry, JournalEntryWrite, JournalField, JournalFieldType, JournalTemplate, JournalValue, PeriodSummary } from '../../bridge'
import type { DaySummary } from '../day/types'
import { colorOf, fmtClock, fmtShort, isoDate } from '../day/format'
import { fmtObserved, groupIntoSessions, type TimelineSession } from '../day/timeline-model'
import { dayDrivers } from '../widgets/model'

export const DEFAULT_TEMPLATE = 'daily-default'
export const LEGACY_TEXT = ['wins', 'friction', 'tomorrow', 'notes'] as const
type LegacyText = typeof LEGACY_TEXT[number]
export const CADENCES: { id: JournalCadence; label: string }[] = [
  { id: 'daily', label: 'Daily' }, { id: 'weekly', label: 'Weekly' }, { id: 'monthly', label: 'Monthly' }, { id: 'custom', label: 'Custom' },
]
export const cadenceLabel = (cadence: JournalCadence) => CADENCES.find(c => c.id === cadence)?.label ?? 'Custom'
export const FIELD_TYPES: { id: JournalFieldType; label: string; hint: string }[] = [
  { id: 'textarea', label: 'Long text', hint: 'Diary, Markdown' },
  { id: 'text', label: 'Short text', hint: 'One line' },
  { id: 'rating', label: 'Rating', hint: '1–5 or 1–10 pills' },
  { id: 'slider', label: 'Dial', hint: 'Slider with a live value' },
  { id: 'number', label: 'Number', hint: 'With a unit' },
  { id: 'boolean', label: 'Checkbox', hint: 'Yes or no' },
  { id: 'select', label: 'Select', hint: 'One choice' },
  { id: 'multiselect', label: 'Tags', hint: 'Several choices' },
]
export const fieldTypeLabel = (type: JournalFieldType) => FIELD_TYPES.find(t => t.id === type)?.label ?? type

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const parts = (day: string) => day.split('-').map(Number) as [number, number, number]

export function emptyJournal(day: string, template?: Pick<JournalTemplate, 'id' | 'cadence'>): JournalEntryWrite {
  return { day, mood: null, wins: '', friction: '', tomorrow: '', notes: '', template_id: template?.id ?? DEFAULT_TEMPLATE, cadence: template?.cadence ?? 'daily', values: {} }
}
export function stepJournalDate(day: string, direction: number): string {
  const [y, m, d] = parts(day)
  return isoDate(new Date(y, m - 1, d + direction))
}
/** One step of the entry's cadence: a day, a week or a calendar month (civil, DST-safe). */
export function stepCadence(day: string, cadence: JournalCadence, direction: -1 | 1): string {
  if (cadence === 'weekly') return stepJournalDate(day, 7 * direction)
  if (cadence === 'monthly') { const [y, m] = parts(day); return isoDate(new Date(y, m - 1 + direction, 1)) }
  return stepJournalDate(day, direction)
}
/** Move a selected civil date while retaining its day where possible. */
export function stepCadenceDate(day: string, cadence: JournalCadence, dir: -1 | 1): string {
  if (cadence !== 'monthly') return stepJournalDate(day, cadence === 'weekly' ? dir * 7 : dir)
  const [y, m, d] = parts(day)
  const last = new Date(y, m - 1 + dir + 1, 0).getDate()
  return isoDate(new Date(y, m - 1 + dir, Math.min(d, last)))
}
export function formatCadenceDate(day: string, cadence: JournalCadence): string {
  if (cadence === 'weekly') {
    const start = periodStart(cadence, day), end = periodEnd(cadence, day)
    return `${shortDate(start)} – ${shortDate(end)}${parts(start)[0] !== parts(end)[0] ? ` ${parts(end)[0]}` : ''}`
  }
  if (cadence === 'monthly') { const [y, m] = parts(day); return `${LONG_MONTHS[m - 1]} ${y}` }
  return mediumDate(day)
}
export const isCurrentCadence = (day: string, cadence: JournalCadence, today: string) => periodStart(cadence, day) === periodStart(cadence, today)
export const cadenceResetLabel = (cadence: JournalCadence) => cadence === 'weekly' ? 'This week' : cadence === 'monthly' ? 'This month' : 'Today'

/** The day an entry of this cadence is stored under: Monday of the week, the 1st of the month, else the day. */
export function periodStart(cadence: JournalCadence, day: string): string {
  const [y, m, d] = parts(day)
  if (cadence === 'weekly') { const date = new Date(y, m - 1, d); return isoDate(new Date(y, m - 1, d - ((date.getDay() + 6) % 7))) }
  if (cadence === 'monthly') return isoDate(new Date(y, m - 1, 1))
  return day
}
export function periodEnd(cadence: JournalCadence, day: string): string {
  const start = periodStart(cadence, day)
  const [y, m, d] = parts(start)
  if (cadence === 'weekly') return isoDate(new Date(y, m - 1, d + 6))
  if (cadence === 'monthly') return isoDate(new Date(y, m, 0))
  return start
}
export const shortDate = (day: string) => { const [, m, d] = parts(day); return `${d} ${MONTHS[m - 1]}` }
export const mediumDate = (day: string) => { const [y, m, d] = parts(day); return `${d} ${MONTHS[m - 1]} ${y}` }
/** "Wednesday 3 December 2026" (as on Overview), "Week of 30 Nov – 6 Dec 2026", "December 2026". */
export function periodTitle(cadence: JournalCadence, day: string): string {
  const [y, m, d] = parts(periodStart(cadence, day))
  if (cadence === 'monthly') return `${LONG_MONTHS[m - 1]} ${y}`
  if (cadence === 'weekly') { const end = periodEnd(cadence, day); return `Week of ${shortDate(periodStart(cadence, day))} – ${mediumDate(end)}` }
  const weekday = new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long' })
  return `${weekday} ${d} ${LONG_MONTHS[m - 1]} ${y}`
}

/* ---------- templates and fields ---------- */

export const isLegacyId = (id: string) => id === 'mood' || (LEGACY_TEXT as readonly string[]).includes(id)
export function defaultTemplate(templates: JournalTemplate[], cadence: JournalCadence = 'daily'): JournalTemplate | undefined {
  return templates.find(t => t.cadence === cadence && t.is_default) ?? templates.find(t => t.cadence === cadence) ?? templates[0]
}
export function slug(text: string, fallback: string): string {
  const base = text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  return /^[a-z0-9]/.test(base) ? base : fallback
}
/** A new id from a label, never a legacy column and never one already used. */
export function uniqueId(label: string, taken: Iterable<string>, fallback = 'field'): string {
  const used = new Set(taken)
  let base = slug(label, fallback)
  if (isLegacyId(base)) base = `${base}_2`
  let id = base
  for (let n = 2; used.has(id); n++) id = `${base.slice(0, 44)}_${n}`
  return id
}
export function blankField(type: JournalFieldType, label: string, taken: Iterable<string>): JournalField {
  const field: JournalField = { id: uniqueId(label, taken), label, type, placeholder: null, min: null, max: null, step: null, unit: null, options: null }
  if (type === 'rating') return { ...field, min: 1, max: 5 }
  if (type === 'slider') return { ...field, min: 0, max: 100, step: 5, unit: '%' }
  if (type === 'select' || type === 'multiselect') return { ...field, options: ['Yes', 'No'] }
  return field
}
/** Change a field's type, keeping what still applies (the tracker drops the rest). */
export function retypeField(field: JournalField, type: JournalFieldType): JournalField {
  const fresh = blankField(type, field.label, [])
  return { ...fresh, id: field.id, label: field.label, placeholder: ['text', 'textarea', 'number'].includes(type) ? field.placeholder : null,
    options: type === 'select' || type === 'multiselect' ? (field.options?.length ? field.options : fresh.options) : null }
}
/** The template as the tracker stores it, so a save round-trips without surprises. */
export function canonicalTemplate(template: JournalTemplate): JournalTemplate {
  return { ...template, name: template.name.trim(), fields: template.fields.map(field => {
    const keep = (types: JournalFieldType[], value: string | null) => types.includes(field.type) && value?.trim() ? value.trim() : null
    const ranged = field.type === 'rating' || field.type === 'slider' || field.type === 'number'
    return { ...field, label: field.label.trim(), placeholder: keep(['text', 'textarea', 'number'], field.placeholder), unit: keep(['number', 'slider'], field.unit),
      min: ranged ? field.min : null, max: ranged ? field.max : null, step: field.type === 'slider' || field.type === 'number' ? field.step : null,
      options: field.type === 'select' || field.type === 'multiselect' ? (field.options ?? []).map(o => o.trim()).filter(Boolean) : null }
  }) }
}
/** Plain-language reasons a template cannot be saved yet; empty when it can. */
export function templateProblems(template: JournalTemplate): string[] {
  const problems: string[] = []
  if (!template.name.trim()) problems.push('Name the template.')
  if (!template.fields.length) problems.push('Add at least one block.')
  const ids = new Set<string>()
  for (const field of template.fields) {
    const name = field.label.trim() || 'A block'
    if (!field.label.trim()) problems.push('Every block needs a label.')
    if (ids.has(field.id)) problems.push(`${name}: duplicate id.`)
    ids.add(field.id)
    if ((field.type === 'select' || field.type === 'multiselect')) {
      const options = (field.options ?? []).map(o => o.trim()).filter(Boolean)
      if (!options.length) problems.push(`${name}: add at least one choice.`)
      if (new Set(options.map(o => o.toLowerCase())).size !== options.length) problems.push(`${name}: choices must differ.`)
    }
    if (field.type === 'rating' && !((field.min ?? 1) >= 0 && (field.min ?? 1) < (field.max ?? 5) && (field.max ?? 5) <= 10)) problems.push(`${name}: a rating runs from 0–9 up to at most 10.`)
    if (field.type === 'slider' && !((field.min ?? 0) < (field.max ?? 100) && (field.step ?? 1) > 0)) problems.push(`${name}: the dial needs min below max.`)
    if (field.type === 'number' && field.min !== null && field.max !== null && field.min > field.max) problems.push(`${name}: min is above max.`)
  }
  return [...new Set(problems)]
}

/* ---------- values ---------- */

export function fieldValue(entry: JournalEntryWrite, field: JournalField): JournalValue {
  if (field.id === 'mood') return entry.mood
  if ((LEGACY_TEXT as readonly string[]).includes(field.id)) return entry[field.id as LegacyText]
  return entry.values?.[field.id] ?? null
}
export function withFieldValue(entry: JournalEntryWrite, field: JournalField, value: JournalValue): JournalEntryWrite {
  if (field.id === 'mood') return { ...entry, mood: typeof value === 'number' ? value : null }
  if ((LEGACY_TEXT as readonly string[]).includes(field.id)) return { ...entry, [field.id]: typeof value === 'string' ? value : '' }
  const values = { ...(entry.values ?? {}) }
  if (value === null || value === '' || (Array.isArray(value) && !value.length)) delete values[field.id]
  else values[field.id] = value
  return { ...entry, values }
}
export function isEmptyValue(value: JournalValue): boolean {
  return value === null || value === '' || (Array.isArray(value) && !value.length)
}
/** One-line display of a value: "4 / 5", "75%", "Yes", "Flow, Gym". */
export function formatValue(field: JournalField | undefined, value: JournalValue): string {
  if (isEmptyValue(value)) return ''
  if (Array.isArray(value)) return value.join(', ')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') {
    if (field?.type === 'rating') return `${value} / ${field.max ?? 5}`
    const unit = field?.unit ?? ''
    return `${Number.isInteger(value) ? value : value.toFixed(1)}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`
  }
  return String(value).replace(/\s+/g, ' ').trim()
}
/** The field a citation lands in: the diary (`notes`), else the last long-text block. */
export function diaryField(template: JournalTemplate | undefined): JournalField | undefined {
  const fields = template?.fields ?? []
  return fields.find(f => f.id === 'notes' && f.type === 'textarea') ?? [...fields].reverse().find(f => f.type === 'textarea')
}
/** "- 09:00–10:35 · Code (1h 35m)". */
export function citeLine(session: Pick<TimelineSession, 'start' | 'end' | 'app' | 'domain' | 'durationMinutes'>): string {
  const source = (session.domain ?? session.app).replace(/[\r\n]/g, ' ')
  return `- ${fmtClock(session.start)}–${fmtClock(session.end)} · ${source} (${fmtObserved(session.durationMinutes)})`
}
export function appendLine(text: string, line: string): string {
  if (!text.trim()) return line
  return `${text.replace(/\s+$/, '')}\n${line}`
}

/* ---------- Markdown (Obsidian-compatible) ---------- */

const yamlString = (value: string) => JSON.stringify(value.replace(/\r\n?/g, '\n'))
function yamlValue(value: JournalValue): string {
  if (Array.isArray(value)) return `[${value.map(yamlString).join(', ')}]`
  if (typeof value === 'string') return yamlString(value)
  return String(value)
}
export interface ObservedTotals { observedMinutes: number; focusMinutes: number; distractionMinutes: number; switches: number }
export function dayTotals(day: DaySummary | null | undefined): ObservedTotals | null {
  if (!day) return null
  return { observedMinutes: day.totals.activeMinutes, focusMinutes: day.totals.focusMinutes, distractionMinutes: day.totals.distractionMinutes, switches: day.totals.contextSwitches }
}
/** One entry as a Markdown note: YAML frontmatter (properties), then one heading per long-text block. */
export function journalMarkdown(entry: JournalEntryWrite, template: JournalTemplate | undefined, observed: ObservedTotals | null, day?: DaySummary | null): string {
  const cadence = entry.cadence ?? template?.cadence ?? 'daily'
  const front = ['---', `date: ${entry.day}`, `cadence: ${cadence}`, `template: ${yamlString(template?.name ?? entry.template_id ?? DEFAULT_TEMPLATE)}`]
  const fields = template?.fields ?? []
  const known = new Set(fields.map(f => f.id))
  for (const field of fields) {
    if (field.type === 'textarea') continue
    const value = fieldValue(entry, field)
    front.push(`${field.id}: ${isEmptyValue(value) ? 'null' : yamlValue(value)}`)
  }
  // Values from blocks no longer in the template are still exported, never dropped.
  for (const [key, value] of Object.entries(entry.values ?? {})) if (!known.has(key) && !isEmptyValue(value) && typeof value !== 'string') front.push(`${key}: ${yamlValue(value)}`)
  if (observed) front.push(`observed_minutes: ${Math.round(observed.observedMinutes)}`, `focus_minutes: ${Math.round(observed.focusMinutes)}`, `distraction_minutes: ${Math.round(observed.distractionMinutes)}`, `switches: ${observed.switches}`)
  front.push('tags: [journal]', '---', '')
  const lines = [...front, `# ${template?.name ?? 'Journal'} — ${periodTitle(cadence, entry.day)}`, '']
  if (observed) {
    lines.push('## Observed activity', '', `- Observed: ${fmtShort(observed.observedMinutes)}`, `- Focused work: ${fmtShort(observed.focusMinutes)}`, `- Distraction: ${fmtShort(observed.distractionMinutes)}`, `- Switches: ${observed.switches}`)
    if (day && day.date === entry.day) {
      for (const c of day.categories.filter(c => c.minutes > 0)) lines.push(`- ${c.name.replace(/[\r\n]/g, ' ')}: ${fmtShort(c.minutes)}`)
      const apps = dayDrivers(day, 'app').slice(0, 3)
      if (apps.length) lines.push('', '### Top apps', '', ...apps.map(a => `- ${a.name.replace(/[\r\n]/g, ' ')}: ${fmtShort(a.minutes)}`))
    }
    lines.push('')
  } else lines.push('Observed activity unavailable', '')
  const short = fields.filter(f => f.type !== 'textarea')
  if (short.length) {
    for (const field of short) lines.push(`- **${field.label}:** ${formatValue(field, fieldValue(entry, field)) || '—'}`)
    lines.push('')
  }
  for (const field of fields.filter(f => f.type === 'textarea')) lines.push(`## ${field.label}`, '', String(fieldValue(entry, field) ?? '') || '—', '')
  for (const [key, value] of Object.entries(entry.values ?? {})) if (!known.has(key) && typeof value === 'string' && value) lines.push(`## ${key}`, '', value, '')
  return lines.join('\n').replace(/\n+$/, '') + '\n'
}
export function journalBatchMarkdown(entries: JournalEntry[], templates: JournalTemplate[], observed: (entry: JournalEntry) => ObservedTotals | null): string {
  return entries.map(entry => journalMarkdown(entry, templates.find(t => t.id === entry.template_id), observed(entry))).join('\n')
}

/* ---------- observed totals for a period (Table view, weekly and monthly entries) ---------- */

export function periodTotals(summaries: PeriodSummary[], from: string, to: string): ObservedTotals | null {
  let found = false
  const totals = { observedMinutes: 0, focusMinutes: 0, distractionMinutes: 0, switches: 0 }
  const seen = new Set<string>()
  for (const summary of summaries) for (const day of summary.days) {
    if (day.date < from || day.date > to || seen.has(day.date)) continue
    seen.add(day.date); found = true
    totals.observedMinutes += day.activeMs / 60000; totals.focusMinutes += day.focusedMs / 60000
    totals.distractionMinutes += day.distractedMs / 60000; totals.switches += day.switches
  }
  return found ? totals : null
}

/* ---------- Day analytics ---------- */

export interface RibbonSegment { left: number; width: number; color: string; label: string }
export interface Driver { name: string; minutes: number; color: string }
export interface TargetRow { id: string; name: string; minutes: number; target: number; kind: 'focus' | 'distraction' | 'neutral'; met: boolean; color: string }
export interface DayAnalytics {
  totals: ObservedTotals
  focusTarget: number
  distractionLimit: number
  segments: RibbonSegment[]
  shares: { id: string; name: string; minutes: number; color: string; share: number }[]
  targets: TargetRow[]
  focused: Driver[]
  wasted: Driver[]
  sessions: TimelineSession[]
}
function sumTargets(day: DaySummary, kind: 'focus' | 'distraction'): number | null {
  const set = day.categories.filter(c => c.kind === kind && typeof c.daily_target_minutes === 'number' && c.daily_target_minutes > 0)
  return set.length ? set.reduce((n, c) => n + c.daily_target_minutes!, 0) : null
}
export function dayAnalytics(day: DaySummary): DayAnalytics {
  const categories = new Map(day.categories.map(c => [c.id, c]))
  const color = (id: string) => colorOf(categories.get(id)?.color)
  const sessions = groupIntoSessions([...day.timeline].sort((a, b) => a.start.localeCompare(b.start)))
  const span = Math.max(1, day.toMs - day.fromMs)
  const segments = sessions.flatMap(session => {
    const from = Math.max(day.fromMs, new Date(session.start).getTime()), to = Math.min(day.toMs, new Date(session.end).getTime())
    if (to <= from) return []
    return [{ left: (from - day.fromMs) / span * 100, width: (to - from) / span * 100, color: color(session.categoryId), label: `${fmtClock(session.start)}–${fmtClock(session.end)} · ${session.domain ?? session.app}` }]
  })
  const total = day.categories.reduce((sum, c) => sum + Math.max(0, c.minutes), 0)
  const shares = day.categories.filter(c => c.minutes > 0).sort((a, b) => b.minutes - a.minutes)
    .map(c => ({ id: c.id, name: c.name, minutes: c.minutes, color: colorOf(c.color), share: total ? c.minutes / total : 0 }))
  const targets = day.categories.filter(c => typeof c.daily_target_minutes === 'number' && c.daily_target_minutes > 0).map(c => ({
    id: c.id, name: c.name, minutes: c.minutes, target: c.daily_target_minutes!, kind: c.kind, color: colorOf(c.color),
    met: c.kind === 'distraction' ? c.minutes <= c.daily_target_minutes! : c.minutes >= c.daily_target_minutes!,
  }))
  const drivers = (kind: 'focus' | 'distraction') => {
    const rows = new Map<string, Driver>()
    for (const session of sessions) {
      if (categories.get(session.categoryId)?.kind !== kind) continue
      const name = session.domain ?? session.app
      const row = rows.get(name) ?? { name, minutes: 0, color: color(session.categoryId) }
      row.minutes += session.durationMinutes; rows.set(name, row)
    }
    return [...rows.values()].sort((a, b) => b.minutes - a.minutes).slice(0, 4)
  }
  return {
    totals: dayTotals(day)!,
    // Category targets (the Targets rows below) win, so the panel never shows two goals for one thing.
    focusTarget: sumTargets(day, 'focus') ?? Math.round(day.targets.focusHours * 60),
    distractionLimit: sumTargets(day, 'distraction') ?? day.targets.distractionBudgetMinutes,
    segments, shares, targets,
    focused: drivers('focus'), wasted: drivers('distraction'),
    // The longest sessions, shown in the order they happened.
    sessions: [...sessions].sort((a, b) => b.durationMinutes - a.durationMinutes).slice(0, 6).sort((a, b) => a.start.localeCompare(b.start)),
  }
}

/* ---------- Habits: the checkbox blocks of daily templates ---------- */

/** A habit is a checkbox block on a daily template; its check-ins live in that template's entries. */
export interface HabitField extends JournalField { template_id: string }
export interface HabitDay { day: string; done: boolean }
export interface HabitRow { id: string; label: string; template_id: string; days: HabitDay[]; done: number; rate: number; streak: number; best: number }
export interface HabitHistory {
  days: string[]
  rows: HabitRow[]
  /** Habits ticked on the end day, out of all habits. */
  today: { done: number; total: number }
  /** Check-ins in the range out of habits × days, 0–100. */
  rate: number
  /** The longest running streak among the habits, and whose it is. */
  streak: { days: number; label: string }
  best: { days: number; label: string }
}

/** Every checkbox block on the daily templates, once per id, the default daily template first. */
export function dailyHabitFields(templates: JournalTemplate[]): HabitField[] {
  const daily = templates.filter(t => t.cadence === 'daily')
  const first = defaultTemplate(daily, 'daily')
  const ordered = first ? [first, ...daily.filter(t => t !== first)] : daily
  const seen = new Set<string>()
  const habits: HabitField[] = []
  for (const template of ordered) for (const field of template.fields) {
    if (field.type !== 'boolean' || seen.has(field.id)) continue
    seen.add(field.id); habits.push({ ...field, template_id: template.id })
  }
  return habits
}

/** Civil days ending at `endDay`, oldest first (DST- and month-safe). */
export function habitDays(endDay: string, days: number): string[] {
  const count = Math.max(1, Math.min(366, Math.floor(days)))
  const list = [endDay]
  while (list.length < count) list.unshift(stepJournalDate(list[0]!, -1))
  return list
}

/** Streaks are non-punitive: an end day not ticked yet does not break the streak that ran up to yesterday. */
function streaks(done: boolean[]): { streak: number; best: number } {
  let best = 0, run = 0
  for (const value of done) { run = value ? run + 1 : 0; best = Math.max(best, run) }
  let streak = 0
  let i = done.length - 1
  if (i >= 0 && !done[i]) i--
  for (; i >= 0 && done[i]; i--) streak++
  return { streak, best }
}

export function habitHistory(fields: HabitField[], entries: JournalEntryWrite[], endDay: string, days: number): HabitHistory {
  const list = habitDays(endDay, days)
  const byKey = new Map(entries.map(entry => [`${entry.day}|${entry.template_id ?? DEFAULT_TEMPLATE}`, entry]))
  const rows = fields.map(field => {
    const cells = list.map(day => {
      const entry = byKey.get(`${day}|${field.template_id}`)
      return { day, done: !!entry && fieldValue(entry, field) === true }
    })
    const done = cells.filter(c => c.done).length
    return { id: field.id, label: field.label, template_id: field.template_id, days: cells, done, rate: Math.round(done / list.length * 100), ...streaks(cells.map(c => c.done)) }
  })
  const leader = (key: 'streak' | 'best') => rows.reduce<{ days: number; label: string }>((top, row) => row[key] > top.days ? { days: row[key], label: row.label } : top, { days: 0, label: '' })
  const checks = rows.reduce((n, row) => n + row.done, 0)
  return {
    days: list, rows,
    today: { done: rows.filter(row => row.days[row.days.length - 1]?.done).length, total: rows.length },
    rate: rows.length ? Math.round(checks / (rows.length * list.length) * 100) : 0,
    streak: leader('streak'), best: leader('best'),
  }
}

/** Flip one checkbox on a day's entry, keeping every other value and the legacy text columns. */
export function toggleHabitEntry(existing: JournalEntryWrite | null | undefined, day: string, template: JournalTemplate, fieldId: string): JournalEntryWrite {
  const { updated_at_ms: _saved, ...base } = (existing && existing.day === day && (existing.template_id ?? DEFAULT_TEMPLATE) === template.id
    ? existing : emptyJournal(day, template)) as JournalEntryWrite & { updated_at_ms?: number }
  const field = template.fields.find(f => f.id === fieldId) ?? blankField('boolean', fieldId, [])
  const target = { ...field, id: fieldId }
  const next = withFieldValue({ ...base, values: { ...(base.values ?? {}) } }, target, fieldValue(base, target) !== true)
  return { ...next, day, template_id: template.id, cadence: template.cadence }
}

export type GoalDirection = 'higher' | 'lower'
export type GoalHeatLevel = 'none' | 'low' | 'mid' | 'near' | 'hit'
export interface GoalConfig { goal: number; direction: GoalDirection }
export function dailyGoalFields(templates: JournalTemplate[]): HabitField[] {
  return templates.filter(t => t.cadence === 'daily').flatMap(t => t.fields.filter(f => ['number', 'rating', 'slider'].includes(f.type)).map(f => ({ ...f, template_id: t.id })))
}
export function goalHeatLevel(value: number | null | undefined, goal: number, min: number | null, max: number | null, direction: GoalDirection): GoalHeatLevel {
  if (value == null || !Number.isFinite(value) || !Number.isFinite(goal)) return 'none'
  if (direction === 'higher' ? value >= goal : value <= goal) return 'hit'
  const boundary = direction === 'higher' ? (min ?? Math.min(0, goal)) : (max ?? Math.max(goal * 2, goal + 1))
  const distance = Math.abs(goal - boundary)
  const ratio = distance > 0 ? Math.max(0, 1 - Math.abs(goal - value) / distance) : 0
  return ratio >= 0.75 ? 'near' : ratio >= 0.4 ? 'mid' : 'low'
}
export function buildMetricHeatmap(field: HabitField, entries: JournalEntryWrite[], startDay: string, endDay: string, config: GoalConfig) {
  if (startDay > endDay) return []
  const byDay = new Map(entries.filter(e => (e.template_id ?? DEFAULT_TEMPLATE) === field.template_id).map(e => [e.day, e]))
  const cells: { day: string; value: number | null; level: GoalHeatLevel }[] = []
  for (let day = startDay; day <= endDay && cells.length < 366; day = stepJournalDate(day, 1)) {
    const entry = byDay.get(day), raw = entry ? fieldValue(entry, field) : null
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null
    cells.push({ day, value, level: goalHeatLevel(value, config.goal, field.min, field.max, config.direction) })
  }
  return cells
}
