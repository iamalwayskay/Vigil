/**
 * Isolated development entry. This is the only file allowed to inject fixtures;
 * production `main.tsx` cannot reach it. It mounts the production frame with
 * mock bridges; `?state=` picks the scenario (see `dev/mockBridge.ts`).
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './theme/facet.css'
import './theme/plinth.css'
import './theme/vigil-tokens.css'
import './app.css'
import { createFixtureBridge, createFixtureShell, createFixtureSystem, fixtureScenario } from './dev/mockBridge.ts'
import { AppShell } from './shell/AppShell.tsx'

const root = document.getElementById('root')
if (!root) throw new Error('Renderer root missing')
const scenario = fixtureScenario(window.location.search)
createRoot(root).render(
  <StrictMode>
    <AppShell sample connections={{
      bridge: createFixtureBridge(scenario),
      shell: createFixtureShell(scenario),
      system: createFixtureSystem(scenario),
    }} />
  </StrictMode>,
)
