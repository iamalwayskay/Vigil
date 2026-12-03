/**
 * Review strip for the selected day. Adapted from Vigil's accepted dashboard
 * review summary (`ui/components/activity-desktop.js`). Observed coverage and
 * classification are reported as separate labelled figures.
 */
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { DaySummary } from './types.ts'
import { fmtShort } from './format.ts'

export function ReviewCards({ day }: { day: DaySummary }) {
  const coverage = Math.floor(day.coverage.basisPoints / 100)
  return (
    <Card className="day-review" aria-label="Day review">
      <CardHeader>
        <CardTitle>Your review</CardTitle>
        <dl className="day-review__facts">
          <div><dt>Blocks</dt><dd className="tabular-nums">{day.review.activities}</dd></div>
          <div><dt>Awaiting classification</dt><dd className="tabular-nums">{day.review.awaitingClassification}</dd></div>
          <div><dt>Window history</dt><dd className="tabular-nums">{coverage}%</dd></div>
        </dl>
      </CardHeader>
      <CardContent className="day-review__body">
        <div className="day-review__grid">
          {day.review.cards.map(card => (
            <article key={card.id} className={`day-review__card is-${card.id}`}>
              <span className="day-review__label"><span className="day-review__dot" aria-hidden="true" />{card.label}</span>
              <strong>{fmtShort(card.minutes)}</strong>
              <small>{day.timeline.length ? card.detail : 'No activity'}</small>
            </article>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
