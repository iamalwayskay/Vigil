import { WIDGETS } from './registry'
import type { DaySummary } from '../day/types'
import type { CategorySpec, PeriodSummary } from '../../bridge'
export type WidgetSpan = 'full' | 'half' | 'rail'
export type TemplateId = 'classic' | 'control' | 'minimal'
export interface WidgetPreference { id: string; enabled: boolean; span: WidgetSpan }
export interface DashboardPreference { template: TemplateId; widgets: WidgetPreference[]; pins: string[] }
/** Rows hold cards of similar height (dashboard-design: no half-empty card). Problems are a quiet pill in the page
 * header, so no template opens with an Attention box; it stays opt-in in Customize. */
export const TEMPLATES: { id: TemplateId; title: string; layout: [string, WidgetSpan][] }[] = [
  { id: 'classic', title: 'Classic', layout: [['kpi-strip', 'full'], ['rhythm-chart', 'full'], ['category-donut', 'half'], ['top-drivers', 'half'], ['habits', 'full'], ['recent-activity', 'full']] },
  { id: 'control', title: 'Control center', layout: [['kpi-strip', 'full'], ['rhythm-chart', 'full'], ['category-donut', 'full'], ['top-drivers', 'full'], ['targets', 'rail'], ['habits', 'rail'], ['recent-activity', 'rail']] },
  { id: 'minimal', title: 'Minimal', layout: [['kpi-strip', 'full'], ['rhythm-chart', 'full'], ['category-donut', 'full'], ['habits', 'full']] },
]
export function templatePreference(id: TemplateId): DashboardPreference {
  const template = TEMPLATES.find(t => t.id === id) ?? TEMPLATES[0]!
  return { template: template.id, pins: ['focused_work', 'distraction'], widgets: [...template.layout.map(([id, span]) => ({ id, span, enabled: true })), ...WIDGETS.filter(w => !template.layout.some(([key]) => key === w.id)).map(w => ({ id: w.id, span: w.defaultSpan, enabled: false }))] }
}
export interface RhythmBin { label: string; focus: number; neutral: number; distraction: number; selected: number; switches: number; target?: number }
/** Sweep overlapping blocks once. The newest observation owns an overlap;
 * a heap keeps the bounded 10,000-card projection O(n log n). */
export function observedSegments(day: DaySummary) {
  const events: { at: number; index: number; start: boolean }[] = []
  day.timeline.forEach((card, index) => {
    const from = Math.max(day.fromMs, Date.parse(card.start)), to = Math.min(day.toMs, Date.parse(card.end))
    if (to > from) events.push({ at: from, index, start: true }, { at: to, index, start: false })
  })
  events.sort((a, b) => a.at - b.at)
  const active = new Set<number>(), heap: number[] = []
  const newer = (a: number, b: number) => Date.parse(day.timeline[a]!.start) - Date.parse(day.timeline[b]!.start) || a - b
  const push = (index: number) => { heap.push(index); let at = heap.length - 1; while (at) { const parent = Math.floor((at - 1) / 2); if (newer(heap[parent]!, heap[at]!) >= 0) break; [heap[parent], heap[at]] = [heap[at]!, heap[parent]!]; at = parent } }
  const pop = () => { const tail = heap.pop(); if (!heap.length) return; heap[0] = tail!; let at = 0; while (at * 2 + 1 < heap.length) { let child = at * 2 + 1; if (child + 1 < heap.length && newer(heap[child + 1]!, heap[child]!) > 0) child++; if (newer(heap[at]!, heap[child]!) >= 0) break; [heap[at], heap[child]] = [heap[child]!, heap[at]!]; at = child } }
  const segments: { card: DaySummary['timeline'][number]; from: number; to: number }[] = []
  let cursor = 0
  while (cursor < events.length) {
    const from = events[cursor]!.at
    while (cursor < events.length && events[cursor]!.at === from) { const event = events[cursor++]!; if (event.start) { active.add(event.index); push(event.index) } else active.delete(event.index) }
    while (heap.length && !active.has(heap[0]!)) pop()
    const to = events[cursor]?.at
    if (to !== undefined && to > from && heap.length) segments.push({ card: day.timeline[heap[0]!]!, from, to })
  }
  return segments
}
/** Window durations are apportioned within their observed block, not across gaps.
 * Repeated DST hours share a civil-hour bin. Overlaps are never added twice. */
export function dayRhythm(day: DaySummary, selected: string): RhythmBin[] {
  const bins = Array.from({ length: 24 }, (_, h) => ({ label: `${String(h).padStart(2, '0')}:00`, focus: 0, neutral: 0, distraction: 0, selected: 0, switches: 0 }))
  for (const { card, from, to } of observedSegments(day)) {
    const duration = Date.parse(card.end) - Date.parse(card.start)
    if (duration <= 0) continue
    const windows = card.windows.length ? card.windows : [{ minutes: duration / 60000, categoryId: card.categoryId }]
    const windowSum = windows.reduce((sum, w) => sum + w.minutes, 0)
    for (let cursor = from; cursor < to;) {
      const next = Math.min(to, cursor + (60 - new Date(cursor).getMinutes()) * 60000 - new Date(cursor).getSeconds() * 1000 - new Date(cursor).getMilliseconds())
      const bin = bins[new Date(cursor).getHours()]!
      const sliceMin = (next - cursor) / 60000
      for (const window of windows) {
        const share = windowSum > 0 ? window.minutes / windowSum : 1 / windows.length
        const amount = sliceMin * share
        const kind = day.categories.find(c => c.id === window.categoryId)?.kind ?? 'neutral'
        if (selected === window.categoryId) bin.selected += amount
        else bin[kind] += amount
      }
      cursor = next
    }
  }
  return bins
}
export function periodRhythm(period: PeriodSummary, specs: CategorySpec[], selected: string): RhythmBin[] {
  return period.days.map(day => {
    const bin: RhythmBin = { label: day.date, focus: 0, neutral: 0, distraction: 0, selected: 0, switches: day.switches, target: day.focusTargetMs / 60000 }
    for (const [id, ms] of Object.entries(day.categories)) {
      const kind = specs.find(c => c.id === id)?.kind ?? (id === 'focused_work' ? 'focus' : id === 'distraction' ? 'distraction' : 'neutral')
      if (id === selected) bin.selected += ms / 60000; else bin[kind] += ms / 60000
    }
    return bin
  })
}
export function dayDrivers(day: DaySummary, kind: 'app' | 'site') {
  const rows = new Map<string, number>()
  for (const { card, from, to } of observedSegments(day)) {
    const sliceMin = (to - from) / 60000
    if (sliceMin <= 0) continue
    const windows = card.windows
    if (!windows.length) continue
    const windowSum = windows.reduce((sum, w) => sum + w.minutes, 0)
    for (const w of windows) {
      const raw = kind === 'app' ? w.app : (w.domain ?? card.evidence?.context?.browser?.domain ?? null)
      const key = raw ? (kind === 'site' ? raw.replace(/^www\./, '') : raw) : null
      if (!key) continue
      const share = windowSum > 0 ? w.minutes / windowSum : 1 / windows.length
      rows.set(key, (rows.get(key) ?? 0) + sliceMin * share)
    }
  }
  return [...rows].map(([name, minutes]) => ({ name, minutes })).sort((a, b) => b.minutes - a.minutes)
}
