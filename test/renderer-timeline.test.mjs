import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const model = await import('../renderer/src/board/day/timeline-model.ts')
const { groupIntoSessions, filterTimelineItems, groupByHour, reviewCounts, needsReview, groupIntoStoryCards, findMatchingDayBlocks, isStoryCard } = model

const DAY = '2026-12-03'
const fromMs = new Date(`${DAY}T00:00:00`).getTime()
const toMs = new Date(`${DAY}T00:00:00`).getTime() + 24 * 3_600_000
const at = (clock, seconds = 0) => {
  const [h, m] = clock.split(':').map(Number)
  return new Date(fromMs + ((h * 60 + m) * 60 + seconds) * 1000).toISOString()
}

let serial = 0
function block({ start, minutes = 1, seconds, app = 'Code', domain = null, title = 'Work', windowTitle = title, categoryId = 'focused_work', locked = true, shot = false }) {
  const startIso = typeof start === 'number' ? new Date(start).toISOString() : at(start)
  const endIso = new Date(new Date(startIso).getTime() + (seconds ?? minutes * 60) * 1000).toISOString()
  return {
    id: `b${++serial}`, start: startIso, end: endIso, device: 'desktop', categoryId, title, summary: null,
    windows: [{ app, title: windowTitle, domain, minutes, categoryId, how: 'rule', private: false }],
    rating: null, categoryLocked: locked, autoCategoryId: categoryId, hasScreenshot: shot,
    evidence: { screens: [], ocr: { state: 'unavailable' }, foregroundOcr: null, input: null, dictation: null, context: null, gaps: [] },
  }
}

test('consecutive same-app, same-category blocks within 2 minutes merge into one session', () => {
  const items = [
    block({ start: '15:30', minutes: 5, title: 'Day.tsx' }),
    block({ start: '15:36', minutes: 10, title: 'timeline-model.ts', shot: true }),
    block({ start: '15:47', minutes: 3, title: 'format.ts' }),
  ]
  const sessions = groupIntoSessions([...items].reverse())
  assert.equal(sessions.length, 1)
  const [session] = sessions
  assert.equal(session.id, items[0].id)
  assert.equal(session.start, items[0].start)
  assert.equal(session.end, items[2].end)
  assert.equal(session.durationMinutes, 18, 'observed time, not the 20-minute span')
  assert.equal(session.app, 'Code')
  assert.equal(session.categoryId, 'focused_work')
  assert.equal(session.items.length, 3)
  assert.deepEqual(session.items.map(item => item.id), items.map(item => item.id), 'chronological blocks')
  assert.equal(session.hasScreenshot, true)
  assert.equal(session.representativeItem.id, items[1].id)
  assert.equal(session.title, 'timeline-model.ts')
  assert.equal(session.categoryLocked, true)
})

test('a gap over 2 minutes, a new app, a new category or a new domain splits sessions', () => {
  const gap = groupIntoSessions([block({ start: '10:00', minutes: 5 }), block({ start: '10:08', seconds: 30 })])
  assert.equal(gap.length, 2, 'three minutes apart splits')
  const edge = groupIntoSessions([block({ start: '10:00', minutes: 5 }), block({ start: '10:07' })], 120_000)
  assert.equal(edge.length, 1, 'exactly the max gap joins')
  assert.equal(groupIntoSessions([block({ start: '10:00' }), block({ start: '10:01', app: 'Firefox' })]).length, 2)
  assert.equal(groupIntoSessions([block({ start: '10:00' }), block({ start: '10:01', categoryId: 'distraction' })]).length, 2)
  const domains = groupIntoSessions([
    block({ start: '10:00', app: 'Firefox', domain: 'github.com' }),
    block({ start: '10:01', app: 'Firefox', domain: 'youtube.com' }),
    block({ start: '10:02', app: 'Firefox', domain: null }),
  ])
  assert.deepEqual(domains.map(session => session.items.length), [1, 2], 'a block without a domain joins its neighbour')
  assert.equal(domains[1].domain, 'youtube.com')
  const custom = groupIntoSessions([block({ start: '10:00' }), block({ start: '10:05' })], 10 * 60_000)
  assert.equal(custom.length, 1, 'maxGapMs is configurable')
  assert.equal(groupIntoSessions([]).length, 0)
})

test('a session is locked only when every block was confirmed by hand; overlaps are counted once', () => {
  const [session] = groupIntoSessions([
    block({ start: '09:00', minutes: 10 }),
    block({ start: '09:05', minutes: 10, locked: false }),
  ])
  assert.equal(session.categoryLocked, false)
  assert.equal(session.durationMinutes, 15)
})

test('search covers titles, apps, window titles and domains, case-insensitively', () => {
  const items = [
    block({ start: '09:00', title: 'Rust tray menu', app: 'Code' }),
    block({ start: '10:00', title: 'A short video', app: 'Firefox', domain: 'youtube.com', windowTitle: 'Lo-fi beats' }),
    block({ start: '11:00', title: 'Inbox', app: 'Thunderbird' }),
  ]
  const ids = filter => filterTimelineItems(items, filter).map(item => item.id)
  assert.deepEqual(ids({ query: 'YOUTUBE' }), [items[1].id])
  assert.deepEqual(ids({ query: 'thunder' }), [items[2].id])
  assert.deepEqual(ids({ query: 'tray' }), [items[0].id])
  assert.deepEqual(ids({ query: 'lo-fi' }), [items[1].id], 'window titles are searched')
  assert.deepEqual(ids({ query: 'firefox video' }), [items[1].id], 'every word must match')
  assert.deepEqual(ids({ query: '  ' }), items.map(item => item.id))
  assert.deepEqual(ids({ query: 'nothing-matches' }), [])
})

test('category filter: all, one category, or unclassified', () => {
  const items = [
    block({ start: '09:00', categoryId: 'focused_work' }),
    block({ start: '10:00', categoryId: 'distraction' }),
    block({ start: '11:00', categoryId: 'unclassified', locked: false }),
  ]
  const ids = filter => filterTimelineItems(items, filter).map(item => item.id)
  assert.equal(ids({ categoryId: 'all' }).length, 3)
  assert.deepEqual(ids({ categoryId: 'distraction' }), [items[1].id])
  assert.deepEqual(ids({ categoryId: 'unclassified' }), [items[2].id])
  assert.deepEqual(ids({ categoryId: 'distraction', query: 'work' }), [items[1].id])
})

test('review-only keeps unconfirmed and unclassified blocks', () => {
  const items = [
    block({ start: '09:00', locked: true }),
    block({ start: '10:00', locked: false, categoryId: 'distraction' }),
    block({ start: '11:00', locked: true, categoryId: 'unclassified' }),
  ]
  assert.deepEqual(filterTimelineItems(items, { reviewOnly: true }).map(item => item.id), [items[1].id, items[2].id])
  assert.equal(needsReview(items[0]), false)
  assert.deepEqual(reviewCounts(items), { unclassified: 1, review: 2 })
})

test('hour buckets are newest first with civil labels, totals and newest-first entries', () => {
  const items = [
    block({ start: '15:05', minutes: 10 }),
    block({ start: '15:40', minutes: 8, app: 'Firefox' }),
    block({ start: '09:30', minutes: 20 }),
    block({ start: fromMs - 60_000, minutes: 5 }),
  ]
  const raw = groupByHour({ fromMs, toMs }, items)
  assert.deepEqual(raw.map(bucket => bucket.label), ['15:00–16:00', '09:00–10:00'])
  assert.equal(raw[0].totalMinutes, 18)
  assert.deepEqual(raw[0].entries.map(entry => entry.id), [items[1].id, items[0].id])
  const sessions = groupByHour({ fromMs, toMs }, groupIntoSessions(items.slice(0, 3)))
  assert.equal(sessions[0].entries.length, 2)
  assert.equal(sessions[1].totalMinutes, 20)
  const last = groupByHour({ fromMs, toMs }, [block({ start: '23:50', minutes: 5 })])
  assert.equal(last[0].label, '23:00–24:00')
})

test('a realistic 1,800-block day groups, filters and buckets in under 50 ms', () => {
  const apps = [['Code', null, 'focused_work'], ['Firefox', 'github.com', 'focused_work'], ['Firefox', 'youtube.com', 'distraction'], ['Signal', null, 'useful_communication'], ['kitty', null, 'unclassified']]
  const items = []
  let cursor = fromMs + 30 * 60_000
  for (let index = 0; index < 1800; index++) {
    // Runs of 1–6 blocks of the same app, 10–50 s long, 0–20 s apart (about 20 hours): a real capture day.
    const [app, domain, categoryId] = apps[Math.floor(index / (1 + (index % 6))) % apps.length]
    const seconds = 10 + ((index * 7) % 41)
    items.push(block({ start: cursor, seconds, app, domain, categoryId, title: `${app} ${index}`, locked: index % 4 !== 0, shot: index % 3 === 0 }))
    cursor += seconds * 1000 + ((index * 13) % 21) * 1000
  }
  // Warm up once so the timing measures the code, not the first JIT pass.
  groupByHour({ fromMs, toMs }, groupIntoSessions(filterTimelineItems(items, { query: 'fire' })))
  const started = performance.now()
  const sessions = groupIntoSessions(items)
  const hours = groupByHour({ fromMs, toMs }, sessions)
  const filtered = filterTimelineItems(items, { query: 'youtube', reviewOnly: true })
  const filteredHours = groupByHour({ fromMs, toMs }, groupIntoSessions(filtered))
  const elapsed = performance.now() - started
  assert.ok(elapsed < 50, `took ${elapsed.toFixed(1)} ms`)
  assert.ok(sessions.length < items.length, 'sessions merge real runs')
  assert.equal(sessions.reduce((sum, session) => sum + session.items.length, 0), 1800, 'no block lost or duplicated')
  assert.equal(hours.reduce((sum, bucket) => sum + bucket.entries.length, 0), sessions.length)
  assert.ok(filteredHours.length > 0)
})

/** The same noisy capture day the Timeline's mock uses: 1,800 blocks of 10–50 s in runs, with micro-switches between apps. */
function noisyDay() {
  const apps = [['Code', null, 'focused_work'], ['Firefox', 'github.com', 'focused_work'], ['Firefox', 'youtube.com', 'distraction'], ['Signal', null, 'useful_communication'], ['kitty', null, 'unclassified']]
  const items = []
  let cursor = fromMs + 30 * 60_000
  for (let index = 0; index < 1800; index++) {
    const [app, domain, categoryId] = apps[Math.floor(index / (1 + (index % 6))) % apps.length]
    const seconds = 10 + ((index * 7) % 41)
    items.push(block({ start: cursor, seconds, app, domain, categoryId, title: `${app} ${index}`, locked: index % 4 !== 0, shot: index % 3 === 0 }))
    cursor += seconds * 1000 + ((index * 13) % 21) * 1000
    // A real lunch and an evening break: idle gaps no card may cross.
    if (index === 600) cursor += 45 * 60_000
    if (index === 1400) cursor += 25 * 60_000
  }
  return items
}

test('story cards: a noisy 1,800-block day folds into at most 40 cards in under 50 ms', () => {
  const items = noisyDay()
  groupIntoStoryCards(items)
  const started = performance.now()
  const cards = groupIntoStoryCards(items)
  const elapsed = performance.now() - started
  assert.ok(elapsed < 50, `took ${elapsed.toFixed(1)} ms`)
  assert.ok(cards.length >= 3 && cards.length <= 40, `${cards.length} cards`)
  const ids = cards.flatMap(card => card.blockIds)
  assert.equal(ids.length, 1800, 'every block lands in a card')
  assert.equal(new Set(ids).size, 1800, 'no block in two cards')
  for (let index = 1; index < cards.length; index++) {
    assert.ok(new Date(cards[index].start) >= new Date(cards[index - 1].start), 'cards are chronological')
  }
  for (const card of cards) {
    assert.equal(isStoryCard(card), true)
    assert.ok(card.title, 'every card has a title')
    assert.ok(card.sourceSummary, 'every card names its apps')
    assert.ok(card.durationMinutes > 0)
    assert.ok(card.durationMinutes <= (new Date(card.end) - new Date(card.start)) / 60_000 + 1e-9, 'observed time never exceeds the span')
    assert.equal(card.unclassifiedCount, card.items.filter(item => item.categoryId === 'unclassified').length)
    if (card.screenshotBlock) {
      assert.equal(card.screenshotBlock.hasScreenshot, true)
      assert.equal(card.representativeScreenshotId, card.screenshotBlock.id)
    }
    assert.ok(['short', 'medium', 'long'].includes(card.weight))
  }
  // Total observed time is kept: the cards add up to the union of the day's blocks.
  const sessions = groupIntoSessions(items, 0)
  const sessionTotal = sessions.reduce((sum, session) => sum + session.durationMinutes, 0)
  const cardTotal = cards.reduce((sum, card) => sum + card.durationMinutes, 0)
  assert.ok(Math.abs(sessionTotal - cardTotal) < 1e-6, `${cardTotal} vs ${sessionTotal}`)
  // The two long breaks survive as card boundaries.
  const lunch = new Date(items[601].start).getTime()
  assert.ok(cards.some(card => new Date(card.start).getTime() === lunch), 'the 45-minute break starts a new card')
})

test('story cards: brief detours fold into the work around them, real idle gaps never do', () => {
  const items = [
    block({ start: '09:00', minutes: 20, app: 'Code', title: 'timeline-model.ts — Vigil' }),
    block({ start: '09:20', minutes: 2, app: 'Firefox', domain: 'youtube.com', categoryId: 'distraction', title: 'Video', shot: true }),
    block({ start: '09:22', minutes: 18, app: 'Firefox', domain: 'github.com', title: 'Pull request #418', shot: true }),
    // 15 minutes of nothing: a real break.
    block({ start: '09:55', minutes: 20, app: 'Code', title: 'TimelineView.tsx — Vigil' }),
    block({ start: '10:15', minutes: 12, app: 'Signal', categoryId: 'useful_communication', title: 'Signal' }),
  ]
  const cards = groupIntoStoryCards(items)
  assert.deepEqual(cards.map(card => card.items.length), [3, 1, 1])
  const [morning, after, chat] = cards
  assert.equal(morning.categoryId, 'focused_work', 'the detour does not change the card category')
  assert.equal(morning.title, 'timeline-model.ts — Vigil', 'the longest block of the dominant app names the card')
  assert.equal(morning.app, 'Code')
  assert.deepEqual(morning.sources.map(source => source.label), ['Code', 'github.com', 'youtube.com'])
  assert.equal(morning.sourceSummary, 'Code + github.com · 2 apps')
  assert.equal(morning.durationMinutes, 40)
  assert.equal(morning.weight, 'medium')
  assert.equal(morning.screenshotBlock?.id, items[2].id, 'a screenshot of the main work stands for the card')
  assert.equal(after.start, items[3].start, 'a gap over 10 minutes always starts a new card')
  assert.equal(chat.categoryId, 'useful_communication', 'a long stretch of other work is its own card')
  assert.equal(chat.weight, 'medium')
  assert.equal(after.screenshotBlock, null)
  assert.equal(after.representativeScreenshotId, null)
  // A detour of 3 minutes or more is real work of its own.
  const long = groupIntoStoryCards([
    block({ start: '09:00', minutes: 20 }),
    block({ start: '09:20', minutes: 5, categoryId: 'distraction' }),
    block({ start: '09:25', minutes: 20 }),
  ])
  assert.equal(long.length, 3)
  // A short break inside work stays in one card; exactly 10 minutes still joins.
  const edge = groupIntoStoryCards([block({ start: '09:00', minutes: 20 }), block({ start: '09:30', minutes: 20 })])
  assert.equal(edge.length, 1)
  assert.equal(edge[0].durationMinutes, 40, 'the idle 10 minutes are not counted as observed time')
  assert.equal(groupIntoStoryCards([]).length, 0)
})

test('story cards: a day too busy for 30 cards folds short stretches into neighbours but keeps idle gaps', () => {
  const items = []
  // 120 alternating 4-minute stretches with no gap, then 30 minutes idle, then one block.
  for (let index = 0; index < 120; index++) {
    items.push(block({ start: fromMs + 8 * 3_600_000 + index * 4 * 60_000, minutes: 4, categoryId: index % 2 ? 'distraction' : 'focused_work', app: index % 2 ? 'Firefox' : 'Code' }))
  }
  items.push(block({ start: '17:00', minutes: 5 }))
  const cards = groupIntoStoryCards(items, { maxCards: 10 })
  assert.ok(cards.length <= 10, `${cards.length} cards`)
  assert.equal(cards.at(-1).items.length, 1, 'the block after the idle gap stays on its own')
  assert.equal(cards.reduce((sum, card) => sum + card.items.length, 0), 121)
})

test('hour groups keep the order asked for and count every minute exactly once', () => {
  const cards = groupIntoStoryCards(noisyDay())
  for (const order of ['oldest', 'newest']) {
    const hours = groupByHour({ fromMs, toMs }, cards, order)
    const starts = hours.flatMap(hour => hour.entries.map(entry => new Date(entry.start).getTime()))
    const sorted = [...starts].sort((left, right) => order === 'oldest' ? left - right : right - left)
    assert.deepEqual(starts, sorted, `${order} order`)
    assert.equal(new Set(hours.map(hour => hour.at)).size, hours.length, 'no hour twice')
    assert.ok(hours.every(hour => hour.entries.length > 0), 'no empty hours')
    const total = hours.reduce((sum, hour) => sum + hour.totalMinutes, 0)
    const expected = cards.reduce((sum, card) => sum + card.durationMinutes, 0)
    assert.ok(Math.abs(total - expected) < 1e-6, 'never double-counted')
    assert.equal(hours.reduce((sum, hour) => sum + hour.entries.length, 0), cards.length)
  }
  const [first] = groupByHour({ fromMs, toMs }, cards, 'oldest')
  assert.equal(first.tick, '00:00')
  assert.equal(first.label, '00:00–01:00')
})

test('matching blocks: browsers match by site, native apps by app', () => {
  const items = [
    block({ start: '09:00', app: 'Firefox', domain: 'github.com' }),
    block({ start: '09:05', app: 'Zen', domain: 'WWW.GitHub.com.' }),
    block({ start: '09:10', app: 'Firefox', domain: 'youtube.com' }),
    block({ start: '09:15', app: 'Code' }),
    block({ start: '09:20', app: ' code ' }),
    block({ start: '09:25', app: 'Firefox', domain: null }),
  ]
  const site = findMatchingDayBlocks([...items].reverse(), items[0])
  assert.equal(site.matchType, 'domain')
  assert.equal(site.matchValue, 'github.com')
  assert.equal(site.label, 'github.com')
  assert.deepEqual(site.blocks.map(item => item.id), [items[0].id, items[1].id], 'any browser, any case, www. and a trailing dot ignored')
  const app = findMatchingDayBlocks(items, items[3])
  assert.equal(app.matchType, 'app')
  assert.equal(app.matchValue, 'code')
  assert.equal(app.label, 'Code')
  assert.deepEqual(app.blocks.map(item => item.id), [items[3].id, items[4].id])
  const bare = findMatchingDayBlocks(items, items[5])
  assert.equal(bare.matchType, 'app')
  assert.deepEqual(bare.blocks.map(item => item.id), [items[5].id], 'a browser block without a site matches only site-less blocks of that browser')
})
