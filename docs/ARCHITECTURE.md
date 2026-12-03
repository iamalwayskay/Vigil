# Vigil Architecture

Vigil has three independently owned runtime layers. Understand the boundaries
before changing anything: most bugs in this class of app come from two components
disagreeing about state, and the design exists to make that impossible. The
repository topology below is implemented and tested; the installed machine remains
on the legacy TimeWatcher guard identity until the consent-gated cutover is applied.

```
┌──────────────────────────────────────────────────────────────┐
│ Electron GUI (electron/main.mjs + preload.cjs + renderer/)    │
│  - window, tray, friction tokens, config validation           │
│  - NO enforcement logic, NO process enumeration               │
└──────────────┬───────────────────────────────────────────────┘
               │ files only: state.json / ps.json (read),
               │ control/<ts>.json (write), config.json (write)
┌──────────────▼───────────────────────────────────────────────┐
│ Vigil guard (daemon/timewatcherd.mjs, vigil.service)         │
│  - 2s tick: drain control → scan /proc → kill/freeze          │
│  - 30s: re-assert hosts block                                 │
│  - owns state.json, ps.json, history.jsonl                    │
└──────────────┬───────────────────────────────────────────────┘
               │ sudo -n (NOPASSWD, this one binary only)
┌──────────────▼───────────────────────────────────────────────┐
│ /usr/local/sbin/tw-hosts (root, from helper/tw-hosts)         │
│  - marker block in /etc/hosts, block|unblock, nothing else    │
└──────────────────────────────────────────────────────────────┘
```

The unprivileged `vigil-capture.service` is a separate evidence layer. It owns
the XDG Vigil capture roots and an owner-only Unix socket; it is not part of the
enforcement guard and remains installed-disabled. Electron owns only
`$XDG_CONFIG_HOME/vigil/electron`. The guard owns
`$XDG_CONFIG_HOME/vigil/guard` and `$XDG_STATE_HOME/vigil/guard`.

## Staged identity cutover

`scripts/vigil-cutover.mjs` provides deterministic `--dry-run`, hash-bound
`--apply` and hash-bound `--rollback` modes; `install.sh` is only its router. The
dry run observes exact old/new installed identities, five durable guard files,
source artifacts and preserved legacy boundaries, then emits separate contract,
observation and combined manifest hashes. Apply is rejected outside a clean
canonical checkout or when either approved hash has changed.

The legacy daemon accepts one fixed `prepare-handoff` control command. It stops
timers and the action dispatcher, releases enforcement, fsyncs durable files and
writes a manifest-bound receipt before exiting. It does not terminate the logical
focus session or append an end record. The transaction checkpoints prior bytes,
migrates only config, state, history, action nonce and action receipts, installs
one conflicting Vigil guard identity and proves it is running. Failure restores
the prior identities and one legacy guard. Explicit rollback quiesces Vigil and
reverse-copies its current durable guard files before restoring the legacy unit;
unrelated post-cutover drift is refused.

Every state-changing transition is preceded by a hash-bound phase journal. A later
`--recover` resumes an interrupted apply or rollback from the durable checkpoint,
guard-set and rollback-payload records. Recovery is fail-closed: it does not guess
from a partially published optional file. Apply/rollback also prove capture is
disabled, inactive and PID-less with no socket/process, and prove exactly one guard
through systemd state, control group, enablement links, drop-ins, autostart entries
and exact daemon argv.

TimeWatcher legacy roots are fixed HOME paths. Custom XDG roots select only the
Vigil guard, Electron and capture layouts, preventing environment-dependent
handoff of the wrong files.

User-visible names change to Vigil, but several internal identities intentionally
do not: the dispatcher ID is `timewatcher-guard`; `/usr/local/sbin/tw-hosts` and
its sudoers rule keep their narrow contract; and the TimeWatcher enforcement
extension plus `com.timewatcher.bridge` remain the site-blocking boundary. The
cutover hashes them before and after. It repairs only the bridge runtime's existing
absolute target by installing the reviewed four-file import closure; it does not
rewrite extension, native-host script or browser manifests.

## Design invariants (the "why" behind the laws in CLAUDE.md)

**1. GUI and daemon share no memory — only files.**
`state.json` (daemon→GUI), `control/*.json` (GUI→daemon, one command per file, timestamp-named, consumed+deleted), `config.json` (GUI writes after `validateConfig`; daemon hot-reloads via fs.watch with fallback to `DEFAULT_CONFIG` + journal log on invalid). No sockets, no IPC server. Rationale: either side can crash at any time and the survivor just re-reads disk; a hard power cut mid-write is survived because every write is `writeAtomic` (tmp file → fsync → rename). The GUI watches files with `fs.watch` on the *directory* plus `fs.watchFile` 1s polling — plain `fs.watch(file)` goes stale after the first rename-replace.

**2. Enforcement never depends on the GUI existing.**
The daemon is a systemd `--user` service (`daemon/vigil.service` after cutover;
`daemon/timewatcher.service` is the legacy handoff identity). The units conflict,
so both cannot be active. `Restart=on-failure`, and `ExecStopPost=sudo -n tw-hosts
unblock` fires on *every* exit path including SIGKILL — the system fails **open**
(hosts unblocked) by construction. On boot the daemon resumes a persisted active
session, or if `endsAt` passed while down, runs a clean expiry: thaw persisted
`state.frozen` cgroups, defensive sweep of `app.slice` for any
`cgroup.freeze==1`, history line `reason:"expired-while-down"`, hosts unblock.

**3. Session logic is a pure reducer.**
`daemon/session.mjs` `reduce(state, cmd, now)`: `idle → active(profileId, startedAt, endsAt) → idle`. Absolute `endsAt` epoch ms — remaining time is always `endsAt - Date.now()`, so suspend/resume costs nothing. Crucially, `reduce` returns the **same object** when nothing changed; the daemon persists only on identity change → an idle daemon does literally zero disk writes (this box's known failure mode is I/O-starvation freezes; a 2s fsync loop is not acceptable). Expiry is detected from the *old* state (`Date.now() >= state.endsAt`) so `endSession` still sees `startedAt`/`profileId` for the history line — do not "simplify" this back into the reducer's return value.

**4. One matcher, used twice.**
`daemon/procs.mjs` `matchesTarget(proc, target)` matches on `comm` OR `basename(exe)` OR `basename(argv[0])` (Electron apps have generic/truncated comms). The **enforcer** uses it to kill/freeze; the **picker snapshot** (`daemon/appregistry.mjs buildSnapshot`) uses the same identity to group rows. This is the anti-glitch core: what the picker shows is exactly what the enforcer sees. The renderer performs zero process interpretation — it renders `ps.json` rows verbatim (produced on demand via the `ps-snapshot` control command, since scanning is cheap but not free).

**5. Kill vs freeze.**
Kill: SIGTERM, escalating to SIGKILL after the pid survives 3 ticks (`pendingKill` map, GC'd each tick against the live-matched set — otherwise pid reuse would skip the SIGTERM grace). Freeze: resolve the pid's cgroup from `/proc/PID/cgroup`; `freezableCgroup` accepts ONLY paths ending `/app.slice/app-*.scope` (leaf app scopes — freezing `session.slice` freezes the desktop); write `1` to `cgroup.freeze`; path recorded in the in-memory `frozen` set AND persisted as `state.frozen`. Already-frozen cgroups are skipped each tick (no re-freeze/re-log). Unfreezable targets fall through to kill. Session end thaws everything.

**6. Hosts blocking is asserted, not set.**
`tw-hosts block <domains…>` rewrites the marker block (`# >>> timewatcher >>>` … `# <<< timewatcher <<<`) with `0.0.0.0 domain` + `www.` variant, then `resolvectl flush-caches`. The daemon re-runs it every 30s during a session → manual hosts edits self-heal, which is the cheapest friction multiplier in the app. All tw-hosts invocations from the daemon are serialized through a promise chain (`hostsQueue`) whose links always resolve — an in-flight `block` can never land after `endSession`'s `unblock`, and one failed op can't wedge the chain. Helper hardening: flock on `/run/tw-hosts.lock`, strict per-domain regex before any write, orphan-BEGIN-safe strip (while skipping, only `0.0.0.0 ` lines are swallowed; any other line ends skip mode — an unpaired marker cannot eat the tail of /etc/hosts), symlink rejection, 1..200 domain cap.

**7. Privilege boundary = one binary, one verb-pair.**
`/etc/sudoers.d/timewatcher`: `<user> ALL=(root) NOPASSWD: /usr/local/sbin/tw-hosts` — exact path, no wildcards, validated with `visudo -cf` before install (a sudoers typo can brick sudo). Threat shape accepted by design: code running as that user can null-route any domain (availability degradation only — the IP is hardcoded `0.0.0.0`, never attacker-controlled redirection). For a self-imposed blocker on the owner's box this is the right scope; do not widen the helper's interface.

**8. Friction lives in the Electron main process.**
`tw:beginStop` issues `{token, phrase}` (12 words, `crypto.randomInt` over an embedded wordlist); `tw:stop` is honored only for mode `none`, or a valid token with the typed phrase matching case-insensitively/whitespace-normalized (hold mode: token alone suffices — the hold timer runs in the renderer but the token still gates). Token is single-use, not invalidated by failed attempts (retries are fine — it's friction, not auth). Known-and-accepted bypass: renderer could `saveConfig(friction.mode='none')` then stop; also devtools. Both equivalent to the documented escape hatch. **Never escalate this into real security** — the product's psychology depends on a breakable-but-effortful lock.

**9. App registry (picker backend) details.**
`.desktop` sources: `/usr/share/applications`, `/usr/local/share/applications`, `~/.local/share/applications`, `/var/lib/snapd/desktop/applications`; user overrides system per basename; `NoDisplay`/`Hidden`/non-Application skipped. `execMatchKey` strips `%u/%U/%f/%F`, unwraps `env`/`sh -c`/`bash`, resolves flatpak via `--command=` or app id. Join priority: execKey → StartupWMClass → lowercased Name → unique-token fallback (`google-chrome-stable` → token `chrome`; ambiguous tokens yield no match; `GENERIC_EXEC_KEYS` denylist blocks launcher-style Execs like `gsettings` from claiming procs). Icons: absolute → hicolor 256/128/64/48/scalable → `~/.local/share/icons` → pixmaps (png/svg/xpm) → snap theme dirs → `null` (renderer shows a monogram tile; `img onerror` also falls back). Registry cached 30s keyed on directory mtimes (known limit: in-place `.desktop` edits don't invalidate until restart — acceptable). Noise filters: PROTECTED_PROCS, `-helper` suffixes, `chrome_crashpad`, zygote/renderer-type argv.

**10. Renderer discipline.**
No framework. `ui/app.js` provides `h()` (createElement + text nodes + setAttribute — the only DOM builder; there is deliberately no `innerHTML` in the codebase), a hash router, and a pub/sub store fed by `window.tw.onState`. Screens export mount functions returning cleanup functions; cleanups must remove modals, document-level listeners, and intervals (the friction modal and the 1s ring tick are the two that leaked once already). Re-renders are skipped while a text input inside the screen has focus (store pushes otherwise wipe in-progress typing); the active focus screen updates via its 1s `tick()` instead of full rebuilds. `preload.cjs` is the entire API surface (contextIsolation on, nodeIntegration off): getState, onState, start, beginStop, stop, saveConfig, requestPs, daemonStatus, restartDaemon, repairHosts. IPC handlers in main validate everything (durationSec finite + 60s..7d, profileId must exist, saveConfig runs `validateConfig` and returns `{ok:false, errors}`) — the daemon additionally tolerates unknown/garbage commands.

## Data files

The table names post-cutover guard paths. Before cutover, the same relative files
remain under `~/.config/timewatcher` and `~/.local/state/timewatcher`. Only the
five durable files named above migrate; `control/` and `ps.json` start fresh.

| File | Owner | Content |
|---|---|---|
| `$XDG_CONFIG_HOME/vigil/guard/config.json` | GUI writes, daemon reads | `{version:1, profiles:[{id,name,emoji,apps:[{proc,mode}],sites:[]}], friction:{mode,holdSeconds}, notifications, schedules:[]}` |
| `$XDG_STATE_HOME/vigil/guard/state.json` | daemon | `{active,profileId,startedAt,endsAt,kills:[≤50],frozen:[cgroups]}` or `{active:false}` |
| `$XDG_STATE_HOME/vigil/guard/control/*.json` | GUI writes, daemon consumes | `{cmd:'start',profileId,durationSec}` / `{cmd:'stop'}` / `{cmd:'ps-snapshot'}` |
| `$XDG_STATE_HOME/vigil/guard/ps.json` | daemon (on demand) | `{at, rows:[{key,displayName,icon,pids,desktopMatched}]}` |
| `$XDG_STATE_HOME/vigil/guard/history.jsonl` | daemon (append-only) | typed session, block, app-pass and site-pass records; Electron reads only a byte- and row-bounded reverse tail |

## Module dependency rules

- `shared/` imports nothing project-local; imported by daemon, main, AND renderer (must stay dependency-free browser-safe ESM).
- `daemon/*` may import `shared/`; never `electron/` or `renderer/`.
- `electron/main.mjs` may import `shared/`; never `daemon/` internals (it talks to the daemon via files like everyone else). Exception: none currently — keep it that way.
- `renderer/` imports `shared/config.mjs` (for `sanitizeDomain`/validation mirroring) and nothing else outside `renderer/`.

## Testing model

Pure functions get `node:test` suites (`test/*.test.mjs`, run with `npm test`): reducer transitions, matcher rules, cgroup guard, domain sanitizer, config validation, desktop-entry parsing, snapshot building, atomic IO. The side-effect shells (`timewatcherd.mjs`, `main.mjs`) are covered by **live drills** instead (see RUNBOOK) — they were each verified end-to-end on this machine, including SIGKILL recovery, corrupt-state boot, freeze/thaw, and protected-proc injection. When you change a shell, re-run the matching drill; when you change a pure module, extend its test file first.

---

## v1.1 additions (2026-07-04)

**Intervention popup + passes.** When state.json gains a new kill event, Electron main opens a singleton frameless always-on-top popup (`ui/popup.html`, `showInactive()` so it never steals keystrokes; one per app per 60s): "Back to work." with [Fine] and [I need it — request 5 minutes]. The request path runs the same friction challenge as end-early plus a required reason, then sends the `pass` control command. The daemon stores `state.passes = {procLower: {until, reason}}`, skips matching targets while a pass is live, prunes lazily each tick, and logs `{type:'pass'}` to history. Passes are cleared on session start.

**Attempt history.** `history.jsonl` is now typed: `{type:'block', proc, how, count, at, sessionId, profileId}` per aggregated block event (one per target per tick — `count` = processes hit), `{type:'pass', …reason}`, `{type:'session', …reason, detail(stop reason), startedBy:'user'|'schedule'}`. The Profiles screen's Activity card renders it per-profile via the `tw:history` IPC (last 500 lines max, newest first).

**Unified bounded day read.** `electron/day-read-model.mjs` reverse-tails
`history.jsonl` under fixed byte/row caps and joins it with the authenticated,
cursor-bounded Vigil timeline behind the fixed `tw:day` IPC. TimeWatcher focus
sessions (`focus-session`), admitted Vigil capture runs (`observation-run`), application
focus observations and Idle intervals remain separate typed records. No renderer
filesystem or database access is exposed. Idle availability remains unknown on
incomplete pages and becomes explicitly unavailable only at snapshot completion.

**Rootless Idle evidence.** The capture service extends its existing logind
observer with `IdleHint` and `IdleSinceHintMonotonic`; it does not create a second
D-Bus observer or read input content. Idle is configured and started explicitly,
clamps its first interval to the consent boundary, closes before lock, suspend,
logout, disconnect, pause or stop, and turns invalid/future/regressing hints into
unavailable gaps. Schema 6 freezes later Idle and admitted-run closures for
stable paginated timeline cursors.

**Independent source control.** Privacy & Health renders a fixed Window, Idle,
Network, Screen and Input matrix from exact normalized service readback. Electron
serializes every toggle against one fresh full-vector configuration: active
capture is stopped and proved closed, exactly one kind is changed while all
other IDs/flags are retained, the result is verified, and only a previously
active run is restarted and re-verified. Hard Pause publishes paused only after
all producer closers finish; a concurrent Stop is the stronger terminal intent.
Current health and the latest durable per-source gap are separate fields.

**Review data.** Schema 7 stores canonical `ReviewConfig` revisions and normalized
projects, category/attribution rules and targets. Corrections append complete
category/project snapshots against immutable Window evidence; raw event JSON,
clocks and evidence search rows are never rewritten. Journal edits and deletes
append revisions/tombstones, while a separate contentless FTS contains only the
latest live text. Retention removes complete correction/Journal identities so an
older revision cannot reappear.

`GET /v1/review/day` takes a half-open range of at most 24 hours and returns a
complete bounded projection or an error. Window evidence supplies candidate
time; Idle and relevant gaps split/subtract it; boot/session boundaries prevent
merges and switch chains. Network contributes only positive trusted correlated
context. SQLite reads are interrupted on request cancellation, and result caps
apply after actual three-way range intersection.

Schemas 8–9 distinguish user and generated-review Journal entries and add
minimum/maximum target direction. The enriched `/v1/day-review` supports civil
day ranges up to 36 hours; `/v1/week-review` evaluates seven explicit bounds
from one database snapshot. Coverage subtracts matching Idle and admitted-run
gaps, and below 70% the response is partial and suppresses strong verdicts.
Insights and `/v1/ask` are bounded deterministic projections with exact
evidence or Journal citations; Ask does not generate uncited explanations.

Electron exposes fixed normalized IPC for Today, Timeline, Review, Insights,
Journal and Ask. Renderer payloads are exact-key normalized, and citations
navigate to the exact timeline interval or Journal identity rather than a
label-shaped approximation.

**Schedules.** `daemon/schedule.mjs` `dueSchedule(now, schedules, firedMap)` — pure resolver handling midnight-crossing windows; the daemon checks it each tick when idle, never preempting a live session, and records `state.scheduleFired[id] = windowStartMs` (kept across sessions) so an early-ended block doesn't re-fire in the same window. Scheduled sessions run to the window's end.

**Session blocklist snapshot.** `startSession` snapshots the profile's apps/sites into `state.sessionApps`/`sessionSites`; enforcement and hosts use snapshot ∪ live profile. Effect: mid-session adds are instant (config hot-reload), removals wait for the next session.

**Control protocol hardening.** Commands are only non-dot `*.json` files; `writeAtomic` tmp names are dot-prefixed (`.tmp-<pid>-<name>`). Regression this fixes: the daemon parsed-and-deleted a complete-JSON tmp file before the GUI's rename → ENOENT uncaught exception dialog.

**Case-insensitive matching.** `matchesTarget` and `isProtectedProc` lower both sides (Discord regression). The picker join stays display-cased; identity is lowercase.

**GUI shell.** Frameless window + in-app titlebar (drag region, min/close via `tw:winMin`/`tw:winClose`), `Menu.setApplicationMenu(null)`, `nativeTheme.themeSource='system'` with dual palettes in app.css (dark `:root`, light via `prefers-color-scheme`), sentence-case copy. The v1.1 human name was "Time Watcher"; the current repository identity is "Vigil". `process.on('uncaughtException')` in main logs to `gui-error.log` instead of the OS dialog. New IPC: pass, testSite (dns.lookup 0.0.0.0 check), history, winMin/winClose/popupDismiss. The old recent-sites/History IPC was removed; Vigil does not read browser profile databases.

## v1.2 additions (2026-07-04) — browser extension + allowlist mode

**Per-profile mode.** `profile.mode: 'block' (default) | 'allow'`. Block mode = today's semantics. Allow mode flips both lists: apps = "only these may run" (daemon kills any OTHER desktop-matched GUI app — background/system procs structurally untouchable, plus PROTECTED_PROCS, ALWAYS_ALLOWED browsers/timewatcher, live passes), sites = "only these are reachable" (extension-enforced ONLY — the hosts file cannot express "everything except", so `hostsBlock()` no-ops in allow mode).

**Extension (extension/, MV3, ID pinned via manifest key → gmhlnfhhckcbnpffhgalemdlekdccdii).** `background.js` connects to the native bridge, applies `declarativeNetRequest` dynamic rules from `rules.mjs` (block mode: one requestDomains block rule; allow mode: block-all + higher-priority allow rule incl. localhost), and sweeps already-open violating tabs to `blocked.html?orig=…` — this closes the warm-connection/open-tab loophole DNS blocking can't reach. The blocked page polls policy every 5s and self-returns when its URL becomes allowed. Rules persist while the service worker sleeps; a 30s alarm reconnects the port. `rules.mjs` is imported by BOTH the worker and node:test.

**Native bridge (extension/host/tw-bridge.{sh,mjs} → com.timewatcher.bridge).** Chrome-spawned, read-only: watches state.json + config.json, computes `buildPolicy(state, config)` (daemon/policy.mjs, pure, tested), pushes on change over the 4-byte-LE-length + JSON framing. Manifest installed to ~/.config/{google-chrome,chromium}/NativeMessagingHosts by install.sh step 7; the extension itself is loaded unpacked once (Settings screen documents this).

**Site passes.** Control cmd `allow-site {domain, reason}` (reason required via `tw:allowSite`; no phrase — deliberately lower friction than app passes) → `state.sitePasses[domain] = {until: endsAt, reason}` + `{type:'site-pass'}` history line. Block mode: hosts re-asserts minus passed domains (hole-punch) and the policy drops them; allow mode: policy unions them in. Pruned lazily with app passes.
