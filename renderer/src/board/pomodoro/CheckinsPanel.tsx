import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import type { Checkin } from '../../bridge'
import { usePomodoro } from './PomodoroContext'
import './pomodoro.css'

const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const kinds = { pomodoro: 'Pomodoro', interval: 'Interval', manual: 'Manual' }
function useCheckins(day: string) {
  const { bridge, checkinsVersion } = usePomodoro()
  const [items, setItems] = useState<Checkin[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setItems([])
    bridge.checkinsList({ day }).then(result => { if (active) setItems([...result.checkins].sort((a, b) => a.ended_at_ms - b.ended_at_ms)) }, () => { if (active) setError('Check-ins could not be loaded.') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [bridge, day, checkinsVersion])
  return { items, error, loading }
}
function Scores({ value, onChange, labels }: { value: number; onChange(value: number): void; labels: string[] }) {
  return <div className="pomo-scores" role="group" aria-label="Productivity">{labels.map((label, i) => <Button key={i} type="button" size="sm" variant="outline" className={`pomo-score score-${i + 1}`} aria-pressed={value === i + 1} aria-label={`${i + 1}: ${label}`} title={label} onClick={() => onChange(i + 1)}>{i + 1}</Button>)}</div>
}
function Score({ value, label }: { value: number; label?: string }) { return <span className={`checkin-score score-${value}`}>{value}{label && ` · ${label}`}</span> }
export function JournalCheckinsCard({ day }: { day: string }) {
  const p = usePomodoro(); const { items, error, loading } = useCheckins(day)
  const [note, setNote] = useState(''); const [score, setScore] = useState(3); const [edit, setEdit] = useState<Checkin | null>(null); const [busy, setBusy] = useState(false); const [failure, setFailure] = useState('')
  useEffect(() => { setEdit(null); setNote(''); setFailure('') }, [day])
  const average = items.length ? items.reduce((sum, item) => sum + item.productivity, 0) / items.length : 0
  async function save() {
    if (!note.trim() || busy) return
    setBusy(true); setFailure('')
    const now = new Date(); const [year, month, date] = day.split('-').map(Number); const end = new Date(year, month - 1, date, now.getHours(), now.getMinutes()).getTime()
    try {
      await p.saveCheckin(edit ? { id: edit.id, day: edit.day, started_at_ms: edit.started_at_ms, ended_at_ms: edit.ended_at_ms, interval_minutes: edit.interval_minutes, kind: edit.kind, note: note.trim(), productivity: score } : { day, started_at_ms: end - 60000, ended_at_ms: end, interval_minutes: 1, kind: 'manual', note: note.trim(), productivity: score })
      setNote(''); setScore(3); setEdit(null)
    } catch { setFailure('Could not save check-in. Try again.') } finally { setBusy(false) }
  }
  async function remove(id: number) { setBusy(true); setFailure(''); try { await p.deleteCheckin(id); if (edit?.id === id) { setEdit(null); setNote('') } } catch { setFailure('Could not delete check-in. Try again.') } finally { setBusy(false) } }
  return <section className="checkins-card" aria-label="Interval check-ins">
    <header className="checkins-head"><h2>Interval check-ins</h2><span className="checkins-muted">{items.length} {items.length === 1 ? 'check-in' : 'check-ins'}</span>{average > 0 && <span className={`checkin-score score-${Math.round(average)}`}>Avg {average.toFixed(1)}</span>}</header>
    <form className="checkins-form" onSubmit={e => { e.preventDefault(); void save() }}><Input aria-label="Check-in note" placeholder="What did you work on?" maxLength={500} value={note} onChange={e => setNote(e.target.value)} /><Scores value={score} onChange={setScore} labels={p.settings.labels} /><Button type="submit" size="sm" disabled={!note.trim() || busy}>{edit ? 'Update' : 'Save'}</Button>{edit && <Button size="sm" variant="ghost" onClick={() => { setEdit(null); setNote(''); setScore(3) }}>Cancel</Button>}</form>
    {(error || failure) && <p role="alert" className="checkins-error">{error || failure}</p>}
    {loading ? <p className="checkins-muted">Loading check-ins…</p> : !items.length ? <p className="checkins-muted">No check-ins for this day.</p> : <ul className="checkins-list">{items.map(item => <li key={item.id}><div className="checkins-meta"><time>{clock(item.started_at_ms)}–{clock(item.ended_at_ms)} · {item.interval_minutes}m</time><Badge variant="secondary">{kinds[item.kind]}</Badge><Score value={item.productivity} label={p.settings.labels[item.productivity - 1]} /></div><p>{item.note}</p><div className="checkins-row-actions"><Button size="sm" variant="ghost" onClick={() => { setEdit(item); setNote(item.note); setScore(item.productivity) }}>Edit</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(item.id)}>Delete</Button></div></li>)}</ul>}
  </section>
}
export function TimelineCheckinsStrip({ day }: { day: string }) {
  const p = usePomodoro(); const { items, error, loading } = useCheckins(day)
  return <section className="checkins-strip" aria-label="Self-logged check-ins"><header className="checkins-head"><h2>Self-logged check-ins</h2><Button variant="ghost" size="sm" onClick={p.openPrompt}>+ Check in</Button></header>{error ? <p role="alert" className="checkins-error">{error}</p> : loading ? <p className="checkins-muted">Loading…</p> : items.length > 0 && <ul className="checkins-strip-list">{items.map(item => <li key={item.id}><time>{clock(item.started_at_ms)}–{clock(item.ended_at_ms)}</time><Score value={item.productivity} label={p.settings.labels[item.productivity - 1]} /><span>{item.note}</span></li>)}</ul>}</section>
}
