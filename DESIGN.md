# Design

Vigil is a local activity dashboard for someone reviewing their day, recording
reflections and managing capture. Show useful evidence and status first, with
clear actions and quiet, consistent surfaces.

## Sources and implementation

- React dashboard in `renderer/`, served in a browser; the browser owns window controls.
- UI components in `renderer/src/components/ui/` adapt Facet / ObsidianUI and
  use Radix primitives. Icons come from Lucide.
- The day board and Plinth styles adapt trench-flow; see
  [renderer attribution](renderer/ATTRIBUTION.md) and
  [third-party notices](docs/THIRD-PARTY.md).
- [Unslop](https://heydamir.design/unslop), by Damir Sokolovsky, CC BY 4.0,
  informed the spacing, typography, surfaces and focus states.

## Tokens and typography

The source of truth is `renderer/src/theme/vigil-tokens.css`, with component
styles in `renderer/src/theme/facet.css` and `renderer/src/theme/plinth.css`.
Use semantic tokens for surfaces, text, status and controls.

- Dark surfaces use graphite; light surfaces use neutral grey and white.
- Cobalt marks selection and focus, green success, amber warning, and coral
  danger. Status also has a text label; it never relies on colour alone.
- Spacing uses a 4 px base scale. Radii are 3, 5, 8, 13 and 21 px for
  increasingly large elements. Borders are generally 1 px.
- JetBrains Sans is the interface typeface, with system sans-serif fallback.
  The local font files have redistribution limits documented in the notices.
- Default controls are 40 px high. Focus rings are 2 px with a 2 px offset.
- The system colour scheme is the default; a saved light or dark choice overrides it.
  Both themes use the same semantic roles and must remain readable.
- Motion supports actions; reduced-motion preferences remove nonessential transitions.

## Shell and layout

A 56 px top dock provides four spaces: Overview, Timeline, Journal and Settings.
The content column is at most 1280 px wide with 32 px desktop side padding.
At 650 px and below the same four destinations move to a fixed bottom dock;
content uses 16 px side padding and leaves room for the dock and safe area.
Layouts collapse to one column as space requires. Keep one page scroll rather
than creating competing page scrollbars.

## Screens

| Space | Person and task | First information and primary action | Key states |
| --- | --- | --- | --- |
| Overview | Review the current day and decide where attention went. | Daily metrics, rhythm and selected widgets; navigate to detail. | Loading, empty day, unavailable tracking, long labels. |
| Timeline | Inspect and classify observed activity. | Day ribbon, filters and session feed; select a session or review its category. | Empty or filtered results, unclassified evidence, missing screenshots, save errors. |
| Journal | Record a reflection or check habits and goals. | Date, entry and check-ins; edit or save the relevant entry. | Empty entry, loading, failed save, long ranges. |
| Settings | Check capture and change tracking, attribution or privacy options. | Capture status and controls; change a setting or pause/resume capture. | Paused, stopped, unavailable, loading and error. |

Overview supports saved layouts and a widget grid. Timeline pairs a feed with
an inspector; on narrow screens the inspector opens as a sheet. Journal offers
Day, Habits, Table and Templates views. Settings groups Capture & General,
Attribution & Categories, Privacy & Data and Health. Focus sessions and guard
settings remain reachable from the application where supported.

## Component rules

| Need | Existing component or pattern |
| --- | --- |
| Actions and navigation | Facet Button and ToggleGroup; shell dock in `renderer/src/shell/` |
| Forms | Input, Textarea, Select, Label, Field, Switch and Checkbox |
| Feedback | Alert, Badge, Empty and Skeleton |
| Detail and overlays | Card, Collapsible, Dialog, Sheet, Popover and Tooltip |
| Structured data | Table, Calendar and Chart components |
| Activity evidence | Timeline feed, inspector and screenshot viewer in `renderer/src/board/day/` |

Compose existing parts before adding controls. Use sentence case and action
labels, preserve keyboard access and visible focus, and show loading, empty,
disabled and error states. Keep information hierarchy clear without nesting
unnecessary cards. Inactive screens do no work; a hidden tab stops polling.
Observed and inferred time remain distinct, and daily views use civil days.
