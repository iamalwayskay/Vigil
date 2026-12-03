# Getting started

Vigil's primary, daily-driven platform is Linux on KDE Wayland. Adapters also exist for Hyprland, Sway and X11; verify them on your desktop. macOS and Windows have native capture implementations and local launch paths, but their CI compile checks are advisory and runtime operation is not yet verified. The tray, focus guard and systemd integration are Linux-only.

## Build and run on Linux

Install Rust, Node and the pnpm version pinned in `package.json`; the development runtime is pinned there too. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm renderer:build
CARGO_BUILD_JOBS=2 ionice -c3 cargo build --manifest-path trackerd/Cargo.toml --locked
```

Then start the tracker and dashboard together:

```sh
pnpm start
```

Open `http://127.0.0.1:5610/` or `http://vigil.localhost:5610/`. The tracker starts capture; review your privacy choices first. Press Ctrl-C to stop the local processes. Avoid starting a second tracker if an installed instance is already running. For a persistent systemd installation, see [Build and release](BUILD-AND-RELEASE.md) and the [runbook](RUNBOOK.md); the component archives are not a complete installer.

For KDE's native capture helper, install a C++ compiler, `make`, `pkg-config` and Qt 6 base development headers, then run `ionice -c3 make -C trackerd/native -j2`. KDE Wayland selects its adapter when `WAYLAND_DISPLAY` and a KDE `XDG_CURRENT_DESKTOP` are present. X11 uses `DISPLAY` without `WAYLAND_DISPLAY`; Hyprland and Sway use `HYPRLAND_INSTANCE_SIGNATURE` and `SWAYSOCK` respectively. Other desktops fall back to the stub collector. Verify desktop permissions and actual observations on your session.

For an isolated development instance, choose a short private runtime directory and unused ports; the Unix socket path must fit the OS limit. In one terminal:

```sh
export XDG_RUNTIME_DIR="$(mktemp -d)"
export XDG_CONFIG_HOME="$(mktemp -d)"
export VIGIL_DATA_DIR="$(mktemp -d)"
mkdir -p "$XDG_RUNTIME_DIR/vigil"
export VIGIL_TRACKER_SOCKET="$XDG_RUNTIME_DIR/vigil/tracker.sock"
export VIGIL_BROWSER_PORT=15609
./trackerd/target/debug/trackerd serve
```

In another terminal, use the same environment values. Start the app with `VIGIL_APP_PORT=15610 pnpm app` and open `http://127.0.0.1:15610/`. The tracker starts capture; the dashboard alone does not. Do not use capture or guard controls against an installed instance while testing a copy. `trackerd classify [--database PATH] [--limit N] [--force]` runs classification separately.

The installed Linux tray opens `http://vigil.localhost:5610/`; the app also serves `127.0.0.1:5610`. See [build and release](BUILD-AND-RELEASE.md) for installation.

## macOS and Windows

On Intel or Apple Silicon macOS, install Node, pnpm, Rust and Xcode command-line tools. From the repository root run `pnpm install --frozen-lockfile`, `pnpm renderer:build`, `cargo build --manifest-path trackerd/Cargo.toml --locked`, then `pnpm start`. Open `http://127.0.0.1:5610/`. Grant Screen Recording and Accessibility permissions where macOS requests them, then check window data and screenshots. The tracker has native window, idle and screenshot capture; these steps and capture have not been verified on a Mac here.

On Windows, install Node, pnpm, Rust and the required Visual Studio C++ build tools. In PowerShell run `pnpm install --frozen-lockfile`, `pnpm renderer:build`, `cargo build --manifest-path trackerd/Cargo.toml --locked`, then `pnpm start`. Open `http://127.0.0.1:5610/`. The tracker has Win32 window and idle collection and GDI screenshots; it connects to the dashboard through loopback TCP. Build and runtime operation have not been verified on Windows here.

When the tracker uses TCP, its loopback API does not require the dashboard token. Other local processes can access it, so use a trusted machine and account. Linux's private Unix socket is the safer default.

The dashboard includes hardware scanning and detection of local Ollama and LM Studio services; model, CLI and API options are explained in [model setup](MODELS.md). Discovery does not prove a model works or that attribution is running. The [browser extension](EXTENSION.md) and [local MCP server](MCP.md) are available in the source; follow their setup guides and verify them on your platform. The Linux classifier service does not run automatically on macOS or Windows; `trackerd classify` can be run separately.

## Paths and ports

- `VIGIL_DATA_DIR` overrides the tracker data root. Otherwise `XDG_DATA_HOME/vigil` is used, or on Windows `%LOCALAPPDATA%/vigil`; the Unix fallback is `~/.local/share/vigil`. An existing legacy store can be selected if the default Vigil store is absent. The database is `context.sqlite3`, screenshots are in `screens/`, and capture policy is `capture-policy.json` below that root.
- `XDG_CONFIG_HOME/vigil` defaults to `~/.config/vigil` for tracker model and category configuration and the `app-token`. The native extension host has platform-specific defaults; see [extension setup](EXTENSION.md).
- `VIGIL_APP_PORT` selects the Node dashboard port (default 5610 when not socket activated). `VIGIL_BROWSER_PORT` selects tracker browser ingest (default 5609). `trackerd serve --browser-port N` sets the latter too.
- `VIGIL_TRACKER_SOCKET` selects the tracker's Unix socket. Otherwise it listens on loopback TCP using `VIGIL_TRACKER_PORT` (default 5600). The dashboard uses `VIGIL_TRACKER_URL` when set to `http://127.0.0.1:<port>/`; otherwise it defaults to TCP on Windows and on macOS without `XDG_RUNTIME_DIR`, or to `$XDG_RUNTIME_DIR/vigil/tracker.sock` on Unix. `pnpm start` configures both processes together.
- Input pulse counts are Linux evdev only; unavailable input is not evidence of no input.

See [model setup](MODELS.md) and [extension setup](EXTENSION.md). `pnpm test` runs JavaScript tests; `scripts/verify` also checks the Rust components and whitespace.

To connect a local assistant, see [Local MCP server](MCP.md).
