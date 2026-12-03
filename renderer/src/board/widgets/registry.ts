import { lazy, type ComponentType } from 'react'
import type { WidgetProps } from './Widgets'
import type { WidgetSpan } from './model'
const KpiStrip = lazy(() => import('./Widgets').then(module => ({ default: module.KpiStrip })))
const RhythmChart = lazy(() => import('./Widgets').then(module => ({ default: module.RhythmChart })))
const TopDrivers = lazy(() => import('./Widgets').then(module => ({ default: module.TopDrivers })))
const CategoryBreakdown = lazy(() => import('./Widgets').then(module => ({ default: module.CategoryBreakdown })))
const CategoryDonut = lazy(() => import('./Widgets').then(module => ({ default: module.CategoryDonut })))
const Targets = lazy(() => import('./Widgets').then(module => ({ default: module.Targets })))
const Attention = lazy(() => import('./Widgets').then(module => ({ default: module.Attention })))
const JournalCheckin = lazy(() => import('./Widgets').then(module => ({ default: module.JournalCheckin })))
const HabitsWidget = lazy(() => import('./Widgets').then(module => ({ default: module.HabitsWidget })))
const RecentActivity = lazy(() => import('./Widgets').then(module => ({ default: module.RecentActivity })))
export interface WidgetRegistration { id: string; title: string; description: string; defaultSpan: WidgetSpan; scopes: ('day' | 'period')[]; component: ComponentType<WidgetProps> }
export const WIDGETS: WidgetRegistration[] = [
  { id: 'kpi-strip', title: 'Key numbers', description: 'Pinned categories, observed time and switches', defaultSpan: 'full', scopes: ['day', 'period'], component: KpiStrip },
  { id: 'rhythm-chart', title: 'Rhythm', description: 'Observed activity through the day or period', defaultSpan: 'full', scopes: ['day', 'period'], component: RhythmChart },
  { id: 'top-drivers', title: 'Top drivers', description: 'Apps and browser domains', defaultSpan: 'half', scopes: ['day', 'period'], component: TopDrivers },
  { id: 'category-breakdown', title: 'Categories', description: 'Ranked category shares', defaultSpan: 'half', scopes: ['day', 'period'], component: CategoryBreakdown },
  { id: 'category-donut', title: 'Category ring', description: 'Compact category proportions', defaultSpan: 'half', scopes: ['day', 'period'], component: CategoryDonut },
  { id: 'targets', title: 'Targets', description: 'Category targets and budgets', defaultSpan: 'rail', scopes: ['day', 'period'], component: Targets },
  { id: 'attention', title: 'Attention', description: 'Over budget, unclassified and capture problems as one line', defaultSpan: 'full', scopes: ['day', 'period'], component: Attention },
  { id: 'journal-checkin', title: 'Daily check-in', description: 'Rating, wins and friction', defaultSpan: 'half', scopes: ['day', 'period'], component: JournalCheckin },
  { id: 'habits', title: 'Habits', description: 'Daily check-ins and consistency', defaultSpan: 'half', scopes: ['day', 'period'], component: HabitsWidget },
  { id: 'recent-activity', title: 'Recent activity', description: 'Rundown of the latest blocks', defaultSpan: 'full', scopes: ['day'], component: RecentActivity },
]
