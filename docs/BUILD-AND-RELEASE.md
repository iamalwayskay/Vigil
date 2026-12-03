# Build and release Vigil

Vigil currently ships Linux desktop components and browser extension bundles.
macOS and Windows tracker builds are a port in progress. A successful web build
does not establish desktop capture or enforcement support on those systems.

## Local development

Use Node 22 at least as recent as `package.json`'s `engines.node`, the exact pnpm
version in `packageManager`, and stable Rust. `pnpm install` also downloads the
Node runtime pinned by `devEngines.runtime`; pnpm scripts use that runtime. CI's
Node 22 setup is therefore the bootstrap runtime, not a claim that every script
runs on Node 22. Keep `pnpm-lock.yaml` and both Cargo lockfiles committed.

From the repository root:

```sh
pnpm install --frozen-lockfile
node extension/scripts/build.mjs
pnpm renderer:build
pnpm test
```

The extension build writes `extension/dist/{chromium,firefox,safari}` and the web
build writes `renderer/dist`. `pnpm app` builds and starts the local HTTP server;
visit `http://127.0.0.1:5610/` in a browser. Running the app is separate from enabling
capture. Do not operate capture/guard controls in a disposable checkout: they
control real user services. See [RUNBOOK.md](RUNBOOK.md) for isolated dashboard
checks and the existing Linux installation process.

On Debian/Ubuntu, the native helper needs a C++17 compiler, `make`, `pkg-config`
and `qt6-base-dev` (Qt6 Core, Gui and DBus). Install `cargo-nextest` for the CI test
runner, then run:

```sh
export CARGO_BUILD_JOBS=2
ionice -c3 make -C trackerd/native -j2
ionice -c3 cargo nextest run --manifest-path trackerd/Cargo.toml --locked
ionice -c3 cargo nextest run --manifest-path traybar/Cargo.toml --locked
git diff --check
```

`scripts/verify` is the existing combined verification entry point; it uses
`cargo test` instead of nextest. Building/testing does not install, start or enable
capture. Rust compilation stays at two jobs to limit resource contention.

## Fast CI

[ci.yml](../.github/workflows/ci.yml) runs on pull requests and pushes to `main`,
`master` and `oss-core`. A newer run cancels an older run for the same PR or branch.
Independent jobs run concurrently:

- **web-and-extension:** cached pnpm install, three extension builds, renderer
  build, the full `pnpm test` suite (`tsx --test`), whitespace validation and a
  scan of tracked files for the original owner's personal machine paths. The
  scan reports filenames only and has no legacy-document exemptions. Existing
  matches must be removed before this job can pass.
- **rust-linux:** stable Rust with rustfmt/clippy available, cached Cargo
  dependencies for both crates, nextest tests for both crates and compilation
  of the Qt6 helper. It never runs the capture helper. Formatting/lint components
  are installed; this workflow does not yet enforce repository-wide lint gates.
- **rust-cross-check:** `cargo check --manifest-path trackerd/Cargo.toml --locked`
  on real macOS and Windows runners. Both jobs are explicitly advisory with
  `continue-on-error: true`, and `fail-fast: false` preserves both sets of results.

The advisory status is intentional: `trackerd/Cargo.toml` currently includes
`evdev` unconditionally, `signals.rs` calls Linux input APIs, and other modules
use Unix sockets, permissions and process APIs. A collector module for an OS
alone does not make the complete daemon compile there. Read the failed job logs;
do not interpret an advisory green workflow as cross-platform readiness.

Weekly Dependabot PRs group GitHub Actions, root npm dependencies and each Cargo
crate's dependencies separately. Review lockfile changes and the CI results.

## Cut a release

1. Merge the intended changes and check the required Linux/web CI jobs. Review
   advisory platform failures separately. Update package/extension versions as
   needed before tagging; the workflow does not rewrite source versions.
2. Create an annotated version tag on that tested commit and push it, for example
   `git tag -a v0.1.0 -m "Vigil 0.1.0"` then `git push origin v0.1.0`.
3. [release.yml](../.github/workflows/release.yml) resolves the existing tag to one
   commit, builds/tests that commit in parallel jobs, and creates a **draft**
   GitHub Release. Only its final publishing job has `contents: write`; builds
   have read-only permissions and no signing secrets.
4. Download the assets, run `sha256sum --check SHA256SUMS.txt`, inspect the draft
   notes, and test the binaries/extensions on their intended systems before
   publishing the draft in GitHub.

For a manual run, select **Release → Run workflow**, supply an existing `v*` tag,
and leave `draft` enabled for review. Clearing it explicitly publishes the release
after successful builds. A branch name or nonexistent tag is rejected. Re-runs
target the same tag; use a new version for changed source rather than moving a
published tag. Release runs for a tag are serialized, not canceled midway.

| Asset | Contents and limits |
| --- | --- |
| `vigil-chromium.zip` | Unpacked Chromium extension files, manifest at archive root; no store upload or signing. |
| `vigil-firefox.xpi` | Firefox extension ZIP with XPI suffix, **unsigned**; normal distribution needs Mozilla signing. |
| `vigil-safari.zip` | Safari Web Extension source bundle; requires Xcode conversion and Apple signing, not an installable Safari app. See [Safari packaging](../extension/safari/README.md). |
| `vigil-web.tar.gz` | `renderer/dist` and the project licence. Requires Vigil's local app server/API; not a hosted standalone tracker. |
| `vigil-linux-x86_64.tar.gz` | Release `trackerd`, `vigil-tray`, Qt6 `vigil-context-capture`, licence and `SHARED-LIBRARIES.txt`. Built on `ubuntu-latest`; requires compatible glibc/Qt6 runtime libraries. |
| `SHA256SUMS.txt` | SHA-256 checksums of all five archives; integrity check, not a signing certificate. |

These are component archives, not a complete desktop installer. They omit service
installation, app-server runtime packaging and macOS/Windows native executables.
No release job touches a live service or enables tracking. GitHub-hosted build
success does not verify KDE/Wayland capture, browser stores, Apple notarization,
or compatibility with older Linux distributions.

## Cross-OS roadmap

First put OS-specific dependencies and implementations behind target gates and
keep unavailable observations distinct from recording. Evaluate `xcap` for
capture and `x-win` for foreground-window metadata on macOS/Windows, preserving
the existing Linux/Wayland path where those APIs cannot provide parity. Evaluate
`user-idle` for idle state and `rdev` for aggregate input pulses; permission,
Wayland and privacy constraints must be verified on each OS. These are planned
candidates, not dependencies already shipped by these workflows.

Next port IPC, storage permissions, process control, tray integration and service
lifecycle, then add native tests and real desktop acceptance on each platform.
Only then remove the advisory CI setting and add those native release targets.
Evaluate `cargo-dist` for reproducible target archives, installers, signing and
checksums once the target support matrix is real; it does not solve platform API
gaps or package the JavaScript app automatically.

Workflow action references: [pnpm setup](https://github.com/pnpm/action-setup),
[Rust caching](https://github.com/Swatinem/rust-cache),
[tool installation](https://github.com/taiki-e/install-action), and
[GitHub Release publishing](https://github.com/softprops/action-gh-release).

For development setup and platform limits, see [Getting started](GETTING-STARTED.md), [Models](MODELS.md), and [Extension](EXTENSION.md).
