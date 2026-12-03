import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { CATEGORY_META, type CategorySpec, type SystemBridge, type RendererBridge, type PeriodTotals } from '../bridge'
import type { DaySummary } from './day/types'

export const DEFAULT_CATEGORIES: CategorySpec[] = Object.entries(CATEGORY_META).filter(([id]) => id !== 'unclassified').map(([id, row]) => ({
  id, name: row.name, kind: row.kind, color: ({ aqua: 'teal', magenta: 'rose' }[row.color] ?? row.color) as CategorySpec['color'], description: '', daily_target_minutes: null,
}))

export function applyDayCategories(day: DaySummary, specs: CategorySpec[]): DaySummary {
  const categories = [...new Set([...day.categories.map(c => c.id), ...specs.map(c => c.id)])].map(id => {
    const observed = day.categories.find(c => c.id === id)
    const spec = specs.find(c => c.id === id)
    return { id, name: id.replaceAll('_', ' '), kind: 'neutral' as const, color: 'slate', ...observed, ...spec, minutes: observed?.minutes ?? 0 }
  })
  const sum = (kind: string) => categories.filter(c => c.kind === kind).reduce((n, c) => n + c.minutes, 0)
  const totals = { ...day.totals, focusMinutes: sum('focus'), distractionMinutes: sum('distraction'), neutralMinutes: sum('neutral') }
  const amounts = { focused: totals.focusMinutes, distracted: totals.distractionMinutes, neutral: totals.neutralMinutes, unclassified: categories.find(c => c.id === 'unclassified')?.minutes ?? 0 }
  return { ...day, categories, totals, review: { ...day.review, cards: day.review.cards.map(c => ({ ...c, minutes: amounts[c.id], detail: c.id === 'neutral' ? `${amounts.unclassified}m unclassified` : '' })) } }
}
export function applyPeriodTotals<T extends Pick<PeriodTotals, 'categories' | 'focusedMs' | 'neutralMs' | 'distractedMs'>>(totals: T, specs: CategorySpec[]): T {
  const sum = (kind: string) => totals.categories.filter(c => (specs.find(s => s.id === c.category)?.kind ?? CATEGORY_META[c.category]?.kind ?? 'neutral') === kind).reduce((n, c) => n + c.activeMs, 0)
  return { ...totals, focusedMs: sum('focus'), neutralMs: sum('neutral'), distractedMs: sum('distraction') }
}
const Categories = createContext<{ categories: CategorySpec[]; error: string | null; save(categories: CategorySpec[]): Promise<void> }>({ categories: DEFAULT_CATEGORIES, error: null, save: async () => { throw new Error('Categories unavailable') } })
export function CategoriesProvider({ system, children }: { system: SystemBridge; children: ReactNode }) {
  const [categories, setCategories] = useState(DEFAULT_CATEGORIES)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { let live = true; system.categoriesList().then(value => { if (live) { setCategories(value.categories); setError(null) } }, () => { if (live) setError('Categories could not be loaded') }); return () => { live = false } }, [system])
  const value = useMemo(() => ({ categories, error, async save(next: CategorySpec[]) { const result = await system.categoriesSave({ categories: next }); setCategories(result.categories); setError(null) } }), [categories, error, system])
  return <Categories.Provider value={value}>{children}</Categories.Provider>
}
export const useCategories = () => useContext(Categories)
export function useCategoryBridge(bridge: RendererBridge): RendererBridge {
  const { categories } = useCategories()
  return useMemo(() => ({ ...bridge,
    async getDay(date: string) { return applyDayCategories(await bridge.getDay(date), categories) },
    async getPeriod(...args: Parameters<RendererBridge['getPeriod']>) {
      const period = await bridge.getPeriod(...args)
      return { ...period, totals: applyPeriodTotals(period.totals, categories), previous: period.previous ? { ...period.previous, totals: applyPeriodTotals(period.previous.totals, categories) } : null,
        days: period.days.map(day => ({ ...day, ...applyPeriodTotals({ categories: Object.entries(day.categories).map(([category, activeMs]) => ({ category, activeMs })), focusedMs: day.focusedMs, neutralMs: day.neutralMs, distractedMs: day.distractedMs }, categories), categories: day.categories })) }
    },
  }), [bridge, categories])
}
