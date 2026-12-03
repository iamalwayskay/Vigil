import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults, validateSettings, initialState, nextPhase, reconcile } from '../renderer/src/board/pomodoro/model.mjs'
test('settings clamp and preserve custom labels', () => {
  const s = validateSettings({ focusMinutes: 999, shortBreakMinutes: -4, intervalMinutes: 0, labels: ['Custom', '', 'C', 'D', 'E'] })
  assert.equal(s.focusMinutes, 240); assert.equal(s.shortBreakMinutes, 0); assert.equal(s.intervalMinutes, 1); assert.deepEqual(s.labels, ['Custom', 'Scattered', 'C', 'D', 'E'])
})
test('focus cycles through breaks', () => {
  let state = initialState(defaults, 0)
  for (let i = 1; i <= 4; i++) { state = { ...state, ...nextPhase(state, defaults) }; assert.equal(state.phase, i === 4 ? 'long_break' : 'short_break'); state = { ...state, ...nextPhase(state, defaults) }; assert.equal(state.phase, 'focus') }
})
test('wall clock reconciles background time once', () => {
  const s = validateSettings({ focusMinutes: 1, shortBreakMinutes: 1, autoStartBreak: true, autoStartFocus: true })
  const state = { ...initialState(s, 0), running: true, endsAtMs: 60000 }
  const result = reconcile(state, s, 150000)
  assert.equal(result.state.phase, 'focus'); assert.equal(result.state.remainingMs, 30000); assert.equal(result.prompt.kind, 'pomodoro')
  assert.equal(reconcile(result.state, s, 150000).prompt, null)
})
test('interval catches up without a prompt flood', () => {
  const s = validateSettings({ intervalEnabled: true, intervalMinutes: 15 })
  const result = reconcile(initialState(s, 0), s, 3600000)
  assert.equal(result.prompt.kind, 'interval'); assert.equal(result.state.nextCheckinAtMs, 4500000); assert.equal(reconcile(result.state, s, 3600000).prompt, null)
})
