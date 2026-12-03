# Browser extension

The unified extension supplies active-tab context and focus policy. Build from the repository root:

```sh
node extension/scripts/build.mjs
```

Load `extension/dist/chromium` as an unpacked extension in Chrome, Chromium, Brave or Edge's extensions page with developer mode enabled. In Firefox or Zen, open `about:debugging`, choose this Firefox and load `extension/dist/firefox/manifest.json` as a temporary add-on. Firefox 121+ is targeted; normal Firefox distribution requires signing. Safari 16.4+ requires the Xcode conversion and signing steps in [the Safari guide](../extension/safari/README.md). Actual Safari, Firefox and Windows runtime acceptance remains to be checked.

In extension Settings, pair with the app token and browser ingest port (default 5609), or use the optional native host below. The token is in the local `app-token` file; do not share it. The authenticated tracker endpoints are `POST http://127.0.0.1:5609/api/browser/heartbeat` and `GET http://127.0.0.1:5609/api/browser/policy`, using `X-Vigil-Token`.

## Privacy

`full_sanitized` sends page title and path after removing credentials, query strings and fragments; titles and paths can still contain personal information. `domain_only` omits the path and page title. Private tabs and ignored domains are never sent. Settings and token stay in extension local storage, not browser sync. Focus policy is independent of the tracking toggle and ignored domains.

## Native bridge

The optional Node 18+ read-only host supplies local pairing and focus policy. Inspect the plan before installing; replace the placeholder with the unpacked Chromium extension's ID:

```sh
node extension/host/install-host.mjs --dry-run --chromium-id <your-extension-id>
node extension/host/install-host.mjs --chromium-id <your-extension-id>
```

Without `--chromium-id` the installer registers Firefox only. Each Chromium ID needs its own manifest. Chrome, Chromium and Brave locations are covered on Linux; Chrome, Brave and Firefox on macOS. Edge and Vivaldi can use the generated Chromium manifest in their vendor native-host location. Windows prints per-user registry commands for review and manual execution; actual Windows host execution needs verification. `--root <temporary-directory>` stages files, and `--platform linux`, `darwin` or `win32` plans a platform. The host reads guard state and token; it does not change guard state. Linux uses XDG config and state roots; macOS defaults to `~/Library/Application Support/vigil`, Windows to `%APPDATA%/vigil` for config/token and `%LOCALAPPDATA%/vigil` for state. XDG overrides are supported.

Safari uses authenticated loopback HTTP directly; Chrome/Firefox native messaging manifests do not install a Safari native app extension.

## Troubleshooting

Check that the tracker is running, the port and token match, and the active tab is not private or ignored. MV3 service workers can sleep: browser alarms are delayed and Chrome clamps short alarms, so heartbeats can have gaps and HTTP policy status can lag. The extension reconnects on its policy alarm; native pushes apply immediately. If status remains stale, check host registration and browser permissions, reopen the extension and check the tracker connection. Unknown policy does not clear existing focus rules. See the [extension source guide](../extension/README.md) for the protocol and limitations.
