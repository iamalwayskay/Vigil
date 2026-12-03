# Set up Vigil with an AI agent

This is an interactive playbook for a coding agent. Work through the phases with the person using Vigil. Ask the questions in small groups, listen to the answers, explain trade-offs, and apply the choices they make. Do not invent preferences or enable capture, remote AI, or access to private data without their agreement. A person can skip a phase and return later. Summarize what was configured and what still needs verification.

## 1. Install and verify the local stack

Ask: Which OS and desktop session do you use? Which browser and version? Is Vigil already installed? Do you want activity capture and the browser extension enabled now? Explain that capture can include window titles, screenshots and input counts, and let the person choose permissions and privacy settings.

Detect the OS and check dependencies before following [Getting started](GETTING-STARTED.md) and [Build and release](BUILD-AND-RELEASE.md). Linux is the current packaging target. On Linux, install the pinned Node and pnpm versions and Rust; run `pnpm install --frozen-lockfile`, `pnpm renderer:build`, and `CARGO_BUILD_JOBS=2 ionice -c3 cargo build --manifest-path trackerd/Cargo.toml --locked`. KDE capture also needs the native helper described in Getting started. For a local instance, run `pnpm start` after building the tracker; it starts `trackerd serve` and the dashboard together. The tracker starts capture, so obtain consent first. For isolated development, follow the private runtime and socket instructions in Getting started. For an installed instance, use the installation/runbook instructions and avoid starting a duplicate tracker. Verify the dashboard at `http://127.0.0.1:5610/` for the default port, and verify actual observations and status after capture is authorized. An isolated instance uses its own port and data directory; do not use its capture or guard buttons against real services.

On macOS and Windows, follow the platform-specific build and permissions notes in Getting started. Capture and end-to-end operation are not yet accepted on either platform; the Windows dashboard client currently assumes Unix facilities. Report those limits instead of promising a working install.

Build the extension with `node extension/scripts/build.mjs` and follow [Browser extension](EXTENSION.md): load `extension/dist/chromium` unpacked, or `extension/dist/firefox/manifest.json` as a temporary Firefox add-on. Safari requires Xcode conversion and signing as described in [Safari packaging](../extension/safari/README.md), and is not yet runtime-verified. Pair the extension with the local token and ingest port, or use the optional native host for supported Chromium/Firefox platforms; inspect its dry run before installation. Safari uses loopback HTTP, not that host. Ask whether to use domain-only tracking and which domains to ignore; private tabs are excluded. Check an eligible active tab appears, without exposing the token.

## 2. Define work, categories, rules and targets

Ask: What activities are focused work? Which are communication, administration, personal time or distraction? Are there ambiguous apps or domains whose context changes the answer? What category names, descriptions, colors and daily targets would be useful? What daily focus target and distraction limit are realistic? Confirm examples with the person before applying them.

Use Settings to edit categories and app/domain rules and the dashboard target controls for goals. Available category colors are `blue`, `green`, `amber`, `violet`, `orange`, `teal`, `rose` and `slate`. The private tracker API offers `GET`/`PUT /api/categories`, `GET`/`PUT /api/rules` and `GET /api/goals?day=YYYY-MM-DD`/`PUT /api/goals`. Read existing settings first: category and rule saves replace their lists. Validate the expected shapes in `shared/app-channels.mjs`, `app-server/tracker-client.mjs`, and `trackerd/src/web.rs`; do not discard existing choices. Reopen the settings or read them back to verify.

## 3. Choose AI attribution

Ask: Would you prefer rules only, a local Ollama vision model, an API provider, or a supported CLI subscription? Is evidence allowed to leave this computer? Are resource use, cost, or attribution speed constraints? Explain that remote providers receive evidence for attribution; rules-only needs no model. Model output is inference, separate from observed time.

Inspect the private tracker's `GET /api/models/hardware` and current `GET /api/models/config`; use Settings or `PUT /api/models/config` for the chosen mode. The corresponding dashboard bridge channels are in `shared/app-channels.mjs`. Follow [Models](MODELS.md) for providers and configuration. Do not print or commit API keys; use the supported secure configuration path and verify the returned redacted config and attribution status. Availability of a CLI subscription or local model must be checked on the person's machine.

## 4. Shape the Overview

Ask: What should be visible first? Which measures, categories, habits and actions matter? Which widgets should be hidden, reordered or resized? Should day and longer-period views differ? In Overview, open **Customize** to choose a layout, toggle and move widgets, set widths, and pin categories. Check the result with the person.

If they want a new card, first agree on its purpose and data. Inspect `renderer/src/board/widgets/registry.ts`, `renderer/src/board/widgets/Widgets.tsx`, `renderer/src/board/widgets/model.ts`, and existing Facet controls in `renderer/src/components/ui/`. Follow `DESIGN.md`, reuse the existing bridge and components, preserve bounded and hidden-tab behavior, and verify the changed UI at desktop and phone sizes. A custom component requires code changes; it is not an existing arbitrary-widget editor.

## 5. Journal, habits, heatmaps and check-ins

Ask: What daily, weekly or monthly reflection prompts help? Which habits are yes/no? Which numeric or rating measures, such as sleep or energy, should have goals, and is higher or lower better? What focus, short-break and long-break lengths, cycles, check-in interval, prompt and notifications do you prefer? Avoid creating sensitive prompts the person does not want.

In Journal, create or edit templates for the chosen cadence, add boolean habits and numeric, rating or slider goal fields, and check their goal heatmaps. Goal targets and directions are stored in browser local storage, so configure them in that browser. The private tracker supports `GET`/`PUT /api/journal/templates`; inspect `shared/app-channels.mjs` and `trackerd/src/journal.rs` for the validated template shape. Existing entries and templates should be preserved. Use the Pomodoro control's **Customize** view to set timer and periodic check-in preferences; these are browser preferences, not tracker model settings. Check-ins are self-reported notes and scores, distinct from observed activity. Journal shows them; the private tracker offers `GET /api/checkins?day=YYYY-MM-DD`, `POST /api/checkins` and `DELETE /api/checkins?id=...`. Verify the fields in `app-server/tracker-client.mjs` and `trackerd/src/checkins.rs` before writing.

## 6. Local API and optional MCP

Ask: Should an assistant be able to query activity, journal entries, habits or check-ins? Which date ranges and fields may it see? Should screenshots or detailed titles be excluded? Explain the privacy implications before connecting any assistant.

The dashboard server binds to loopback. Its default token is `~/.config/vigil/app-token` (or `$XDG_CONFIG_HOME/vigil/app-token`); keep it private and never print it. For a local client, send `X-Vigil-Token` and an Origin matching the request Host, for example use `http://vigil.localhost:5610` for both the URL and `Origin: http://vigil.localhost:5610`. Dashboard channel calls are JSON **POST** requests, not the private tracker routes above: for example `/api/models/hardware`, `/api/categories/list`, `/api/rules/list`, `/api/journal/templates` and `/api/checkins/list`. The response wraps data in `ok` and `value`. `shared/app-channels.mjs` defines channel paths and arguments; `app-server/http-server.mjs` enforces authentication. The private tracker has separate HTTP methods and endpoints and is normally accessed through a private Unix socket. Do not expose either interface to the network.

For optional assistant access, use the included `mcp/vigil-mcp.mjs` stdio server. Follow [Local MCP server](MCP.md) to configure the person's client, explain the six bounded read-only tools and test a permitted query. Journal free-text is redacted unless `VIGIL_MCP_ALLOW_JOURNAL_TEXT=1` is explicitly set. Activity and tool responses can still be sensitive and may be sent to a remote model provider; agree on the access before connecting. Never expose the token or silently enable journal text.
