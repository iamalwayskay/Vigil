/**
 * One journal block with its native control: rating pills, a dial with a live
 * readout, a number with its unit, a checkbox, choice pills, a line or a diary.
 * Facet ToggleGroup, Slider, Checkbox, Input and Textarea; no hand-built inputs.
 */
import { memo, type ReactNode } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { JournalField, JournalValue } from '../../bridge'
import { formatValue } from './model'

export function fieldSpan(field: JournalField): 'half' | 'full' {
  if (field.type === 'textarea' || field.type === 'text' || field.type === 'multiselect') return 'full'
  if (field.type === 'rating' && (field.max ?? 5) - (field.min ?? 1) > 5) return 'full'
  if (field.type === 'select' && (field.options?.length ?? 0) > 4) return 'full'
  return 'half'
}

function Block({ field, inputId, children, value, labelFor = true }: { field: JournalField; inputId: string; children: ReactNode; value?: string; labelFor?: boolean }) {
  return <div className={`jr-field is-${fieldSpan(field)}`} data-field={field.id} data-type={field.type}>
    <div className="jr-field__head">
      {labelFor ? <label className="jr-field__label" htmlFor={inputId}>{field.label}</label> : <span className="jr-field__label" id={`${inputId}-label`}>{field.label}</span>}
      {value !== undefined && <span className="jr-field__value tabular-nums" aria-hidden="true">{value}</span>}
    </div>
    {children}
  </div>
}

export const JournalFieldControl = memo(function JournalFieldControl({ field, value, onChange, idPrefix = 'jr' }: {
  field: JournalField
  value: JournalValue
  onChange(field: JournalField, value: JournalValue): void
  idPrefix?: string
}) {
  const id = `${idPrefix}-${field.id}`
  const set = (next: JournalValue) => onChange(field, next)
  switch (field.type) {
    case 'rating': {
      const min = field.min ?? 1, max = field.max ?? 5
      const steps = Array.from({ length: max - min + 1 }, (_, i) => min + i)
      return <Block field={field} inputId={id} labelFor={false} value={typeof value === 'number' ? `${value} / ${max}` : '–'}>
        <ToggleGroup type="single" variant="outline" size="sm" className="jr-pills" aria-labelledby={`${id}-label`}
          value={typeof value === 'number' ? String(value) : ''} onValueChange={next => set(next ? Number(next) : null)}>
          {steps.map(step => <ToggleGroupItem key={step} value={String(step)} aria-label={`${step} of ${max}`} className="tabular-nums">{step}</ToggleGroupItem>)}
        </ToggleGroup>
      </Block>
    }
    case 'slider': {
      const min = field.min ?? 0, max = field.max ?? 100
      const has = typeof value === 'number'
      return <Block field={field} inputId={id} value={has ? formatValue(field, value) : '–'}>
        <div className={`jr-dial${has ? '' : ' is-unset'}`}>
          <Slider id={id} min={min} max={max} step={field.step ?? 1} value={[has ? value : Math.round((min + max) / 2)]}
            aria-valuetext={has ? formatValue(field, value) : 'Not set'} onValueChange={([next]) => set(next ?? null)} />
          <div className="jr-dial__scale tabular-nums" aria-hidden="true"><span>{formatValue(field, min)}</span><span>{formatValue(field, max)}</span></div>
        </div>
      </Block>
    }
    case 'number':
      return <Block field={field} inputId={id}>
        <div className="jr-number">
          <Input id={id} type="number" inputMode="decimal" min={field.min ?? undefined} max={field.max ?? undefined} step={field.step ?? 'any'}
            placeholder={field.placeholder ?? undefined} value={typeof value === 'number' ? String(value) : ''}
            onChange={event => { const text = event.target.value; const next = Number(text); set(text === '' || !Number.isFinite(next) ? null : next) }} />
          {field.unit && <span className="jr-number__unit">{field.unit}</span>}
        </div>
      </Block>
    case 'boolean':
      return <div className="jr-field is-half jr-check" data-field={field.id} data-type={field.type}>
        <label className="jr-check__row" htmlFor={id}>
          <Checkbox id={id} checked={value === true} onCheckedChange={checked => set(checked ? true : null)} />
          <span className="jr-field__label">{field.label}</span>
        </label>
      </div>
    case 'select':
      return <Block field={field} inputId={id} labelFor={false}>
        <ToggleGroup type="single" variant="outline" size="sm" className="jr-pills" aria-labelledby={`${id}-label`}
          value={typeof value === 'string' ? value : ''} onValueChange={next => set(next || null)}>
          {(field.options ?? []).map(option => <ToggleGroupItem key={option} value={option}>{option}</ToggleGroupItem>)}
        </ToggleGroup>
      </Block>
    case 'multiselect':
      return <Block field={field} inputId={id} labelFor={false}>
        <ToggleGroup type="multiple" variant="outline" size="sm" className="jr-pills" aria-labelledby={`${id}-label`}
          value={Array.isArray(value) ? value : []} onValueChange={next => set(next.length ? next : null)}>
          {(field.options ?? []).map(option => <ToggleGroupItem key={option} value={option}>{option}</ToggleGroupItem>)}
        </ToggleGroup>
      </Block>
    case 'text':
      return <Block field={field} inputId={id}>
        <Input id={id} maxLength={16384} placeholder={field.placeholder ?? undefined} value={typeof value === 'string' ? value : ''} onChange={event => set(event.target.value)} />
      </Block>
    case 'textarea':
    default: {
      const diary = field.id === 'notes'
      return <Block field={field} inputId={id}>
        <Textarea id={id} rows={diary ? 8 : 3} maxLength={16384} className={diary ? 'jr-diary' : undefined} placeholder={field.placeholder ?? undefined}
          value={typeof value === 'string' ? value : ''} onChange={event => set(event.target.value)} />
      </Block>
    }
  }
})
