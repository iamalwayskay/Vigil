/**
 * Production entry for the native Vigil dashboard.
 *
 * The renderer mounts exactly one route and receives all local data through
 * the local Vigil app server (http-bridge.ts), or a preload `window.tw` when
 * one is present. It never embeds a web page or sample data.
 */
import { StrictMode, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import './theme/facet.css'
import './theme/plinth.css'
import './theme/vigil-tokens.css'
import './app.css'
import {
  connectRendererBridge,
  connectShellBridge,
  connectSystemBridge,
  RendererBridgeError,
} from './bridge.ts'
import { AppShell, type AppConnections } from './shell/AppShell.tsx'
import { browserEvents, createHttpTw } from './http-bridge.ts'

declare global {
  interface Window {
    tw?: unknown
  }
}

// The tray opens http://127.0.0.1:5610/#token=… (or #intervention&token=…).
// Keep the token for this tab only, strip it from the address bar and history,
// and trade it once for the HttpOnly session cookie so a plain bookmark works.
function browserBridge(): unknown {
  const params = new URLSearchParams(window.location.hash.slice(1))
  const fresh = params.get('token')
  const intervention = params.has('intervention')
  if (fresh && /^[a-f0-9]{64}$/.test(fresh)) sessionStorage.setItem('vigil-token', fresh)
  if (window.location.hash) history.replaceState(null, '', window.location.pathname + window.location.search)
  const token = sessionStorage.getItem('vigil-token')
  if (token) {
    void fetch('/api/session', { method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-vigil-token': token }, body: 'null' }).catch(() => {})
  }
  const tw = createHttpTw({ token, events: browserEvents }) as Record<string, unknown>
  if (intervention && typeof tw.showIntervention === 'function') {
    window.setTimeout(() => void (tw.showIntervention as () => Promise<unknown>)().catch(() => {}), 500)
  }
  return tw
}

function Unavailable() {
  return (
    <main className="pl-page vigil-unavailable" role="alert">
      <Card>
        <CardHeader><CardTitle>Vigil renderer unavailable</CardTitle></CardHeader>
        <CardContent>
          <p>The local Vigil server did not answer.</p>
          <p className="day-muted">Open Vigil from the tray menu to read local tracking data.</p>
        </CardContent>
      </Card>
    </main>
  )
}

function App() {
  const connections = useMemo<AppConnections | null>(() => {
    try {
      const tw = window.tw ?? browserBridge()
      return {
        bridge: connectRendererBridge(tw),
        shell: connectShellBridge(tw),
        system: connectSystemBridge(tw),
      }
    } catch {
      return null
    }
  }, [])
  if (!connections) return <Unavailable />
  return <AppShell connections={connections} />
}

const root = document.getElementById('root')
if (!root) throw new RendererBridgeError('BRIDGE_UNAVAILABLE', 'Renderer root missing')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
