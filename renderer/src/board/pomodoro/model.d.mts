import type { Settings, TimerState, CheckinPrompt, Phase } from './types'
export const defaults: Settings
export function validateSettings(value?: unknown): Settings
export function duration(phase: Phase, settings: Settings): number
export function initialState(settings: Settings, now: number): TimerState
export function nextPhase(state: TimerState, settings: Settings): Pick<TimerState, 'phase' | 'cycles'>
export function reconcile(state: TimerState, settings: Settings, now: number): { state: TimerState; prompt: CheckinPrompt | null }
