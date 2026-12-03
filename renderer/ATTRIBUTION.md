# Renderer attribution

The 2026-10-31 visual audit used **Unslop** by Damir Sokolovsky
([@heydamir](https://x.com/heydamir)), licensed under CC BY 4.0.
Reference: <https://heydamir.design/unslop>. Its guidance informed
spacing, type, quiet surfaces and focus states; no Unslop source code or
visual asset was copied into the renderer.

This renderer is adapted from the public **trench-flow** repository:

- Repository: <https://github.com/Yah-shu/trench-flow>
- Pinned commit: [`8390d5d1972653a82828c6b5bf0c7f402f64683f`](https://github.com/Yah-shu/trench-flow/tree/8390d5d1972653a82828c6b5bf0c7f402f64683f)
- Licence: MIT — full text in [`LICENSES/trench-flow-MIT.txt`](LICENSES/trench-flow-MIT.txt)
- Copyright: trench-flow contributors, 2026

The donor checkout was used read-only at that commit. No donor server, Bun
runtime, Hono route, remote, submodule, build output or repository checkout is a
runtime dependency of Vigil.

## Copied or adapted files

| Vigil path | Pinned donor path | Treatment |
| --- | --- | --- |
| `src/theme/plinth.css` | `theme/plinth.css` | Adapted from donor SHA-256 `952a6a36489bfd6903fdda1424d4153556edee8dd97dfb85418aab37ad17e919`: the Plinth components remain, while Vigil supplies one JetBrains Sans family, semantic dark/light tokens and desktop shell overrides. |
| `src/app.css` | `board/app.css` | Adapted from donor SHA-256 `3fdfb72cd3e7d1870c5f4b5a674d0fc33bdec6d0630a64172a2dd45fdb2eb0d1`: Vigil adds the frameless title bar, dock, route layout and desktop field treatment. |
| `src/board/day/day.css` | `board/day/day.css` | Adapted: nested timeline/log scroll areas removed; Vigil additions live in `vigil.css`. Donor SHA-256 `59942308a458d57ec3742225edd9b19d127637a62c9615d43d45c20f87fb4259`. |
| `src/board/day/Day.tsx` | `board/day/Day.tsx` | Adapted: the friend's targets, ring, timeline rows, cards, top apps and device chips are retained; Hono/fetch loading and AI-only panels are replaced by the typed bridge, exact civil-day axis, evidence, review cards and PNG-only summary. Donor SHA-256 `4aa2f86e8b4153640ffe9071a8de78c8af9b2d0705ad8c94bf031456ec886b55`. |
| `src/board/day/format.ts` | `board/day/format.ts` | Adapted: friend formatting/ring/target helpers retained; configurable day-start replaced by DST-correct 00:00–24:00 ticks. Donor SHA-256 `b8482d880eb9275cd8316441fab0544f771e3d8b39d580567add678cf9cb0a3f`. |
| `src/board/day/types.ts` | `board/day/types.ts` | Adapted: friend Day contract retained and extended with Vigil display/OCR/input/dictation evidence and review fields. Donor SHA-256 `fee21d372f393e2e88bab7b57989a6d3d9cddfaee1ab3aa2aa419ff3fc058836`. |
| `vite.config.ts` | `vite.config.ts` | Adapted: same React/Vite build shape, with Vigil's local root and relative asset base. |

`Plinth` includes button, field, card and check styles from
[Uiverse.io](https://uiverse.io) by **uiverse-astronaut**, MIT licensed. The
notice is reproduced in [`LICENSES/Uiverse-MIT.txt`](LICENSES/Uiverse-MIT.txt).

React, React DOM and Lucide are normal npm dependencies, each under its own licence.
They are not copied into this tree. The four JetBrains Sans WOFF2 files are
local, byte-identical copies of the installed workstation faces. Their source,
hashes and rights status are recorded in
[`../docs/THIRD-PARTY.md`](../docs/THIRD-PARTY.md) and
[`LICENSES/JetBrains-Sans-NOTICE.txt`](LICENSES/JetBrains-Sans-NOTICE.txt).

## Vigil-specific code

`src/bridge.ts`, `src/summary-png.ts`, `src/shell/`, `src/system/`,
`src/theme/vigil-tokens.css`, `src/board/day/Evidence.tsx`,
`src/board/day/ReviewCards.tsx`, `src/board/day/vigil.css`, both entry points
and `src/dev/mockBridge.ts` are Vigil work. The PNG composition is adapted from
Vigil's accepted Dayflow export (`ui/components/summary-export.js`), which is
already recorded in `docs/THIRD-PARTY.md`.

## Facet components (2026-11-13)

`src/components/ui/*.tsx` and `src/lib/utils.ts` are copied from the Facet fork
of ObsidianUI, commit `a2db7f55dfdcd920decefe79ddf7147e78781fe0` (upstream
[Atharvsinh-codez/ObsidianUI](https://github.com/Atharvsinh-codez/ObsidianUI)),
MIT, copyright 2026 ObsidianUI. Full text: [`LICENSES/Facet-MIT.txt`](LICENSES/Facet-MIT.txt).
They were installed with `facet add` and then adapted to Vigil's tokens and
density; `../DESIGN.md` ("2026-11-13 — Facet and Kumo component refactor") lists
every local change. `src/theme/facet.css` and the `--v-*-contrast` / `--v-*-text`
tokens are Vigil work. The shell, dock, system pages and day board now compose
these components; their remaining markup is Vigil work.
