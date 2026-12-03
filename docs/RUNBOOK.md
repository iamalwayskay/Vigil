# Operations and troubleshooting

## Local start

Follow [Getting started](GETTING-STARTED.md) for dependencies, the Rust build and desktop permissions. Run `pnpm start` from the repository root to start `trackerd serve` and the dashboard together, then open `http://127.0.0.1:5610/` or `http://vigil.localhost:5610/`. The tracker starts capture. Ctrl-C stops the local processes. Do not start another tracker alongside an installed one.

The Linux package can also install user services. `./install.sh --package` builds a release without registering or starting services; it reports the release path. To activate that specific release, use `./install.sh --activate-package --release /absolute/release/path` (replacing the example path) after reviewing the package and capture settings. Activation changes user services and starts the guard. The component archives described in [Build and release](BUILD-AND-RELEASE.md) are not a complete installer. Service availability and permissions depend on the desktop session.

For the installed layout, `vigil-tracker.service` runs the tracker, `vigil-tray.service` supplies the tray, and `vigil-app.socket` starts the Node dashboard server on demand. The server exits after ten idle minutes and the socket can start it again. Check service status with the user service manager when troubleshooting; a stopped or unreachable tracker is not recording.

## Data and privacy

Tracker data defaults to `~/.local/share/vigil`, with `context.sqlite3`, screenshots under `screens/` and `capture-policy.json`. `VIGIL_DATA_DIR` and XDG variables can change these locations. The app token defaults to `~/.config/vigil/app-token`; do not print or share it. Review capture and retention settings in Settings → Privacy & Data. Remote AI attribution sends evidence to the chosen provider. [MCP](MCP.md) documents the optional local assistant connection and its data exposure.

## Isolated dashboard checks

Use fresh XDG config, state, data and runtime directories, a short private runtime path, `VIGIL_GUARD_LAYOUT=vigil`, a copied database and an unused `VIGIL_APP_PORT` rather than the live port. Start a private `trackerd serve` on the copy and point the dashboard at its socket. Unix socket paths must fit the system limit. The isolated example in [Getting started](GETTING-STARTED.md) provides the environment. Capture and guard buttons call the real user service manager: do not click them in a copy. Never run tests or assembly in a way that starts or enables capture.

## Checks and troubleshooting

Run `scripts/verify` for JavaScript tests, Rust tests and whitespace checks. Builds should use `CARGO_BUILD_JOBS=2` or less and `ionice -c3` to limit contention.

- **Dashboard unavailable:** check the port and whether another instance already owns it. For an installed instance, check the app socket and service. The dashboard only binds loopback.
- **No observations:** check the actual tracker status, desktop adapter, session permissions and capture policy. Unsupported or unavailable input is not proof of zero input.
- **Extension missing data:** follow [extension setup](EXTENSION.md), check the pairing and ingest port, and test an eligible non-private tab without exposing the token.
- **MCP query fails:** check the dashboard, absolute script path, app URL and token path as described in [MCP](MCP.md). Never paste the token into logs or chat.
- **Classification unavailable:** inspect the selected mode and provider status in [model setup](MODELS.md). Rules-only mode does not require a model service.
