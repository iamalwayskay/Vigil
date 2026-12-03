/**
 * Journal space: one header with Overview's geometry (28 px title, the
 * `Day | Habits | Table | Templates` switch beside it, the civil date under it,
 * the ‹ date › Today stepper and Export on the right), then the chosen view.
 * Habits steps by day and keeps Export's box empty.
 * The header never unmounts and every control keeps its box in every view,
 * so switching views moves nothing. Inactive views are not mounted.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { JournalCadence, JournalTemplate, PeriodSummary, RendererBridge, SystemBridge } from '../../bridge'
import type { DaySummary } from '../day/types'
import { isoDate, todayDate } from '../day/format'
import { routeHref } from '../../shell/routes'
import { JournalDayView } from './JournalDayView'
import { JournalHabitsView } from './JournalHabitsView'
import { JournalTableView } from './JournalTableView'
import { JournalTemplatesView } from './JournalTemplatesView'
import { defaultTemplate, formatCadenceDate, isCurrentCadence, cadenceResetLabel, periodStart, periodTitle, stepCadenceDate } from './model'
import './journal.css'

type View = 'day' | 'habits' | 'table' | 'templates'
const VIEW_KEY = 'vigil.journal.view'
const TEMPLATE_KEY = 'vigil.journal.template'
const VIEWS: [View, string][] = [['day', 'Day'], ['habits', 'Habits'], ['table', 'Table'], ['templates', 'Templates']]
const stored = (key: string) => { try { return window.localStorage.getItem(key) } catch { return null } }
const store = (key: string, value: string) => { try { window.localStorage.setItem(key, value) } catch { /* this tab only */ } }
const localDate = (day: string) => { const [y, m, d] = day.split('-').map(Number); return new Date(y!, m! - 1, d!) }

export function JournalPage({ bridge, system, date: requestedDate }: { bridge: RendererBridge; system: SystemBridge; date: string | null }) {
  const today = todayDate()
  const date = requestedDate && requestedDate <= today ? requestedDate : today
  const [view, setView] = useState<View>(() => { const value = stored(VIEW_KEY); return value === 'habits' || value === 'table' || value === 'templates' ? value : 'day' })
  const [templates, setTemplates] = useState<JournalTemplate[] | null>(null)
  const [templatesError, setTemplatesError] = useState('')
  const [templateId, setTemplateId] = useState(() => stored(TEMPLATE_KEY) ?? '')
  const [editing, setEditing] = useState('')
  const [day, setDay] = useState<DaySummary | null>(null)
  const [dayError, setDayError] = useState('')
  const [period, setPeriod] = useState<PeriodSummary | null>(null)
  const [periodError, setPeriodError] = useState('')
  const [revision, setRevision] = useState(0)
  const [calendar, setCalendar] = useState(false)
  const exportRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    let active = true
    system.journalTemplatesList().then(value => { if (active) { setTemplates(value.templates); setTemplatesError('') } },
      () => { if (active) setTemplatesError('Journal templates could not be loaded. Reopen Journal to retry.') })
    return () => { active = false }
  }, [system])
  const template = templates ? templates.find(t => t.id === templateId) ?? defaultTemplate(templates) : undefined
  const cadence: JournalCadence = template?.cadence ?? 'daily'
  const ranged = cadence === 'weekly' || cadence === 'monthly'
  // Habits are daily: its stepper moves one civil day whatever the chosen template.
  const stepBy: JournalCadence = view === 'day' ? cadence : 'daily'

  // Only the Day view reads observations: the day itself, or the week / month it belongs to.
  useEffect(() => {
    if (view !== 'day' || !template || ranged) return
    let active = true
    setDayError('')
    bridge.getDay(date).then(value => { if (active) setDay(value) }, () => { if (active) setDayError('Observed activity is unavailable for this day.') })
    return () => { active = false }
  }, [view, template, ranged, date, bridge])
  useEffect(() => {
    if (view !== 'day' || !ranged) return
    let active = true
    setPeriod(null); setPeriodError('')
    bridge.getPeriod(cadence === 'weekly' ? 'week' : 'month', date).then(value => { if (active) setPeriod(value) },
      () => { if (active) setPeriodError(`Observed activity is unavailable for this ${cadence === 'weekly' ? 'week' : 'month'}.`) })
    return () => { active = false }
  }, [view, ranged, cadence, date, bridge])

  const choose = useCallback((value: string) => { window.location.hash = routeHref('journal', value === todayDate() ? null : value); setCalendar(false) }, [])
  const chooseView = (value: View) => { setView(value); store(VIEW_KEY, value) }
  const chooseTemplate = (id: string) => { setTemplateId(id); store(TEMPLATE_KEY, id) }
  const openEntry = (value: string, id: string) => { chooseTemplate(id); chooseView('day'); choose(value) }
  const nextDisabled = periodStart(stepBy, stepCadenceDate(date, stepBy, 1)) > today
  const onDay = view === 'day'
  const dated = onDay || view === 'habits'
  const unit = stepBy === 'weekly' ? 'week' : stepBy === 'monthly' ? 'month' : 'day'
  const subtitle = dated ? periodTitle(stepBy, date) : view === 'table' ? 'Every entry, with what was observed' : `${templates?.length ?? 0} templates · blocks, properties and defaults`

  return <div className="jr-page">
    <header className="jr-head">
      <div className="jr-head__title">
        <div className="jr-head__titlerow">
          <h1 className="jr-h1">Journal</h1>
          <ToggleGroup type="single" variant="outline" size="sm" className="jr-views" aria-label="Journal view" value={view} onValueChange={value => { if (value) chooseView(value as View) }}>
            {VIEWS.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        <p className="jr-head__date"><span className="tabular-nums">{subtitle}</span></p>
      </div>
      <div className="jr-head__nav">
        {/* Table and Templates keep the stepper's and Export's space (Habits keeps Export's), so the header never moves. */}
        <div className="jr-head__step" aria-hidden={!dated || undefined} inert={!dated}>
          <ButtonGroup aria-label={`Journal ${unit}`}>
            <Button variant="outline" size="icon" aria-label={`Previous ${unit}`} onClick={() => choose(stepCadenceDate(date, stepBy, -1))}><ChevronLeft className="size-4" strokeWidth={1.5} /></Button>
            <Popover open={calendar} onOpenChange={setCalendar}>
              <PopoverTrigger asChild><Button variant="outline" className="jr-date tabular-nums" aria-label={`Choose a calendar day, ${periodTitle('daily', date)}`}><CalendarDays strokeWidth={1.5} aria-hidden="true" />{formatCadenceDate(date, stepBy)}</Button></PopoverTrigger>
              <PopoverContent align="end" className="jr-calendar w-auto p-0"><Calendar mode="single" selected={localDate(date)} defaultMonth={localDate(date)} disabled={{ after: localDate(today) }} weekStartsOn={1} autoFocus onSelect={value => { if (value) choose(isoDate(value)) }} /></PopoverContent>
            </Popover>
            <Button variant="outline" size="icon" aria-label={`Next ${unit}`} disabled={nextDisabled} onClick={() => choose(stepCadenceDate(date, stepBy, 1))}><ChevronRight className="size-4" strokeWidth={1.5} /></Button>
          </ButtonGroup>
          <Button variant="outline" className="jr-today" disabled={isCurrentCadence(date, stepBy, today)} onClick={() => choose(today)}>{cadenceResetLabel(stepBy)}</Button>
          <Button variant="outline" className="jr-export" aria-label="Export .md" aria-hidden={(dated && !onDay) || undefined} inert={dated && !onDay} onClick={() => exportRef.current?.()}><Download strokeWidth={1.5} /><span className="jr-export__label">Export .md</span></Button>
        </div>
      </div>
    </header>

    {templatesError ? <Alert variant="destructive"><AlertDescription>{templatesError}</AlertDescription></Alert>
      : !templates || !template ? <div className="jr-day"><Skeleton className="h-[520px] w-full" /><Skeleton className="h-[520px] w-full" /></div>
      : view === 'day' ? <JournalDayView key={`${template.id}|${periodStart(cadence, date)}`} date={date} template={template} templates={templates} system={system}
          day={day && day.date === date ? day : null} dayError={dayError} period={period} periodError={periodError}
          onTemplate={chooseTemplate} onTemplates={setTemplates} onSaved={() => setRevision(r => r + 1)} exportRef={exportRef} />
      : view === 'habits' ? <JournalHabitsView date={date} today={today} templates={templates} template={template} system={system}
          onTemplates={setTemplates} onSaved={() => setRevision(r => r + 1)} onOpen={openEntry} />
      : view === 'table' ? <JournalTableView system={system} bridge={bridge} templates={templates} today={today} revision={revision} onOpen={openEntry} onTemplates={setTemplates} />
      : <JournalTemplatesView templates={templates} system={system} selected={editing || template.id} onSelect={setEditing} onTemplates={setTemplates} />}
  </div>
}
