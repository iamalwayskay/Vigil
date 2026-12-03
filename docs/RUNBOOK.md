# Vigil Runbook

Operational commands, debugging, drills, and recovery. The historical TimeWatcher
drills below were executed on this box during the v1 build (2026-07-04). The Vigil
identity cutover was applied again with the complete tracker package on
2026-10-29. Vigil is the sole installed writer. Donor services and launchers are
inactive and unregistered. The supported Node runtime is `>=18.19.1`.

## Current live package — 2026-11-22

The active release is
`c7692352c4404ddc782ed38f145a0bf42a4a5d69712e4e5049599937a8fd0081` (2026-11-22).
`vigil.service`, `vigil-activity.service`, `vigil-tracker.service`,
`vigil-classifier.timer` and `vigil-tracker-watchdog.timer` are active and
enabled. The tracker serves the dashboard server
through `/run/user/1000/vigil/tracker.sock` at mode 0600. Port 5600 must bind only to 127.0.0.1 through `vigil-browser.socket`; its native proxy forwards to the existing collector API on 5602. The collector root remains 404; the old dashboard is not served. `vigil-browser.socket` is enabled with the graphical session; `vigil-browser.service` is socket-activated.

### Dashboard in the browser (releases that ship `systemd/vigil-app.socket.in`, from 2026-11-22)

Vigil's dashboard is a local web page: **http://127.0.0.1:5610/** in Firefox.
There is no Electron in the release and nothing to install with sudo.

- `vigil-app.socket` (enabled with the graphical session) listens on
  `127.0.0.1:5610` only. The first connection starts `vigil-app.service`
  (`/usr/bin/node release/DIGEST/app/app-server/server.mjs`); it serves
  `renderer/dist`, `POST /api/<channel>` and one event stream
  (`/api/events`), and exits 0 after 10 minutes with no request and no open
  event stream. A tab closes its stream while hidden, so a background tab does
  not keep it running. The next visit starts it again.
- Token: `~/.config/vigil/app-token` (64 hex, mode 0600), created by the tray,
  the launcher or the server, whichever runs first. Never print or log it.
  The tray opens `http://127.0.0.1:5610/#token=…`; the page keeps it for the tab,
  strips it from the address bar, and trades it for an HttpOnly SameSite=Strict
  session cookie (an HMAC of the token, not the token), so a bookmark of the
  plain address works afterwards in that browser profile.
- API requests need the token header, or the cookie plus the exact page Origin;
  a Host other than `127.0.0.1:5610`/`localhost:5610`, a foreign Origin or a
  cross-site `Sec-Fetch-Site` gets 403, a missing or wrong token 401.
- Exports (Markdown, PNG) arrive as browser downloads. The browser owns the
  window, so the in-page minimise/maximise/close controls are gone.

### Tray (releases that ship `tray/vigil-tray`, from 2026-11-21)

Login starts `vigil-tray.service` (enabled under `graphical-session.target`), a
small Rust program from `traybar/`: tray icon, tooltip, the focus menu, pause
capture, the 5-second status refresh, the guard state watch and the "Back to
work" trigger. It runs no window and no web engine. "Open Vigil" (or a click on
the icon) runs `xdg-open http://127.0.0.1:5610/#token=…` in its own
`app-vigil-*.scope` through `systemd-run`; an intervention opens
`#intervention&token=…`, at most once per app per 60 s, as a new tab. The
release `vigil` launcher (desktop entry, `~/.local/bin/vigil`) opens the same
address; `vigil --hidden` exits at once. Quit in the tray menu stops the tray
until the next login; `systemctl --user start vigil-tray.service` brings it
back. A failed focus start shows a desktop notification. Releases before
2026-11-22 opened an Electron window instead; rollback restores that.

```sh
systemctl --user is-active vigil-tray.service vigil-app.socket
busctl --user list | grep StatusNotifierItem          # one row for vigil-tray
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5610/            # 200
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:5610/api/getState   # 401
systemctl --user is-active vigil-app.service          # inactive after 10 idle minutes
pgrep -c electron                                     # 0
```

Check the live stack with:

```sh
systemctl --user is-active vigil.service vigil-activity.service vigil-tracker.service vigil-classifier.timer vigil-tracker-watchdog.timer vigil-browser.socket vigil-app.socket vigil-tray.service
systemctl --user is-enabled vigil.service vigil-activity.service vigil-tracker.service vigil-classifier.timer vigil-tracker-watchdog.timer vigil-browser.socket vigil-app.socket vigil-tray.service
test -S /run/user/1000/vigil/tracker.sock
curl --unix-socket /run/user/1000/vigil/tracker.sock http://vigil.local/health
ss -ltnp '( sport = :5600 or sport = :5602 )'
curl http://127.0.0.1:5600/api/0/info
curl -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5600/ # 404
```

## Historical Vigil identity cutover (applied 2026-10-23)

The Task 6 package workflow below superseded the old canonical-checkout and
libexec installation paths at that checkpoint. Installed identities then
resolved to release
`ab389bb166216de35d6fa37da81f83b110f6cd9d78d5a85c099bbc8b1ced3ac7`.
The transaction journal is active; the original machine-specific recovery
evidence is not part of this repository.

## Packaged desktop (Task 6)

Build with `npm run package`, then verify the reported digest directory with
`node scripts/package-vigil.mjs verify --release /path/to/vigil/release/DIGEST`.
All owned runtime paths are inside that release. There is no mutable runtime
selector: building another release cannot retarget installed registrations. Pass
the same explicit digest path with `--release` to guard dry-run/apply and package
activation. Guard checkpoint, cutover marker and activation journal bind that path,
its digest, and the rendered registration hashes.
Builds use max two Cargo jobs, nice 10 and idle I/O priority, stopping when full
I/O or memory PSI avg10 reaches 5%. This package reuses the local dev compilation
cache and strips debug symbols; it does not establish the resource-budget gate.

Tracker commands (releases built from 2026-11-13): the build compiles `trackerd/`
(`cargo build --release --locked`) and ships the stripped binary as
`release/DIGEST/tracker/trackerd`. `vigil-tracker.service` runs `trackerd serve`,
`vigil-classifier.service` runs `trackerd classify --limit 96` and
`vigil-tracker-watchdog.service` runs `trackerd watchdog`. The tracker unit sets
`VIGIL_TRACKER_ASSETS=release/DIGEST/tracker/activitywatch_context/static`,
`VIGIL_CAPTURE_HELPER`, `VIGIL_OCR_PYTHON=release/DIGEST/tracker/.venv/bin/python`
and `PYTHONPATH=release/DIGEST/tracker`: the Rust service starts the short-lived
Python OCR worker (`activitywatch_context.ocr_worker`), so the venv and
RapidOCR/ONNX packages stay in the release. `release/DIGEST/classify` runs
`trackerd classify` at nice 15 and idle I/O. Older releases have no `trackerd`
and run `tracker/.venv/bin/python -m activitywatch_context.service|worker|watchdog`;
they stay valid activation and rollback targets. Sealing rejects a release whose
three tracker units mix the two commands, or whose units name `trackerd` without
the binary, the OCR worker and the Dayflow assets. Activation checks the loaded
`ExecStart` of all three tracker units against the release's own templates.
`--rollback-package` restores the prior unit bytes and does not re-check the
loaded tracker commands.

Before live deployment, stage with:

```sh
./install.sh --stage-package --root /absolute/new-private-root --release /path/to/vigil/release/DIGEST
systemd-analyze --user verify /absolute/new-private-root/config/systemd/user/vigil-tracker.service /absolute/new-private-root/config/systemd/user/vigil-classifier.service /absolute/new-private-root/config/systemd/user/vigil-tracker-watchdog.service
./install.sh --rollback-stage --root /absolute/new-private-root
```

Stage enablement is represented by relative symlinks. `systemctl --user --root`
cannot inspect a user-manager root on this system; use unit verification and an
explicitly named transient test unit with private XDG roots for process drills.
Never start the guard's real hosts helper in a fixture: use the existing isolated
guard/cutover tests. `--rollback-stage` refuses changed registrations and retains
all evidence and package files. No live manager or donor registration is touched.

Task 7 ordering: freeze/stop donor writers, import their final tail and prove
parity; apply the existing hash-bound guard handoff from this clean Vigil checkout
while capture remains disabled; then activate the verified package:

```sh
./install.sh --dry-run --release /path/to/vigil/release/DIGEST
./install.sh --apply --release /path/to/vigil/release/DIGEST --manifest-sha256 GUARD_MANIFEST_HASH --observation-sha256 OBSERVATION_HASH
./install.sh --activate-package --release /path/to/vigil/release/DIGEST --cutover GUARD_MANIFEST_HASH
```

Activation requires the matching guard cutover marker, an active Vigil guard,
inactive TimeWatcher/context services, and disabled inactive capture on first
activation. It snapshots all guard/observer/desktop/autostart/launcher registrations
and the marker, publishes the exact selected paths, then verifies disk hashes and
loaded systemd commands before starting services. The unchanged guard digest is
not restarted. A later package upgrade quiesces both services first, preserving
the active focus session through the guard's durable handoff (never plain SIGTERM),
and starts only after all registrations agree on the new digest. The
transaction journal is `$XDG_STATE_HOME/vigil/package/transaction.json` (normal
XDG defaults apply). Failed activation automatically restores prior registrations.
An interrupted transaction must be rolled back before another activation.

Reverse the layers in order:

```sh
./install.sh --rollback-package
./install.sh --rollback --manifest-sha256 GUARD_MANIFEST_HASH
```

The first command disables/stops the packaged observer and restores all prior
registration bytes, modes, marker and exact release paths. Release-upgrade rollback
also handoffs/restarts the guard and restores the prior observer active/enabled
state; first-install rollback leaves its unchanged guard running. Evidence and
releases survive. The second restores the legacy guard
through its durable handoff. `--uninstall-package` is the first operation's alias;
it is not a data purge or root-helper removal. Registration drift is an error.

The installed observer's `--restore-capture` flag consumes the separate
owner-only `capture-intent.json`: Start arms it, explicit Pause/Stop revoke it,
ordinary service shutdown retains it. It waits at most 30 seconds for a fresh
unlocked desktop; source readiness and portal authority remain mandatory.
Start publishes no Starting state before durable intent succeeds. Explicit Pause
or Stop also vetoes the process's one-shot startup restore even if saving intent
fails (for example ENOSPC); repairing storage cannot silently re-arm that restore.
Normal
`npm run app`/native development launches do not restore capture. Classifier jobs
stay one-at-a-time inside the observer and read the shared router; the finite
`release/DIGEST/classify --stage ROOT --limit 0` reports exact backlog coverage
without model work. A real reboot, live dual-display/OCR and resource acceptance
remain Task 7 checks; staged tests are not evidence of a reboot.

## Guard identity handoff

The repository's product/window/tray/desktop identity is Vigil. Installed identity
migration is a separate deterministic transaction. It preserves three independent
roots: Electron user data at `$XDG_CONFIG_HOME/vigil/electron` (left by releases before 2026-11-22; current releases write none), guard config/state
at `$XDG_CONFIG_HOME/vigil/guard` and `$XDG_STATE_HOME/vigil/guard`, and the
existing capture config/state/data roots. The old TimeWatcher config/state are
always read from HOME (`~/.config/timewatcher`, `~/.local/state/timewatcher`), not
from custom XDG roots.

Read and save the dry-run JSON first:

```bash
./install.sh --dry-run --release /path/to/vigil/release/DIGEST > vigil-cutover-manifest.json
bash scripts/install-vigil-capture.sh --cutover-inventory > vigil-capture-inventory.json
```

Both commands are read-only. The first inventories the exact old/new unit,
enablement link, launcher, desktop and five-file guard migration; source artifacts;
and the preserved helper/sudoers/extension/native-bridge/capture boundary. It emits
`contractHash`, `observationHash` and `manifestHash`. The capture installer's
`--cutover-inventory` mode independently reports the installed capture unit,
legacy/new desktop, guard and launcher identities, and hashes the TimeWatcher
extension and `com.timewatcher.bridge` registrations. Neither command starts a
service or reads activity content.

`--apply` is consent-gated and must use the exact two hashes from the reviewed dry
run. Production apply accepts only a clean
Vigil checkout and the verified repo-local release. Any observed-file or installed-identity drift
invalidates the approval.

```bash
./install.sh --apply \
  --release /path/to/vigil/release/DIGEST \
  --manifest-sha256 <manifestHash> \
  --observation-sha256 <observationHash>
```

Apply requires the legacy guard to be running and its control queue to be drained.
It sends one fixed owner-only `prepare-handoff` command. The guard stops its action
dispatcher/timers, releases hosts and frozen cgroups, durably writes state/history,
records a hash-bound receipt and exits without ending or duplicating an active
focus session. The transaction then checkpoints exact prior bytes, migrates only
`config.json`, `state.json`, `history.jsonl`, `vigil-action-nonce` and
`vigil-action-receipts.json`, makes the old history read-only, installs the Vigil
unit/launcher/desktop and starts exactly one guard. `control/`, `ps.json`, Electron/
Chromium state and all capture roots are excluded.

The action dispatcher identifier remains `timewatcher-guard`. `/usr/local/sbin/tw-hosts`,
`/etc/sudoers.d/timewatcher`, the enforcement extension and
`com.timewatcher.bridge` remain stable and are re-hashed after the switch. The
bridge manifests and host script are not rewritten. If their fixed absolute target
is missing imports, the transaction installs the exact reviewed four-file closure:
`extension/host/tw-bridge.mjs`, `shared/paths.mjs`, `shared/config.mjs` and
`daemon/policy.mjs`.

Any failed apply stage restores the checkpoint and one legacy guard. Explicit
rollback quiesces the Vigil guard with the same receipt protocol, reverse-copies
its current durable config/state/history/action files into the legacy roots, then
restores the legacy installed identity. It is hash-bound and refuses to overwrite
an unrelated managed path that drifted:

```bash
./install.sh --rollback --manifest-sha256 <manifestHash>
```

Apply and rollback write a hash-bound transaction phase before each transition.
If the process is interrupted, every other mutating mode refuses to continue and
prints the exact recovery hash. Recover only that transaction:

```bash
./install.sh --recover --manifest-sha256 <manifestHash>
```

Recovery uses the checkpoint envelope plus the complete guard-set or rollback
payload record; it never infers a complete migration from a partially published
optional nonce/receipt file. Before and after switching, the CLI proves exactly
one guard using systemd state/control group, enablement links, drop-ins, autostart
inventory and exact daemon argv. It independently proves capture disabled,
inactive and PID-less, with no capture socket or process.

This cutover does **not** enable or start `vigil-capture.service`. Live apply,
reboot validation and the bounded KDE Plasma/Firefox Developer Edition acceptance
remain explicit-consent work. Record only non-content evidence in
[the completion template](baseline/vigil-kde-completion-evidence.md).

## Retired legacy operations (historical only)

```bash
timewatcher                                    # launch GUI (tray + window); closing window hides to tray
systemctl --user status timewatcher            # daemon status
journalctl --user -u timewatcher -f            # daemon logs (kills, hosts ops, config-invalid fallbacks)
systemctl --user restart timewatcher           # restart daemon (ExecStopPost unblocks hosts first)
npm test                                       # unit suite (node --test; NEVER `node --test test/`)
npm run verify                                 # required non-live gate: Node + Rust tests + whitespace check
```

`./install.sh` is no longer the legacy full installer; it is the cutover CLI above.

**The escape hatch (by design, tell the user, never remove):**
```bash
systemctl --user stop timewatcher              # ends enforcement; ExecStopPost clears hosts
sudo -n /usr/local/sbin/tw-hosts unblock       # belt-and-braces manual hosts clear
```

## Driving the daemon without the GUI

Control files (consumed within ≤2s):
```bash
S=~/.local/state/timewatcher
printf '{"cmd":"start","profileId":"deep-work","durationSec":300}' > $S/control/$(date +%s%N).json
printf '{"cmd":"stop"}' > $S/control/$(date +%s%N).json
printf '{"cmd":"ps-snapshot"}' > $S/control/$(date +%s%N).json   # → writes $S/ps.json
cat $S/state.json
```

## Debugging table

| Symptom | Check | Likely cause / fix |
|---|---|---|
| Sites not blocked in session | `grep -A5 'timewatcher >>>' /etc/hosts`; `journalctl --user -u timewatcher | grep hosts` | helper installation differs from the reviewed repository; sudoers broken (`sudo -n /usr/local/sbin/tw-hosts unblock` must not prompt) |
| Site blocked but loads in browser | `getent hosts <domain>` | already-open tab / browser connection cache — expected, documented; new lookups are blocked |
| App not killed | `cat /proc/<pid>/comm`, `readlink /proc/<pid>/exe` | name mismatch — matcher uses comm OR exe basename OR argv0 basename; check what the picker key was |
| App won't die, "killed" repeats | state.json kills entries | SIGTERM-immune proc; escalation SIGKILLs after 3 ticks — if it survives THAT, it's respawned by a parent: block the parent |
| Frozen app "hung" | expected — freeze mode | ends at session end; manual thaw: `echo 0 > /sys/fs/cgroup/.../app-*.scope/cgroup.freeze` |
| Hosts stuck blocked, no session | `cat state.json` | daemon died without cleanup path? `sudo -n /usr/local/sbin/tw-hosts unblock` (idempotent, always safe) or Settings → repair hosts |
| Dashboard address does not answer | `systemctl --user status vigil-app.socket vigil-app.service` | socket must be active and listening on 127.0.0.1:5610; the service starts on demand |
| Dashboard says the server did not answer / 401 | `ls -l ~/.config/vigil/app-token` | open Vigil from the tray once so the tab gets the token and its cookie |
| Daemon crash-looping | `systemctl --user status` NRestarts, journal | read the stack in journal; corrupt state.json is NOT a cause (readJson falls back); config invalid falls back to defaults with a journal line |
| Picker shows wrong/missing apps | `cat ~/.local/state/timewatcher/ps.json` | inspect rows; registry cache is 30s dir-mtime keyed — restart daemon after editing .desktop files in place |
| Wrong app matched by picker fallback | ps.json row key vs .desktop Exec | unique-token fallback collision — add the Exec key to GENERIC_EXEC_KEYS or fix via StartupWMClass |

## Drills (re-run the matching one after touching that subsystem)

All verified passing at v0.1.0. Restore state after each.

**D1 — SIGKILL mid-session** (daemon lifecycle):
start 5m session → `systemctl --user kill -s SIGKILL timewatcher` → expect: hosts clear ≤2s (ExecStopPost), daemon back ≤5s (Restart=on-failure), session resumed + hosts re-blocked ≤10s.

**D2 — expired-while-down** (recovery): stop daemon; write state.json with `active:true, endsAt` in the past (keep startedAt/profileId); start daemon → expect immediate idle, history line `reason:"expired-while-down"`, hosts clear, persisted `frozen` cgroups thawed.

**D3 — corrupt state** : stop daemon; `echo '{garbage' > state.json`; start → expect idle boot, `NRestarts=0` over 15s.

**D4 — dashboard server kill mid-session**: session active, `systemctl --user stop vigil-app.service` (or close every Vigil tab) → daemon unaffected; reopening http://127.0.0.1:5610/ starts it again.

**D5 — freeze/thaw**: `cp /bin/sleep /tmp/twfreezer; systemd-run --user --scope --unit=app-twfreeze.scope /tmp/twfreezer 300`; add `{"proc":"twfreezer","mode":"freeze"}` to a profile (backup config first); start session → `cgroup.freeze=1`, exactly ONE `frozen` kill entry, path in `state.frozen`; stop → freeze=0, proc alive. Clean up scope, binary, config.

**D6 — protected-proc injection**: add `{"proc":"gnome-shell","mode":"kill"}` to config → journal shows `config invalid, using defaults`, gnome-shell alive. Restore.

**D7 — hosts tamper self-heal**: during a session, `sudo -n /usr/local/sbin/tw-hosts unblock` → daemon re-blocks within 30s.

**D8 — orphan marker** (after any separately reviewed tw-hosts deployment): append to /etc/hosts (as root) the BEGIN marker + one `0.0.0.0 test.example` + `# sentinel-keep`; run `sudo -n tw-hosts unblock` → sentinel SURVIVES, 0.0.0.0 line gone, `getent hosts localhost` still resolves.

**D9 — reboot mid-session** (STILL USER-PENDING at v0.1.0): reboot during a session; after login expect daemon autostarted and session resumed (or cleanly expired), hosts consistent either way.

## Recovery / uninstall

```bash
# Full reset of runtime state (config preserved)
systemctl --user stop timewatcher
rm -f ~/.local/state/timewatcher/state.json ~/.local/state/timewatcher/control/*.json
systemctl --user start timewatcher

# Uninstall
systemctl --user disable --now timewatcher
sudo rm /etc/sudoers.d/timewatcher /usr/local/sbin/tw-hosts
rm ~/.config/systemd/user/timewatcher.service ~/.local/bin/timewatcher \
   ~/.local/share/applications/timewatcher.desktop
sudo sed -i '/# >>> timewatcher >>>/,/# <<< timewatcher <<</d' /etc/hosts   # if a block lingers
```

## Review gates for any change (what "done" means here)

1. `npm run verify` green; this is the required non-live gate, and new pure logic has tests written first.
2. `grep -rn "linear-gradient\|!important" ui/` → nothing (UI changes).
3. Matching drill(s) above re-run live with observed output — not assumed.
4. tw-hosts changes additionally: `bash -n`, a separately reviewed helper deployment, D7 + D8, and re-check `sudo -n` still passwordless.
5. Honest report: what was verified, what wasn't.

## v1.1 drills (all verified live 2026-07-04 except D13/D14)

**D10 — case-mismatch kill (Discord regression):** with Discord running and profile target `discord`, start a session → all Discord processes die ≤5s, state.kills has ONE entry with `count:N`. VERIFIED (count:9).

**D11 — control flood:** rapid tray/GUI starts must produce zero OS error dialogs; `.tmp-*` files never consumed (daemon ignores dotfiles). VERIFIED via protocol change + live session start/stop.

**D12 — pass grant/expiry (USER-VERIFIED 2026-07-04 end-to-end):** popup pass → app survived 5 minutes → killed again on expiry; history gained type:pass with reason.

**D13 — schedule auto-fire (USER-VERIFIED 2026-07-04):** time block starting ≤2 min out auto-started the session on the window edge and enforced (Discord killed); `scheduleFired` prevents same-window refire.

**D14 — theme switch (USER-VERIFIED 2026-07-04).

**Debugging additions:**
| Symptom | Check |
|---|---|
| Popup never appears | GUI must be running; popups rate-limit 1/app/60s; `~/.local/state/timewatcher/gui-error.log` |
| Pass not honored | `state.passes` keys are lowercase proc names; pass requires an ACTIVE session |
| Schedule didn't fire | `state.scheduleFired` may hold this window's startMs (by design after early end); check config validation in journal |

## v1.2 drills (extension layer)

**D15 — bridge protocol (VERIFIED 2026-07-04):** pipe a framed message into `extension/host/tw-bridge.sh` during a session → framed `{policy}` reply with correct mode/sites (passes subtracted in block mode).

**D16 — site pass hole-punch (VERIFIED):** during a block-mode session, `allow-site` control cmd → domain resolves real IPs within ~3s while other blocked domains stay 0.0.0.0; restored to blocked when the pass expires (next 30s re-assert).

**D17 — tab sweep (USER-VERIFIED 2026-07-04):** open a blocked site tab, start a session → tab is swept to the block page ≤2s (bridge push) or ≤30s (alarm reconnect after worker sleep); blocked page self-returns after session end.

**D18 — allowlist profile (USER-VERIFIED 2026-07-04):** profile with mode=allow, apps=[chrome], sites=[notion.so]: start → any other GUI app is killed, any non-notion site blocked in-browser incl. open tabs; hosts file stays clean the whole time (allow mode never touches it).

**Historical extension setup only:** the former `~/Code/Time Watcher/extension`
path was retired. Production native-host registrations now execute Vigil's
owner-only bridge at `/path/to/vigil/extension/host/tw-bridge.sh`.

## Vigil installed-disabled Network checkpoint

The capture unit is independent of `timewatcher`. The current production binary
contains the opt-in KDE app-only Window foundation, a dormant Screen lifecycle and
a rootless Linux Network source without changing the installed-disabled state.
No real source is configured by default. Installation and pre-live inspection do
not authorize KDE script loading, source setup, service start or user-activity
collection. The default release excludes the synthetic crash injector.
See [the schema/API contract](capture/schema-v1.md) and
[the Phase 2 recorded evidence](baseline/vigil-phase2-evidence.md), plus
[the Phase 3 pre-consent integration evidence](baseline/vigil-phase3-evidence.md)
and [the Network pre-live checkpoint](baseline/vigil-network-prelive-evidence.md).

```bash
bash scripts/install-vigil-capture.sh
systemctl --user is-enabled vigil-capture.service   # disabled (exit status 1)
systemctl --user is-active vigil-capture.service    # inactive (exit status 3)
systemctl --user show vigil-capture.service -p FragmentPath -p User -p MainPID -p NRestarts -p NoNewPrivileges -p RestrictAddressFamilies -p IPAddressDeny
grep '^ExecStart=/' ~/.config/systemd/user/vigil-capture.service
npm run verify
```

The installer refuses to proceed unless the existing unit is provably inactive
and disabled with `MainPID=0`, `NRestarts=0`, and no capture socket. It builds in
an owner-only runtime staging directory, validates the daemon, KDE 5.27.11 runtime
and release manifest, and installs them together under
`~/.local/libexec/vigil/releases/<manifest-sha256>/`. `RELEASE-MANIFEST` hashes
and modes every artifact, and its own SHA-256 is the release directory name. The
unit points directly at that versioned daemon; there is no mutable `current`
selector. Existing releases are retained for rollback, while a failed live
transaction restores the prior unit before reloading the user manager. The
installer does not claim crash or power-loss recovery for the unit swap.

The installer preserves existing config, creates owner-only Vigil roots/config
and unit, and calls only `systemctl --user daemon-reload`; it never activates the
service. Default config is precreated because home is read-only inside the unit.
The release contains no Vigil observation extension or native host. Read-only
inventory rejects every legacy `com.vigil.capture` registration, browser-managed
extension record and release containing host artifacts; the operator removes such
state manually before retrying. The installer never moves or deletes it.
The installer never edits browser Preferences, Secure Preferences or LevelDB.
The existing TimeWatcher extension, `com.timewatcher.bridge` manifest and bridge
executable are hashed before and after and must remain unchanged.
After daemon reload the installer re-proves dormancy, TimeWatcher integrity and
the absence of legacy browser integration before reporting success.
The rendered user unit permits exactly `AF_UNIX AF_NETLINK` while retaining
`IPAddressDeny=any`, empty capabilities and the existing filesystem/process
sandbox. `AF_NETLINK` is used for socket diagnostics, not for a listening network
service.

### Firefox-first Network behavior

Network uses same-user `NETLINK_SOCK_DIAG`, with a bounded `/proc` fallback, and
samples every 500 ms. It observes process/application identity, protocol, remote
IP/port when available, first/last/disappearance bounds and optional kernel byte
counters. An observed socket is a connection observation, not proof that traffic
flowed. Only positive trusted counter changes create bounded traffic-delta rows.

Firefox Developer Edition traffic is attributed to the Firefox application
family, never a tab. Timeline correlation trims an application path to its
basename, lowercases it, removes a trailing `.desktop`, and maps the known
Firefox Developer Edition aliases to `firefox-dev` before comparing Window and
Network identity. HTTPS paths, exact URLs, page titles and foreground-tab
identity are not available. DNS-over-HTTPS and Encrypted Client Hello may also
hide the hostname; any hostname that is present is nullable metadata with explicit
source and confidence. Network records no packet payload. A fixed timeline read
may correlate counter-proven traffic with overlapping same-boot/session foreground
Window intervals, but it never upgrades correlation into a browsing claim.

Schema 4 retains historical `browser_interval` evidence and FTS rows while
clearing Browser enrollment/configuration and rejecting Browser as a new source.
Schema 5 adds monotonic insert and one-time closure generations so retention and
SQLite rowid reuse cannot admit later evidence. Schemas 6–9 add Idle/run
timelines and revisioned review, correction, target and Journal state. Schemas
10–11 add management proposals/actions and strict local-data controls; see
[the schema/API contract](capture/schema-v1.md) for their exact tables and routes.
The `/v1/browser/profiles` routes are gone. Vigil has no observation extension,
native host or pairing state. This does not remove or change TimeWatcher's separate
site-enforcement extension.

The following are offline/read-only checks. They do not start the service:

```bash
npm run verify
cargo test --manifest-path capture/Cargo.toml --all-targets
cargo test --manifest-path capture/Cargo.toml --features test-support --all-targets
cargo test --manifest-path capture/Cargo.toml --doc
bash -n scripts/install-vigil-capture.sh
systemctl --user is-enabled vigil-capture.service   # disabled
systemctl --user is-active vigil-capture.service    # inactive
systemctl --user show vigil-capture.service -p MainPID -p NRestarts -p RestrictAddressFamilies
test ! -e "$XDG_RUNTIME_DIR/vigil/capture.sock"
```

Do not run a live Network, KDE or native acceptance trial at this checkpoint.
The unified UI and controls do not authorize service activation; that trial still
requires separate explicit approval and an acceptance plan.

If the shell lacks the user bus environment (`Failed to connect to
bus: No medium found`), use the current user runtime directory:

```bash
env XDG_RUNTIME_DIR=/run/user/$(id -u) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus systemctl --user show vigil-capture.service -p ActiveState -p UnitFileState
```

Use that environment for the installer too when needed. Do not use an elevated
user-manager command. Unit property inspection proves installed configuration;
runtime sandbox enforcement remains deliberately unexercised until separately
authorized activation.

### Management, privacy and local-data controls

Use the desktop Management, Privacy and Data screens; renderer code has no socket,
SQLite, media-root or arbitrary filesystem access. Readbacks are authoritative:
after every mutation the desktop fetches fresh state and does not optimistically
claim success.

- Observe records drift only. Coach displays proposal-owned recommendations.
  Intervene permits confirm/dismiss but never executes. Enforce may queue only a
  currently enabled typed action from the still-active proposal. The guard uses
  its owner-only secret, fixed dispatcher identity and increasing authenticated
  nonce; it reports claim, acknowledgement and final/unknown outcome. There is no
  arbitrary command, path, PID or cgroup input.
- Classic privacy application/process/title rules use
  `GET/PUT /v1/privacy/classic` with `expectedGeneration`. Network application,
  session-state, IP/CIDR and hostname-suffix rules use
  `GET/PUT /v1/privacy/network` with `expectedRevision`; successful activation
  returns its provenance. A conflict requires a fresh read and user review, not a
  blind retry. The legacy `/v1/privacy` pair remains compatibility-only.
- `GET /v1/data/storage` reports logical bytes/counts by class;
  `/v1/source-health` returns bounded history; `/v1/management/health` reports
  evaluation/queue health; and `/v1/status` remains the retention authority.
  After a policy update, wait for retention `complete` or surface `failed`—do not
  infer deletion from the policy write.
- Evidence detail is addressed only by UUID and omits excluded payloads and all
  media paths. Pin/unpin uses the displayed global data revision. Derived deletion
  is a separate two-stage preview/commit limited to review corrections and Journal
  links. Search-index reprocessing is bounded to 1,000 evidence rows and accepts
  only the fixed `search_index` processor.
- Export uses an evidence-ID or time-range scope, the global revision and an
  idempotency key. Poll its opaque job ID until available, then retrieve only
  `GET /v1/data/exports/<id>/content`; the service re-verifies the private bundle
  hash/path/size and the desktop save dialog chooses the destination. Never pass
  a filesystem path to the capture service.
- Captured-evidence deletion requires a fresh preview/hash and exact scope,
  excludes pinned evidence, removes dependent projections, and queues newly
  unreferenced media for the retention worker. Report queued media separately;
  only later retention state can prove byte removal. Export/reprocess holds and
  shared media prevent unsafe unlinking.

`DELETE VIGIL EVIDENCE` is not a whole-app purge. Task 14 owns the distinct
operation that stops and disables the service before removing all Vigil data,
state, configuration, runtime and unit artifacts. Do not represent any Task 13
API result as that purge.

Window-title exclusions apply only to policy-gated focused-app observations that
actually contain a title. Network hostnames are nullable connection context and
must never be presented as intent, visited URLs, page titles or active tabs.
These controls are available for offline/tested management of existing data, but
they do not start capture and do not change the installed-disabled boundary.

### Offline repair and synthetic drills

The production executable accepts no arguments (serve) or `--repair-once` only.
Offline repair requires exclusive writer ownership; it never binds a socket or
opens a fresh process session. It recovers unfinished sessions/deletions, inventories
orphaned bytes, clears stale parts and checks integrity. Its output contains counts
only. A competing writer causes a fixed failure; do not remove lock files to force
repair. Normal SIGTERM/SIGINT closes admission, registered sources, current session
and socket; forced death is repaired on next launch without resuming capture.

Use the automated isolated-process drills:

```bash
cargo test --manifest-path capture/Cargo.toml --features test-support --test restart -- --nocapture
cargo test --manifest-path capture/Cargo.toml --test config private_config_on_read_only_home_needs_no_permission_mutation
node --test test/capture-client.test.mjs test/vigil-service.test.mjs
```

The config test requires `bwrap` and working unprivileged user namespaces. It mounts
an owner-created fixture read-only, then permits writes only to fixture state/data/
runtime. The process drills generate synthetic UUID labels and separate temporary
XDG trees, removed automatically after each case. They never read activity sources.

For a manual synthetic-only diagnostic, build with `--features test-support` and
run `capture/target/debug/vigil-synthetic --root <absolute-temporary-root> --mode
normal|excluded|crash-after-media-rename --label synthetic-<generated-UUID>`.
All three options are mandatory, no file/payload input is accepted, and the label
must be a canonical UUID prefixed `synthetic-`. The crash mode deliberately exits
86 after durable media rename but before database registration. Run production
`--repair-once` with all four XDG roots pointing to that temporary tree's `state`,
`data`, `config`, and `run` directories. Never point a synthetic drill at installed
Vigil data. No manual diagnostic was run against the real home roots in Phase 2.

The main-process HTTP client is registered only through fixed preload methods. The
service starts capture state `stopped`; producer start remains an explicit fixed
operation and never follows window open/close. The desktop app exposes only fixed
status, kind-scoped setup/revoke, start, stop, pause and resume calls through its
single `window.tw` bridge. Source controls are gated by the service's closed
five-kind readiness projection (`screen`, `window`, `idle`, `network`, `input`);
the renderer cannot assert adapter or restore-token availability. Current
production has no Screen adapter, so it offers no chooser or restore action.
Network and Idle setup are available, while Input summaries are unsupported.
The titlebar, tray and Settings → Observation ledger
distinguish unavailable, not configured, configured-but-stopped, paused, excluded,
failed and verified recording states. Status polling times out after 1.5 seconds;
mutations have no client deadline, because the service bounds work before commit
but deliberately waits for a definite result after commitment wins. The desktop
serializes a fresh pre-read, the mutation, and a fresh post-read; setup never starts
capture, and one global Start configured observation control starts the configured
set. Success is returned only when the final readback proves the requested setup,
revoke, state transition or start/resume progress. Failed start/resume progress is
stopped and verified by another fresh read. Failed closure exposes Retry stop, and
revoke will not replace configuration until stop readback is verified. Retention
runs after startup repair and after each
successful PUT of retention policies,
using actual Linux disk readings. The fixed `GET /v1/timeline` projection accepts
one bounded interval of at most 24 hours, returns at most 200 rows per page under
an insertion-fenced cursor whose authenticated first-page wall time clips mutable
interval bounds, clips rows to the requested range, and includes
`samplingLimitMs:500` plus explicit false URL/tab/page-title claims. PUT
acknowledges the saved policy; poll
`GET /v1/status` until `retention.phase` is `complete` or `failed` for its application
result. Failed application exposes a fixed error code; media lock contention does
not wait indefinitely. One blocking runner and one coalesced pending sweep prevent
overlap and keep filesystem work off async executor threads.

`max_request_kib` is effective at 1–1024 KiB (default 127).
`raw_media_days`/`metadata_days` supply retention defaults only when no durable API
policy snapshot exists. An empty saved policy array intentionally overrides TOML
defaults. Critical disk or a failed sweep closes all media admission in this
synthetic-only phase; capture state and metadata admission are unchanged. Status
exposes `mediaAdmissionClosed`. A successful healthy sweep reopens media; a policy
PUT can request a retry. See the schema contract for report fields and precedence.
