import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { CheckinWrite, SystemBridge } from '../../bridge'
import { defaults, duration, initialState, nextPhase, reconcile, validateSettings } from './model.mjs'
import { loadSettings, loadState, saveSettings, saveState } from './storage'
import { chime } from './sound'
import type { CheckinPrompt, Settings, TimerState } from './types'
interface Value { settings: Settings; state: TimerState; prompt: CheckinPrompt | null; checkinsVersion: number; updateSettings: (value: Settings) => void; resetSettings: () => void; startPause: () => void; reset: () => void; skip: () => void; openPrompt: () => void; dismissPrompt: () => void; snooze: () => void; saveCheckin: (value: CheckinWrite) => Promise<void>; deleteCheckin: (id: number) => Promise<void>; bridge: SystemBridge }
const Context = createContext<Value | null>(null)
export function PomodoroProvider({ bridge, children }: { bridge: SystemBridge; children: ReactNode }) {
  const [settings, setSettings] = useState(loadSettings)
  const [state, setState] = useState(() => loadState(settings))
  const [prompt, setPrompt] = useState<CheckinPrompt | null>(null)
  const [version, setVersion] = useState(0)
  const [snoozed, setSnoozed] = useState<{ at: number; prompt: CheckinPrompt } | null>(null)
  const settingsRef = useRef(settings); settingsRef.current = settings
  const promptRef = useRef(prompt); promptRef.current = prompt
  useEffect(() => { saveSettings(settings) }, [settings])
  useEffect(() => { saveState(state) }, [state])
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return
      const now = Date.now()
      setState(current => {
        const result = reconcile(current, settingsRef.current, now)
        if (result.prompt && !promptRef.current) {
          promptRef.current = result.prompt
          queueMicrotask(() => {
            setPrompt(result.prompt)
            if (settingsRef.current.chime) chime()
            if (settingsRef.current.notifications && typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('Time to check in', { body: settingsRef.current.question })
          })
        }
        return JSON.stringify(result.state) === JSON.stringify(current) ? current : result.state
      })
      if (snoozed && now >= snoozed.at && !promptRef.current) { setPrompt(snoozed.prompt); setSnoozed(null) }
    }
    let id: number | undefined
    const visibility = () => {
      if (id !== undefined) clearInterval(id)
      id = undefined
      if (!document.hidden) { tick(); id = window.setInterval(tick, 1000) }
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => { if (id !== undefined) clearInterval(id); document.removeEventListener('visibilitychange', visibility) }
  }, [snoozed])
  const updateSettings = useCallback((value: Settings) => {
    const next = validateSettings(value); setSettings(next)
    setState(current => ({ ...current, remainingMs: current.running ? current.remainingMs : duration(current.phase, next), nextCheckinAtMs: next.intervalEnabled ? Date.now() + next.intervalMinutes * 60000 : null }))
  }, [])
  const startPause = () => setState(current => current.running ? { ...current, running: false, remainingMs: Math.max(0, (current.endsAtMs ?? Date.now()) - Date.now()), endsAtMs: null } : { ...current, running: true, endsAtMs: Date.now() + current.remainingMs })
  const reset = () => setState(current => ({ ...current, running: false, endsAtMs: null, remainingMs: duration(current.phase, settings) }))
  const skip = () => setState(current => { const phase = nextPhase(current, settings); return { ...current, ...phase, running: false, endsAtMs: null, remainingMs: duration(phase.phase, settings) } })
  const openPrompt = () => setPrompt({ kind: 'manual', startedAtMs: state.windowStartMs, endedAtMs: Date.now() })
  const dismissPrompt = () => setPrompt(null)
  const snooze = () => { if (prompt) setSnoozed({ at: Date.now() + 300000, prompt }); setPrompt(null) }
  const saveCheckin = async (value: CheckinWrite) => { await bridge.checkinSave(value); setVersion(v => v + 1); setPrompt(null); setState(current => ({ ...current, windowStartMs: Date.now() })) }
  const deleteCheckin = async (id: number) => { await bridge.checkinDelete({ id }); setVersion(v => v + 1) }
  return <Context.Provider value={{ settings, state, prompt, checkinsVersion: version, updateSettings, resetSettings: () => updateSettings(defaults), startPause, reset, skip, openPrompt, dismissPrompt, snooze, saveCheckin, deleteCheckin, bridge }}>{children}</Context.Provider>
}
export function usePomodoro() { const value = useContext(Context); if (!value) throw new Error('PomodoroProvider missing'); return value }
