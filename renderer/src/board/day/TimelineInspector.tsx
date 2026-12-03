/**
 * The Timeline's Activity Inspector: the selected session or block in depth.
 * Header (app, site, title, clock span), the screenshot, one-click category
 * buttons, the key facts, sub-blocks and the screen text (collapsed).
 */
import { Check, ChevronDown, Loader2, Repeat2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { RendererBridge } from '../../bridge.ts'
import type { DaySummary, TimelineItem } from './types.ts'
import { EvidenceFacts, InspectorShot, ScreenText, useCardEvidence } from './Evidence.tsx'
import { colorOf, fmtActivityDuration, fmtClock, fmtShort } from './format.ts'
import { UNCLASSIFIED, entryItems, fmtObserved, isSession, isStoryCard, itemApp, itemDomain, type TimelineEntry } from './timeline-model.ts'

export interface PickableCategory { id: string; name: string; color: string }
export interface InspectorStatus { kind: 'saving' | 'saved' | 'error'; text: string }
/** One click for the whole day: every block of the selected app or site, and a rule for the days after. */
export interface BulkAction {
  /** The site or app, as the buttons name it. */
  label: string
  /** Blocks of that site or app today. */
  total: number
  /** Of those, the blocks not yet confirmed as the current category. */
  pending: number
  categoryName: string
  /** False when no rules bridge is connected. */
  canRule: boolean
  ruleSaved: boolean
}

const HOW: Record<string, string> = { rule: 'rule', ai: 'model', local: 'look-alike', you: 'you', none: 'not classified' }

function entryMinutes(entry: TimelineEntry): number {
  return isSession(entry) ? entry.durationMinutes : (new Date(entry.end).getTime() - new Date(entry.start).getTime()) / 60_000
}

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <Collapsible className="tl-section">
      <CollapsibleTrigger className="tl-section__trigger">
        <span>{title}</span>
        {count !== undefined && <span className="tl-muted tabular-nums">{count}</span>}
        <ChevronDown className="tl-section__chev size-4" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent className="tl-section__content">{children}</CollapsibleContent>
    </Collapsible>
  )
}

export function TimelineInspector({ day, bridge, entry, item, categories, status, bulk, onCategory, onAccept, onApplyAll, onSaveRule, onInspect }: {
  day: DaySummary
  bridge: RendererBridge
  entry: TimelineEntry
  item: TimelineItem
  categories: PickableCategory[]
  mode: 'full' | 'review'
  status: InspectorStatus | null
  bulk?: BulkAction | null
  onCategory(categoryId: string): void
  onAccept(): void
  onApplyAll?(): void
  onSaveRule?(): void
  onInspect(itemId: string): void
}) {
  const items = entryItems(entry)
  const { evidence, error } = useCardEvidence(bridge, day.date, item)
  const known = new Map(day.categories.map(category => [category.id, category]))
  const current = categories.find(category => category.id === entry.categoryId) ?? known.get(entry.categoryId)
  const app = itemApp(item) || 'Unknown app'
  // A story card spans several apps: the header names the block whose screenshot and facts are shown.
  const domain = isSession(entry) && !isStoryCard(entry) ? entry.domain : itemDomain(item)
  const title = isSession(entry) ? entry.title : item.title
  const locked = entry.categoryLocked
  const how = item.windows[0]?.how
  const saving = status?.kind === 'saving'
  const canAccept = !locked && entry.categoryId !== UNCLASSIFIED

  return (
    <div className="tl-inspector__body">
      <header className="tl-inspector__head">
        <div className="tl-inspector__app">
          <span>{app}</span>
          {domain && <Badge variant="outline" className="tl-domain">{domain}</Badge>}
        </div>
        <h2 className="tl-inspector__title" title={title}>{title}</h2>
        <p className="tl-inspector__time tabular-nums">
          {fmtClock(entry.start)}–{fmtClock(entry.end)} · {isSession(entry) ? fmtObserved(entryMinutes(entry)) : fmtActivityDuration(entry.start, entry.end)}
          {items.length > 1 && <> · {items.length} blocks</>}
        </p>
      </header>

      <section className="tl-category" aria-label="Category">
        <div className="tl-category__head">
          <span className="tl-label">Category</span>
          <span className="tl-muted">
            <span className="tl-dot" style={{ background: colorOf(current?.color) }} aria-hidden="true" />
            {current?.name ?? 'Unclassified'} · {locked ? 'confirmed by you' : items.some(value => value.categoryLocked) ? 'partly confirmed' : how && how !== 'none' && how !== 'you' ? `suggested by ${HOW[how] ?? how}` : 'not confirmed'}
          </span>
        </div>
        <div className="tl-category__pills" role="group" aria-label="Change category">
          {categories.map((category, index) => {
            const active = category.id === entry.categoryId
            return (
              <Button key={category.id} variant="outline" size="sm" className={`tl-pick${active ? ' is-current' : ''}`} aria-pressed={active}
                disabled={saving} onClick={() => onCategory(category.id)}
                title={index < 9 ? `${category.name} (key ${index + 1})` : category.name}>
                <span className="tl-dot" style={{ background: colorOf(category.color) }} aria-hidden="true" />
                {category.name}
              </Button>
            )
          })}
        </div>
        <div className="tl-category__foot">
          {canAccept && (
            <Button size="sm" className="tl-accept" disabled={saving} onClick={onAccept}>
              <Check className="size-4" aria-hidden="true" />
              Accept {current?.name ?? 'category'}
            </Button>
          )}
          <span className={`tl-status${status?.kind === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">
            {status?.kind === 'saving' && <Loader2 className="size-3.5 tl-spin" aria-hidden="true" />}
            {status?.text}
          </span>
          <span className="tl-keys tl-muted">1–9 pick · A accept · ↑↓ move</span>
        </div>
        {bulk && (
          <div className="tl-bulk" role="group" aria-label="Bulk and rules">
            {bulk.pending > 0 ? (
              <Button variant="outline" size="sm" className="tl-bulk__apply" disabled={saving} onClick={onApplyAll}
                title={`Tag every ${bulk.label} block today as ${bulk.categoryName}`}>
                <span className="tl-bulk__text">Apply to all “{bulk.label}” today</span>
                <span className="tl-muted tabular-nums">({bulk.pending})</span>
              </Button>
            ) : (
              <span className="tl-bulk__done tl-muted">
                <Check className="size-3.5" aria-hidden="true" />
                <span className="tl-bulk__text">All {bulk.total} “{bulk.label}” {bulk.total === 1 ? 'block is' : 'blocks are'} {bulk.categoryName}</span>
              </span>
            )}
            {bulk.canRule && (
              <Button variant="ghost" size="sm" className="tl-bulk__rule" disabled={saving || bulk.ruleSaved} onClick={onSaveRule}
                title={`Save a tagging rule: ${bulk.label} is always ${bulk.categoryName}`}>
                {bulk.ruleSaved ? <Check className="size-3.5" aria-hidden="true" /> : <Repeat2 className="size-3.5" aria-hidden="true" />}
                <span className="tl-bulk__text">{bulk.ruleSaved ? `Rule saved for “${bulk.label}”` : `Always tag “${bulk.label}”`}</span>
              </Button>
            )}
          </div>
        )}
      </section>

      <InspectorShot bridge={bridge} date={day.date} item={item} evidence={evidence} loading={!evidence && !error} />
      {error && <p className="tl-muted" role="status">{error}</p>}

      {evidence && <EvidenceFacts evidence={evidence} />}

      {items.length > 1 && (
        <Section title="Sub-blocks" count={items.length}>
          <ol className="tl-subblocks">
            {items.map(sub => (
              <li key={sub.id}>
                <Button variant="ghost" size="sm" className={`tl-subblock${sub.id === item.id ? ' is-current' : ''}`} aria-pressed={sub.id === item.id} onClick={() => onInspect(sub.id)}>
                  <span className="tabular-nums tl-subblock__time">{fmtClock(sub.start)}</span>
                  <span className="tl-subblock__title">{sub.windows[0]?.title || sub.title}</span>
                  {sub.hasScreenshot && <span className="tl-cam" aria-label="has screenshot" />}
                  <span className="tabular-nums tl-muted">{fmtActivityDuration(sub.start, sub.end)}</span>
                </Button>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {item.windows.length > 1 && (
        <Section title="Windows" count={item.windows.length}>
          <ul className="tl-windows">
            {item.windows.map(window => (
              <li key={`${window.app}|${window.title}`}>
                <span className="tl-windows__title">{window.private ? 'Private window' : window.title}</span>
                <span className="tl-muted">{window.app}{window.domain ? ` · ${window.domain}` : ''}</span>
                <span className="tabular-nums tl-muted">{fmtShort(window.minutes)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {evidence && <Section title="Screen text"><ScreenText evidence={evidence} /></Section>}
    </div>
  )
}
