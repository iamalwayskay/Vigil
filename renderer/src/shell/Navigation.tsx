import { BookOpen, Clock3, LayoutDashboard, Settings, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NAV_ROUTES, routeHref, type Space } from './routes.ts'

const ICONS: Record<string, LucideIcon> = {
  summary: LayoutDashboard,
  timeline: Clock3,
  journal: BookOpen,
  settings: Settings,
}

/**
 * The only primary navigation: four spaces as Facet `Button` links. On a desktop it is the
 * centred pill group inside the 56 px top bar; at 650 px and below the same element is
 * pinned to the bottom of the window as a four-tab dock (icon over label).
 */
export function Navigation({ active, date }: { active: Space; date: string | null }) {
  return (
    <nav className="vigil-nav" aria-label="Vigil sections">
      {NAV_ROUTES.map(route => {
        const Icon = ICONS[route.id]!
        const current = active === route.id
        return (
          <Button key={route.id} asChild variant="ghost" className="vigil-nav__item" data-active={current || undefined}>
            <a href={routeHref(route.id, date)} aria-current={current ? 'page' : undefined}>
              <Icon strokeWidth={1.5} aria-hidden="true" />
              <span>{route.label}</span>
            </a>
          </Button>
        )
      })}
    </nav>
  )
}
