# Vigil

A local-first activity tracker and focus companion. See how your day unfolded, understand where your time went, and build routines that fit the way you work.

Vigil stores observations and screenshots locally. Its Rust tracker and browser dashboard run without Electron. The dashboard listens on `127.0.0.1:5610`; in the installed socket-activated configuration, the Node server can exit after ten idle minutes. Observed time and AI inference are kept separate.

![Vigil overview with sample activity](docs/screenshots/overview.png)
*Overview: a customizable view of your day.*

## Your day, in context

**Overview** brings daily activity, targets and habits together in a customizable board. Choose, arrange and resize the widgets that matter to you.

**Dayflow Timeline** shows activity across the day, with evidence and detail for reviewing what happened.

![Vigil timeline with sample activity](docs/screenshots/timeline.png)
*Timeline: explore activity and its supporting evidence.*

**Journal Studio** gives you daily, weekly and monthly reflection templates, custom questions, typed properties and Markdown export.

![Vigil journal with sample entries](docs/screenshots/journal.png)
*Journal: reflect alongside the day's activity.*

**Habits and goal heatmaps** track yes/no habits and numeric goals over time, with red-to-green progress based on your goal direction.

![Vigil habits with sample data](docs/screenshots/habits.png)
*Habits: see patterns across days and weeks.*

**Pomodoro and interval check-ins** let you customize focus and break lengths, cycles, prompts and check-in intervals.

**Privacy and storage controls** let you adjust capture and screenshot retention. Screenshots use WebP compression; keep them forever or clear images before a chosen date while retaining activity records.

![Vigil privacy and data settings](docs/screenshots/settings-privacy.png)
*Privacy & Data: manage capture and local storage.*

**Pluggable AI attribution** can use rules alone, a local model or a supported remote provider to help classify activity. Remote providers receive evidence for attribution; check your choice before enabling one.

**Cross-browser extension** adds browsing context for Chromium and Firefox. Safari packaging requires Xcode conversion and signing and has not been runtime-verified. See [extension setup](docs/EXTENSION.md).

**Built-in local MCP server** provides six bounded read-only tools to compatible assistants. Journal free-text is redacted by default. See [MCP setup](docs/MCP.md) for client configurations and privacy details.

**Agent-guided setup** helps you choose categories, rules, attribution, widgets, habits, check-ins and assistant access through a step-by-step interview.

## Quick start

On Linux, install Rust, Node and the pnpm version pinned in `package.json`. Copy this repository’s HTTPS clone URL and replace `REPOSITORY_URL` below, then build and start:

```sh
git clone REPOSITORY_URL Vigil
cd Vigil
pnpm install --frozen-lockfile
CARGO_BUILD_JOBS=2 ionice -c3 cargo build --manifest-path trackerd/Cargo.toml --locked
pnpm start
```

Open [http://127.0.0.1:5610/](http://127.0.0.1:5610/) or [http://vigil.localhost:5610/](http://vigil.localhost:5610/). The tracker starts capture; review the [getting-started guide](docs/GETTING-STARTED.md) for desktop dependencies, permissions and privacy. Press Ctrl-C to stop the local processes. Avoid starting a second tracker if one is already running. KDE Wayland capture also needs the native helper described in the guide.

## Set up with your AI agent

Open this repository in Claude Code, Codex, Cursor or another coding agent and paste:

> Read `CLAUDE.md` and `docs/AGENT-SETUP.md`, then help me set up Vigil. Interview me step by step about what counts as work, categories, AI attribution, my dashboard, journal and habits, Pomodoro check-ins, and optional local MCP access. Explain the choices and configure them with me.

## Platform support

| Platform | Status |
| --- | --- |
| Linux | The primary platform: tracker, dashboard, tray, focus guard, systemd integration, browser extension, local AI detection and MCP server. KDE Wayland is daily-driven; verify Hyprland, Sway and X11 on your desktop. |
| macOS | The tracker has window, idle and screenshot capture, and `pnpm start` is set up to launch it with the local dashboard. Hardware and local AI detection, browser extension and MCP code are included. Grant Screen Recording and Accessibility permissions. The tray and focus guard are Linux-only. Build and runtime operation have not been verified here. |
| Windows | The tracker has Win32 window, idle and screenshot capture, and `pnpm start` is set up to launch it with the local dashboard over loopback TCP. Hardware and local AI detection, browser extension and MCP code are included. The tray and focus guard are Linux-only. Build and runtime operation have not been verified here. |

macOS and Windows have advisory CI compile checks; those checks do not establish that a build or local run succeeded. See [getting started](docs/GETTING-STARTED.md) for the current limits.

## Documentation

- [Getting started and platform notes](docs/GETTING-STARTED.md)
- [Agent-guided setup](docs/AGENT-SETUP.md)
- [Local MCP server](docs/MCP.md)
- [Models, categories and rules](docs/MODELS.md)
- [Browser extension](docs/EXTENSION.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Operations and troubleshooting](docs/RUNBOOK.md)
- [Build and release](docs/BUILD-AND-RELEASE.md)
- [Third-party licences and provenance](docs/THIRD-PARTY.md)

## License

Vigil's original code is available under the [MIT license](LICENSE). Third-party code, assets and fonts retain their own notices in [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md) and the `LICENSES/` directories.
