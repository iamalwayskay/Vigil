# Vigil

Vigil is a local-first activity tracker and focus guard. Its browser dashboard has four spaces: **Overview** for the day, **Timeline** for activity, **Journal & Habits** for reflection and routines, and **Settings** for capture, categories and attribution. Observed time and model inference are kept distinct.

Vigil has no Electron runtime. The Rust tracker stores activity in a local SQLite database and screenshots on disk. The Node dashboard binds to loopback and checks the Host, Origin and a private token; browser ingest uses a separate authenticated loopback listener. Optional remote AI providers receive the evidence needed for attribution, so local storage does not mean every selected model runs locally. Rules-only mode needs no model service.

| Platform | Status |
| --- | --- |
| Linux | Current packaging target; KDE Wayland is the live-tested environment. Hyprland, Sway and X11 have collector adapters but need verification on the target desktop. |
| macOS | Collector code exists for Intel and Apple Silicon; build, permissions, capture and end-to-end operation need platform verification. No installer or focus-guard parity claimed. |
| Windows | Win32 collector and GDI screenshot code exist; build and end-to-end operation need platform verification. No installer or focus-guard parity claimed. |

The macOS and Windows tracker CI checks are advisory, not proof of a working release. Physical input counts use Linux evdev only.

## Set up Vigil with your AI agent

Open this repository in Claude Code, Codex, Cursor or another coding agent, and paste:

> Read `CLAUDE.md` and `docs/AGENT-SETUP.md`, then help me set up Vigil. Interview me step by step about what counts as work, categories, AI attribution, my dashboard, journal and habits, Pomodoro check-ins, and optional local MCP access. Explain the choices and configure them with me.

The agent will help you choose what to capture and tailor the dashboard to your routine. Platform support and privacy choices are covered in the guide.

## Get started

- [Build, run, storage and platform notes](docs/GETTING-STARTED.md)
- [Choose models, categories and rules](docs/MODELS.md)
- [Install and pair the browser extension](docs/EXTENSION.md)
- [Build and release](docs/BUILD-AND-RELEASE.md)
- [Operational runbook](docs/RUNBOOK.md)

For development, install the pinned Node and pnpm versions and Rust, then:

```sh
pnpm install --frozen-lockfile
pnpm app
```

This builds and serves the dashboard; it does not start capture. See the getting-started guide for the tracker and isolated development setup. Run `scripts/verify` for the project checks.

## License

Vigil's original code is available under the [MIT license](LICENSE). Third-party code, assets and fonts retain their own notices in [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md) and the `LICENSES/` directories.
