export const defaults = Object.freeze({ focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, cyclesBeforeLongBreak: 4, autoStartBreak: false, autoStartFocus: false, intervalEnabled: false, intervalMinutes: 15, promptOnFocusEnd: true, chime: false, notifications: false, question: 'What did you just work on?', labels: ['Off-track', 'Scattered', 'Steady', 'Focused', 'Deep flow'] })
const number = (value, fallback, min, max) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
export function validateSettings(value = {}) {
  if (!value || typeof value !== 'object') value = {}
  const out = { ...defaults }
  for (const [key, min, max] of [['focusMinutes', 1, 240], ['shortBreakMinutes', 0, 60], ['longBreakMinutes', 0, 60], ['cyclesBeforeLongBreak', 2, 8], ['intervalMinutes', 1, 240]]) out[key] = number(value[key], defaults[key], min, max)
  for (const key of ['autoStartBreak', 'autoStartFocus', 'intervalEnabled', 'promptOnFocusEnd', 'chime', 'notifications']) if (typeof value[key] === 'boolean') out[key] = value[key]
  out.question = typeof value.question === 'string' && value.question.trim() ? value.question.trim().slice(0, 255) : defaults.question
  out.labels = defaults.labels.map((label, i) => typeof value.labels?.[i] === 'string' && value.labels[i].trim() ? value.labels[i].trim().slice(0, 40) : label)
  return out
}
export const duration = (phase, s) => (phase === 'focus' ? s.focusMinutes : phase === 'short_break' ? s.shortBreakMinutes : s.longBreakMinutes) * 60000
export function initialState(s, now) { return { phase: 'focus', cycles: 0, running: false, remainingMs: duration('focus', s), endsAtMs: null, nextCheckinAtMs: s.intervalEnabled ? now + s.intervalMinutes * 60000 : null, windowStartMs: now } }
export function nextPhase(state, s) {
  if (state.phase !== 'focus') return { phase: 'focus', cycles: state.cycles }
  const cycles = state.cycles + 1
  return { phase: cycles % s.cyclesBeforeLongBreak === 0 ? 'long_break' : 'short_break', cycles }
}
// One reconciliation emits at most one prompt even if several periods elapsed.
export function reconcile(state, s, now) {
  let next = { ...state }, prompt = null
  if (next.nextCheckinAtMs != null && s.intervalEnabled && now >= next.nextCheckinAtMs) {
    prompt = { kind: 'interval', startedAtMs: next.windowStartMs, endedAtMs: now }
    next.windowStartMs = now
    next.nextCheckinAtMs += (Math.floor((now - next.nextCheckinAtMs) / (s.intervalMinutes * 60000)) + 1) * s.intervalMinutes * 60000
  }
  // Bound work after long sleeps. Zero-length breaks are skipped immediately.
  for (let i = 0; i < 1000 && next.running && next.endsAtMs != null && now >= next.endsAtMs; i++) {
    const ended = next.endsAtMs
    if (next.phase === 'focus' && s.promptOnFocusEnd && !prompt) { prompt = { kind: 'pomodoro', startedAtMs: next.windowStartMs, endedAtMs: ended }; next.windowStartMs = ended }
    const phase = nextPhase(next, s)
    const ms = duration(phase.phase, s)
    const auto = phase.phase === 'focus' ? s.autoStartFocus : s.autoStartBreak
    next = { ...next, ...phase, remainingMs: ms, running: auto || ms === 0, endsAtMs: auto || ms === 0 ? ended + ms : null }
  }
  if (next.running && next.endsAtMs != null) next.remainingMs = Math.max(0, next.endsAtMs - now)
  return { state: next, prompt }
}
