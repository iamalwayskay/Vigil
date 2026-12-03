/**
 * Journal → Templates: the list of templates by cadence on the left, the editor
 * on the right (name, cadence, default, description and the block builder).
 * Edits stay as drafts per template until Save, so switching never loses work.
 */
import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { JournalCadence, JournalField, JournalFieldType, JournalTemplate, SystemBridge } from '../../bridge'
import { CADENCES, FIELD_TYPES, blankField, cadenceLabel, canonicalTemplate, isLegacyId, retypeField, templateProblems, uniqueId } from './model'

const numberOrNull = (text: string) => { if (text.trim() === '') return null; const n = Number(text); return Number.isFinite(n) ? n : null }

function NumberBox({ id, label, value, onChange }: { id: string; label: string; value: number | null; onChange(value: number | null): void }) {
  return <div className="jr-opt"><Label htmlFor={id}>{label}</Label><Input id={id} type="number" inputMode="decimal" value={value ?? ''} onChange={e => onChange(numberOrNull(e.target.value))} /></div>
}

function BlockRow({ field, index, count, fresh, onChange, onMove, onRemove }: {
  field: JournalField; index: number; count: number; fresh: boolean
  onChange(field: JournalField): void; onMove(direction: -1 | 1): void; onRemove(): void
}) {
  const id = `jr-block-${index}`
  const legacy = isLegacyId(field.id)
  const types = FIELD_TYPES.filter(t => field.id === 'mood' ? t.id === 'rating' : legacy ? t.id === 'text' || t.id === 'textarea' : true)
  return <li className="jr-block" data-block={field.id}>
    <div className="jr-block__main">
      <span className="jr-block__n tabular-nums" aria-hidden="true">{index + 1}</span>
      <Input id={`${id}-label`} aria-label={`Block ${index + 1} label`} maxLength={80} value={field.label} onChange={e => onChange({ ...field, label: e.target.value })} />
      <Select value={field.type} onValueChange={value => onChange(retypeField(field, value as JournalFieldType))} disabled={types.length < 2}>
        <SelectTrigger aria-label={`Block ${index + 1} type`} className="jr-block__type"><SelectValue /></SelectTrigger>
        <SelectContent>{types.map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectContent>
      </Select>
      <div className="jr-block__tools">
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${field.label || 'block'} up`} disabled={index === 0} onClick={() => onMove(-1)}><ArrowUp /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${field.label || 'block'} down`} disabled={index === count - 1} onClick={() => onMove(1)}><ArrowDown /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${field.label || 'block'}`} disabled={count <= 1} onClick={onRemove}><Trash2 /></Button>
      </div>
    </div>
    <div className="jr-block__opts">
      {(field.type === 'text' || field.type === 'textarea' || field.type === 'number') &&
        <div className="jr-opt is-wide"><Label htmlFor={`${id}-ph`}>Placeholder</Label><Input id={`${id}-ph`} maxLength={200} value={field.placeholder ?? ''} onChange={e => onChange({ ...field, placeholder: e.target.value || null })} /></div>}
      {field.type === 'rating' && <div className="jr-opt"><span className="jr-opt__label">Scale</span>
        <ToggleGroup type="single" variant="outline" size="sm" value={String(field.max ?? 5)} aria-label={`${field.label} scale`} onValueChange={value => { if (value) onChange({ ...field, min: 1, max: Number(value) }) }}>
          <ToggleGroupItem value="5">1–5</ToggleGroupItem>
          {field.id !== 'mood' && <ToggleGroupItem value="10">1–10</ToggleGroupItem>}
        </ToggleGroup></div>}
      {(field.type === 'slider' || field.type === 'number') && <>
        <NumberBox id={`${id}-min`} label="Min" value={field.min} onChange={min => onChange({ ...field, min })} />
        <NumberBox id={`${id}-max`} label="Max" value={field.max} onChange={max => onChange({ ...field, max })} />
        <NumberBox id={`${id}-step`} label="Step" value={field.step} onChange={step => onChange({ ...field, step })} />
        <div className="jr-opt"><Label htmlFor={`${id}-unit`}>Unit</Label><Input id={`${id}-unit`} maxLength={16} placeholder="%" value={field.unit ?? ''} onChange={e => onChange({ ...field, unit: e.target.value || null })} /></div>
      </>}
      {(field.type === 'select' || field.type === 'multiselect') &&
        <div className="jr-opt is-wide"><Label htmlFor={`${id}-choices`}>Choices, separated by commas</Label>
          <Input id={`${id}-choices`} value={(field.options ?? []).join(', ')} onChange={e => onChange({ ...field, options: e.target.value.split(',').map(o => o.trimStart()).slice(0, 24) })} /></div>}
      <span className="jr-block__meta jr-muted" title="Property name in the Markdown export">{fresh ? 'New' : field.id}</span>
    </div>
  </li>
}

export function JournalTemplatesView({ templates, system, selected, onSelect, onTemplates }: {
  templates: JournalTemplate[]
  system: SystemBridge
  selected: string
  onSelect(id: string): void
  onTemplates(templates: JournalTemplate[]): void
}) {
  // Unsaved edits per template id (and unsaved new templates).
  const [drafts, setDrafts] = useState<Record<string, JournalTemplate>>({})
  const [fresh, setFresh] = useState<Record<string, string[]>>({})
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [newType, setNewType] = useState<JournalFieldType>('textarea')
  const all = useMemo(() => [...templates, ...Object.values(drafts).filter(d => !templates.some(t => t.id === d.id))], [templates, drafts])
  const current = drafts[selected] ?? templates.find(t => t.id === selected) ?? all[0]
  const saved = templates.find(t => t.id === current?.id)
  const dirty = !!current && !!drafts[current.id]
  const problems = current ? templateProblems(current) : []
  useEffect(() => { setStatus(''); setError('') }, [selected])
  if (!current) return null

  const edit = (next: JournalTemplate) => { setDrafts(d => ({ ...d, [next.id]: next })); setStatus('') }
  const setField = (index: number, field: JournalField) => {
    const isFresh = (fresh[current.id] ?? []).includes(current.fields[index]!.id)
    // A block keeps its id once saved, so entries keep their answers; a new one follows its label.
    const id = isFresh ? uniqueId(field.label || 'block', current.fields.filter((_, i) => i !== index).map(f => f.id)) : field.id
    if (isFresh && id !== field.id) setFresh(f => ({ ...f, [current.id]: [...(f[current.id] ?? []).filter(x => x !== current.fields[index]!.id), id] }))
    edit({ ...current, fields: current.fields.map((f, i) => i === index ? { ...field, id } : f) })
  }
  const move = (index: number, direction: -1 | 1) => {
    const fields = [...current.fields]; const [field] = fields.splice(index, 1); fields.splice(index + direction, 0, field!)
    edit({ ...current, fields })
  }
  const addBlock = () => {
    const label = FIELD_TYPES.find(t => t.id === newType)!.label
    const field = blankField(newType, label, current.fields.map(f => f.id))
    setFresh(f => ({ ...f, [current.id]: [...(f[current.id] ?? []), field.id] }))
    edit({ ...current, fields: [...current.fields, field] })
  }
  const create = (base?: JournalTemplate) => {
    const ids = all.map(t => t.id)
    const name = base ? `${base.name} copy`.slice(0, 64) : 'New template'
    const template: JournalTemplate = base
      ? { ...base, id: uniqueId(name, ids, 'template'), name, is_default: false, updated_at_ms: 0 }
      : { id: uniqueId(name, ids, 'template'), name, cadence: 'custom', description: '', is_default: false, updated_at_ms: 0,
          fields: [blankField('rating', 'How did it go?', []), { ...blankField('textarea', 'Notes', []), id: 'notes' }] }
    setDrafts(d => ({ ...d, [template.id]: template }))
    if (!base) setFresh(f => ({ ...f, [template.id]: template.fields.map(x => x.id).filter(x => x !== 'notes') }))
    onSelect(template.id)
  }
  async function save() {
    if (problems.length || busy) return
    setBusy(true); setError('')
    try {
      const { templates: next } = await system.journalTemplateSave(canonicalTemplate(current))
      setDrafts(({ [current.id]: _, ...rest }) => rest); setFresh(({ [current.id]: _, ...rest }) => rest)
      onTemplates(next); setStatus('Saved')
    } catch { setError('The template could not be saved. Check its blocks and try again.') }
    finally { setBusy(false) }
  }
  async function remove() {
    if (!saved) { setDrafts(({ [current.id]: _, ...rest }) => rest); onSelect(templates[0]?.id ?? ''); return }
    setBusy(true); setError('')
    try {
      const { templates: next } = await system.journalTemplateDelete({ id: current.id })
      setDrafts(({ [current.id]: _, ...rest }) => rest); onTemplates(next); onSelect(next[0]!.id)
    } catch { setError('The template could not be deleted.') }
    finally { setBusy(false) }
  }

  return <div className="jr-templates">
    <nav className="jr-tlist" aria-label="Templates">
      <Button variant="outline" size="sm" className="jr-tlist__new" onClick={() => create()}><Plus />New template</Button>
      {CADENCES.map(c => {
        const list = all.filter(t => (drafts[t.id] ?? t).cadence === c.id)
        if (!list.length) return null
        return <div key={c.id} className="jr-tlist__group">
          <h3 className="jr-sub">{c.label}</h3>
          <ul>{list.map(t => {
            const shown = drafts[t.id] ?? t
            return <li key={t.id}><button type="button" className={`jr-tlist__item${t.id === current.id ? ' is-active' : ''}`} aria-current={t.id === current.id || undefined} onClick={() => onSelect(t.id)}>
              <span className="jr-tlist__name">{shown.name || 'Untitled'}{drafts[t.id] && <span className="jr-tlist__dirty" aria-label="unsaved" />}</span>
              <span className="jr-muted tabular-nums">{shown.fields.length} {shown.fields.length === 1 ? 'block' : 'blocks'}</span>
              {shown.is_default && <Badge variant="outline" className="jr-badge">Default</Badge>}
            </button></li>
          })}</ul>
        </div>
      })}
    </nav>

    <section className="jr-editor" aria-label={`Edit ${current.name || 'template'}`}>
      <div className="jr-editor__head">
        <Input aria-label="Template name" className="jr-editor__name" maxLength={64} value={current.name} onChange={e => edit({ ...current, name: e.target.value })} />
        <div className="jr-editor__actions">
          <Button variant="ghost" size="sm" onClick={() => create(current)} disabled={all.length >= 50}><Copy />Duplicate</Button>
          <Popover>
            <PopoverTrigger asChild><Button variant="ghost" size="sm" disabled={busy || (!!saved && templates.length <= 1)}><Trash2 />Delete</Button></PopoverTrigger>
            <PopoverContent align="end" className="jr-pop w-[280px]">
              <p className="jr-pop__title">Delete {current.name || 'this template'}?</p>
              <p className="jr-muted">Entries written with it are kept and still open from Table.</p>
              <div className="jr-pop__actions"><Button size="sm" variant="destructive" onClick={() => void remove()}>Delete template</Button></div>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <div className="jr-editor__meta">
        <div className="jr-opt"><span className="jr-opt__label" id="jr-cadence-label">Cadence</span>
          <ToggleGroup type="single" variant="outline" size="sm" aria-labelledby="jr-cadence-label" value={current.cadence} onValueChange={value => { if (value) edit({ ...current, cadence: value as JournalCadence }) }}>
            {CADENCES.map(c => <ToggleGroupItem key={c.id} value={c.id}>{c.label}</ToggleGroupItem>)}
          </ToggleGroup></div>
        <label className="jr-switch" htmlFor="jr-default"><Switch id="jr-default" checked={current.is_default} onCheckedChange={checked => edit({ ...current, is_default: checked })} />Default for {cadenceLabel(current.cadence)}</label>
      </div>
      <div className="jr-opt is-wide"><Label htmlFor="jr-description">Description</Label>
        <Textarea id="jr-description" rows={2} maxLength={500} value={current.description} placeholder="What this template is for" onChange={e => edit({ ...current, description: e.target.value })} /></div>

      <div className="jr-editor__blocks">
        <div className="jr-an__sechead"><h3 className="jr-sub">Blocks and properties</h3><span className="jr-muted tabular-nums">{current.fields.length} / 32</span></div>
        <ol className="jr-blocks">{current.fields.map((field, index) => <BlockRow key={`${index}-${current.id}`} field={field} index={index} count={current.fields.length}
          fresh={(fresh[current.id] ?? []).includes(field.id)} onChange={next => setField(index, next)} onMove={direction => move(index, direction)}
          onRemove={() => edit({ ...current, fields: current.fields.filter((_, i) => i !== index) })} />)}</ol>
        <div className="jr-addblock">
          <Select value={newType} onValueChange={value => setNewType(value as JournalFieldType)}>
            <SelectTrigger aria-label="New block type" className="jr-block__type"><SelectValue /></SelectTrigger>
            <SelectContent>{FIELD_TYPES.map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={addBlock} disabled={current.fields.length >= 32}><Plus />Add block</Button>
        </div>
      </div>

      <div className="jr-editor__foot">
        <Button onClick={() => void save()} disabled={busy || !dirty || problems.length > 0}>{busy ? 'Saving…' : 'Save template'}</Button>
        {dirty && <Button variant="ghost" onClick={() => { setDrafts(({ [current.id]: _, ...rest }) => rest); setFresh(({ [current.id]: _, ...rest }) => rest); if (!saved) onSelect(templates[0]!.id) }}>Discard</Button>}
        <span className="jr-status" role="status">{error || (dirty && problems.length ? problems[0] : dirty ? 'Unsaved changes' : status)}</span>
      </div>
    </section>
  </div>
}
