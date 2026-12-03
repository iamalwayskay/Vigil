# Architecture

Vigil is a local activity tracker with a browser dashboard and an optional Linux focus guard. The tracker is the authoritative source of capture status: an unavailable tracker must not be presented as recording. Observed time and inferred classification remain separate, and civil-day views account for daylight saving time.

## Runtime boundaries

- `trackerd/` is the Rust tracker. It captures supported observations, owns the SQLite store and screenshot files, serves its private API, and runs classification work outside the renderer. Capture availability depends on the desktop and its permissions.
- `app-server/` is the loopback Node server. It serves the built React dashboard and provides the channel handlers. The installed server runs on Node 18; avoid newer Node APIs in this runtime.
- `renderer/` is the React dashboard. It has no direct filesystem, SQL or shell access. The shared channel table in `shared/app-channels.mjs` connects server routes to `renderer/src/http-bridge.ts`.
- `traybar/` supplies the Rust system tray. Its Open Vigil action opens `http://vigil.localhost:5610/` in the browser. In the installed setup, `vigil-app.socket` activates the server, which exits after ten idle minutes.
- `extension/` supplies the unified browser extension and a separate authenticated loopback ingest path. See [extension setup](EXTENSION.md) for supported packaging and pairing.
- `mcp/vigil-mcp.mjs` is the local read-only stdio assistant interface. Its bounded tools query the dashboard; it opens no listening port. See [MCP](MCP.md).
- `daemon/` implements the optional Linux focus guard. It reads non-dot control JSON and owns enforcement state. `helper/tw-hosts` is the narrow privileged hosts-file boundary.

`pnpm start` starts the tracker and dashboard together for local use. The tracker starts capture; building and testing do not. The installed service layout and a standalone start are alternatives, not two trackers to run simultaneously.

## Security and privacy

The dashboard binds to `127.0.0.1`, rejects invalid Host and foreign Origin values, and requires its private token or an HttpOnly SameSite=Strict cookie with the exact page Origin. The token defaults to `~/.config/vigil/app-token`; it must not be logged. Untrusted DOM content is treated as text and attributes, never inserted through `innerHTML`.

Activity data and screenshots are stored locally by default. Remote attribution providers receive evidence when selected. MCP responses may likewise be shared with an assistant's model provider; journal free-text is redacted by default. Local storage alone does not make a remote model private.

The guard's process matching is case-insensitive; protected processes are not blockable. Freezing is confined to `/app.slice/app-*.scope` and thaw state is persisted. The hosts helper validates domains, locks updates, rejects symlinks and removes only its own markers. Session blocklists are snapshotted at start; friction and escape hatches are intentional user controls, not security boundaries.

State files use atomic writes. The idle guard avoids writes. The renderer bounds polling and queues, performs no overlapping polls, and stops polling and closes its event stream when hidden. Inactive screens are lazy. Capture, OCR and model work remain outside the renderer.

## Further reading

- [Getting started](GETTING-STARTED.md) for paths, ports and platform limits.
- [Runbook](RUNBOOK.md) for operation and isolated checks.
- [Tracker storage notes](capture/schema-v1.md) for the current source of truth.
- [Design](../DESIGN.md) for the dashboard's layout and components.
