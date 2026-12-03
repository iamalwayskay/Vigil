/**
 * The browser implementation of the preload API (`window.tw`), over the local
 * Vigil app server: POST /api/<channel> JSON and one Server-Sent Events
 * stream. bridge.ts validates every answer exactly as it did for Electron.
 */
import { CHANNELS, channelPath } from '../../shared/app-channels.mjs'

type Listener = (value: unknown) => void
export interface DownloadFile { name: string; type: string; bytes: Uint8Array }
export interface HttpTwOptions {
  token: string | null
  fetch?: typeof fetch
  /** Subscribe to server events; returns an unsubscribe. */
  events?: (onEvent: (event: string, data: unknown) => void) => () => void
  download?: (file: DownloadFile) => void
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function decode(base64: string): Uint8Array {
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return bytes
}

export function browserDownload(file: DownloadFile): void {
  const url = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.type }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** One EventSource while the tab is visible; closed while hidden so an idle tab lets the server exit. */
export function browserEvents(onEvent: (event: string, data: unknown) => void): () => void {
  let source: EventSource | null = null
  const names = ['tw:state', 'tw:capture', 'tw:intervention']
  const open = () => {
    if (source || document.hidden) return
    source = new EventSource('/api/events', { withCredentials: true })
    for (const name of names) {
      source.addEventListener(name, event => {
        try { onEvent(name, JSON.parse((event as MessageEvent).data)) } catch { /* ignore a malformed frame */ }
      })
    }
  }
  const close = () => { source?.close(); source = null }
  const visibility = () => (document.hidden ? close() : open())
  document.addEventListener('visibilitychange', visibility)
  open()
  return () => { document.removeEventListener('visibilitychange', visibility); close() }
}

export function createHttpTw(options: HttpTwOptions): Record<string, unknown> {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init))
  const download = options.download ?? browserDownload
  const listeners = new Map<string, Set<Listener>>()
  let unsubscribe: (() => void) | null = null
  const subscribe = (event: string, listener: Listener) => {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event)!.add(listener)
    if (!unsubscribe && options.events) {
      unsubscribe = options.events((name, data) => { for (const l of listeners.get(name) ?? []) l(data) })
    }
    return () => {
      listeners.get(event)?.delete(listener)
      if ([...listeners.values()].every(set => set.size === 0)) { unsubscribe?.(); unsubscribe = null }
    }
  }
  const call = async (channel: string, body: unknown) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (options.token) headers['x-vigil-token'] = options.token
    const response = await doFetch(channelPath(channel), {
      method: 'POST', headers, credentials: 'same-origin', body: JSON.stringify(body ?? null),
    })
    if (!response.ok) throw new Error(`Vigil server answered ${response.status}`)
    const answer: unknown = await response.json()
    if (!isObject(answer)) throw new Error('Vigil server answer is malformed')
    if (answer.ok !== true) throw new Error(typeof answer.error === 'string' ? answer.error : 'Vigil server request failed')
    const value = answer.value
    if (isObject(value) && isObject(value.download)) {
      const file = value.download
      if (typeof file.name !== 'string' || typeof file.type !== 'string' || typeof file.base64 !== 'string') {
        throw new Error('Vigil download is malformed')
      }
      download({ name: file.name, type: file.type, bytes: decode(file.base64) })
      return { saved: true }
    }
    return value
  }
  const tw: Record<string, unknown> = {}
  // Includes model settings, downloads and tagging rules; CHANNELS is the sole route map.
  for (const [method, [channel, shape]] of Object.entries(CHANNELS) as [string, [string, (...args: unknown[]) => unknown]][]) {
    tw[method] = (...args: unknown[]) => call(channel, shape(...args))
  }
  tw.onIntervention = (listener: Listener) => subscribe('tw:intervention', listener)
  tw.onState = (listener: Listener) => subscribe('tw:state', listener)
  tw.onTracking = (listener: Listener) => subscribe('tw:capture', listener)
  tw.onCapture = (listener: Listener) => subscribe('tw:capture', listener)
  return Object.freeze(tw)
}
