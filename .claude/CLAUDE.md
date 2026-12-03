# Vigil

## Interactive first-time setup

When someone asks to install, set up, configure or customize Vigil, follow `docs/AGENT-SETUP.md`. Interview them step by step about what counts as work, categories and rules, AI attribution, Overview widgets and components, Journal and habits, Pomodoro and check-ins, and optional local MCP access. Apply their choices and verify the result; explain platform and privacy limits.

Activity tracker: one local browser dashboard (http://vigil.localhost:5610/, the fixed address the tray opens; http://127.0.0.1:5610/ also works; no Electron) with Rust capture/store and a focus guard. Boundaries: `docs/ARCHITECTURE.md`, `docs/RUNBOOK.md`.

**Verify:** `scripts/verify` (runs `pnpm run verify`: Node tests, Rust capture tests and whitespace checks; npm refuses the devEngines pin).
`node --test test/` breaks on this Node version; `npm test` is the Node runner. Isolated dashboard checks use fresh XDG roots, `VIGIL_GUARD_LAYOUT=vigil`, a private runtime (short path: the tracker socket must fit SUN_LEN), a private `trackerd serve` on a copied `context.sqlite3`, and `VIGIL_APP_PORT` other than 5610. Capture/guard buttons call the real `systemctl --user`: do not click them in a copy.

## Layout

`traybar/` the always-on Rust tray (`vigil-tray`, unit `vigil-tray.service`): icon, menu, focus start, pause, status, intervention trigger, Open Vigil (xdg-open of the dashboard address); `app-server/` the on-demand local server (`vigil-app.socket` on 127.0.0.1:5610, `vigil-app.service` exits after 10 idle minutes) with every channel handler; `renderer/` rendering (React); `trackerd/` observations and storage; `daemon/` enforcement; `shared/` dependency-free ESM; `helper/tw-hosts` the root boundary.

## Hardware

- One renderer page; inactive screens are lazy and do no work. A hidden tab polls nothing and closes its event stream, so the server can exit. Requests, polling, caches and queues are bounded, with no overlapping polls.
- Capture, OCR and model work run native or in the background, never in the renderer; no duplicate capture or model processes. External model processes are not supervised by Vigil.
- Builds use `CARGO_BUILD_JOBS=2` or lower and `ionice -c3`; `/proc/pressure/io` shows machine-wide contention.

## Invariants

- No Electron anywhere: the release ships `app-server/` run by `/usr/bin/node` (v18: no newer Node APIs there) and no sudo step. `pnpm app` serves the built renderer locally; `pnpm start` starts the tracker and dashboard together.
- One authoritative tracking coordinator; unavailable never means recording. Tests and assembly never start or enable capture.
- Untrusted DOM content goes through `h()` as text nodes and attributes; no innerHTML. The one bridge is the channel table in `shared/app-channels.mjs` (server routes and `renderer/src/http-bridge.ts` both use it); no renderer FS/SQL/shell. The server binds only 127.0.0.1; API calls need the token file `~/.config/vigil/app-token` (0600, never logged or printed) or its HttpOnly SameSite=Strict cookie plus the exact page Origin; bad Host or foreign Origin is refused.
- State is written with `writeAtomic` (tmp, fsync, rename); guard idle is zero-write.
- `tw-hosts` hardcodes `/etc/hosts` and keeps strict domain validation, flock, marker-safe removal, symlink rejection and its narrow block/unblock interface.
- Cgroup freeze only `/app.slice/app-*.scope`, with thaw state persisted. Protected processes are never blockable; process matching is case-insensitive.
- The app picker uses the daemon snapshot; sessions snapshot blocklists at start. The guard reads only non-dot JSON controls; the 2-second drain owns correctness.
- Friction reasons, escape hatches, profile autosave and unmount flush stay. Allow mode never blocks arbitrary raw processes.
- Extension key and the read-only `com.timewatcher.bridge` identity stay.
- KDE/Wayland, 24-hour clock, system theme, no window controls in the page (the browser owns the window).
- Observed time and inference are separate; displays never double duration. Days are civil days with DST, not fixed 24 hours.
- Copied assets and fonts carry licence and provenance in `docs/THIRD-PARTY.md`.
- Accepted visual references and a real browser check go beyond fixture tests.
