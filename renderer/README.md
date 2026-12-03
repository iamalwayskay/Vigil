# Vigil renderer slice

The real trench-flow day board and Plinth stylesheet, adapted for Vigil, with
its controls rebuilt on Facet components (`src/components/ui/`, Tailwind 4 via
`src/theme/facet.css`; see `../DESIGN.md`, 2026-11-13).

## What is here

- `src/theme/plinth.css` — friend's Plinth tokens/components, copied.
- `src/app.css` — friend's reset and Studio field classes, copied.
- `src/board/day/` — adapted friend Day page, formatting, timeline/cards,
  targets, category ring, review cards and evidence.
- `src/bridge.ts` — the only data boundary. It contains no `fetch`, Hono,
  `/api/` route, filesystem or child-process access.
- `src/main.tsx` — production entry; requires `window.vigilRenderer` and shows
  an explicit unavailable state instead of sample data.
- `src/main.dev.tsx` + `src/dev/mockBridge.ts` — isolated development entry with
  an injectable mock. Production never imports either file.

See `ATTRIBUTION.md` and `LICENSES/` for the copied-source notices.

## Expected Electron preload

Electron will expose one frozen object at `window.vigilRenderer`. The shape is
declared as `VigilPreload` in `src/bridge.ts`:

```ts
readDay({ date, fromMs, toMs })        // raw Vigil day projection
navigateDay({ date, direction })       // direction -1 | 0 | 1 → { date }
readEvidence({ date, cardId })         // both displays + OCR/input/dictation
readScreenshot({ date, evidenceId })   // { dataUrl, width, height }
correctReview({ date, cardId, ... })   // rating / card category / window rule
saveTargets({ focusHours, distractionBudgetMinutes })
setZoom({ zoom })                      // 1 | 2 | 4 → { zoom }
exportPng({ date, dataUrl, width, height }) // 1200 × 2048 → { saved }
```

The bridge normalises raw activity rows into the board contract, guarantees a
primary and second-display slot (missing evidence stays visibly missing), and
validates every request and response. A missing preload or method raises
`RendererBridgeError('BRIDGE_UNAVAILABLE')`; it never falls back to fixtures.

## Isolated development

Run the regular Vite entry with the dev HTML:

```sh
npx vite --config renderer/vite.config.ts
# then open http://localhost:5173/index.dev.html
```

The renderer bundles the four installed JetBrains Sans webfont faces and uses
that proportional family for the interface and PNG export. The mock exists only for that isolated
development page and for the renderer tests. Production builds use
`renderer/index.html` and `src/main.tsx` via
`npx vite build --config renderer/vite.config.ts`.
