import test from 'node:test'
import assert from 'node:assert/strict'

const format = await import('../renderer/src/board/day/format.ts')
const { civilDay } = await import('../renderer/src/bridge.ts')

test('friend formatting helpers keep their documented output', () => {
  assert.equal(format.fmtShort(47), '47m')
  assert.equal(format.fmtShort(60), '1h')
  assert.equal(format.fmtShort(582), '9h 42m')
  assert.equal(format.fmtLong(739), '12 hours 19 minutes')
  assert.equal(format.fmtHours(582), '9.7')
  assert.equal(format.minutesBetween('2026-10-22T10:00:00.000Z', '2026-10-22T10:45:00.000Z'), 45)
})

test('ring arcs reserve gaps and target fills never clip overshoot', () => {
  const arcs = format.ringArcs([60, 30, 0, 10], 6)
  assert.equal(arcs.length, 4)
  assert.equal(arcs[2], null)
  assert.ok(arcs[0].start < arcs[0].end)
  assert.ok(arcs[0].end < arcs[1].start)
  const full = format.ringArcs([30], 7)
  assert.deepEqual(full, [{ start: 0, end: 360 }])
  const fill = format.targetFill(90, 60)
  assert.equal(fill.over, true)
  assert.equal(fill.fill, 1)
  assert.equal(fill.ratio, 1.5)
  assert.ok(fill.marker > 0 && fill.marker < 1)
})

test('the local-day axis starts at 00:00, closes at 24:00 and labels DST repeats', () => {
  const { fromMs, toMs } = civilDay('2026-10-22')
  const ticks = format.dayTicks(fromMs, toMs)
  assert.equal(ticks.at(-1).label, '24:00')
  assert.equal(ticks.at(-1).at, toMs)
  assert.equal(ticks[0].label, '00:00')
  assert.equal(ticks.length, (toMs - fromMs) / 3_600_000 + 1)
})

test('civil days come from the bridge, not fixed 24-hour arithmetic', () => {
  const spring = civilDay('2026-03-08')
  const autumn = civilDay('2026-11-01')
  assert.ok([23, 24].includes((spring.toMs - spring.fromMs) / 3_600_000))
  assert.ok([24, 25].includes((autumn.toMs - autumn.fromMs) / 3_600_000))
})

// Short observations retain their presence without changing rounded daily totals.
test('positive sub-minute activity does not render as zero', async () => {
  const { fmtActivityDuration } = await import('../renderer/src/board/day/format.ts');
  assert.equal(fmtActivityDuration('2026-11-01T00:00:00Z', '2026-11-01T00:00:15Z'), '<1m');
  assert.equal(fmtActivityDuration('2026-11-01T00:00:00Z', '2026-11-01T00:01:00Z'), '1m');
  assert.equal(fmtActivityDuration('2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'), '0m');
});
