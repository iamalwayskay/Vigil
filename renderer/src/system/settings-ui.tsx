/**
 * The Settings kit (DESIGN.md, "2026-12-03 — Settings"). Every Settings tab is built
 * from these four parts so the cards, rows and status words look the same everywhere:
 * a 13 px Facet Card with a 48 px header, hairline-separated rows inside it (never a
 * card inside a card), and a status dot + word that is green only when healthy, grey
 * when idle and warm only for a real problem.
 */
import type { ReactNode } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'

export type Tone = 'ok' | 'idle' | 'issue'

export function SettingsCard({ title, aside, className, children, id }: { title: string; aside?: ReactNode; className?: string; children: ReactNode; id?: string }) {
  const heading = id ?? `settings-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  return <Card className={cn('settings-card', className)} aria-labelledby={heading}>
    <CardHeader className="settings-card__head">
      <CardTitle asChild><h2 id={heading}>{title}</h2></CardTitle>
      {aside && <div className="settings-card__aside">{aside}</div>}
    </CardHeader>
    <CardContent className="settings-card__body">{children}</CardContent>
  </Card>
}

/** One setting or one fact: label and a one-line detail on the left, status and control on the right. */
export function SettingRow({ label, detail, status, children, labelId, detailId }: { label: ReactNode; detail?: ReactNode; status?: ReactNode; children?: ReactNode; labelId?: string; detailId?: string }) {
  return <div className="setting-row">
    <div className="setting-row__copy"><strong id={labelId}>{label}</strong>{detail && <span id={detailId}>{detail}</span>}</div>
    {status !== undefined && <div className="setting-row__status">{status}</div>}
    {children !== undefined && <div className="setting-row__control">{children}</div>}
  </div>
}

/** Status is a dot plus a word, never colour alone; the word stays in primary text. */
export function StatusDot({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return <span className={cn('status-dot', `is-${tone}`, className)} data-tone={tone}><span className="status-dot__mark" aria-hidden="true" />{children}</span>
}
