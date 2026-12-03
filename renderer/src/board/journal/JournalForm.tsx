import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import type { JournalEntryWrite, SystemBridge } from '../../bridge'
import type { DaySummary } from '../day/types'
import { DEFAULT_TEMPLATE, emptyJournal } from './model'
import { clearDraft, draftKey, readDraft, writeDraft } from './drafts'
import { routeHref } from '../../shell/routes'

/**
 * The Overview "Daily check-in" widget: rating, wins and friction of the default
 * daily entry. The full Journal is `JournalPage`. The entry is saved whole, so
 * custom values written in the Journal are kept.
 */
export function JournalForm({ date, system, compact = true, onSaved }: { date: string; system: SystemBridge; compact?: boolean; day?: DaySummary | null; onSaved?(): void }) {
  const key = draftKey(date, DEFAULT_TEMPLATE)
  const [entry, setEntry] = useState<JournalEntryWrite>(() => emptyJournal(date))
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [readable, setReadable] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const generation = useRef(0)
  const dirty = useRef(false)
  const edits = useRef(0)
  useEffect(() => {
    const request = ++generation.current; setLoading(true); setBusy(false); setReadable(false); setError(''); setStatus(''); dirty.current = false
    system.journalRead({ day: date }).then(({ updated_at_ms, ...value }) => { if (request === generation.current) { setReadable(true); const draft = readDraft(key); setEntry(draft ?? value); dirty.current = !!draft; setStatus(draft ? 'Unsaved changes' : updated_at_ms ? 'Saved' : '') } }, () => { if (request === generation.current) setError('Journal could not be loaded. Reopen this day to retry.') }).finally(() => { if (request === generation.current) setLoading(false) })
    return () => { generation.current++ }
  }, [date, key, system])
  useEffect(() => { const warn = (e: BeforeUnloadEvent) => { if (dirty.current) { e.preventDefault(); e.returnValue = '' } }; window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn) }, [])
  function change(patch: Partial<JournalEntryWrite>) {
    setEntry(value => { const next = { ...value, ...patch }; writeDraft(key, next); return next }); edits.current++; dirty.current = true; setStatus('Unsaved changes')
  }
  async function save() {
    const request = generation.current; const revision = edits.current; setBusy(true); setError('')
    try { await system.journalSave(entry); if (request === generation.current) { if (revision === edits.current) { setStatus('Saved'); dirty.current = false; clearDraft(key) } onSaved?.() } }
    catch { if (request === generation.current) setError('Journal could not be saved. Your text is still here.') }
    finally { if (request === generation.current) setBusy(false) }
  }
  if (loading) return <Skeleton className="journal-loading" />
  return <form className="journal-form" onSubmit={e => { e.preventDefault(); void save() }}>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    <Field><FieldLabel>Discipline / energy</FieldLabel><ToggleGroup type="single" variant="outline" value={entry.mood?.toString() ?? ''} aria-label="Discipline and energy rating" onValueChange={value => change({ mood: value ? Number(value) : null })}>{[1, 2, 3, 4, 5].map(value => <ToggleGroupItem key={value} value={String(value)} aria-label={`Rate ${value} of 5`}>{value}</ToggleGroupItem>)}</ToggleGroup></Field>
    {(['wins', 'friction', ...(compact ? [] : ['tomorrow', 'notes'])] as const).map(key => <Field key={key}><FieldLabel htmlFor={`${compact ? 'quick-' : ''}${key}`}>{{ wins: 'Wins', friction: 'Friction & Distractions', tomorrow: "Tomorrow’s Intent", notes: 'Notes (Markdown)' }[key]}</FieldLabel><Textarea id={`${compact ? 'quick-' : ''}${key}`} rows={compact ? 2 : key === 'notes' ? 6 : 3} maxLength={16384} value={entry[key as keyof JournalEntryWrite] as string} onChange={e => change({ [key]: e.target.value })} /></Field>)}
    <div className="widget-actions"><Button type="submit" disabled={busy || !readable || entry.day !== date}>{busy ? 'Saving…' : 'Save'}</Button><Button variant="ghost" asChild><a href={routeHref('journal', date)}>Open Journal</a></Button><span role="status">{status}</span></div>
  </form>
}
