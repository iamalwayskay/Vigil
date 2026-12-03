import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { CategorySpec, ModelConfig, ModelDetection, ModelHardware, SystemBridge } from '../bridge'
import { watchModelDownload } from '../system/AttributionSettings'

export const DISMISSED_KEY = 'vigil.onboarding.dismissed.v1'
export function shouldShowOnboarding(configured: boolean | undefined, dismissed: string | null) { return configured === false && dismissed !== '1' }
export function extensionGuidance(os: string) {
  const system = os.toLowerCase()
  return system.includes('mac') || system.includes('darwin') ? 'On macOS, the Safari bundle needs Xcode conversion and Apple signing before it can be enabled in Safari Settings → Extensions.' : system.includes('win') ? 'On Windows, Safari is not supported; use Chrome, Brave, Edge, Firefox or Zen.' : 'On Linux, Safari is not supported; use Chrome, Brave, Edge, Firefox or Zen.'
}
const message = (error: unknown) => error instanceof Error ? error.message : 'Please try again.'

export function OnboardingDialog({ bridge }: { bridge: SystemBridge }) {
  const [config, setConfig] = useState<ModelConfig | null>(null)
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState(1)
  const [hardware, setHardware] = useState<ModelHardware | null>(null)
  const [detection, setDetection] = useState<ModelDetection | null>(null)
  const [categories, setCategories] = useState<CategorySpec[] | null>(null)
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(false)
  const [downloading, setDownloading] = useState(false)
  useEffect(() => {
    let alive = true
    if (localStorage.getItem(DISMISSED_KEY) !== '1') bridge.modelsConfig().then(value => {
      if (!alive || !shouldShowOnboarding(value.configured, localStorage.getItem(DISMISSED_KEY))) return
      setConfig(value); setOpen(true)
      void bridge.modelsHardware().then(v => { if (alive) setHardware(v) }).catch(() => { if (alive) setNotice('Hardware information is unavailable.') })
      void bridge.modelsDetect().then(v => { if (alive) setDetection(v) }).catch(() => { if (alive) setNotice('Model detection is unavailable. Check that Ollama is running.') })
      void bridge.categoriesList().then(v => { if (alive) setCategories(v.categories) }).catch(() => { if (alive) setNotice('Categories could not be loaded.') })
    }).catch(() => {})
    return () => { alive = false }
  }, [bridge])
  useEffect(() => {
    if (!open || !downloading) return
    return watchModelDownload(bridge, value => {
      setNotice(value.detail || (value.progress_pct === null ? 'Downloading…' : `Downloading… ${Math.round(value.progress_pct)}%`))
      if (value.status !== 'downloading') {
        setDownloading(false)
        if (value.status === 'error') setError(value.detail || 'Download failed. Check that Ollama is running.')
        if (value.status === 'done') { setNotice('Download complete. Select the model to continue.'); void bridge.modelsHardware().then(setHardware).catch(() => {}); void bridge.modelsDetect().then(setDetection).catch(() => {}) }
      }
    }, () => { setDownloading(false); setError('Could not check the download. Check that Ollama is running.') })
  }, [bridge, open, downloading])
  useEffect(() => {
    if (!open || step !== 3) return
    let alive = true, timer: ReturnType<typeof setTimeout>
    const check = async () => {
      if (!document.hidden) try { const status = await bridge.getCapture(); if (alive) setConnected(status.available && !!status.sources.find(s => s.kind === 'network' && s.recording)) } catch { if (alive) setConnected(false) }
      if (alive) timer = setTimeout(check, 5000)
    }
    void check()
    return () => { alive = false; clearTimeout(timer) }
  }, [bridge, open, step])
  if (!config || !open) return null
  const patch = (value: Partial<ModelConfig>) => setConfig({ ...config, ...value })
  const dismiss = () => { localStorage.setItem(DISMISSED_KEY, '1'); setOpen(false) }
  const save = async () => {
    setError('')
    if (config.mode === 'local' && !config.vision_model) { setError('Select an installed model first.'); return }
    if (config.mode === 'api' && (!config.api_provider || !config.api_model?.trim() || (!key.trim() && !config.has_api_key && !config.api_key_env) || (config.api_provider === 'openai_compat' && !config.api_url))) { setError('Enter a provider, model and API key. Compatible providers also need a base URL.'); return }
    if (config.mode === 'subscription' && !config.subscription_cli) { setError('Select an installed CLI.'); return }
    setBusy(true)
    try { await bridge.modelsSaveConfig({ ...config, ...(key ? { api_key: key } : {}) }); setKey(''); setStep(2) } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  const next = async () => {
    setError(''); setBusy(true)
    try { if (categories) await bridge.categoriesSave({ categories }); setStep(3) } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  const download = async (model: string) => {
    setBusy(true); setError(''); setNotice('Starting download…')
    try { const result = await bridge.modelsDownload({ provider: 'ollama', model }); if (result.status === 'error') throw new Error(result.detail || 'Download failed.'); setNotice(result.detail || 'Download started.'); if (result.status === 'downloading') setDownloading(true); if (result.status === 'done') { setNotice('Download complete. Select the model to continue.'); setHardware(await bridge.modelsHardware()); setDetection(await bridge.modelsDetect()) } } catch (e) { setNotice(''); setError(`Download failed: ${message(e)}. Check that Ollama is running.`) } finally { setBusy(false) }
  }
  const recommended = hardware?.catalogue.find(m => m.id === hardware.recommended_id)
  const models = hardware?.catalogue.filter(m => m.provider === 'ollama' && m.role === 'vision') ?? []
  return <Dialog open={open} onOpenChange={value => { if (!value) dismiss() }}><DialogContent className="onboarding" showCloseButton={false} onEscapeKeyDown={e => e.preventDefault()} onPointerDownOutside={e => e.preventDefault()}>
    <div className="onboarding__stepper" aria-label={`Step ${step} of 3`}><span data-current={step === 1}>1. Attribution</span><span data-current={step === 2}>2. Categories</span><span data-current={step === 3}>3. Extension</span></div>
    <div className="onboarding__body">
      {step === 1 && <><DialogTitle>How should Vigil classify your activity?</DialogTitle><DialogDescription>Choose how Vigil understands your activity. You can change this later in Settings.</DialogDescription>
        <div className="onboarding__hardware">{hardware ? `${hardware.hardware.os} · ${(hardware.hardware.ram_mb / 1024).toFixed(0)} GB RAM · ${hardware.hardware.gpu_name || 'No GPU detected'}` : 'Checking hardware…'} {recommended && <Badge variant="secondary">Recommended: {recommended.name}</Badge>}</div>
        <ToggleGroup className="onboarding__modes" type="single" value={config.mode} onValueChange={v => { if (v) patch({ mode: v as ModelConfig['mode'], ...(v === 'api' && !config.api_provider ? { api_provider: 'openai' } : {}) }) }} aria-label="Classification method">
          <ToggleGroupItem value="local">Local AI (Ollama)</ToggleGroupItem><ToggleGroupItem value="api">API key</ToggleGroupItem><ToggleGroupItem value="subscription">Installed CLI</ToggleGroupItem><ToggleGroupItem value="rules_only">Rules only (no AI)</ToggleGroupItem>
        </ToggleGroup>
        {config.mode === 'local' && <div className="onboarding__list"><p>Local models</p>{models.map(m => { const name = m.pull_id ?? m.id; const installed = m.installed || !!detection?.models.find(d => d.name === name); return <div className="onboarding__row" key={m.id}><div><strong>{m.name}</strong><small>{m.size_gb} GB {m.id === hardware?.recommended_id ? '· Recommended' : ''}</small></div><Button size="sm" variant="outline" disabled={busy || downloading} onClick={() => installed ? patch({ vision_model: name, vision_url: detection?.models.find(d => d.name === name)?.endpoint ?? 'http://127.0.0.1:11434' }) : void download(name)}>{installed ? config.vision_model === name ? 'Selected' : 'Select' : 'Download'}</Button></div> })}{detection?.models.filter(m => m.provider === 'ollama' && m.vision_capable && !models.some(c => c.pull_id === m.name)).map(m => <div className="onboarding__row" key={m.name}><strong>{m.name}</strong><Button size="sm" variant="outline" onClick={() => patch({ vision_model: m.name, vision_url: m.endpoint })}>{config.vision_model === m.name ? 'Selected' : 'Select'}</Button></div>)}</div>}
        {config.mode === 'api' && <div className="onboarding__fields"><label>Provider<Select value={config.api_provider ?? 'openai'} onValueChange={v => { patch({ api_provider: v as ModelConfig['api_provider'], api_url: null, has_api_key: false, api_key_env: null }); setKey('') }}><SelectTrigger aria-label="Provider"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="openai">OpenAI</SelectItem><SelectItem value="anthropic">Anthropic</SelectItem><SelectItem value="gemini">Gemini</SelectItem><SelectItem value="openai_compat">OpenAI-compatible</SelectItem></SelectContent></Select></label><label>Model<Input value={config.api_model ?? ''} onChange={e => patch({ api_model: e.target.value || null })} /></label><label>API key<Input type="password" value={key} onChange={e => setKey(e.target.value)} autoComplete="off" /></label>{config.api_provider === 'openai_compat' && <label>Base URL<Input type="url" value={config.api_url ?? ''} onChange={e => patch({ api_url: e.target.value || null })} /></label>}</div>}
        {config.mode === 'subscription' && <div className="onboarding__list">{(detection?.subscription_clis ?? []).map(cli => <div className="onboarding__row" key={cli.id}><span>{cli.id} · {cli.installed ? 'Installed' : 'Not detected'}</span><Button size="sm" variant="outline" disabled={!cli.installed} onClick={() => patch({ subscription_cli: cli.id })}>{config.subscription_cli === cli.id ? 'Selected' : 'Select'}</Button></div>)}{!detection?.subscription_clis?.length && <p>No installed CLIs detected.</p>}</div>}
        {config.mode === 'rules_only' && <p className="onboarding__hint">Vigil will classify activity using rules without an AI model.</p>}
      </>}
      {step === 2 && <><DialogTitle>Categories & daily targets</DialogTitle><DialogDescription>Adjust daily targets in minutes, or continue with the defaults.</DialogDescription><div className="onboarding__list">{categories?.map((c, i) => <div className="onboarding__row" key={c.id}><div><strong><span className={`onboarding__dot onboarding__dot--${c.color}`} />{c.name}</strong><small>{c.kind[0].toUpperCase() + c.kind.slice(1)}</small></div><label className="onboarding__target"><span className="sr-only">{c.name} daily target in minutes</span><Input type="number" min="0" max="1440" value={c.daily_target_minutes ?? ''} placeholder="None" onChange={e => setCategories(categories.map((item, n) => n === i ? { ...item, daily_target_minutes: e.target.value === '' ? null : Number(e.target.value) } : item))} /> min</label></div>)}{!categories && <p>Categories unavailable. Continue to use the current settings.</p>}</div></>}
      {step === 3 && <><DialogTitle>Connect your browser</DialogTitle><DialogDescription>Optional · Add the extension to include browser activity.</DialogDescription><div className="onboarding__instructions"><p><strong>Chrome, Brave & Edge</strong><br />Open Extensions, enable developer mode, and load the built extension/dist/chromium folder.</p><p><strong>Firefox & Zen</strong><br />Open the browser’s add-ons debugging page and load extension/dist/firefox/manifest.json as a temporary add-on.</p><p><strong>Safari</strong><br />{extensionGuidance(hardware?.hardware.os ?? '')}</p><Badge variant="secondary">{connected ? 'Connected' : 'Waiting for extension'}</Badge></div></>}
      {notice && step === 1 && <p className="onboarding__hint" role="status">{notice}</p>}{error && <p className="onboarding__error" role="alert">{error}</p>}
    </div>
    <div className="onboarding__footer"><Button variant="ghost" onClick={dismiss}>Skip for now</Button><div>{step > 1 && <Button variant="outline" disabled={busy} onClick={() => { setError(''); setStep(step - 1) }}>Back</Button>}{step === 1 ? <Button disabled={busy} onClick={() => void save()}>{busy ? 'Working…' : 'Save & continue'}</Button> : step === 2 ? <Button disabled={busy} onClick={() => void next()}>Continue</Button> : <Button onClick={dismiss}>Finish setup</Button>}</div></div>
  </DialogContent></Dialog>
}
