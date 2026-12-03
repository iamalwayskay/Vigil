# Vigil browser extension

One zero-runtime-dependency MV3 source tree for browser activity and focus blocking.
Build with `node extension/scripts/build.mjs`. Load `dist/chromium` unpacked in
Chrome, Brave, Edge or Vivaldi; load `dist/firefox/manifest.json` temporarily from
Firefox's `about:debugging` (Firefox 121+). Normal Firefox distribution requires
Mozilla signing. Safari packaging is documented in [safari/README.md](safari/README.md).

Tracking is enabled by default but sends nothing until paired. Settings accepts
the local port and the token from Vigil's `app-token` file. The native host can
pair automatically. Credentials, query strings and fragments are always removed;
domain-only mode also removes paths and page titles. Private tabs and ignored
domains are never sent. Sanitized mode retains page titles and URL paths, which
can still contain personal information. Settings/token use extension local storage,
never browser sync. No content scripts, DOM access, remote scripts or telemetry.

HTTP contract: `POST /api/browser/heartbeat` and `GET /api/browser/policy` at
`http://127.0.0.1:5609`, both with `X-Vigil-Token`. Policy responds with `{policy}`
or a policy object `{active, mode, sites, profileName?, endsAt?}`. These endpoints
must authenticate the token and allow extension-origin CORS preflights. No token
is sent to remote hosts; redirects are refused. Unknown policy never clears rules.
The focus guard is independent of the tracking toggle and ignored domains.

The event-driven tracker requests a 20-second alarm only while a normal browser
window is focused and tracking is enabled; no timers run on websites. Browser
alarms are not precise clocks: Chrome 121+ clamps to at least 30 seconds and can
delay further. Firefox and Safari can also delay delivery. A separate 30-second
policy alarm reconnects the native host or reads HTTP policy even when tracking
is disabled. This is required to remove persistent rules when a session ends.
Native pushes apply immediately; HTTP-only updates can lag the alarm interval.
Heartbeats retain the required 30-second pulse; browser sleep can produce gaps.
See [Chrome alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms).

## Optional read-only native bridge

Node 18+ must be installed. From this repository:

```
node extension/host/install-host.mjs --dry-run --chromium-id <your-extension-id>
node extension/host/install-host.mjs --chromium-id <your-extension-id>
```

Without `--chromium-id`, only Firefox is installed. Each unpacked Chromium install
has its own ID (no embedded personal signing key). Run for each browser ID as
needed; one manifest permits the supplied ID. Use `--root <temporary-directory>`
to stage all files away from real browser registrations, or `--platform linux`,
`darwin`, `win32` for manifest planning. Windows installation prints per-user
registry commands; run those yourself after inspecting paths. The generated CMD
launcher uses the absolute Node executable; OS execution has to be tested on Windows.
Edge/Vivaldi can use the generated Chromium manifest in their vendor native-host
location; the installer directly covers Chrome, Chromium, Brave and Firefox.

Linux reads `$XDG_CONFIG_HOME/vigil/guard/config.json`,
`$XDG_STATE_HOME/vigil/guard/state.json`, and `$XDG_CONFIG_HOME/vigil/app-token`,
with normal XDG home defaults. macOS uses `~/Library/Application Support/vigil`;
Windows uses `%APPDATA%/vigil` for config/token and `%LOCALAPPDATA%/vigil` for state.
XDG overrides are supported on every OS. The bridge reads only; it never creates,
changes or enables guard state. Token files must be owner-private on POSIX.
The protocol uses bounded 4-byte little-endian JSON frames. stdout is protocol only.

`com.vigil.bridge` is tried first. The optional `com.timewatcher.bridge` fallback
accepts the existing read-only policy protocol without installing or changing it.
The next reconnect retries the other identity. No donor code is included.

Tests: `npx tsx --test test/rules.test.mjs test/extension-tracker.test.mjs test/extension-build.test.mjs`.
Built bundles are reproducible and ignored by git. Real Firefox, Safari and Windows
runtime acceptance remains a platform check, distinct from the shared behavior tests.
