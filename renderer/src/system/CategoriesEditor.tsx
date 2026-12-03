import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { SettingsCard } from './settings-ui.tsx'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { useCategories } from '../board/categories'
import type { CategorySpec } from '../bridge'
import { colorOf } from '../board/day/format'

export function CategoriesEditor() {
  const { categories, save, error: loadError } = useCategories()
  const [draft, setDraft] = useState(categories)
  const [editing, setEditing] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setDraft(categories) }, [categories])
  function update(id: string, patch: Partial<CategorySpec>) { setDraft(rows => rows.map(c => c.id === id ? { ...c, ...patch } : c)); setNotice('Unsaved changes') }
  function add() {
    const id = `category_${crypto.randomUUID().slice(0, 8)}`
    setDraft(rows => [...rows, { id, name: '', kind: 'neutral', color: 'slate', description: '', daily_target_minutes: null }]); setEditing(id); setNotice('Unsaved changes')
  }
  async function submit() {
    setBusy(true); setError('')
    try {
      if (draft.some(c => !c.name.trim())) throw new Error('Name every category before saving')
      if (new Set(draft.map(c => c.name.trim().toLowerCase())).size !== draft.length) throw new Error('Category names must be unique')
      if (draft.some(c => c.name.trim().toLowerCase() === 'unclassified')) throw new Error('Unclassified is reserved for activity awaiting review')
      if (draft.some(c => c.daily_target_minutes !== null && (!Number.isInteger(c.daily_target_minutes) || c.daily_target_minutes < 0 || c.daily_target_minutes > 1440))) throw new Error('Use a whole number from 0 to 1440 minutes')
      await save(draft.map(c => ({ ...c, name: c.name.trim() }))); setNotice('Saved'); setEditing(null)
    } catch (reason) { setError(reason instanceof Error && !reason.message.startsWith('INVALID_') ? reason.message : 'Categories could not be saved. Check names and targets.') }
    finally { setBusy(false) }
  }
  return <SettingsCard title="Categories" className="category-editor" aside={<Button size="sm" variant="outline" onClick={add} disabled={busy || !!loadError || draft.length >= 32}>Add category</Button>}>
    {(error || loadError) && <Alert variant="destructive"><AlertDescription>{error || loadError}</AlertDescription></Alert>}
    <div className="category-list">{draft.map(c => <div key={c.id} className="category-record">
      <div className="category-row"><span className="day-swatch" style={{ background: colorOf(c.color) }} /><div className="category-name"><strong>{c.name || 'New category'}</strong><small>{c.description}</small></div><span className="category-kind">{c.kind === 'focus' ? 'Focus' : c.kind === 'distraction' ? 'Distraction' : 'Neutral'}</span><span className="category-target tabular-nums">{c.daily_target_minutes === null ? '—' : `${c.daily_target_minutes}m ${c.kind === 'distraction' ? 'limit' : 'target'}`}</span><Button variant="ghost" size="sm" aria-label={`Edit ${c.name || 'new category'}`} onClick={() => setEditing(editing === c.id ? null : c.id)}>{editing === c.id ? 'Close' : 'Edit'}</Button></div>
      {editing === c.id && <div className="category-fields">
        <Field><FieldLabel htmlFor={`name-${c.id}`}>Name</FieldLabel><Input id={`name-${c.id}`} value={c.name} maxLength={64} onChange={e => update(c.id, { name: e.target.value })} /></Field>
        <Field><FieldLabel>Role</FieldLabel><Select value={c.kind} onValueChange={kind => update(c.id, { kind: kind as CategorySpec['kind'] })}><SelectTrigger aria-label={`Role for ${c.name}`}><SelectValue /></SelectTrigger><SelectContent>{['focus', 'neutral', 'distraction'].map(kind => <SelectItem key={kind} value={kind}>{kind}</SelectItem>)}</SelectContent></Select></Field>
        <Field><FieldLabel>Colour</FieldLabel><Select value={c.color} onValueChange={color => update(c.id, { color: color as CategorySpec['color'] })}><SelectTrigger aria-label={`Colour for ${c.name}`}><SelectValue /></SelectTrigger><SelectContent>{['blue', 'green', 'amber', 'violet', 'orange', 'teal', 'rose', 'slate'].map(color => <SelectItem key={color} value={color}>{color}</SelectItem>)}</SelectContent></Select></Field>
        <Field><FieldLabel htmlFor={`target-${c.id}`}>{c.kind === 'distraction' ? 'Daily budget (minutes)' : 'Daily target (minutes)'}</FieldLabel><Input id={`target-${c.id}`} type="number" min={0} max={1440} step={1} value={c.daily_target_minutes ?? ''} placeholder="No target" onChange={e => update(c.id, { daily_target_minutes: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
        <Field className="category-description"><FieldLabel htmlFor={`description-${c.id}`}>Description</FieldLabel><Textarea id={`description-${c.id}`} maxLength={500} value={c.description} onChange={e => update(c.id, { description: e.target.value })} /></Field>
        <Button variant="destructive" disabled={draft.length <= 1 || busy} onClick={() => { setDraft(rows => rows.filter(row => row.id !== c.id)); setNotice('Unsaved changes') }}>Delete category</Button>
      </div>}
    </div>)}</div>
    <div className="category-actions"><span role="status" className="settings-muted">{notice}</span><Button onClick={() => void submit()} disabled={busy || !!loadError}>{busy ? 'Saving…' : 'Save categories'}</Button></div>
  </SettingsCard>
}
