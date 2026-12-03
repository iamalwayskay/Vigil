import assert from 'node:assert/strict'
import test from 'node:test'

import { dayRouteDate, dayRouteHash, dayViewSections } from '../renderer/src/board/day/view.ts'

test('every day route preserves a selected historical civil date', () => {
  for (const view of ['summary', 'timeline', 'review', 'goals']) {
    const hash = dayRouteHash(view, '2026-10-18', '2026-10-29')
    assert.equal(hash, view === 'review' ? '#/timeline/2026-10-18?tab=review' : view === 'goals' ? '#/summary/2026-10-18' : `#/${view}/2026-10-18`)
    assert.equal(dayRouteDate(hash), '2026-10-18')
  }
  assert.equal(dayRouteHash('summary', '2026-10-29', '2026-10-29'), '#/summary')
  assert.equal(dayRouteDate('#/summary'), null)
})

test('day routes have distinct information architecture', () => {
  assert.deepEqual(dayViewSections('summary'), ['widgets'])
  assert.deepEqual(dayViewSections('timeline'), ['timeline', 'apps'])
  assert.deepEqual(dayViewSections('review'), ['review', 'corrections'])
  assert.deepEqual(dayViewSections('goals'), ['targets', 'categories', 'apps'])
})

test('day route helpers reject unknown views and impossible dates', () => {
  assert.throws(() => dayRouteHash('other', '2026-10-18', '2026-10-29'), /INVALID_DAY_VIEW/)
  assert.equal(dayRouteDate('#/capture/2026-10-18'), null)
  assert.equal(dayRouteDate('#/timeline/2026-02-30'), null)
})
