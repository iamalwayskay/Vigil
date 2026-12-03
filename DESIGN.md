# DESIGN

Vigil is a private desktop instrument for one person. It observes a full day,
explains the evidence, and gives direct control of focus, capture and local
classification. It must feel like one fast KDE application, never a web page in
a frame.

## Visual direction

- Product: personal activity evidence and focus controls on a Linux workstation.
- Character: quiet, exact, vigilant.
- World: a night watch instrument panel, with neutral graphite surfaces.
- Moments: the daily category ring and the evidence timeline carry the colour.
- Signature: the small live tracker status dot, always backed by service state.

The 2026-10-31 Unslop pass removed inherited raised-button and thick-card
ornament from the desktop surfaces. It retained trench-flow's board structure,
Vigil's cobalt/coral semantics, JetBrains Sans and the existing routes. Small
timeline labels and review values were enlarged. The isolated development entry
now previews the same dark shell as production for visual checks.

## Product structure

The application is one browser dashboard under a single 56 px top dock (current
contract: "2026-12-03 — Top dock, Fibonacci radii, Dayflow-style Overview" at the
end). The browser owns its window controls. The dock has four spaces: Overview,
Timeline, Journal and Settings. Focus is still a space (#/focus, Targets inside it)
reached from Settings, not from the dock. Review lives inside Timeline; Tracking,
Attribution & Categories, Privacy & Data and Health inside Settings. Legacy hashes
resolve to their matching space and tab.

Overview is the default route. Its persisted Classic, Control center and
Minimal templates are built from the nine-widget registry. The daily chronology
belongs on Timeline; reflections belong in Journal. See “Five spaces and modular
Overview” below for the current component map and task contract.

## Design-token contract

The CSS system has three layers. Components never use primitive colors or raw
spacing values.

1. Primitive tokens define the graphite, cobalt, cyan, coral and neutral
   scales; a 4 px spacing scale; JetBrains Sans type sizes; radii; borders; durations.
2. Semantic tokens assign canvas, surface, text, focus, success, warning and
   distraction meanings. Light and dark themes change only this layer.
3. Component tokens define the title bar, dock, navigation item, panel, button,
   field, badge, timeline row and screenshot strip.

The system colour scheme is the default; a saved explicit theme overrides it.
Both light and dark themes use the same semantic tokens.

## Visual direction

- JetBrains Sans is the only type family in the application and exported image.
- Graphite surfaces create depth through tone and one-pixel boundaries, not
  large shadows, bevels, stacked cards or decorative gradients.
- Cobalt marks focus and selection. Cyan marks communication. Coral marks
  distraction or destructive action. Status never depends on color alone.
- The falcon-V icon is the one expressive brand element. The rest is quiet and
  precise, like a night-watch instrument.
- Panels follow the information hierarchy. Do not chop every metric into an
  identical rounded card.

## Layout and density

- Top dock: 56 px, four spaces centred, no side menu. At 650 px and below the
  same four links are a fixed bottom dock (icon over label).
- Every page sits in one centred column, at most 1280 px wide, with 32 px side
  padding (16 px on a phone).
- Overview uses a 12-column widget grid, with an optional 8/4 main-and-rail layout.
  The ring is optional; pinned metrics and rhythm lead by default.
- Timeline is a 24-hour ribbon over a list | detail workspace (feed left, sticky
  inspector right); see “2026-12-03 — Timeline master-detail”.
- Content becomes one column below 1024 px. No route gains an inner page scrollbar beside the window scrollbar.

## Components and states

Every interactive component specifies default, hover, focus, active, disabled,
loading and error states. Focus rings are two pixels with a two-pixel offset.
Buttons are 32, 40 or 48 px high. Fields are 40 px by default. Tables use 40 px
compact rows. Copy uses sentence case and names the action it performs.

Loading keeps the page frame stable. Empty states say what evidence is missing.
Unavailable services are explicit and cannot look active.

## Motion and performance

- Motion only explains a user action: dock collapse, panel reveal, route change
  and screenshot viewer. Durations are 120–180 ms.
- `prefers-reduced-motion` removes non-essential transitions.
- Inactive routes are not mounted. One shared day read serves Summary, Timeline,
  Review and Goals. Polls never overlap.
- No continuous animation, blur backdrop, large shadow, renderer OCR, renderer
  database work or duplicate screenshot request burst.
- The dashboard runs in the browser; no embedded desktop runtime.

## Provenance

Vigil adapts the MIT-licensed trench-flow Day board and Plinth system at commit
`8390d5d1972653a82828c6b5bf0c7f402f64683f`. The left dock and desktop route
architecture are Vigil additions because trench-flow contains no dock. Donor
files and adapted files stay identified in `renderer/ATTRIBUTION.md`.

## 2026-11-01 refinement

The light canvas uses neutral grey rather than blue. A compact ring and targets share the first row. Review totals use separators, not nested cards. Sidebar groups use spacing and fine rules rather than tiny captions. All routes remain available.

## 2026-11-01 — Full reference pass

Read Unslop's signs, tokens, visuals and finished dashboard reference. Adopted its quiet graphite surface ramp, 15px body/14px secondary hierarchy, 240px dock with 36px navigation rows, and content-led composition. Kept JetBrains Sans, real screenshots and existing actions. Review has one horizontally scrolling image strip per hour, aligned activity rows and an expanded media/detail split. System metrics use one strip with separators rather than decorated individual cards. No generated decoration is needed. See renderer/ATTRIBUTION.md for Unslop credit.

## Category colour and functional screens

Neutral chrome does not mean neutral data. Category hues are the validated set under "Category palette" (2026-11-22); unclassified stays slate. The ring, legend, targets, summary bullets, review and export retain those meanings. Screens carry real actions: appearance and guard profiles in Settings; bounded retained-evidence controls in Capture/Privacy; pending classifier action; dated export navigation. Capture lifecycle labels state their screenshots/OCR/input scope. Window/presence/browser streams remain independently collected.

## 2026-11-13 — Facet and Kumo component refactor

Request: rebuild the renderer components on the Facet fork of ObsidianUI, and use Kumo only where Facet lacks a dense operational control. This is a component change. Routes, actions, IPC, copy, category colours and layout are unchanged.

**Facet components used** (source copied with `facet add` from a local Facet checkout, commit `a2db7f55dfdcd920decefe79ddf7147e78781fe0`, MIT): `button`, `badge`, `card`, `input`, `textarea`, `select`, `label`, `field`, `switch`, `alert`, `empty`, `separator`, `tooltip`, `toggle`, `toggle-group`. They live in `renderer/src/components/ui/`.

| Screen | Facet components |
|---|---|
| Title bar | `button` (window controls, theme toggle) |
| Dock | `button` (`asChild` links, collapse), `separator`, `tooltip` (labels while the dock is a rail) |
| Summary, Timeline, Review, Goals | `card` (panels), `button`, `badge`, `input` (target fields, date), `select` (category pickers), `toggle` and `toggle-group` (recent hour, zoom), `empty` |
| Focus, Capture, Classification, Data, Privacy, Health | `card`, `badge` (status), `button`, `field`, `input`, `textarea`, `select`, `alert` (errors and results), `empty` (loading and unavailable) |
| Settings | `card`, `field`, `select`, `switch`, `input`, `textarea`, `button`, `alert` |
| Focus-block prompt | `card`, `button`, `badge`, `field`, `input`, `alert` |

**Kumo: none used.** `kumo ls` and `kumo doc` were read. Facet already covers every control Vigil has: status (`badge`, `alert`), forms (`field`, `input`, `select`, `switch`, `textarea`), navigation (`button`, `separator`, `tooltip`). Kumo would add a second token set (its Tailwind theme sets an orange brand and `light-dark()` colours), a required Phosphor icon peer beside Lucide, and the `motion` animation library. Kumo's `Sidebar` was the one candidate; it is not needed because the dock is hash-route links with a 240 px / 68 px rail, which Facet `button` and `tooltip` already build. Use Kumo later only for a control Facet lacks, through its `styles/tailwind` route and mapped onto the tokens below.

**Not used, with the reason (2026-11-13; replaced on 2026-11-21, see below).** That pass kept a hand-built dock, viewer and timeline rows. The 2026-11-21 rebuild replaces them with Facet `sidebar`, `dialog` and `collapsible`; the intervention prompt still keeps its own non-dismissable card (other screens, next card).

**Integration.** Facet is shadcn plus Tailwind 4, so the renderer gained Tailwind and a `components.json` (project root, aliases `@/…` to `renderer/src`, a root `tsconfig.json`, and the same alias in `renderer/vite.config.ts`). Decisions:

- `renderer/src/theme/facet.css` loads only Tailwind's `theme` and `utilities` layers, no preflight, with `source(none)` and one `@source` for `renderer/src`. Unlayered Vigil CSS therefore always beats a utility. The reset in `app.css` moved into `@layer base` so it cannot override Facet text and colour classes.
- One token system: every shadcn semantic colour (`--facet-primary`, `--facet-border`, …) is an alias of a `--v-*` token, so light and dark still follow `:root[data-theme]`. The `--facet-` prefix avoids the donor Plinth `--accent`, `--border` and `--ring`, which would otherwise win.
- New Vigil tokens: `--v-accent-contrast`, `--v-danger-contrast` (readable text on the accent and danger fills) and `--v-accent-text`, `--v-success-text`, `--v-warning-text`, `--v-danger-text` (status text that reaches 4.5:1 on the light theme).
- Tests need no mock: `@/…` resolves through the root `tsconfig.json` under `tsx` and through the Vite alias.

**Local changes to the copied Facet source** (DESIGN.md wins over library defaults):

- All components: removed per-component focus rings (the single 2 px cobalt ring from `app.css` applies), `shadow-*`, `transition-all`, and every `tw-animate-css` class (`animate-in`, `fade-*`, `zoom-*`, `slide-*`; that plugin is not installed and popups appear without motion).
- `button`: 32 / 40 / 48 px heights, 8 px radius (icon buttons are square, not pills), `destructive` is a quiet outlined button as before, `no-underline` for link buttons, defaults `type="button"`.
- `badge`: 6 px radius instead of a pill; added `success`, `info` and `warning` variants.
- `card`: now renders `section`/`header`/`footer`, 56 px header row, 20 px padding, no shadow; `CardTitle` takes `asChild` so system panels keep a real `h2`. System panels and the Timeline pass utilities that keep their flat, borderless look.
- `input`, `textarea`, `select`: 40 px, raised control surface, hairline border; select content has no shadow.
- Transitions follow `--v-duration-fast` and `--v-ease-standard` (`--default-transition-duration` in `facet.css`), so reduced motion still zeroes them.
- `tooltip`: 400 ms delay, no arrow. `switch`: visible thumb in both themes. `alert`: danger uses `--v-danger-text`. `empty`: dashed hairline on the card surface. `toggle`: selected state is the cobalt border.

**Visible differences from the Unslop pass.** System status (running, recording, active) is the Facet `badge` stripped to coloured text, so it looks as before; the status text colours are the new `--v-*-text` tokens. Count and state badges elsewhere ("set by you", "out of date", "over by", "Focus block") are now bordered Facet badges. Select menus, toggle groups and the switch are Radix controls, not native ones. Dock icons are 18 px as before; control heights follow the 32 / 40 px rule.

**Removed or reduced.** The Plinth buttons, panels, icon buttons, badges, `studio-*` fields, `system-button`, `system-status`, and the custom zoom buttons no longer have users in TSX; their overrides were removed from `app.css`, `system-pages.css`, `focus-page.css`, `profile-settings.css` and `vigil.css`. The donor `plinth.css` keeps all its rules (tests pin it). `day.css` changed only in two selectors, `.day-tl__select` and `.day-win__select`, which replace the two `.studio-select` rules. The intervention card lost its large drop shadow.

**Dependencies added** (exact pins; one lockfile): runtime `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.4.0, `@radix-ui/react-label` 2.1.17, `-select` 2.4.1, `-separator` 1.2.0, `-slot` 1.2.4, `-switch` 1.4.1, `-toggle` 1.2.1, `-toggle-group` 1.2.1, `-tooltip` 1.4.1; dev `tailwindcss` 4.3.5, `@tailwindcss/vite` 4.3.5 (4.1.x does not support Vite 8). Renderer bundle: JS 371 kB to about 492 kB, CSS 96 kB to about 112 kB.

**Verified:** `pnpm test` (622), `pnpm renderer:build`, `git diff --check`; headless Chromium screenshots of all eleven routes at 1440×1000 and 800×900 in dark and light, and tall (3200 px) expanded Timeline, Review and Goals, against a scripted `window.tw`; and 38 scripted interaction checks in both themes (category selects send `correctReview`, Focus start sends `start`, stop flow validation and `stop`, Settings save sends `saveConfig`, theme select, dock switch, rail tooltips, zoom and recent hour send `setZoom`, targets save, screenshot viewer opens and closes on Escape, prompt sends `pass`). **Not verified:** a real Electron launch with the live preload and the packaged app. The root `tsconfig.json` makes `tsc` report existing type errors in `bridge.ts`, `mockBridge.ts` and CSS side-effect imports; `verify` has no type check, and the new files have no errors.

## 2026-11-21 — Dashboard rebuild: frame, Summary, Timeline, Review

The dashboard uses the existing layout and design system. Same routes, menu items, order and data; every control in these four parts is a Facet component installed with `facet add` (Facet commit `a2db7f55dfdcd920decefe79ddf7147e78781fe0`). Kumo is not needed: Facet covers every part below. Focus, Goals, Capture, Classification, Data, Privacy, Health and Settings change only through the shared frame and the shared day header, ring, targets and top apps (Goals renders those too).

### Screens

**Frame (side menu, top bar)**
- Who and when: A user, at a KDE desktop, whenever the Vigil window is open.
- Task: move between screens and see at once whether tracking is live.
- First thing seen: the tracker status dot and word in the top bar, then the highlighted current screen in the side menu.
- Primary action: pick a screen in the side menu.
- States: loading (status badge "Checking tracker", grey dot); tracker connected (green dot, "Tracker connected"); tracker unavailable (red dot and red "Tracker unavailable", never looks live); error (no preload bridge: the window shows one "Vigil renderer unavailable" alert instead of the frame); empty (does not apply: the menu is fixed and always lists all eleven screens); long labels truncate in the 240 px menu; many rows (all eleven rows fit the 600 px minimum window height; on a shorter window the menu scrolls on its own); menu collapsed to the 68 px icon rail (saved, and forced below 900 px), each icon with a tooltip; light and dark theme.

**Summary**
- Who and when: A user, a few times a day and at the end of the day.
- Task: judge how the day is going against the focus target and the distraction budget.
- First thing seen: the day ring with total observed time and the per-category legend, next to the two target bars.
- Primary action: change the day with the date picker; secondary: edit targets, export the PNG.
- States: loading (skeleton blocks the size of the ring, targets and review strip); empty (no evidence: one line in each panel, ring shows 0m, never "all clear"); error (one page-level alert, the last numbers stay visible); tracker unavailable (top bar red, page alert with the reason); long titles (recent activity rows truncate with the full title on hover); many rows (recent activity is capped at 7, "Open timeline" goes to the rest).

**Timeline**
- Who and when: A user, when they want to see what they did in a stretch of the day.
- Task: find a block of activity and inspect its evidence (windows, screenshots, OCR).
- First thing seen: the 00:00–24:00 axis with coloured blocks, then the newest hour group.
- Primary action: open a block (click it on the axis or in the list) to read its evidence.
- States: loading (skeleton axis and rows); empty (axis frame plus one line "No activity recorded on this day"); error (page alert, last data kept); tracker unavailable (as Summary); screenshots loading (skeleton thumbnails) or missing (one quiet line); long titles (wrap to two lines in the row, full in the detail); many rows (each hour shows 8 blocks, "Show all N" expands, "Show fewer" collapses).

**Review**
- Who and when: A user, at the end of the day or when the review count is high.
- Task: confirm or correct the category of every block the model classified.
- First thing seen: the review strip (focused, neutral, distracted time) and the number of blocks left to review.
- Primary action: Accept the suggested category, or pick another one in the row's category menu. Both use the existing `correctReview` bridge call; a correction with the same category is stored as reviewed (`trackerd/src/store.rs`, `classification_source = 'reviewed'`), so the block leaves the list. Keyboard: Tab to the first row's "Accept", Enter; focus moves to the next row's "Accept".
- States: loading (skeleton); empty ("Every block is reviewed" only when the day has blocks; "No activity recorded on this day" otherwise); error (page alert, and a row-level message when one save fails); tracker unavailable (as Summary); long titles (wrap to two lines); many rows (grouped by hour, 8 per hour, "Show all N").

Observed time and inference stay separate on every screen: observed minutes come from window history; the category and the review figures are labelled as classification.

### Component map

| Screen part | Component | Source |
|---|---|---|
| Side menu shell, groups, rows, rail | `SidebarProvider`, `Sidebar` (`collapsible="icon"`), `SidebarContent`, `SidebarGroup`, `SidebarMenu`, `SidebarMenuItem`, `SidebarMenuButton` (`asChild` hash links, `tooltip` in the rail), `SidebarSeparator`, `SidebarFooter` | `facet add sidebar` → `components/ui/sidebar.tsx` |
| Collapse / expand | `SidebarMenuButton` | `sidebar.tsx` |
| Top bar status (tracker live / unavailable) | `Badge` (`outline`) with the status dot | `badge.tsx` (installed) |
| Theme switch, minimise, maximise, close | `Button` (`ghost`, `icon`) inside `Tooltip` | `button.tsx`, `tooltip.tsx` (installed) |
| Day header: previous, date, next, today | `ButtonGroup` with `Button`; date opens `Popover` + `Calendar` (single, days after today disabled, Monday first) | `facet add button-group`, `facet add popover`, `facet add calendar` (react-day-picker 10.0.2) |
| Device line | `Badge` (`outline`) | installed |
| Page error, tracker unavailable | `Alert` (`destructive`) | installed |
| Loading | `Skeleton` | `facet add skeleton` (via sidebar) |
| Empty panels | `Empty` | installed |
| Panels (ring, targets, review strip, summary, recent, timeline, top apps) | `Card`, `CardHeader`, `CardTitle`, `CardAction`, `CardContent` | installed |
| Day ring, target bars, timeline axis, top-app bars | SVG / CSS chart marks; axis marks are `Button` (`ghost`) | Vigil (charts have no library equivalent) |
| Targets editor | `Field`, `FieldLabel`, `FieldError`, `Input` (`type="number"`), `Button` | installed |
| Summary PNG export, "out of date" | `Button` (`outline`), `Badge` | installed |
| Recent activity | `Table`, `TableBody`, `TableRow`, `TableCell` | `facet add table` |
| Review strip (focused / neutral / distracted) | stat figures inside one `Card` | installed |
| Timeline toolbar: recent hour, zoom | `Toggle`, `ToggleGroup` | installed |
| Hour group: "Show all N" / "Show fewer" | `Button` (`ghost`, `sm`) | installed |
| Block row and its detail | `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` | `facet add collapsible` |
| Block category, window category | `Select` | installed |
| Review: accept | `Button` | installed |
| Windows inside a block | `Table` with a `Select` per row | `table.tsx` |
| Screenshot thumbnails and display captures | `Button` (`ghost`) opening `Dialog` | `facet add dialog` |
| Screenshot viewer | `Dialog`, `DialogContent` (`aria-modal="true"`), `DialogTitle`, `DialogDescription` | `dialog.tsx` |
| Top apps | ranked bar list inside `Card` | installed + Vigil bars |

### Hand-built controls replaced

`rg -n "<button|<input|<select|<dialog|role=\"(button|tab|dialog|menu)\"" renderer/src --glob '!components/ui/**'` before this change, in the files of these four parts:

| Where | Hand-built control | Replacement |
|---|---|---|
| `board/day/Day.tsx` axis block | `<span role="button" tabIndex={0}>` | `Button` (`ghost`) |
| `board/day/Day.tsx` screenshot thumbnail | `<button className="day-tl__shot">` | `Button` (`ghost`) opening the `Dialog` viewer |
| `board/day/Day.tsx` hour group toggle | `<button className="day-tl__group-toggle">` | `Button` (`ghost`, `sm`) |
| `board/day/Day.tsx` block row | `<button className="day-tl__row">` | `CollapsibleTrigger` |
| `board/day/Day.tsx` "Show N more" | `<button className="day-tl__group-more">` | `Button` (`ghost`, `sm`) |
| `board/day/Day.tsx` day header date | `<Input type="date">` (native date field) | `Popover` + `Calendar` |
| `board/day/Evidence.tsx` display capture | `<button className="day-shot__button">` | `Button` (`ghost`) opening `Dialog` |
| `board/day/Evidence.tsx` viewer | `<Card role="dialog" aria-modal="true">` with its own Escape and outside-click handling | `Dialog` / `DialogContent` |
| `shell/Navigation.tsx` dock | hand-assembled `aside` of `Button` links | `Sidebar` |
| `main.dev.tsx` preview title bar | static `<header>` copy | the real `Titlebar` with a mock shell bridge |

Out of scope and unchanged: `system/Intervention.tsx` (`role="dialog"` card; the guard prompt must not close on Escape or an outside click; next card).

### References looked at

- Facet `dashboard-shell` and `analytics-dashboard` (rendered from the local Facet build): took the page header with the title on the left and period controls on the right, quiet grouped navigation with counts as muted text, rows with a title and a muted second line.
- unslop `unslop-dashboard-after.webp`: took the quiet graphite chrome, one main chart carrying the colour, numbers set large with muted labels.
- Vigil's own screens before the change (Chromium and WebKitGTK renders): kept the structure; found the WebKit weight problem below.

### Measured findings

- Fonts: Regular, Medium, SemiBold and Bold JetBrains Sans files were already shipped with licence rows in `docs/THIRD-PARTY.md`. WebKitGTK 4.1 loads all four (`document.fonts` reports 400, 500, 600 and 700 loaded, over http and over a custom scheme like the wry spike). The Medium (500) cut draws almost like Regular in WebKit, which is what looked "regular". Emphasis that must read in both engines (figures, section titles, the active menu row) now uses 600.
- Category colours: replaced on 2026-11-22, see "Category palette" below (the old set failed: rose and coral 8.9 apart, cobalt outside the dark band).

### What was built (2026-11-21)

- **Frame.** `shell/AppShell.tsx` is the one frame for the app and the preview (`main.dev.tsx` mounts it with the mock bridges in `dev/mockBridge.ts`; `?state=empty|error|loading|unavailable|long`). The top-bar status reads "Checking tracker", "Tracker connected" or "Tracker unavailable". The window controls are `Button`s with tooltips inside the `no-drag` region.
- **Local changes to the new Facet source.** `sidebar`: widths from `--v-dock-width` / `--v-dock-width-collapsed`, no cookie, no Ctrl+B shortcut, sits in normal flow under the title bar, `mobileSheet={false}` keeps the icon rail at every width, 36 px rows, 18 px icons, no rings or shadows. `sheet`, `popover`, `dialog`, `skeleton`, `calendar`: animation, shadow and ring classes removed (the global 2 px focus outline applies; the skeleton does not pulse). `calendar`: the `table` class key is `month_grid` for react-day-picker 9. `facet.css` maps the `sidebar-*` colours onto the dock tokens and adds list and table base rules (Tailwind's preflight is off).
- **Day board CSS.** `day.css` (layout, all four day screens), `vigil.css` (axis, screenshot strip, viewer) and `evidence.css` were rewritten on the tokens; the old `.vigil-content .day-*` patch rules in `app.css` were removed. One icon stroke (1.5) for every lucide icon, including those inside Facet parts.
- **Review.** Each row has the category `Select` and an outline "Accept" `Button` (outline so the accent is not repeated on every row). After a save the row leaves and focus moves to the next row's "Accept" once the key is released.
- **Text.** Dates are formatted from parts ("Saturday 21 November 2026", "21 Nov 2026") so Chromium and WebKit match. The review coverage sentence became labelled figures (Blocks, Awaiting classification, Window history). Summary highlights show minutes in the screen's one duration format.
- **Dependencies added** (exact): `@radix-ui/react-collapsible` 1.2.1, `@radix-ui/react-dialog` 1.3.1, `@radix-ui/react-popover` 1.3.1, `react-day-picker` 9.14.0 (Facet's own version; it brings `date-fns`). Renderer bundle: JS 492.43 kB → 595.43 kB, CSS 108.04 kB → 116.45 kB.
- **Checked:** `scripts/verify`; headless Chromium screenshots; WebKitGTK 4.1 render of Summary (`summary-webkit-1440.png`). **Not checked:** a real Electron launch with the live preload, the drag region in Electron, and WebKit for Timeline and Review.

## 2026-11-22 — Week, Month, Year and All time on Summary

The dashboard adds Week, Month, Year and All time views, without a custom range. Day view is unchanged.

### Screen

**Summary, longer periods**
- Who and when: A user, at the end of a day or week, wanting to know how their time is trending, not what happened in one hour.
- Task: see at a glance where the time went, which days met the focus target, when in the week they focus, how long focus lasts, and what took the time.
- First thing seen: the headline strip (focused work and distraction with the change against the previous period, days that met the target, median longest focus block, context switches per hour), then the daily trend chart.
- Primary action: switch the period (Day / Week / Month / Year / All time) in the header; the arrows step by the chosen period, Today returns to the current one. Secondary: click a day bar or a calendar square to open that day.
- States: loading (skeleton blocks the size of each panel); empty (each panel says "No activity recorded in this period" or "No focused work in this period", no deltas, never an all-clear); error (one page alert, last numbers kept, dimmed); partial previous period (the delta says how many days were tracked then); untracked days (calendar squares dimmed and not clickable; averages count tracked days only).

| Panel | Question it answers | Form |
|---|---|---|
| Headline strip | Is this period better or worse than the last one of equal length? | stat figures with "vs last week/month/year"; All time has no comparison |
| Each day against the focus target | Which days met the target, and what filled the rest? | stacked bars (focused / other / distraction) with a dashed target line; Year shows the average tracked day per month |
| Where the time went | Which categories took the period, and how did each change? | ranked list with thin bars and the delta |
| When focus happens | Which weekday hours are focused? | 7 × 24 heatmap, one blue ramp; Week sums, longer periods average per tracked weekday |
| Longest unbroken focus each day | How long does focus last before a break? | bars with a dashed median line; switches per hour sit in the headline |
| Top apps and sites | What took the time, and what does it usually count as? | table with share bars and the main category; on a phone the category moves under the name |
| Focused hours per day (Month, Year, All time) | Which days were focused? | one square per day in month grids, fixed steps 0–5 h+, click opens the day |

### Component map

| Screen part | Component | Source |
|---|---|---|
| Period switch | `ToggleGroup`, `ToggleGroupItem` | installed |
| Period stepper, Today | `ButtonGroup`, `Button`, `Popover` + `Calendar` | installed |
| Panels | `Card`, `CardHeader`, `CardTitle`, `CardAction`, `CardContent` | installed |
| Daily trend, focus streaks | `ChartContainer`, `ChartTooltip`, `ChartTooltipContent` with Recharts `BarChart`, `Bar`, `ReferenceLine` | `facet add chart` → `components/ui/chart.tsx`, Recharts 2.15.4 (Facet's own pin) |
| Top apps | `Table` | installed |
| Calendar squares | `Button` (`ghost`) | installed |
| Heatmap cells, ranked bars, share bars | CSS marks | Vigil (no library part) |
| Loading, empty, error | `Skeleton`, `Empty`, `Alert` | installed |

Local changes to the Facet chart: the colour style is a text child, not `dangerouslySetInnerHTML` (renderer rule); the dark selector is `:root[data-theme="dark"]`; Recharts' `ResponsiveContainer` is replaced by `MeasuredChart` (reads its box after layout and on every resize, draws nothing until the width is real); bar animation is off. The period board is a lazy chunk, so the Day screens do not load Recharts (main bundle 607 kB, period chunk 397 kB).

### Category palette

One set for both themes, validated by the dataviz `validate_palette.js` against the light surface `#ffffff` and the dark surface `#19191b` in this adjacent order; every check passes in both modes.

| Category | Token | Hex |
|---|---|---|
| Focused work | `blue` | `#3987E5` |
| Communication | `aqua` | `#199E70` |
| Administration | `amber` | `#C98500` |
| Break | `magenta` | `#D55181` |
| Personal | `violet` | `#9085E9` |
| Distraction | `orange` | `#D95926` |
| Unclassified | `slate` | `#8A94A3` (neutral) |

The daily trend uses focused `#3987E5`, distraction `#D95926` (pair passes all checks in both modes) and a neutral grey for everything else: `#6B7280` dark (3.63:1), `#848D99` light (3.36:1). The grey is the "emphasis" neutral, not a categorical hue, so the chroma floor does not apply. The heatmap and calendar use one blue ramp from the dataviz reference: dark `#104281 → #9EC5F4`, light `#CDE2FB → #104281`, with the raised surface for zero. Text never takes a series colour.

### References looked at

- The dataviz reference forms: stacked bars with a target line, a weekday × hour heatmap, a ranked list with thin bars.
- unslop's dashboard reference: one main chart, smaller panels different in kind, figures with a "vs" baseline.
- GitHub-style contribution calendar: taken for the one-square-per-day month grid, with fixed steps.


## Five spaces and modular Overview

Screens: A user opens Overview between work sessions to see where observed time went,
then reviews unclassified blocks or starts focus. First: pinned categories, observed
time and switches; primary action: address the Attention item. Journal is a daily
reflection form: date, rating, Wins, Friction, Tomorrow, Notes, then Save. Settings
lets users define the categories and targets used everywhere. Loading, unavailable,
empty, partial, long names and failed writes retain explicit states.

Layout: four dock spaces, Overview, Timeline, Journal, Settings; Focus is reached
from Settings and by URL. Timeline
contains Timeline/Review; Focus contains Sessions & Guard/Targets; Settings contains
Tracking, Attribution & Categories, Privacy & Data, Health. Legacy hashes redirect
to the matching space and segment, preserving civil dates. No page window controls.

Overview uses a 12-column grid inside the 1280 px page. Templates and widget forms:
"2026-12-03 — Top dock, Fibonacci radii, Dayflow-style Overview" (the last section);
all collapse to one column on phones.
Preferences store template, widget order, enabled state, half/full span and pinned
category IDs locally. Reset restores the selected template. Nine widgets live in
`renderer/src/board/widgets/registry.ts`; each declares identity, title, description,
span, supported scopes and component. Contributors register widgets there.

Components: installed Facet Sidebar for spaces; ToggleGroup for segments, ranges
and ratings; Button and Select for actions/templates/roles; Sheet for Customize;
Switch for visibility and pins; Card for widget frames; ChartContainer and Recharts
for stacked rhythm and optional ring; Calendar/Popover for dates; Field, Input and
Textarea for category and journal forms; Alert for errors; Skeleton for loading.
Sources: `renderer/src/components/ui/`, MIT Facet/shadcn. No additional theme system.
Tokens: `renderer/src/theme/vigil-tokens.css`; JetBrains Sans, 4px spacing, tabular
figures. Neutral chrome and neutral ordinary activity; focus accent; warm attention
only for exceeded budgets. User category colours remain evidence on category views.

References: installed Facet analytics dashboard (range strip, compact ranked rows),
the accepted Vigil day board (civil-date navigation and evidence), Unslop dashboard
reference (quiet graphite chrome and chart hierarchy), dashboard-design Classic strip
and Control center templates. The requested three templates supersede a layout-choice
prompt. Unslop by Damir Sokolovsky (https://x.com/heydamir), CC BY 4.0.

Known totals: fixture day 410m = 264 focus + 35 distraction + 111 neutral, 58 switches.
Chart bins apportion actual window durations within blocks, never invent coverage
for gaps, and count overlaps once (the newest observation owns the interval); any
summary/timeline discrepancy is labelled in the rhythm header. Unclassified backlog
links to Review; an exceeded category budget links to Start focus; paused capture
has Resume. No observations never means All clear. Period comparisons use the
server's matching previous period. All data stays local.


Verification: isolated built fixtures at 1440×900, 390×844 and 3440×1440 in both
system themes. Sample data is labelled. The browser walkthrough covers all templates,
Customize, Journal save / draft recovery / Markdown export, category creation and
rules dropdowns, legacy Review routing and a fixture focus start. Screenshots and
results are in `/tmp/vigil-wp2-qa/`. Independent visual review remains for the lead;
this implementation helper does not start another reviewer.


## 2026-12-03 — Overview stability and density

Switching Day / Week jolted the page sideways, cards were half-empty black
boxes, links showed browser cyan and visited purple, colours looked random and the
dock read as icon soup. Rules applied: `dashboard-design` (no holes, attention as
noun + number + action, stale data dims instead of flashing, one accent), `unslop`
(quiet chrome, one warm hue for problems) and this file.

**Header (one bar).** Title and date on the left; date stepper, Today, the range
toggle and Customize on the right. Each control has a fixed width (date 136 px,
Today 72 px, Customize 120 px) and All time hides the stepper with `visibility`
(space kept, `inert`), so no range switch moves anything: measured 0 px at 1440 and
1280 with classic scrollbars. `.vigil-content` has `scrollbar-gutter: stable`. The
layout template moved into the Customize sheet (first control, "Layout"). Below a
960 px page width the controls drop to their own row (container query, not content).

**Stale-while-revalidate.** `OverviewBoard` (`board/widgets/Dashboard.tsx`) is the
one board for every range and is never unmounted on a switch. The previous view
stays on screen at 65% opacity, not clickable, until the new period arrives; a newer
request wins; a failed load keeps the last numbers with one alert. Stepping days on
Overview keeps the last day dimmed the same way.

**Links.** `app.css` base layer: `a, a:link, a:visited { color: inherit; text-decoration: none }`.
Secondary actions are Facet ghost buttons in the secondary text colour
(`.widget-link`); actions beside a problem are outline buttons in primary text.

**Colour.** Cobalt (`--v-accent`) marks focus data and selection only. New tokens:
`--v-attention` `#d95926` (the Distraction orange) for a problem only, with
`--v-attention-text` (dark `#f08a5d`, light `#b2451b`) and `--v-attention-soft`;
`--v-data-neutral` (dark `#6b7280`, light `#848d99`) for neutral time and a budget
still inside its limit. Category hues stay on the ring and legend.

**Widgets.**

| Part | Form |
|---|---|
| Attention | 48 px strip: "Attention", then each problem as warm dot + noun + number + outline action (`Distraction 41m over budget · Start focus`, `340 unclassified · Review`, capture paused · Resume, capture unavailable · Check tracking); quiet line "All clear" (green dot), "Checking capture" or "No observations yet". In the Control center rail the same items are a compact list card. |
| KPI strip | One card, tiles divided by hairlines, one column per tile (4 by default). Label, 28 px semibold value, one-line baseline (`Met · 4h target`, `25m left · 1h limit`, `41m over · 1h limit`, `97% coverage`, `8.1 per hour`, `was …`), bullet bar: cobalt for focus, neutral grey for a budget within limit, orange when over. Selected tile: 7% cobalt fill, 22% ring. |
| Rhythm | Stacked bars 240 px: focus cobalt, neutral grey, distraction orange; legend with swatches in the header; the daily target is a dashed line named in the legend; dates read "5 Nov". |
| Category ring | 176 px ring (136 px in a 421–560 px card, stacked below 420 px) beside the ranked legend; a card 760 px or wider splits the legend into two columns. Content is vertically centred, so a short period leaves no bottom void. |
| Top drivers | Apps and browser domains side by side, 7 rows each: name, minutes, share %, 3 px share bar; Timeline / Focus actions appear inline on hover so durations and percentages stay unobstructed. |
| Targets | Name, `value / target`, status text (`Met`, `25m left`, `41m over` in orange), bullet bar as KPI. Not in Classic strip, which already shows targets in the KPI tiles. |

Preferences key `vigil.dashboard.v3` (the v2 layouts with the half-width Attention
box are not reused).

**Dev fixture.** `?state=attention` adds distraction over budget and a 340-block
unclassified backlog; the preview's period read waits 300 ms like the server, so
the dimmed state can be seen.

**Checked:** isolated Vite preview of `index.dev.html` on port 5733 (never 5610) with
the fixture bridge, headless Chrome with real scrollbars: 0 px shift of header,
range, nav and grid across Day → Week → Month → Year → All time → Day at 1440×900
and 1280×800, no blank frame; 36 screenshots (1440 dark and light: all three
templates, Day and Week, Customize, quiet state, Timeline, Focus, Journal, Settings;
1280 Day / Week / Month; 1024; 390 dark and light; empty state) with no console
errors, no horizontal overflow, no browser link colours and no card more than 25%
empty. Screenshots in `/tmp/vigil-adversarial-qa/`. **Not checked:** the live
service on 5610 with live data; WebKitGTK.


## 2026-12-03 — Top dock, Fibonacci radii, Dayflow-style Overview

The left sidebar was four links over empty space, cards sat inside cards,
radii and colours had no rule, KPI tiles swapped places between Day and Week, the
rhythm legend listed Distraction twice, Focus nagged from the menu and from an
orange Attention box, and Settings showed four rainbow counters with buttons cut
off at the right edge. The overview should provide a rundown of the day. Rules applied: `dashboard-design`, `unslop`, this file.
This section supersedes the dock, Attention and KPI-card rows above.

**Screen.** Overview: a user, a few times a day, wants the rundown of the day. First
seen: four KPI tiles, then the rhythm chart. Primary action: change the range or
pick a tile to drive the chart. A problem (unclassified blocks, capture paused or
offline) is one monochrome pill beside the title (`1 unclassified Review →`),
linking to where it is fixed; nothing shows when all is well.

**Frame.** `shell/Titlebar.tsx` is the 56 px top dock: Vigil mark, name and the
tracker dot (`Tracker connected`, `Checking tracker`, `Offline`; text hidden below
900 px) on the left; `shell/Navigation.tsx` centred (Overview, Timeline, Journal,
Settings as Facet `Button` links in a 13 px pill group, active item raised with a
hairline ring and a cobalt icon); theme switch on the right. Solid surface, no
blur. At 650 px and below the nav is `position: fixed` at the bottom, 64 px,
four equal tabs. Facet `sidebar` and the dock-collapse preference and setting
were removed. `main.vigil-content` is the one scroll container with
`scrollbar-gutter: stable`; `.vigil-page` centres every route at
`--v-page-max: 1280px`. Settings → Tracking has a "Focus sessions · Open" row
linking to #/focus.

**Radii (Fibonacci).** `--v-radius-xs` 3 (bars, swatches), `sm` 5 (badges, menu
items), `md` 8 (buttons, inputs, nav items), `lg` 13 (cards, KPI tiles, the nav
pill group, status pills), `xl` 21 (reserved for large overlays). Tailwind's
`rounded-sm/md/lg/xl/2xl` map onto the same tokens in `theme/facet.css`. Nested
corners are concentric (inner = outer − padding, rounded to the scale).

**Overview.** One surface level: cards sit straight on the page; nothing
bordered sits inside a bordered card (Timeline rows lost their inner box too).
Grid gaps 21 px, KPI gap 13 px.

| Part | Form |
|---|---|
| KPI strip | Four standalone 13 px tiles, no wrapper card. Order is exactly the pinned order, then Observed, Switches, on every range. Selected: 8% cobalt tint and a 45% cobalt border. |
| Rhythm | One legend entry per series. A selected category takes its own series; its kind stays only if other categories of that kind still have time, renamed `Other …` if the names would match. |
| Category ring / Top drivers | Half + half. Top drivers rows keep only the inline "Timeline" action on hover. |
| Recent activity | Full width in Classic: the latest 8 blocks, `15:50–16:30 · ● title / app · category · 40m`; the end time hides on a phone and in the rail. |
| Attention | Opt-in in Customize only; its border never turns orange; an over-budget item links to Timeline, not Focus. |

Templates: Classic (KPI, rhythm, ring | drivers, recent activity), Control center
(KPI, rhythm, ring, drivers; rail: targets, recent activity), Minimal (KPI,
rhythm, ring). The Focus guard widget was removed (nine widgets). Preferences
key `vigil.dashboard.v4`.

**Settings.** Classifier counts are monochrome figures (24 px, primary text,
secondary labels); only Failed above zero turns warm (`--v-attention-text`).
Panels, rows, the rule form and the attribution form are grids with
`minmax(0, 1fr)` tracks and `min-width: 0` children, headers wrap, and the panel
no longer clips with `overflow: hidden`. Page titles are 28 px like Overview;
the decorative glyph beside them is not drawn. Mode cards are left-aligned.
Journal uses the same ‹ date › Today stepper as Overview.

**Checked** (isolated Vite dev server on 127.0.0.1:5741 with the fixture
bridges, headless Chrome with real scrollbars; never 5610): 0 px movement of
page, nav, header, grid and range control across Day → Week → Month → Year → All
time → Day and Overview → Timeline → Journal → Settings → Overview at 1440×900
and 1280×800; KPI labels identical on every range; no duplicate legend label with
any tile selected on Day and Week; no bordered card inside a bordered box on
Overview; no Settings element overflowing or outside the page column on any
Settings tab at 1440, 1280 and 390 in both themes; healthy counters in primary
text. Screenshots and the check scripts are in `/tmp/vigil-dayflow-qa/`.
Unit tests cover the KPI order with a period listing Distraction first and the
legend with every selection. **Not checked:** the live service on 5610 with
live data, Firefox/Zen and WebKitGTK; the
clipping fix is structural and was verified only in Chrome.


## 2026-12-03 — Timeline master-detail

The timeline was an accordion per block, hour
strips of floating thumbnails, “Timeline” printed four times, a `[Timeline | Review]`
bar above the heading and a `This device ● online` pill, and a real day of 1,800
blocks was unreadable. Rules applied: `dashboard-design` layout 8 “List and detail”,
`unslop` (quiet chrome, colour only as evidence) and the two Overview sections above.
This section supersedes the Timeline parts of 2026-11-21 (axis lanes, hour screenshot
strips, per-block accordions, Recent hour, the Review strip on the Review route).

**Screen.** A user opens Timeline to see what they did and when, and to fix a wrong
category. First seen: the 24-hour ribbon, then the newest hour of sessions, with
the newest session already open in the inspector. Primary action: pick a row (or a
ribbon segment) and, if it is wrong, click its category. Review is the same screen
filtered to blocks that need a look; it is not a separate page.

**Header.** Exactly Overview's geometry: `Timeline` + civil date on the left, the
same `‹ date › Today` stepper on the right. Beside the title, one compact
`All activity | Review N` switch (Facet ToggleGroup) that writes `#/timeline` or
`#/timeline?tab=review`; `#/review` resolves there. The route keeps one mounted
Timeline across both modes, so search, selection and scroll survive the switch.
The segment bar above the title and the device pill are gone from Timeline (the
device pill stays on Focus → Targets).

| Part | Form |
|---|---|
| Ribbon | One 13 px card: `00:00–24:00`, observed total, `1× 2× 4×` zoom (store `setZoom`; `--day-zoom` on `.day-axis__inner`, horizontal scroll inside the card). One 36 px lane, 3 px radius, hairline hour grid, one segment per session in its category colour, the selection outlined in primary text, a 1 px now line on today. Hover: one tooltip (`10:35–10:45 · 10m`, title, site or app · category). Click: selects that session and scrolls the feed to it, clearing a filter that hid it. Labels every 3 h at 1× (every 6 h on a phone), every hour zoomed. |
| Filter bar | Search (`Search apps, titles, domains…`, every word must match titles, apps, window titles and domains), then one horizontal ToggleGroup of pills: `All`, `Unclassified (N)`, then each category with time today (colour dot, name, minutes). Pills scroll sideways with a fade, never wrap into a second bar. |
| Feed (left, 1.3 fr) | Count line (`18 sessions · 4 of 18 blocks` when filtered) with `Sessions | Raw` on its right. Hour headers `15:00–16:00 · 1h 15m · 3 sessions` (civil hours from `dayTicks`, DST-safe), newest first. Rows: 3 px category bar, start + tabular duration, one-line title, muted `source · category · N blocks` and a camera icon when a screenshot exists. Hover tint; selected: 8% cobalt fill and 45% cobalt border (the KPI selection token). No borders between rows, no cards. |
| Inspector (right, 340 px min) | Sticky (`top: 21px` inside the scroll container under the 56 px dock), 13 px card, its own thin scroll when taller than the window. App + site badge, full title, `15:50–16:30 · 40m · N blocks`; Category: current category and whether it is confirmed, suggested (rule, model, look-alike) or partly confirmed, one outline button per user category (from `useCategories`), the current one in the selection token, then a filled `Accept <category>` when unconfirmed; the screenshot (16:9, `object-fit: contain`, Zoom opens the `day-shot-zoom` Dialog; Primary / Second display switch when there are two; a dashed placeholder naming why there is none); facts (`Input evidence 412 keys · 96 clicks`, media, URL, display, classified by); collapsed `Sub-blocks` (click one to inspect its own screenshot), `Windows` and `Screen text` (OCR, focused-window OCR, dictation). |

**Sessions.** `timeline-model.ts` merges chronological blocks with the same app and
category (and the same domain when both have one) at most 2 minutes apart. A
session's time is the union of its blocks (never the span, never double-counted);
its title and evidence come from its longest block with a screenshot. Raw shows
every block. Re-categorising a session saves each block through `correctReview`.

**Review flow.** Review lists blocks that are unconfirmed or unclassified. One click
on a category (or `1`–`9`, `A` accept, `↑`/`↓` move while the feed has focus) saves,
shows `Saved as …` and moves to the next block at once; the change is optimistic
and rolls back with the error text if the save fails. `Every block is reviewed`
offers `Show all activity`.

**Bounded work.** 150 rows mount, then `Show 150 more · N left`; hour groups use
`content-visibility: auto`. Grouping, search (deferred) and bucketing of 1,800
blocks take about 10 ms (unit test limit 50 ms). The inspector reads one evidence
record and one screenshot per selection after a 120 ms settle, from LRU caches
(48 evidence, 24 screenshots), so holding ↓ never bursts requests.

**Phone and narrow (< 960 px).** One column; the inspector opens as a bottom Facet
Sheet (21 px top radius, 88 dvh) from a row tap or Enter. The search takes a full
row, pills scroll beneath it, the ribbon shows 6-hourly labels and drops the word
“observed”.

**Components.** Facet ToggleGroup (mode, pills, grouping, zoom, display), Input,
Button, Badge, Card, Collapsible, Dialog (`ScreenshotZoom`), Sheet, Skeleton,
Empty. The feed is an ARIA listbox with `aria-activedescendant`; the ribbon is a
pointer shortcut to rows that are all reachable from the keyboard. Files:
`renderer/src/board/day/TimelineView.tsx`, `TimelineInspector.tsx`,
`timeline-model.ts`, `timeline.css`, `Evidence.tsx`. Removed: the hour screenshot
strips (`previews.ts`), the per-block accordion, the old three-lane axis, Top apps
under the timeline (Overview has Top drivers). `ReviewCards.tsx` is kept but no
longer rendered. Dev fixture `?state=heavy` is a 1,800-block day.

References: dashboard-design layout 8 (Stocks / Activity Monitor list and detail),
Dayflow's day timeline (a colour band over a readable session list), the accepted
Overview KPI selection and header in this file.

**Checked** (isolated Vite dev server on 127.0.0.1:5763 with the fixture bridges,
headless Chrome with real scrollbars; never 5610): 0 px change of page, header,
title, date and nav positions Overview → Timeline → Overview, and of those plus the
ribbon, filter bar, feed and inspector All activity → Review → All activity at
1440×900 and 1280×800; no horizontal overflow and no browser link colours at 1440,
1280 and 390 in dark and light on normal, review, heavy and empty days; no console
or page errors; a row click updates the inspector title and time at once; ↓/↑ move
the selection; a category click saves and shows `Saved as …`; in Review one click
and the `2` key each advance to the next block; a ribbon click selects the hovered
session and the tooltip shows; `#/review` lands on Timeline Review with one
`Timeline` heading and no device pill or segment bar; the heavy day mounts 150 rows
(Sessions: 360, Raw: 1,800). Screenshots and scripts: `/tmp/vigil-timeline-qa/`.
**Not checked:** the live service on 5610 with live data, Firefox/Zen and
WebKitGTK; no independent visual review (this helper starts no reviewer).


## 2026-12-03 — Settings

Settings had a floating tab bar above a second
`Settings` heading, borderless `<hr>`-style panels, a `Focus settings: Not
available in the preview [Try again]` box on the first tab and the guard editor
stacked under Appearance. Rules applied: `dashboard-design` (Status board for
Health, quiet until wrong, warm only on a problem), `unslop` (one surface level,
neutral chrome, words not colour) and the Top dock / Fibonacci section above.
This section supersedes the Settings rows of the earlier sections.

**Screen.** A user opens Settings to see whether Vigil is recording and to change
what it records, how it classifies and where data lives. First seen: the Capture
card’s status (`Recording`, `Paused`, `Stopped`, `Unavailable`) with its
Pause / Resume / Start and Stop buttons. Primary action: pause or resume capture,
or switch a source.

**Header.** One `<h1>` for the whole space (`shell/SpaceContent.tsx`), at exactly
Overview’s title position (measured 0 px: x 107 / y 88 at 1440, x 32 / y 88 at
1280), with a Facet ToggleGroup (`sm`) beside it like Timeline’s mode switch:
`Capture & General | Attribution & Categories | Privacy & Data | Health`. The
header never unmounts; only the body below it suspends. Below 720 px of page
width the tabs fill the row as four equal segments with short names (`Capture`,
`Attribution`, `Privacy`, `Health`). Routes unchanged: `#/settings`,
`?tab=attribution|privacy|health`, legacy `#/capture`, `#/classification`,
`#/data`, `#/privacy`, `#/health`. Tab bodies render no heading of their own.

**Kit** (`system/settings-ui.tsx`): `SettingsCard` (Facet Card, 13 px, 48 px
header, 15 px semibold title, 20 px body padding: Overview’s widget-card
proportions), `SettingRow` (label + one-line detail, status column, control
column; rows share a CSS subgrid so statuses and controls line up; hairlines
between rows, never a box inside a card), `StatusDot` (8 px dot + word: green
`--v-success` when healthy, grey when idle, `--v-attention` only for a problem;
the word stays in text colour). Below 560 px of card width a row stacks: copy,
then status and control on one line.

| Tab | Cards |
|---|---|
| Capture & General | Capture (status, one-line detail, `N of M sources recording`, a fixed Pause/Resume/Start slot + Stop, disabled when unavailable, Try again) · General (Theme `System / Dark / Light`, Focus guard `Open` → `#/focus`) · Tracking sources full width: Active windows, Browser URLs & domains, Screenshots, Input activity totals; switches for the two media sources, `Managed by the tracker` for the others |
| Attribution & Categories | Categories · Attribution engine (four mode tiles, local models with fit badges and download, API and Subscription fields) · OCR, schedule & prompt · Tagging rules · one sticky `Save changes` bar for those three · Classifier queue (four monochrome figures, Failed warm only above 0, Process / Retry) |
| Privacy & Data | Evidence permissions (Add / Revoke) · Privacy (four plain guarantees) · Stored on this computer (default XDG locations) · Export & retention (Markdown, summary PNG, retention set by the tracker) |
| Health | Services status board: overall line, then Tracker daemon, Capture service, Classifier, Focus guard (Restart), Dashboard server; Checked HH:MM and Refresh |

The guard profile editor (`ProfileSettings`) moved to Focus → Sessions & Guard,
beside the sessions it shapes. The theme preference gained `System`: it clears
the saved choice and follows the OS scheme (`AppShell`). When capture is
unavailable the Capture card says so once in warm; the source rows stay grey.
Preview fixtures: `?state=attention` (capture paused, 2 failed decisions) and
`?state=unavailable` (services do not answer).

**Checked** (isolated Vite dev server on 127.0.0.1:5771 with the fixture bridges,
headless Chrome with real scrollbars; never 5610): 0 px change of h1 position,
page and dock across Overview → each Settings tab → Overview and of the tabs and
first card across the four tabs at 1440×900 and 1280×800; exactly one h1, no
horizontal overflow, no control outside its card, no `<hr>`, no nested card, no
browser link colours and healthy counters in text colour on all four tabs at
1440 (dark, light), 1280 and 390 (dark, light) in the normal, attention and
unavailable states; no console or page errors; tab clicks write the right hash,
Theme Light / System apply, Pause → Paused → Resume → Recording, Focus guard
Open lands on `#/focus`. Screenshots and scripts: `/tmp/vigil-settings-qa/`.
**Not checked:** the live service on 5610 with live data, Firefox/Zen and
WebKitGTK; no independent visual review (this helper starts no reviewer).

---

## 2026-12-03 — Clean 4-Tab Top Dock, Live Storage Readout & Journal Studio

Top dock carries four spaces on one 56 px desktop bar (and a 4-tab fixed bottom
dock on mobile): `Overview · Timeline · Journal · Settings`, with 0 px H1 shift
across spaces (`x 107 / y 88` at 1440, `x 32 / y 88` at 1280). Focus Guard is
removed from primary navigation, Settings → Privacy, and Settings → Health so
Vigil stays focused and cross-OS (Linux/macOS/Windows without `sudo`), while
`#/focus` remains reachable by direct URL for local Linux guard users.

Settings → Privacy & Data reads live storage usage and retention policy from
`GET /api/storage` (real database & screenshot bytes, file/entry counts, and
5 GiB / 3,650-day ceiling).

### Focus (`#/focus`, `renderer/src/system/FocusPage.tsx`, `ProfileSettings.tsx`)
- **Header:** Single row matching Settings (`Focus` H1 + `Session | Profiles | History`
  ToggleGroup + live green `Session active · MM:SS` status dot when running).
- **Session:** Idle shows balanced two-card launcher (`Start a focus session` with
  profile selector, `25m / 45m / 60m / 90m` + custom minutes, and `Selected profile`
  preview with blocked/allowed chips and `Edit profile →`). Active shows a single
  full-width session card with large `tabular-nums` countdown, rules summary, and
  friction-gated early stop (confirmation phrase + reason, or hold timer).
- **Profiles:** Card-based editor (`Profile`, `Applications` with running-app picker
  sourced from the daemon snapshot + executable list, `Websites`, `Schedules`,
  `Ending sessions early`, sticky save bar, protected-process validation, unmount
  flush).
- **History:** Facet `Table` of completed sessions, early stops (including typed
  early-stop reason), and temporary app/site passes; stacks cleanly on 390 px phone.
- **Capture pending fast-poll:** `TrackingControls` polls every 1 s while
  `policy.pending === true` so Pause/Resume/Stop confirm immediately without
  waiting 15 s.

### Journal Studio (`#/journal`, `renderer/src/board/journal/`, `trackerd/src/journal.rs`)
- **Header:** Single row (`Journal` H1 + `Day | Table | Templates` ToggleGroup +
  date stepper + `Export .md`).
- **Day:** 2-column split (Diary left, sticky embedded Day/Week Analytics right).
  Supports built-in (`Daily Reflection`, `Weekly Review`, `Monthly Reset`) and
  custom templates, inline `+ Add question`, typed property blocks (`rating`,
  `slider`/dial, `number`, `boolean`, `select`, `multiselect`, `text`, `textarea`),
  and embedded live analytics (Observed/Focus/Distraction/Switches, 24 h rhythm
  ribbon, targets, Focus vs Wasted drivers, and clickable key sessions with
  `+ Cite` into the diary).
- **Table:** Facet `Table` of all journal entries keyed by `(day, template_id)` with
  configurable visible property & observed-time columns (`Columns`), cadence filter,
  search, `+ Add property`, and Obsidian-compatible YAML-frontmatter Markdown export.
- **Templates:** Dedicated builder for `Daily`, `Weekly`, `Monthly`, and `Custom`
  templates with per-cadence defaults and full block/property configuration stored
  locally in SQLite (`journal_templates`).

## Journal cadence and trackers

A user opens Journal to record a reflection or check habits and numeric goals over time. The date and current check-ins lead; selecting a cell opens the corresponding daily entry for a metric. Loading, empty and failed saves remain visible. Long ranges use a seven-day grid, and narrow screens retain the same controls in a single column.

The existing Facet Button, Input, Label, Select, ToggleGroup and Popover components provide the date navigation, range, tracker form and goal editor. The heatmap composes day buttons using the existing journal colour and radius conventions. The year layout follows the GitHub contribution calendar's week columns and month labels.

## Screenshot retention and clearing

A person opens Privacy & Data to choose how long screenshots stay or clear images before a date while keeping the day's evidence. Storage use and compression support the decision; saving a policy and confirming a clear are the actions. Loading or unavailable storage keeps the controls unavailable; results appear inline. The existing Facet Card, Field, Select, Input and Button components supply the controls, stacking into one column on narrow screens. Timeline uses a short text state when an image is unavailable.
