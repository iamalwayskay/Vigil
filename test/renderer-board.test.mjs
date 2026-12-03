import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const renderer = join(root, 'renderer')

async function files() {
  const entries = await readdir(renderer, { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath ?? entry.path, entry.name))
}

async function sources() {
  const all = await files()
  const wanted = new Set(['.ts', '.tsx', '.css', '.html'])
  return Promise.all(all.filter(file => wanted.has(extname(file))).map(async file => ({
    file: file.slice(root.length + 1), source: await readFile(file, 'utf8'),
  })))
}

test('the board uses the typed bridge and contains no Hono/fetch/API client', async () => {
  const all = await sources()
  // http-bridge.ts and the entry are the one network boundary to the local app server.
  const boundary = new Set(['http-bridge.ts', 'main.tsx'])
  const code = all.filter(file => (file.file.endsWith('.ts') || file.file.endsWith('.tsx')) && ![...boundary].some(name => file.file.endsWith(`/${name}`)))
  for (const file of code) {
    assert.doesNotMatch(file.source, /\bfetch\s*\(/, `${file.file} calls fetch`)
    assert.doesNotMatch(file.source, /XMLHttpRequest|new WebSocket|EventSource/, `${file.file} opens a network client`)
    assert.doesNotMatch(file.source, /from\s+['"]hono['"]|@hono\//, `${file.file} imports Hono`)
    assert.doesNotMatch(file.source, /['"]\/api\//, `${file.file} refers to a server route`)
  }
  const day = all.find(file => file.file.endsWith('/Day.tsx')).source
  const store = all.find(file => file.file.endsWith('/store.tsx')).source
  const timeline = all.find(file => file.file.endsWith('/TimelineView.tsx')).source
  const evidence = all.find(file => file.file.endsWith('/Evidence.tsx')).source
  for (const call of ['getDay', 'navigateDay', 'correctReview', 'saveTargets', 'setZoom', 'exportPng']) {
    assert.match(day + store + timeline, new RegExp(`bridge\\.${call}\\b`), `day board does not use bridge.${call}`)
  }
  assert.match(evidence, /bridge\.getCardEvidence/)
  assert.match(evidence, /bridge\.getScreenshot/)
})

test('the timeline is an exact 00:00–24:00 civil-day surface', async () => {
  const all = await sources()
  const day = all.find(file => file.file.endsWith('/Day.tsx')).source
  const timeline = all.find(file => file.file.endsWith('/TimelineView.tsx')).source
  const model = all.find(file => file.file.endsWith('/timeline-model.ts')).source
  const format = all.find(file => file.file.endsWith('/format.ts')).source
  assert.match(day, /<TimelineView /)
  assert.match(timeline, /00:00–24:00/)
  assert.match(timeline, /dayTicks\(day\.fromMs, day\.toMs\)/)
  assert.match(timeline, /aria-label=\{`Timeline for \$\{day\.date\}, 00:00 to 24:00/)
  assert.match(format, /export function dayTicks/)
  assert.match(format, /ticks\.push\(\{ at: toMs, label: '24:00' \}\)/)
  assert.match(model, /export function groupByHour/)
  assert.match(model, /dayTicks\(day\.fromMs, day\.toMs\)/, 'hour labels come from the civil day, so DST days work')
  assert.match(timeline, /groupByHour\(day, entries\)/)
})

test('timeline is a 24-hour ribbon with real zoom over a bounded list | detail workspace', async () => {
  const all = await sources()
  const day = all.find(file => file.file.endsWith('/Day.tsx')).source
  const timeline = all.find(file => file.file.endsWith('/TimelineView.tsx')).source
  const css = all.find(file => file.file.endsWith('/timeline.css')).source
  const vigilCss = all.find(file => file.file.endsWith('/vigil.css')).source
  const scroll = /\.day-axis__scroll\s*\{([^}]*)\}/.exec(vigilCss)
  assert.ok(scroll, '.day-axis__scroll rule missing')
  assert.match(scroll[1], /overflow-x:\s*auto/)
  assert.match(vigilCss, /\.day-axis__inner\s*\{[^}]*width:\s*calc\(100% \* var\(--day-zoom,\s*1\)\)/s)
  assert.match(timeline, /className="day-axis__inner" style=\{\{ '--day-zoom': zoom/)
  assert.match(timeline, /\(\[1, 2, 4\] as const\)/)
  assert.match(css, /\.tl-ribbon__bar\s*\{[^}]*height:\s*36px/s)
  assert.match(css, /\.tl-body\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1\.3fr\) minmax\(340px, 1fr\)[^}]*gap:\s*21px/s)
  assert.match(css, /\.tl-inspector\s*\{[^}]*position:\s*sticky/s)
  assert.match(timeline, /const PAGE = 150/)
  assert.match(timeline, /Show \{Math\.min\(PAGE, flat\.length - shown\)\} more/)
  assert.match(timeline, /role="listbox"/)
  assert.match(timeline, /ArrowDown/)
  assert.match(timeline, /Search apps, titles, domains…/)
  assert.match(timeline, /Unclassified <span/)
  assert.match(timeline, /value="sessions">Sessions</)
  assert.match(timeline, /value="raw">Raw</)
  assert.match(timeline, /<Sheet /, 'the inspector is a sheet on a phone')
  assert.doesNotMatch(timeline + day, /GroupScreenshots|day-tl__shots/, 'no lonely screenshot strips')
  assert.match(day, /view === 'goals' && day && day\.devices\.length > 0/, 'the device pill is not on Timeline')
})

test('timeline v2: Story cards by default, a pointer scrubber and bounded thumbnails', async () => {
  const all = await sources()
  const timeline = all.find(file => file.file.endsWith('/TimelineView.tsx')).source
  const evidence = all.find(file => file.file.endsWith('/Evidence.tsx')).source
  const css = all.find(file => file.file.endsWith('/timeline.css')).source
  assert.match(timeline, /value="story">Story</)
  assert.match(timeline, /return value === 'sessions' \|\| value === 'raw' \? value : 'story'/, 'Story is the default grouping')
  assert.match(timeline, /groupIntoStoryCards\(filtered\)/)
  assert.match(timeline, /setPointerCapture/, 'the ribbon scrubs while dragged')
  assert.match(timeline, /tl-ribbon__playhead/)
  assert.match(timeline, /Math\.min\(Math\.max\(scrub\.x - tipWidth \/ 2, 0\), Math\.max\(0, width - tipWidth\)\)/, 'the preview never leaves the ribbon')
  assert.match(timeline, /new IntersectionObserver/, 'only cards near the viewport read a screenshot')
  assert.match(timeline, /loading="lazy"/)
  assert.match(evidence, /const THUMB_PARALLEL = 2/, 'thumbnail reads are queued')
  assert.match(evidence, /export function useThumbnail/)
  assert.match(css, /\.tl-story\.is-long\s*\{[^}]*min-height/s, 'long cards stand taller')
  assert.match(css, /\.tl-story__thumb\s*\{[^}]*aspect-ratio:\s*16 \/ 9/s, 'thumbnails keep their box: no layout jump')
  assert.match(css, /\.tl-feed__list::before/, 'one vertical time rail')
  assert.doesNotMatch(timeline + css, /innerHTML/)
})

test('timeline v2: one click tags a whole app or site today and can save a rule', async () => {
  const all = await sources()
  const timeline = all.find(file => file.file.endsWith('/TimelineView.tsx')).source
  const inspector = all.find(file => file.file.endsWith('/TimelineInspector.tsx')).source
  const day = all.find(file => file.file.endsWith('/Day.tsx')).source
  assert.match(inspector, /Apply to all “\{bulk\.label\}” today/)
  assert.match(inspector, /Always tag “\$\{bulk\.label\}”/)
  assert.match(timeline, /findMatchingDayBlocks\(items, inspected\)/)
  assert.match(timeline, /const BULK_PARALLEL = 3/, 'bulk corrections are bounded')
  assert.match(timeline, /Updated \$\{targets\.length\} \$\{noun\} as/)
  assert.match(timeline, /system\.rulesList\(\)/)
  assert.match(timeline, /system\.rulesSave\(/)
  assert.match(timeline, /Rule saved for \$\{match\.label\}/)
  assert.match(day, /<TimelineView day=\{day\} bridge=\{bridge\} system=\{system\}/)
})

test('the inspector shows the screenshot, displays, OCR, input and dictation evidence on demand', async () => {
  const all = await sources()
  const evidence = all.find(file => file.file.endsWith('/Evidence.tsx')).source
  const inspector = all.find(file => file.file.endsWith('/TimelineInspector.tsx')).source
  assert.match(evidence, /Both display captures/)
  assert.match(evidence, /Primary display/)
  assert.match(evidence, /Second display/)
  assert.match(evidence, /OCR \/ on-screen text/)
  assert.match(evidence, /Focused window OCR/)
  assert.match(evidence, /formatOcrText/)
  assert.match(evidence, /day-ocr-section__title/)
  assert.doesNotMatch(evidence, /<pre className="day-ocr">\{ocr\.text\}<\/pre>/)
  assert.match(evidence, /Input evidence/)
  assert.match(evidence, /Dictation/)
  assert.match(evidence, /Evidence gaps/)
  assert.match(evidence, /bridge\.getCardEvidence/)
  assert.match(evidence, /bridge\.getScreenshot/)
  assert.match(evidence, /day-shot-zoom/)
  assert.match(evidence, /aria-modal="true"/)
  assert.match(evidence, /const evidenceCache = lru<CardEvidence>\(\d+\)/, 'evidence reads are cached and bounded')
  assert.match(evidence, /const shotCache = lru<ImagePayload>\(\d+\)/, 'screenshot reads are cached and bounded')
  assert.match(evidence, /setTimeout\(/, 'reads wait for the selection to settle')
  assert.match(inspector, /<InspectorShot /)
  assert.match(inspector, /title="Screen text"/)
  assert.match(inspector, /title="Sub-blocks"/)
  assert.match(inspector, /<Collapsible className="tl-section">/, 'sections start closed')
  assert.doesNotMatch(inspector, /defaultOpen/)
  assert.match(inspector, /onCategory\(category\.id\)/)
  assert.match(inspector, /Accept \{current\?\.name/)
})

test('targets, category ring/legend and review cards are present', async () => {
  const all = await sources()
  const day = all.find(file => file.file.endsWith('/Day.tsx')).source
  const review = all.find(file => file.file.endsWith('/ReviewCards.tsx')).source
  assert.match(day, /Today’s targets/)
  assert.match(day, /day-bar/)
  assert.match(day, /Focus/)
  assert.match(day, /Distraction budget/)
  assert.match(day, /ringArcs/)
  assert.match(day, /day-legend/)
  assert.match(day, /function Ring/)
  assert.match(review, /day-review__card/)
  assert.match(review, /day.review.cards/)
  assert.match(day, /value="review">Review</, 'Review is a mode of the Timeline header')
  assert.match(day, /dayRouteHash\(mode === 'review' \? 'review' : 'timeline', date, today\)/)
})

test('Overview uses the widget dashboard and retains flat evidence scrolling', async () => {
  const all = await sources()
  const day = all.find(file => file.file.endsWith('/Day.tsx')).source
  const dayCss = all.find(file => file.file.endsWith('/day.css')).source
  const vigilCss = all.find(file => file.file.endsWith('/vigil.css')).source
  assert.match(day, /Export PNG/)
  assert.doesNotMatch(day, /Export Markdown|Export CSV|\.md['"]/)
  assert.match(day, /bridge\.exportPng/)
  assert.match(day, /<OverviewBoard bridge={bridge} system={system} day={boardDay} range={range}/)
  assert.match(day, /aria-hidden={range === .all. \|\| undefined} inert={range === .all.}/, "All time keeps the stepper space so the header never moves")
  const timelineCss = all.find(file => file.file.endsWith('/timeline.css')).source
  const feed = /\.tl-feed__list\s*\{([^}]*)\}/.exec(timelineCss)
  assert.ok(feed, '.tl-feed__list rule missing')
  assert.doesNotMatch(feed[1], /max-height|overflow(-y)?\s*:\s*auto|overflow\s*:\s*(?:auto|scroll)/, 'the feed scrolls with the page')
  assert.doesNotMatch(dayCss, /\.day-tl\b/, 'the old accordion timeline is gone')
  assert.doesNotMatch(vigilCss, /\.day-col--summary[^}]*overflow/)
})

test('friend Plinth CSS/tokens and full-title/screenshot-zoom styles are retained', async () => {
  const all = await sources()
  const plinth = all.find(file => file.file.endsWith('/theme/plinth.css')).source
  const dayCss = all.find(file => file.file.endsWith('/day.css')).source
  const vigilCss = all.find(file => file.file.endsWith('/vigil.css')).source
  for (const token of ['--pl-canvas', '--pl-paper', '--pl-ink', '--pl-coral', '--pl-display', '--pl-radius', '--pl-ease']) {
    assert.match(plinth, new RegExp(token.replaceAll('-', '\\-')), `Plinth token ${token} missing`)
  }
  assert.match(plinth, /\.plinth-btn\b/)
  assert.match(plinth, /\.pl-panel\b/)
  const timelineCss = all.find(file => file.file.endsWith('/timeline.css')).source
  const fullTitle = /\.tl-inspector__title\s*\{([^}]*)\}/.exec(timelineCss)
  assert.ok(fullTitle, 'the inspector shows the full title')
  assert.doesNotMatch(fullTitle[1], /text-overflow|white-space:\s*nowrap/)
  assert.match(timelineCss, /\.tl-shot__button/)
  assert.match(vigilCss, /\.day-shot-zoom/)
  assert.match(vigilCss, /--day-zoom/)
  assert.match(vigilCss, /@media \(max-width: 980px\)/)
})

test('copied source carries visible attribution and licences', async () => {
  const attribution = await readFile(join(renderer, 'ATTRIBUTION.md'), 'utf8')
  const mit = await readFile(join(renderer, 'LICENSES/trench-flow-MIT.txt'), 'utf8')
  const uiverse = await readFile(join(renderer, 'LICENSES/Uiverse-MIT.txt'), 'utf8')
  assert.match(attribution, /8390d5d1972653a82828c6b5bf0c7f402f64683f/)
  assert.match(attribution, /Yah-shu\/trench-flow/)
  assert.match(attribution, /MIT/)
  assert.match(attribution, /uiverse-astronaut/)
  assert.match(mit, /MIT License/)
  assert.match(mit, /trench-flow contributors/)
  assert.match(uiverse, /uiverse-astronaut/)
  for (const file of ['src/theme/plinth.css', 'src/app.css', 'src/board/day/day.css', 'src/board/day/Day.tsx', 'src/board/day/format.ts', 'src/board/day/types.ts']) {
    assert.match(attribution, new RegExp(file.replaceAll('.', '\\.')), `${file} not recorded in ATTRIBUTION.md`)
  }
})

test('the copied entry points and bridge live in renderer/', async () => {
  const all = await files()
  for (const expected of [
    'index.html', 'index.dev.html', 'vite.config.ts', 'src/main.tsx', 'src/main.dev.tsx',
    'src/bridge.ts', 'src/summary-png.ts', 'src/theme/plinth.css',
    'src/board/day/Day.tsx', 'src/board/day/day.css', 'src/board/day/vigil.css',
    'src/board/day/Evidence.tsx', 'src/board/day/ReviewCards.tsx',
    'src/board/day/types.ts', 'src/board/day/format.ts',
    'src/dev/mockBridge.ts', 'ATTRIBUTION.md', 'LICENSES/trench-flow-MIT.txt',
    'LICENSES/Uiverse-MIT.txt',
  ]) {
    assert.ok(all.includes(join(renderer, expected)), `${expected} missing`)
  }
})

test('Journal studio: one header over Day | Table | Templates built from Facet parts and the typed bridge', async () => {
  const all = await sources()
  const find = name => all.find(file => file.file.endsWith(`/board/journal/${name}`))?.source ?? ''
  const page = find('JournalPage.tsx'), dayView = find('JournalDayView.tsx'), table = find('JournalTableView.tsx')
  const templates = find('JournalTemplatesView.tsx'), control = find('JournalFieldControl.tsx'), analytics = find('JournalAnalyticsCard.tsx'), css = find('journal.css')
  for (const [name, source] of Object.entries({ page, dayView, table, templates, control, analytics, css })) assert.ok(source, `${name} missing`)
  assert.match(page, /<h1 className="jr-h1">Journal<\/h1>/)
  assert.match(page, /\['day', 'Day'\], \['habits', 'Habits'\], \['table', 'Table'\], \['templates', 'Templates'\]/)
  assert.match(page, /aria-hidden=\{!dated \|\| undefined\} inert=\{!dated\}/, 'Table and Templates keep the stepper box so the header never moves')
  assert.match(page, /Export \.md/)
  assert.match(table, /from '@\/components\/ui\/table'/)
  assert.match(table, /Columns/); assert.match(table, /Add property/); assert.match(table, /Export all \(\.md\)/)
  assert.match(control, /from '@\/components\/ui\/slider'/); assert.match(control, /from '@\/components\/ui\/checkbox'/)
  for (const type of ['rating', 'slider', 'number', 'boolean', 'select', 'multiselect', 'text', 'textarea']) assert.match(control, new RegExp(`case '${type}'`))
  assert.match(analytics, /Key sessions/); assert.match(analytics, /Cite/); assert.match(analytics, /Open Timeline/)
  for (const call of ['journalRead', 'journalSave']) assert.match(dayView, new RegExp(`system\\.${call}\\b`))
  assert.match(table, /system\.journalList\b/); assert.match(table, /bridge\.getPeriod\b/)
  assert.match(templates, /system\.journalTemplateSave\b/); assert.match(templates, /system\.journalTemplateDelete\b/)
  assert.match(page, /system\.journalTemplatesList\b/); assert.match(page, /bridge\.getDay\b/)
  for (const source of [page, dayView, table, templates, control, analytics]) {
    assert.doesNotMatch(source, /innerHTML|dangerouslySetInnerHTML/)
    assert.doesNotMatch(source, /hour12|\bAM\b|\bPM\b/, '24-hour clock only')
  }
  // Fibonacci radii only: every radius in the sheet is a token.
  for (const match of css.matchAll(/border-radius:\s*([^;]+);/g)) assert.match(match[1], /^var\(--v-radius-(xs|sm|md|lg|xl|round)\)( !important)?$/, match[0])
  assert.match(css, /\.jr-an\s*\{[^}]*position:\s*sticky/s)
  assert.match(css, /\.jr-day\s*\{[^}]*grid-template-columns:\s*minmax\(0, 3fr\) minmax\(320px, 2fr\)/s)
})
