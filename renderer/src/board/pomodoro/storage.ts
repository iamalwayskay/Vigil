import { initialState, validateSettings } from './model.mjs'
import type { Settings, TimerState } from './types'
const SETTINGS_KEY = 'vigil.pomodoro.settings.v1'
const STATE_KEY = 'vigil.pomodoro.state.v1'
function read(key: string): unknown { try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null } }
function write(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Storage can be unavailable. */ } }
export function loadSettings(): Settings { return validateSettings(read(SETTINGS_KEY)) }
export function saveSettings(settings: Settings) { write(SETTINGS_KEY, settings) }
export function loadState(settings: Settings): TimerState {
  const raw = read(STATE_KEY) as Partial<TimerState> | null
  const validNumber = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0
  if (!raw || !['focus', 'short_break', 'long_break'].includes(raw.phase || '') || !Number.isSafeInteger(raw.cycles) || !validNumber(raw.remainingMs) || !validNumber(raw.windowStartMs) || typeof raw.running !== 'boolean' || !(raw.endsAtMs === null || validNumber(raw.endsAtMs)) || !(raw.nextCheckinAtMs === null || validNumber(raw.nextCheckinAtMs)) || (raw.running && raw.endsAtMs === null)) return initialState(settings, Date.now())
  return raw as TimerState
}
export function saveState(state: TimerState) { write(STATE_KEY, state) }
