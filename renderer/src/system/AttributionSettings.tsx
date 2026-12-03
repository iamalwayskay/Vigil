import { useCategories } from '../board/categories'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { SettingsCard } from './settings-ui.tsx'
import type { CatalogueModel, ModelConfig, ModelDetection, ModelDownload, ModelHardware, SystemBridge, TaggingRule } from '../bridge.ts'

const MODES = [
  ['rules_only', 'Rules only', 'Instant · No AI memory'],
  ['local', 'Local AI', 'Private on this machine'],
  ['api', 'API key', 'Connect a provider'],
  ['subscription', 'Subscription', 'Use an installed assistant'],
] as const
const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' }
const FIT: Record<CatalogueModel['fit'], string> = {
  recommended: 'Recommended', good: 'Good', tight: 'Tight', limited: 'Tight', too_large: 'Too large', unsupported: 'Too large',
}
const IDLE_DOWNLOAD: ModelDownload = { status: 'idle', model: null, progress_pct: null, detail: null }

function Choice({ label, value, options, onChange }: { label: string; value: string; options: readonly (readonly string[])[]; onChange(value: string): void }) {
  return <Field><FieldLabel>{label}</FieldLabel><Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(([id, title]) => <SelectItem key={id} value={id!}>{title}</SelectItem>)}</SelectContent>
  </Select></Field>
}
/** A titled group inside a card: a heading and its content, no box of its own. */
function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return <section className="attribution-section"><div className="attribution-section__head"><h3>{title}</h3>{aside}</div>{children}</section>
}

/** One request at a time, only during an active download and while visible. */
export function watchModelDownload(bridge: Pick<SystemBridge, 'modelsDownloadStatus'>, onStatus: (value: ModelDownload) => void, onError: () => void, page = document) {
  let stopped = false
  let busy = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const poll = async () => {
    if (stopped || busy || page.hidden) return
    busy = true
    try {
      const value = await bridge.modelsDownloadStatus()
      if (stopped) return
      onStatus(value)
      if (value.status !== 'downloading') { stopped = true; return }
    } catch {
      if (!stopped) onError()
      stopped = true
    } finally {
      busy = false
      if (!stopped && !page.hidden) timer = setTimeout(() => void poll(), 1500)
    }
  }
  const visibility = () => { clearTimeout(timer); if (!page.hidden) void poll() }
  page.addEventListener('visibilitychange', visibility)
  if (!page.hidden) timer = setTimeout(() => void poll(), 1500)
  return () => { stopped = true; clearTimeout(timer); page.removeEventListener('visibilitychange', visibility) }
}

export function AttributionSettings({ bridge }: { bridge: SystemBridge }) {
  const { categories } = useCategories()
  const CATEGORIES = [...categories.map(c => [c.id, c.name]), ['unclassified', 'Unclassified']]

  const [config, setConfig] = useState<ModelConfig | null>(null)
  const [rules, setRules] = useState<TaggingRule[]>([])
  const [hardware, setHardware] = useState<ModelHardware | null>(null)
  const [detection, setDetection] = useState<ModelDetection | null>(null)
  const [download, setDownload] = useState<ModelDownload>(IDLE_DOWNLOAD)
  const [apiKey, setApiKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [rulesDirty, setRulesDirty] = useState(false)
  const [matchKind, setMatchKind] = useState('match_app')
  const [matchValue, setMatchValue] = useState('')
  const [category, setCategory] = useState(categories[0]?.id ?? 'unclassified')
  useEffect(() => { if (!CATEGORIES.some(([id]) => id === category)) setCategory(categories[0]?.id ?? 'unclassified') }, [categories, category])
  const mounted = useRef(false)
  const loadingRef = useRef(false)
  const discoveryPending = useRef(false)
  const discoveryBusy = useRef(false)
  const errorRef = useRef<HTMLDivElement>(null)

  const discover = useCallback(async () => {
    if (document.hidden) { discoveryPending.current = true; return }
    if (discoveryBusy.current) return
    discoveryBusy.current = true; discoveryPending.current = false
    const [hw, detected] = await Promise.allSettled([bridge.modelsHardware(), bridge.modelsDetect()])
    discoveryBusy.current = false
    if (!mounted.current) return
    setHardware(hw.status === 'fulfilled' ? hw.value : null)
    setDetection(detected.status === 'fulfilled' ? detected.value : null)
  }, [bridge])
  const load = useCallback(async () => {
    if (loadingRef.current || document.hidden) return
    loadingRef.current = true
    setLoading(true); setError(null)
    try {
      const [saved, savedRules, status] = await Promise.all([bridge.modelsConfig(), bridge.rulesList(), bridge.modelsDownloadStatus()])
      if (!mounted.current) return
      setConfig(saved); setRules(savedRules); setDownload(status); setRulesDirty(false)
      await discover()
    } catch { if (mounted.current) setError('Attribution settings could not be loaded. Try again.') }
    finally { loadingRef.current = false; if (mounted.current) setLoading(false) }
  }, [bridge, discover])
  useEffect(() => {
    mounted.current = true
    void load()
    const visible = () => { if (!document.hidden && !loadingRef.current) void load() }
    // Initial loading waits for a visible tab; subsequent visibility changes must not overwrite edits.
    const initial = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', initial); visible() } }
    if (document.hidden) document.addEventListener('visibilitychange', initial)
    return () => { mounted.current = false; document.removeEventListener('visibilitychange', initial) }
  }, [load])
  useEffect(() => {
    const visible = () => { if (!document.hidden && discoveryPending.current) void discover() }
    document.addEventListener('visibilitychange', visible)
    return () => document.removeEventListener('visibilitychange', visible)
  }, [discover])
  useEffect(() => {
    if (download.status !== 'downloading') return
    return watchModelDownload(bridge, value => {
      setDownload(value)
      if (value.status === 'done') void discover()
    }, () => { setDownload(current => ({ ...current, status: 'error', detail: null })); setError('Download status is unavailable. Check again before retrying.') })
  }, [bridge, discover, download.status])
  const patch = (value: Partial<ModelConfig>) => { setConfig(current => current ? { ...current, ...value } : current); setNotice('Unsaved changes'); setError(null) }
  const fail = (text: string) => { setError(text); requestAnimationFrame(() => errorRef.current?.focus()) }
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!config || busy) return
    if (config.mode === 'api' && (!config.api_provider || !config.api_model?.trim() || (!apiKey.trim() && !config.has_api_key && !config.api_key_env))) {
      fail('Choose a provider and model, and enter an API key.'); return
    }
    if (config.mode === 'api' && config.api_provider === 'openai_compat' && !config.api_url) { fail('Enter the base URL for your provider.'); return }
    if (config.mode === 'local' && !config.vision_model) { fail('Select an installed local model first.'); return }
    if (config.mode === 'subscription' && !config.subscription_cli) { fail('Select an installed assistant first.'); return }
    if (config.ocr_engine === 'command' && !config.ocr_command[0]?.trim()) { fail('Enter the text recognition command.'); return }
    setBusy(true); setError(null); setNotice('')
    let settingsSaved = false
    try {
      const saved = await bridge.modelsSaveConfig({ ...config, ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}) })
      if (!mounted.current) return
      setConfig(saved); setApiKey(''); settingsSaved = true
      if (rulesDirty) {
        const savedRules = await bridge.rulesSave(rules)
        if (!mounted.current) return
        setRules(savedRules); setRulesDirty(false)
      }
      setNotice('Saved')
    } catch { if (mounted.current) fail(settingsSaved ? 'Settings saved, but rules could not be saved. Try Save changes again.' : 'Settings could not be saved. Check the fields and try again.') }
    finally { if (mounted.current) setBusy(false) }
  }
  const startDownload = async (model: CatalogueModel) => {
    if (!model.pull_id || model.provider !== 'ollama' || downloadBusy || download.status === 'downloading') return
    setDownloadBusy(true); setError(null)
    try {
      const status = await bridge.modelsDownload({ provider: 'ollama', model: model.pull_id })
      if (!mounted.current) return
      setDownload(status)
      if (status.status === 'done') await discover()
    } catch { if (mounted.current) setError('Download could not start. Check that your local model service is running.') }
    finally { if (mounted.current) setDownloadBusy(false) }
  }
  const addRule = () => {
    if (!matchValue.trim()) { fail('Enter an app, website domain or title to match.'); return }
    if (rules.length >= 1000) { fail('The rule limit has been reached. Remove a custom rule first.'); return }
    setRules(current => [...current, { priority: 100, [matchKind]: matchValue.trim(), category: [category], source: 'user' }])
    setMatchValue(''); setRulesDirty(true); setNotice('Unsaved changes'); setError(null)
  }
  if (loading) return <SettingsCard title="Attribution engine"><p className="settings-muted" role="status">Loading attribution settings…</p></SettingsCard>
  if (!config) return <SettingsCard title="Attribution engine"><Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert><Button variant="outline" className="justify-self-start" onClick={() => void load()}>Try again</Button></SettingsCard>
  const mode = MODES.some(([id]) => id === config.mode) ? config.mode : 'local'
  const hw = hardware?.hardware
  const extraModels = detection?.models.filter(model => !hardware?.catalogue.some(item => item.pull_id === model.name)) ?? []
  const selected = (name: string) => config.vision_model === name
  const hwSummary = hw ? `${hw.cpu_cores} cores · ${Math.round(hw.ram_mb / 1024)} GB RAM${hw.gpu_name ? ` · ${hw.gpu_name}${hw.vram_mb ? ` (${Math.round(hw.vram_mb / 1024)} GB VRAM)` : ''}` : ''}` : 'Hardware information is unavailable'
  const modeName = MODES.find(([id]) => id === mode)?.[1] ?? 'Local AI'
  return <form className="attribution-settings" aria-label="Attribution settings" onSubmit={save}>
      <fieldset disabled={busy} className="attribution-fields"><legend className="sr-only">Classification preferences</legend>
        <SettingsCard title="Attribution engine" aside={<span className="settings-muted">{modeName}</span>}>
        <ToggleGroup type="single" value={mode} onValueChange={value => { if (value) patch({ mode: value as ModelConfig['mode'] }) }} className="attribution-modes" aria-label="Classification method">
          {MODES.map(([id, name, detail]) => <ToggleGroupItem key={id} value={id}><strong>{name}</strong><span>{detail}</span></ToggleGroupItem>)}
        </ToggleGroup>
        {config.mode === 'rules_only' && <p className="settings-muted">Tagging rules only, no AI model runs</p>}
        {mode === 'local' && <Section title="Local models" aside={<span className="settings-muted tabular-nums">{hwSummary}</span>}>
          {config.vision_model && <p className="settings-muted">Selected <span className="settings-strong">{config.vision_model}</span></p>}
          {!['rules_only', 'local', 'api', 'subscription'].includes(config.mode) && <p className="settings-muted">Your existing connection is kept until you select a model or change method</p>}
          {!hardware && <Button variant="secondary" onClick={() => void discover()}>Check local models</Button>}
          <div className="attribution-models">{hardware?.catalogue.map(model => <article className="attribution-model" key={model.id}>
            <div className="attribution-model__copy"><strong>{model.name}</strong><span>{model.summary}</span><span>{model.role === 'vision' ? 'Screen understanding' : model.role === 'ocr' ? 'Text recognition' : 'Quick classification'} · {model.size_gb} GB</span></div>
            <div className="attribution-badges"><Badge variant={model.fit === 'too_large' || model.fit === 'unsupported' ? 'warning' : 'secondary'}>{model.id === hardware?.recommended_id ? 'Recommended' : FIT[model.fit]}</Badge>{model.installed && <Badge variant="secondary">Installed</Badge>}</div>
            {model.installed && model.role === 'vision' && model.provider === 'ollama' ? <Button variant="secondary" aria-label={`Select ${model.name}`} onClick={() => patch({ mode: 'local', vision_model: model.pull_id ?? model.id, vision_url: detection?.models.find(item => item.name === model.pull_id)?.endpoint ?? 'http://127.0.0.1:11434' })}>{selected(model.pull_id ?? model.id) ? 'Selected' : 'Select'}</Button>
              : model.installed && model.role === 'ocr' && model.provider === 'native' && /tesseract/i.test(model.id) ? <Button variant="secondary" aria-label={`Select ${model.name}`} onClick={() => patch({ ocr_engine: 'tesseract' })}>{config.ocr_engine === 'tesseract' ? 'Selected' : 'Select'}</Button>
              : !model.installed && model.provider === 'ollama' ? <Button variant="secondary" disabled={downloadBusy || download.status === 'downloading' || model.fit === 'too_large' || model.fit === 'unsupported'} aria-label={`Download ${model.name}`} onClick={() => void startDownload(model)}>Download</Button>
              : <span className="settings-muted">{model.role === 'ocr' ? 'Use text recognition below' : model.role === 'decider' ? 'Use fast decider below' : 'Managed locally'}</span>}
          </article>)}</div>
          {hardware?.catalogue.length === 0 && <p className="settings-muted">No models are available in the catalogue.</p>}
          {extraModels.length > 0 && <div className="attribution-models"><h4>Also installed</h4>{extraModels.map(model => <article className="attribution-model" key={`${model.endpoint}-${model.name}`}><div className="attribution-model__copy"><strong>{model.name}</strong><span>{model.vision_capable ? 'Screen understanding' : model.ocr_capable ? 'Text recognition' : 'Text model'}</span></div><Badge variant="secondary">Installed</Badge><Button variant="secondary" disabled={!model.vision_capable} aria-label={`Select ${model.name}`} onClick={() => patch({ mode: 'local', vision_model: model.name, vision_url: model.endpoint })}>{selected(model.name) ? 'Selected' : 'Select'}</Button></article>)}</div>}
          {!detection && <p className="settings-muted">Installed model detection is unavailable.</p>}
          {download.status !== 'idle' && <div role="status" className="settings-muted">{download.status === 'downloading' ? `Downloading ${download.model ?? 'model'}${download.progress_pct === null ? '' : ` · ${Math.round(download.progress_pct)}%`}` : download.status === 'done' ? 'Download complete. Select the model to use it.' : 'Download failed. Check your local model service and retry.'}</div>}
        </Section>}
        {mode === 'api' && <Section title="API connection"><div className="attribution-grid">
          <Choice label="Provider" value={config.api_provider ?? ''} options={[["openai", "OpenAI"], ["anthropic", "Anthropic"], ["gemini", "Gemini"], ["openai_compat", "OpenAI-compatible"]]} onChange={value => { patch({ api_provider: value as ModelConfig['api_provider'], api_url: null, has_api_key: false, api_key_env: null }); setApiKey('') }} />
          <Field><FieldLabel htmlFor="api-model">Model</FieldLabel><Input id="api-model" value={config.api_model ?? ''} maxLength={512} onChange={event => patch({ api_model: event.target.value })} /></Field>
          <Field><FieldLabel htmlFor="api-url">Base URL {config.api_provider === 'openai_compat' ? '' : '(optional)'}</FieldLabel><Input id="api-url" type="url" value={config.api_url ?? ''} maxLength={2048} placeholder="https://api.example.com/v1" onChange={event => patch({ api_url: event.target.value || null, has_api_key: false, api_key_env: null })} /></Field>
          <Field><FieldLabel htmlFor="api-key">API key {config.has_api_key && <Badge variant="secondary">Saved</Badge>}</FieldLabel><Input id="api-key" type="password" autoComplete="new-password" value={apiKey} maxLength={8192} placeholder={config.has_api_key ? 'Leave blank to keep saved key' : 'Paste API key'} onChange={event => { setApiKey(event.target.value); setNotice('Unsaved changes') }} /></Field>
        </div><p className="settings-muted">Evidence is sent to your chosen provider when classification runs</p></Section>}
        {mode === 'subscription' && <Section title="Installed assistants">
          <ToggleGroup type="single" value={config.subscription_cli ?? ''} className="attribution-assistants" aria-label="Subscription assistant" onValueChange={value => { if (value) patch({ subscription_cli: value as ModelConfig['subscription_cli'] }) }}>
            {(['claude', 'codex', 'gemini'] as const).map(id => { const cli = detection?.subscription_clis?.find(item => item.id === id); return <ToggleGroupItem key={id} value={id} disabled={!cli?.installed}><strong>{CLI_NAMES[id]}</strong><span>{cli?.installed ? 'Installed' : detection?.subscription_clis ? 'Not installed' : 'Detection unavailable'}</span></ToggleGroupItem> })}
          </ToggleGroup><p className="settings-muted">Sign in through the assistant itself before using it here</p>
        </Section>}
        </SettingsCard>
        <SettingsCard title="OCR, schedule & prompt"><div className="attribution-grid attribution-grid--schedule">
          <Choice label="Text recognition (OCR)" value={config.ocr_engine} options={[["auto", "Auto"], ["tesseract", "Tesseract (local)"], ["command", "Custom command"], ["none", "Off"]]} onChange={value => patch({ ocr_engine: value as ModelConfig['ocr_engine'] })} />
          <Choice label="Run every" value={String(config.schedule.interval_minutes)} options={[...[5, 15, 30, 60, 1440].includes(config.schedule.interval_minutes) ? [] : [[String(config.schedule.interval_minutes), `${config.schedule.interval_minutes} minutes`]], ["5", "5 minutes"], ["15", "15 minutes"], ["30", "30 minutes"], ["60", "60 minutes"], ["1440", "Daily"]]} onChange={value => patch({ schedule: { ...config.schedule, interval_minutes: Number(value) } })} />
          <Field orientation="horizontal"><Switch id="fast-decider" checked={config.quick_decider_enabled} onCheckedChange={checked => patch({ quick_decider_enabled: checked })} /><FieldLabel htmlFor="fast-decider">Fast local decider</FieldLabel></Field>
          <Field orientation="horizontal"><Switch id="idle-only" checked={config.schedule.idle_only} onCheckedChange={checked => patch({ schedule: { ...config.schedule, idle_only: checked } })} /><FieldLabel htmlFor="idle-only">Only when idle</FieldLabel></Field>
          {config.quick_decider_enabled && <Field><FieldLabel htmlFor="decider-url">Local decider URL (optional)</FieldLabel><Input id="decider-url" type="url" placeholder={detection?.decision_router_url ?? 'http://127.0.0.1:8080'} maxLength={2048} value={config.decider_url ?? ''} onChange={event => patch({ decider_url: event.target.value || null })} /></Field>}
        </div>
          {config.ocr_engine === 'command' && <Field><FieldLabel htmlFor="ocr-command">Text recognition command (one argument per line)</FieldLabel><Textarea id="ocr-command" value={config.ocr_command.join('\n')} onChange={event => patch({ ocr_command: event.target.value.split('\n') })} /></Field>}
          <p className="settings-muted">Quiet hours <span className="settings-strong tabular-nums">{config.schedule.quiet_hours ? `${String(config.schedule.quiet_hours.start_hour).padStart(2, '0')}:00–${String(config.schedule.quiet_hours.end_hour).padStart(2, '0')}:00` : 'None'}</span></p>
          <Collapsible className="attribution-prompt"><CollapsibleTrigger asChild><Button variant="outline" size="sm" className="attribution-prompt-toggle">Edit attribution prompt</Button></CollapsibleTrigger><CollapsibleContent><Field><FieldLabel htmlFor="attribution-prompt">Attribution prompt</FieldLabel><Textarea id="attribution-prompt" rows={6} maxLength={32768} value={config.prompt_template ?? ''} placeholder="Leave blank to use the default prompt" onChange={event => patch({ prompt_template: event.target.value || null })} /></Field></CollapsibleContent></Collapsible>
        </SettingsCard>
        <SettingsCard title="Tagging rules" aside={<span className="settings-muted tabular-nums">{rules.length} {rules.length === 1 ? 'rule' : 'rules'}</span>}>
          {rules.length ? <ul className="attribution-rules">{rules.map((rule, index) => <li key={rule.id ?? `new-${index}`}><div><strong>{[rule.match_app && `App: ${rule.match_app}`, rule.match_domain && `Website: ${rule.match_domain}`, rule.match_title && `Title: ${rule.match_title}`].filter(Boolean).join(' · ') || 'All activity'}</strong><span>{rule.category.map(part => CATEGORIES.find(([id]) => id === part)?.[1] ?? part).join(' / ')}</span></div><Badge variant="secondary">{rule.source === 'learned' ? 'Learned' : rule.source === 'builtin' ? 'Built in' : 'Custom'}</Badge>{(!rule.source || rule.source === 'user') && <Button variant="ghost" aria-label={`Remove rule ${index + 1}`} onClick={() => { setRules(current => current.filter((_, i) => i !== index)); setRulesDirty(true); setNotice('Unsaved changes') }}>Remove</Button>}</li>)}</ul> : <p className="settings-muted">No tagging rules yet</p>}
          <div className="attribution-rule-form"><Choice label="Match" value={matchKind} options={[["match_app", "App"], ["match_domain", "Website domain"], ["match_title", "Title contains"]]} onChange={setMatchKind} /><Field><FieldLabel htmlFor="rule-match">Contains</FieldLabel><Input id="rule-match" value={matchValue} maxLength={4096} onChange={event => setMatchValue(event.target.value)} /></Field><Choice label="Category" value={category} options={CATEGORIES} onChange={setCategory} /><Button variant="outline" onClick={addRule}>Add rule</Button></div>
        </SettingsCard>
      </fieldset>
      {/* One save for the three cards above; it stays in view at the bottom while any of them is on screen. */}
      <div className="attribution-save">
        {error && <div ref={errorRef} tabIndex={-1} className="attribution-save__error"><Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert></div>}
        <span role="status" className="settings-muted">{notice || 'Engine, schedule and rules'}</span>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</Button>
      </div>
    </form>
}
