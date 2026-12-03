# Wayland input feasibility — Phase 3 Task 7

Historical research recorded 2026-10-09/10, for a retired capture implementation. The current tracker uses Linux evdev for input pulses when available; this research does not assess that implementation. See [Getting started](../GETTING-STARTED.md).

At the time, Result: **aggregate input capability remains absent** on
both desktops. No input buckets or fabricated zero counts are emitted. This is
source inspection and local package/header inventory, not live event coverage.
No D-Bus/session/input probe, script load, nested desktop, plugin installation,
privilege change, evdev read or compositor patch was performed.

## Evidence and pins

Read-only local inventory used `dpkg-query -W` with package/status/version fields
and a filename search under `/usr/include`. Installed versions:

| Package | Version |
|---|---|
| kwin-wayland / kwin-common | 4:5.27.11-0ubuntu3 |
| plasma-workspace | 4:5.27.12-0ubuntu0.1 |
| gnome-shell | 46.0-0ubuntu6~24.04.15 |
| libmutter-14-0 | 46.2-1ubuntu0.24.04.16 |

`mutter` was not installed as a standalone package. `kwin-dev` and
`libmutter-14-dev` produced no installed entry; the include-file search found no
KWin, Mutter, Clutter or InputEventSpy development headers. This does not prove
input availability or absence of runtime APIs. No packages were installed.

1. KWin 5.27.11, exact commit `c328a2fd746a8c838b3d6d3c47475d8191d05b7f`:
   [script globals / callDBus / shortcut registration](https://github.com/KDE/kwin/blob/c328a2fd746a8c838b3d6d3c47475d8191d05b7f/src/scripting/scripting.cpp),
   [workspace properties and signals](https://github.com/KDE/kwin/blob/c328a2fd746a8c838b3d6d3c47475d8191d05b7f/src/scripting/workspace_wrapper.h),
   [window properties](https://github.com/KDE/kwin/blob/c328a2fd746a8c838b3d6d3c47475d8191d05b7f/src/window.h).
   These expose focused-window metadata and selected callbacks, not a complete
   passive keyboard/button/axis/motion stream. Registering chosen shortcuts
   cannot count unrelated keys. Cursor-position changes are not movement counts
   and are excluded by Vigil's privacy contract.
2. KWin 6.0.0, exact commit `1ddcb4e288c4f7dcecdc94efccd655b7e3666d30`:
   [InputEventSpy](https://github.com/KDE/kwin/blob/1ddcb4e288c4f7dcecdc94efccd655b7e3666d30/src/input_event_spy.h)
   is an internal C++ observer before input filters with pointer, wheel and key
   event hooks. This establishes a possible compiled route, not a JavaScript API
   or evidence of verified end-to-end counting. No compiled route was built.
3. Mutter 46.0, exact commit `c4753689e3413cd9332d885dd0297b3b7d9ba9ca`:
   [event routing](https://github.com/GNOME/mutter/blob/c4753689e3413cd9332d885dd0297b3b7d9ba9ca/src/core/events.c)
   has captured-input handling, early text-input consumption, shortcut handling,
   grabs and compositor/Wayland dispatch. A Shell stage captured-event handler
   cannot be assumed to observe every branch. The inspected upstream base is
   46.0; installed Mutter is downstream 46.2, so this is architectural evidence,
   not equivalence to the installed build. No extension event/filter coverage
   experiment was run.

Pins were resolved with read-only `git ls-remote` tag/peeled-tag queries. KWin
sources referenced here are GPL-2.0-or-later; no source code was adopted. GNOME
source was inspected only. The metadata adapter referenced in this historical study is no longer present in the repository.

## Feasibility matrix

`unsupported` means the allowed implementation does not supply this count.
`unverified-live` means source inspection suggests a possible investigation but
completeness is unproved. `complete` requires witnessed coverage evidence; **no
cell qualifies**. Counts must distinguish physical presses from releases/repeat,
continuous axis events from discrete scroll actions, and IME commits from keys;
those semantics have not been accepted or tested here.

| Desktop / surface | Key counts | Click counts | Scroll counts | Movement counts | Evidence |
|---|---|---|---|---|---|
| KDE 5.27 JS / native Wayland | unsupported | unsupported | unsupported | unsupported | 1 |
| KDE 5.27 JS / XWayland | unsupported | unsupported | unsupported | unsupported | 1 |
| KDE 5.27 JS / shell UI | unsupported | unsupported | unsupported | unsupported | 1 |
| KDE 5.27 JS / shortcuts | unsupported | unsupported | unsupported | unsupported | 1; chosen shortcut callback is insufficient |
| KDE 5.27 JS / IME | unsupported | unsupported | unsupported | unsupported | 1; no complete raw stream |
| GNOME 46 candidate event handler / native Wayland | unverified-live | unverified-live | unverified-live | unverified-live | 3 |
| GNOME 46 candidate event handler / XWayland | unverified-live | unverified-live | unverified-live | unverified-live | 3 |
| GNOME 46 candidate event handler / shell UI | unverified-live | unverified-live | unverified-live | unverified-live | 3; grabs/routing |
| GNOME 46 candidate event handler / shortcuts | unverified-live | unverified-live | unverified-live | unverified-live | 3; consumed events |
| GNOME 46 candidate event handler / IME | unverified-live | unverified-live | unverified-live | unverified-live | 3; text-input routing |

The shipped GNOME adapter implements no input observer; its current runtime
input capability is unsupported regardless of the research candidate statuses.
Plasma 6 metadata compatibility and compiled InputEventSpy counting are both
unverified-live for all five surfaces, outside the current 5.27 target. No
claim about Plasma 6 follows from testing the 5.27 JavaScript core.

Future authorized acceptance would require separate synthetic/nested trials and
real desktop sessions, each covering native and XWayland apps, panels/overview,
global shortcuts and IME composition. A test must compare expected aggregates
without persisting raw keys/text/coordinates and witness pause/lock/disconnect
loss. No such trial is claimed here, and a subset passing cannot mark the
desktop globally complete.

## Architecture decision: defer global input

Keep the metadata adapters and Task 2 session observer. Do not implement global
counts in this phase. KWin JavaScript cannot meet completeness. If the missing
coverage requires InputEventSpy in a compiled compositor plugin, a Mutter patch,
evdev or new privilege, stop that subfeature. Each adds compositor stability or
privilege exposure beyond this plan; there is no implementation scaffold here.
A future decision is whether to authorize a separately scoped investigation
of those costs. The current recommendation is to retain absent input capability.

Idle duration and logind lock/sleep state remain distinct from counts. The KDE
receiver starts with unknown lock state; Task 2 freshness/generation changes
invalidate context immediately, and unlock requires a fresh metadata event.
Neither idle nor focused-window changes reconstruct input activity. Gaps remain
explicit, never zero activity or continuous evidence.

State/decision/trap: synthetic JS and Rust tests validate metadata serialization,
capability rejection, nonce invalidation and ACK-driven dirty resampling, not
input coverage. A production zbus receiver and controlled lifecycle now exist in
`capture/src/kde.rs`, wired through the supervisor in main with None configuration.
That path remains inactive: no receiver has been opened on a live bus and no
script has been loaded. Task 10 must deploy explicitly and witness the implemented
sender/lifecycle binding, KWin unload, deadlines, reconnect and desktop metadata
before user-authorized live capture acceptance. This supersedes the earlier
implementation-only receiver deferral; global input remains deferred unchanged.
Event silence is not a transport failure: stationary and no-focus snapshots keep
the authenticated receiver connected. `contextAvailable` readback distinguishes
latest focused/unavailable metadata; freshness checks do not reconstruct coverage
or unload the event source. Paused-time tests cover quiet periods, null focus,
automatic focus recovery, owner/session loss and explicit stop without live input.
