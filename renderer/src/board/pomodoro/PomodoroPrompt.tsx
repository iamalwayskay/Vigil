import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { usePomodoro } from './PomodoroContext'
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
export function PomodoroPrompt() {
  const p = usePomodoro(); const [note, setNote] = useState(''); const [score, setScore] = useState(3); const [error, setError] = useState('')
  const prompt = p.prompt
  async function save() {
    if (!prompt || !note.trim()) return
    const date = new Date(prompt.endedAtMs); const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    try { await p.saveCheckin({ day, started_at_ms: prompt.startedAtMs, ended_at_ms: prompt.endedAtMs, interval_minutes: Math.min(1440, Math.max(1, Math.round((prompt.endedAtMs - prompt.startedAtMs) / 60000))), kind: prompt.kind, note: note.trim(), productivity: score }); setNote(''); setError('') } catch { setError('Could not save check-in. Try again.') }
  }
  return <Dialog open={!!prompt} onOpenChange={open => { if (!open) p.dismissPrompt() }}><DialogContent><DialogTitle>Check in</DialogTitle><DialogDescription>{prompt && `${time(prompt.startedAtMs)} – ${time(prompt.endedAtMs)} · ${Math.max(1, Math.round((prompt.endedAtMs - prompt.startedAtMs) / 60000))}m`}</DialogDescription><form className="pomo-prompt" onSubmit={event => { event.preventDefault(); void save() }}><label htmlFor="pomo-note">{p.settings.question}</label><Input id="pomo-note" value={note} maxLength={500} onChange={event => setNote(event.target.value)} autoFocus /><div className="pomo-scores" role="group" aria-label="Productivity">{p.settings.labels.map((label, i) => <Button key={i} type="button" size="sm" variant="outline" className={`pomo-score score-${i + 1}`} aria-pressed={score === i + 1} title={label} onClick={() => setScore(i + 1)}>{i + 1} <span>{label}</span></Button>)}</div>{error && <p role="alert">{error}</p>}<div className="pomo-actions"><Button type="submit" disabled={!note.trim()}>Save</Button><Button variant="outline" onClick={p.snooze}>Snooze 5m</Button><Button variant="ghost" onClick={p.dismissPrompt}>Skip</Button></div></form></DialogContent></Dialog>
}
