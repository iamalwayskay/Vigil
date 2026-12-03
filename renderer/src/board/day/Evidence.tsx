/**
 * Evidence for the Timeline inspector: the screenshot of the selected block
 * (Primary display, Second display or both, one at a time), the key facts
 * (input, media, browser URL, classification) and the screen text (OCR,
 * focused-window OCR, dictation), plus any explicit evidence gap.
 *
 * Reads are bounded: one evidence read and one screenshot per selection, after
 * a short settle delay so holding ↓ does not fire a burst, and both are kept in
 * small LRU caches so stepping back is instant.
 */
import { useEffect, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { CardEvidence, OcrEvidence, ScreenEvidence, TimelineItem } from './types.ts'
import type { ImagePayload, RendererBridge } from '../../bridge.ts'
import { fmtClock } from './format.ts'
import { formatOcrText } from './ocr.ts'
import './evidence.css'

export function displayKind(screen: ScreenEvidence): string {
  if (/composite|both displays/i.test(screen.monitorName)) return 'Both displays'
  if (screen.role === 'primary') return 'Primary display'
  if (screen.role === 'secondary') return 'Second display'
  return screen.monitorName
}

/* ---------- bounded caches ---------- */

function lru<T>(limit: number) {
  const values = new Map<string, Promise<T>>()
  return (key: string, load: () => Promise<T>): Promise<T> => {
    const hit = values.get(key)
    if (hit) {
      values.delete(key)
      values.set(key, hit)
      return hit
    }
    const value = load()
    values.set(key, value)
    value.catch(() => values.delete(key))
    while (values.size > limit) values.delete(values.keys().next().value!)
    return value
  }
}

const evidenceCache = lru<CardEvidence>(48)
const shotCache = lru<ImagePayload>(24)

function evidenceKey(date: string, item: TimelineItem): string {
  return `${date}/${item.id}/${item.evidenceRevision ?? ''}/${item.end}/${item.categoryId}`
}

/** Evidence for one block, read once the selection has settled for `delayMs`. */
export function useCardEvidence(bridge: RendererBridge, date: string, item: TimelineItem, delayMs = 120) {
  const key = evidenceKey(date, item)
  const [state, setState] = useState<{ key: string; evidence: CardEvidence | null; error: string | null }>({ key: '', evidence: null, error: null })
  useEffect(() => {
    let alive = true
    const timer = window.setTimeout(() => {
      evidenceCache(key, () => bridge.getCardEvidence(date, item.id)).then(
        evidence => { if (alive) setState({ key, evidence, error: null }) },
        (reason: unknown) => { if (alive) setState({ key, evidence: null, error: reason instanceof Error ? reason.message : 'Evidence unavailable' }) },
      )
    }, delayMs)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [bridge, date, item.id, key, delayMs])
  return state.key === key ? state : { key, evidence: null, error: null }
}

/* ---------- thumbnails ---------- */

/** At most two thumbnail reads in flight, so a scrolled feed or a dragged scrubber never floods the server. */
const THUMB_PARALLEL = 2
let thumbsRunning = 0
const thumbsWaiting: (() => void)[] = []

function queued<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      thumbsRunning++
      task().then(resolve, reject).finally(() => { thumbsRunning--; thumbsWaiting.shift()?.() })
    }
    if (thumbsRunning < THUMB_PARALLEL) run()
    else thumbsWaiting.push(run)
  })
}

/** The first ready screenshot of a block, through the same bounded caches the inspector uses; null when it has none. */
export function loadThumbnail(bridge: RendererBridge, date: string, item: TimelineItem): Promise<ImagePayload | null> {
  return evidenceCache(evidenceKey(date, item), () => queued(() => bridge.getCardEvidence(date, item.id))).then(evidence => {
    const id = evidence.screens.find(screen => screen.state === 'ready' && screen.id)?.id
    return id ? shotCache(`${date}/${id}`, () => queued(() => bridge.getScreenshot(date, id))) : null
  })
}

/**
 * A block's thumbnail, read only while `enabled` (the card is on screen, the
 * scrubber has settled) and after `delayMs`, so passing over cards fires nothing.
 */
export function useThumbnail(bridge: RendererBridge, date: string, item: TimelineItem | null, enabled = true, delayMs = 0) {
  const key = item && enabled && item.hasScreenshot ? evidenceKey(date, item) : ''
  const [state, setState] = useState<{ key: string; image: ImagePayload | null; done: boolean }>({ key: '', image: null, done: false })
  useEffect(() => {
    if (!key || !item) return
    let alive = true
    const timer = window.setTimeout(() => {
      loadThumbnail(bridge, date, item).then(
        image => { if (alive) setState({ key, image, done: true }) },
        () => { if (alive) setState({ key, image: null, done: true }) },
      )
    }, delayMs)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [bridge, date, key, delayMs]) // the key names the item
  return state.key === key && key ? state : { key, image: null, done: false }
}

/* ---------- the screenshot viewer ---------- */

/**
 * The screenshot viewer: Facet `Dialog` content, opened by a `DialogTrigger`.
 * Radix traps focus, closes on Escape and on an outside click, and returns
 * focus to the preview that opened it.
 */
export function ScreenshotZoom({ screen, shot }: {
  screen: ScreenEvidence
  shot: ImagePayload
}) {
  return (
    <DialogContent className="day-shot-zoom" aria-modal="true">
      <DialogTitle className="day-shot-zoom__title">
        {displayKind(screen)} · {screen.capturedAt ? fmtClock(screen.capturedAt) : 'Unknown time'}
      </DialogTitle>
      <div className="day-shot-zoom__stage">
        <img src={shot.dataUrl} alt={`${displayKind(screen)} screenshot`} width={shot.width} height={shot.height} />
      </div>
      <DialogDescription className="day-shot-zoom__meta tabular-nums">
        {screen.width && screen.height ? `${screen.width} × ${screen.height}` : `${shot.width} × ${shot.height}`} · {screen.monitorId}
      </DialogDescription>
    </DialogContent>
  )
}

/* ---------- screenshot preview ---------- */

/** A crisp 16:9 preview of the selected block, a display switcher when there are several, and the zoom dialog. */
export function InspectorShot({ bridge, date, item, evidence, loading }: {
  bridge: RendererBridge
  date: string
  item: TimelineItem
  evidence: CardEvidence | null
  loading: boolean
}) {
  const screens = evidence?.screens ?? []
  const ready = screens.filter(screen => screen.state === 'ready' && screen.id)
  const [choice, setChoice] = useState<string | null>(null)
  const screen = ready.find(value => value.monitorId === choice) ?? ready[0] ?? null
  const shotKey = screen?.id ? `${date}/${screen.id}` : ''
  const [shot, setShot] = useState<{ key: string; image: ImagePayload | null; error: string | null }>({ key: '', image: null, error: null })
  useEffect(() => { setChoice(null) }, [item.id])
  useEffect(() => {
    if (!screen?.id) return
    let alive = true
    const id = screen.id
    shotCache(shotKey, () => bridge.getScreenshot(date, id)).then(
      image => { if (alive) setShot({ key: shotKey, image, error: null }) },
      (reason: unknown) => { if (alive) setShot({ key: shotKey, image: null, error: reason instanceof Error ? reason.message : 'Screenshot unavailable' }) },
    )
    return () => { alive = false }
  }, [bridge, date, screen?.id, shotKey])
  const current = shot.key === shotKey ? shot : null

  let body
  if (loading || (screen && !current)) body = <Skeleton className="tl-shot__frame" aria-label="Loading screenshot" />
  else if (!screen) {
    body = <p className="tl-muted">Screenshot removed — this day's timeline, OCR text, and category are still kept.</p>
  } else if (!current?.image) body = <p className="tl-muted">Screenshot removed — this day's timeline, OCR text, and category are still kept.</p>
  else {
    body = (
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="ghost" className="tl-shot__frame tl-shot__button" aria-label={`Zoom ${displayKind(screen)} screenshot`}>
            <img src={current.image.dataUrl} alt={`${displayKind(screen)} screenshot${screen.capturedAt ? ` at ${fmtClock(screen.capturedAt)}` : ''}`} decoding="async" />
            <span className="tl-shot__zoom" aria-hidden="true"><Maximize2 className="size-3.5" /> Zoom</span>
          </Button>
        </DialogTrigger>
        <ScreenshotZoom screen={screen} shot={current.image} />
      </Dialog>
    )
  }

  return (
    <figure className="tl-shot">
      {body}
      {ready.length > 1 && screen && (
        <figcaption className="tl-shot__caption">
          <ToggleGroup type="single" variant="outline" size="sm" value={screen.monitorId} aria-label="Both display captures"
            onValueChange={value => { if (value) setChoice(value) }}>
            {ready.map(value => <ToggleGroupItem key={value.monitorId} value={value.monitorId}>{displayKind(value)}</ToggleGroupItem>)}
          </ToggleGroup>
          <span className="tl-muted tabular-nums">{screen.capturedAt ? fmtClock(screen.capturedAt) : ''}</span>
        </figcaption>
      )}
    </figure>
  )
}

/* ---------- facts ---------- */

/** Key/value facts of a block: only the ones the source supplied. */
export function EvidenceFacts({ evidence }: { evidence: CardEvidence }) {
  const rows: [string, string][] = []
  const input = evidence.input
  if (input?.state === 'ready') rows.push(['Input evidence', `${input.keyboard ?? '—'} keys · ${input.mouse ?? '—'} clicks`])
  const context = evidence.context
  if (context?.media) rows.push(['Media', [context.media.playing ? 'Playing' : 'Paused', context.media.title, context.media.player].filter(Boolean).join(' · ')])
  if (context?.browser?.url) rows.push(['URL', context.browser.url])
  else if (context?.browser?.domain) rows.push(['Site', context.browser.domain])
  if (context?.browser?.incognito) rows.push(['Window', 'Private'])
  if (context?.focusedOutput) rows.push(['Display', context.focusedOutput])
  if (context) {
    const confidence = context.classification.confidenceBasisPoints
    rows.push(['Classified by', `${context.classification.source}${confidence !== null ? ` · ${confidence / 100}%` : ''}`])
  }
  if (!rows.length && !evidence.gaps.length) return null
  return (
    <dl className="tl-facts">
      {rows.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd title={value}>{value}</dd></div>
      ))}
      {evidence.gaps.length > 0 && (
        <div aria-label="Evidence gaps"><dt>Missing</dt><dd>{evidence.gaps.map(gap => `${gap.source}: ${gap.reason}`).join(' · ')}</dd></div>
      )}
    </dl>
  )
}

/* ---------- screen text ---------- */

export function OcrText({ ocr }: { ocr: OcrEvidence }) {
  if (ocr.state !== 'ready') {
    return <p className="tl-muted">OCR unavailable{ocr.reason ? `: ${ocr.reason}` : ''}</p>
  }
  const formatted = formatOcrText(ocr.text ?? '')
  return (
    <>
      <div className="day-ocr-sections">
        {formatted.sections.map((section, index) => (
          <section className="day-ocr-section" key={`${section.label}-${index}`}>
            <h4 className="day-ocr-section__title">{section.label}</h4>
            {section.text ? (
              <div className="day-ocr-section__text">{section.text}</div>
            ) : (
              <p className="tl-muted day-ocr-section__empty">No text detected</p>
            )}
          </section>
        ))}
      </div>
      <p className="tl-muted">
        {ocr.model ?? 'OCR'}{ocr.confidenceBasisPoints !== null ? ` · ${ocr.confidenceBasisPoints / 100}% confidence` : ''}
        {ocr.engine ? ` · ${ocr.engine}` : ''}
      </p>
    </>
  )
}

/** OCR / on-screen text, focused-window OCR and dictation, for a collapsed section. */
export function ScreenText({ evidence }: { evidence: CardEvidence }) {
  return (
    <div className="tl-screen-text">
      <section aria-label="OCR / on-screen text"><OcrText ocr={evidence.ocr} /></section>
      {evidence.foregroundOcr && (
        <section aria-label="Focused window OCR">
          <h4 className="tl-subhead">Focused window OCR</h4>
          <OcrText ocr={evidence.foregroundOcr} />
        </section>
      )}
      {evidence.dictation && (
        <section aria-label="Dictation">
          <h4 className="tl-subhead">Dictation</h4>
          {evidence.dictation.state === 'ready'
            ? <div className="day-transcript">{evidence.dictation.text}</div>
            : <p className="tl-muted">Dictation unavailable{evidence.dictation.reason ? `: ${evidence.dictation.reason}` : ''}</p>}
        </section>
      )}
    </div>
  )
}
