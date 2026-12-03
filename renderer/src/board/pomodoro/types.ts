import type { CheckinKind } from '../../bridge'
export type Phase = 'focus' | 'short_break' | 'long_break'
export interface Settings { focusMinutes: number; shortBreakMinutes: number; longBreakMinutes: number; cyclesBeforeLongBreak: number; autoStartBreak: boolean; autoStartFocus: boolean; intervalEnabled: boolean; intervalMinutes: number; promptOnFocusEnd: boolean; chime: boolean; notifications: boolean; question: string; labels: string[] }
export interface TimerState { phase: Phase; cycles: number; running: boolean; remainingMs: number; endsAtMs: number | null; nextCheckinAtMs: number | null; windowStartMs: number }
export interface CheckinPrompt { kind: CheckinKind; startedAtMs: number; endedAtMs: number }
