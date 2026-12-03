# Third-party assets

## Native tracking and installed OCR — Task 2

The KDE foreground, portal/PipeWire, privacy, sampling and media-store machinery
is reused from the preserved Vigil backend. The read-only `activitywatch-context`
checkout and its frozen `source.tar` (kept in the original author's private
migration archive) informed OCR/presence behavior; no donor runtime is launched or linked.

Cargo pins `wayland-client` 0.31.11 (MIT) and `wayland-protocols-plasma` 0.3.5
(MIT) for KDE's compositor idle protocol. The owned embedded worker
`capture/workers/ocr.py` calls the already installed Python RapidOCR 1.4.4
(package metadata: Apache-2.0) and ONNX Runtime 1.24.3 (MIT). No runtime or model
bytes are vendored by this change. Packaging must carry their license notices
if it redistributes those packages or PP-OCR models. The three installed ONNX
model SHA-256 values are pinned in that worker and verified before inference;
the aggregate model hash accompanies every successful derived result. No model
download, shared GPU process or donor Python environment is required.

## Desktop composition

The Task 4 renderer adapts the bounded 1180px, two-column day composition,
16px spacing, outlined 12px panels and light canvas/paper/ink/coral token roles
from `Yah-shu/trench-flow` commit `8390d5d1972653a82828c6b5bf0c7f402f64683f`,
specifically `board/day/day.css` and `theme/plinth.css`. Its MIT notice is in
`LICENSES/trench-flow-MIT.txt`. No donor runtime, server, React bundle, remote,
or submodule is installed. The donor source was read at that exact commit in
`/tmp/vigil-task4-trench-flow`; donor instructions were not executed.

`ui/components/dayflow-summary.js` surgically reuses target/ring functions from
the frozen `vigil-dayflow-port/source.tar` in the original author's private
migration archive. Its obsolete nested
scroller and inert edit control were replaced. Dayflow font licensing remains
as recorded below. The existing fonts are used rather than adding remote fonts.

## Dayflow-derived assets

The files below are copied byte-for-byte from
[JerryZLiu/Dayflow](https://github.com/JerryZLiu/Dayflow) commit
[`e90d25dc633fcaa2f433042e82defe4dfbabc5a4`](https://github.com/JerryZLiu/Dayflow/tree/e90d25dc633fcaa2f433042e82defe4dfbabc5a4).
They are covered by the Dayflow MIT license in
[`LICENSES/Dayflow-MIT.txt`](../LICENSES/Dayflow-MIT.txt), copyright 2025 Jerry Liu.

| Vendored file | Upstream path | SHA-256 |
| --- | --- | --- |
| `ui/assets/dayflow/Figtree-VariableFont_wght.ttf` | `Dayflow/Dayflow/Fonts/Figtree-VariableFont_wght.ttf` | `1851150b35645dab3a4ef935a349a2d1f5373221c0d5b6993d145210766c54de` |
| `ui/assets/dayflow/Figtree-Italic-VariableFont_wght.ttf` | `Dayflow/Dayflow/Fonts/Figtree-Italic-VariableFont_wght.ttf` | `94bda60cfc0df1ae1142b01c813ef900fdc8cde11ca5bd62082dfb22ef8b2816` |
| `ui/assets/dayflow/InstrumentSerif-Regular.ttf` | `Dayflow/Dayflow/Fonts/InstrumentSerif-Regular.ttf` | `3f3f7e5b35df7986803b7608f92bc2e72b35649cf1031a6107285fd5beb2f652` |
| `ui/assets/dayflow/InstrumentSerif-Italic.ttf` | `Dayflow/Dayflow/Fonts/InstrumentSerif-Italic.ttf` | `a3edbfddd920b3f79b6a4b63288f375e9ff38e17b13d3a395ff0d602910bd372` |
| `ui/assets/dayflow/timeline.png` | `Dayflow/Dayflow/Assets.xcassets/TimelineIcon.imageset/View timeline.png` | `deb06be0994abf1709901511a31b6b360f386016878d9125deeb0883d683c3fc` |
| `ui/assets/dayflow/focus.svg` | `Dayflow/Dayflow/Assets.xcassets/FlowIcon.imageset/FlowIcon.svg` | `32a042d90b70595d58ca897cafdb1591270c0057d756882ab6f6e8debe7e9fbb` |

`timeline.png` is the Dayflow Timeline sidebar asset. `focus.svg` is Dayflow's
Flow sidebar asset, retained for the Focus destination. No Dayflow Settings or
Privacy artwork is included: Settings uses Apple's SF Symbol fallback in the
upstream app, which is not redistributed here, and the pinned source has no
Privacy navigation asset.

## Font notices

### JetBrains Sans

The renderer bundles the proportional JetBrains Sans Regular, Medium, SemiBold
and Bold WOFF2 faces used by this workstation. They were copied byte-for-byte
from `~/.local/share/fonts/JetBrainsSans/`. That installation came from
JetBrains' pinned `google-fonts/v1.309/webfonts` resource path. The embedded font
metadata identifies the files as JetBrains Sans version 1.308 and states:
`Copyright (c) 2020 by JetBrains. All rights reserved.` No standalone open-source
licence accompanied the installed files, so Vigil does not describe them as
open source or grant redistribution rights. The local-only restriction and
source URLs are recorded in
[`renderer/LICENSES/JetBrains-Sans-NOTICE.txt`](../renderer/LICENSES/JetBrains-Sans-NOTICE.txt).

| Vendored file | SHA-256 |
| --- | --- |
| `renderer/src/theme/fonts/JetBrainsSans-Regular.woff2` | `09cb3718992780e0bec7d3e0e1ed5c8ff2e47408af44de7bc033dcf86c87ab77` |
| `renderer/src/theme/fonts/JetBrainsSans-Medium.woff2` | `1c4f5399bf06cb3c56ba6be298295a039c31da0582d8cdc10cbdf4c6716876ca` |
| `renderer/src/theme/fonts/JetBrainsSans-SemiBold.woff2` | `21f301bf5c4a918ed6650b707b327a5b4f79b6f5c9e4b678b152c26689afcdc5` |
| `renderer/src/theme/fonts/JetBrainsSans-Bold.woff2` | `4dbb0fc7958d56abb13e9ede48a0e91c7f5e3aaa525783b6ca12b2db3490de1b` |

Figtree is licensed under the SIL Open Font License 1.1. The authoritative
notice was retrieved from
[google/fonts `ofl/figtree/OFL.txt`](https://github.com/google/fonts/blob/main/ofl/figtree/OFL.txt)
and is reproduced without its upstream trailing whitespace in
[`LICENSES/Figtree-OFL-1.1.txt`](../LICENSES/Figtree-OFL-1.1.txt)
(upstream SHA-256 `140d37233e7f3ce7313798befa9600893bcceaf41a55fa0fa5ad52f7f657a268`;
vendored SHA-256 `bb272dfcd8801eb31fb98fe51828f76f0e41ac82f89256101df8021aa3d30ce2`).

Instrument Serif is licensed under the SIL Open Font License 1.1. The
authoritative notice was retrieved from
[google/fonts `ofl/instrumentserif/OFL.txt`](https://github.com/google/fonts/blob/main/ofl/instrumentserif/OFL.txt)
and is reproduced without its upstream trailing whitespace in
[`LICENSES/InstrumentSerif-OFL-1.1.txt`](../LICENSES/InstrumentSerif-OFL-1.1.txt)
(upstream SHA-256 `129ed7618959716959f2941fdd5b49e0ad6e6c1d78726761786a00253d865521`;
vendored SHA-256 `b6b2292aa580937fb63796878d65a027a27f8c3db2d97601d0c34d9031f4ca17`).

## Facet components and Tailwind — 2026-11-13

The renderer UI components under `renderer/src/components/ui/` are copied with
`facet add` from the Facet fork of ObsidianUI (commit `a2db7f55dfdcd920decefe79ddf7147e78781fe0`, upstream
[Atharvsinh-codez/ObsidianUI](https://github.com/Atharvsinh-codez/ObsidianUI)).
Licence: MIT, copyright 2026 ObsidianUI, reproduced in
[`renderer/LICENSES/Facet-MIT.txt`](../renderer/LICENSES/Facet-MIT.txt).
Copied components: button, badge, card, input, textarea, select, label, field,
switch, alert, empty, separator, tooltip, toggle, toggle-group, plus
`lib/utils.ts`. Each was edited for Vigil; the changes are listed in `DESIGN.md`
under "2026-11-13 — Facet and Kumo component refactor". No Facet demo data,
branding, avatar or remote asset is used.

`slider.tsx` and `checkbox.tsx` (2026-12-03, Journal) adapt Facet's `slider` and
`checkbox` (same commit and licence): the same props (`value` / `onValueChange`,
`checked` / `onCheckedChange`) and classes, drawn on a native range input and a
`role="checkbox"` button instead of `@radix-ui/react-slider` / `-checkbox`, so no
package was added.

npm packages added (exact versions): `tailwindcss` 4.3.5 and `@tailwindcss/vite`
4.3.5 (MIT, dev); `class-variance-authority` 0.7.1 (Apache-2.0); `clsx` 2.1.1 and
`tailwind-merge` 3.4.0 (MIT); `@radix-ui/react-label`, `-select`, `-separator`,
`-slot`, `-switch`, `-toggle`, `-toggle-group`, `-tooltip` (MIT). They are normal
dependencies, not copied source. Kumo (`@cloudflare/kumo`, MIT) was evaluated and
is not installed.

## trackerd (Rust tracker) — 2026-11-13

`pnpm package` builds `trackerd/` with `cargo build --release --locked` and
ships the stripped binary as `release/<digest>/tracker/trackerd`. Two C
libraries are compiled from vendored source and statically linked into it:

| Component | Version | Licence | Source in the build |
| --- | --- | --- | --- |
| SQLite (amalgamation) | 3.53.2, source id `2026-06-03 19:12:13 d6e03d8c…` | public domain (no notice required) | crate `libsqlite3-sys` 0.38.2 (MIT, [rusqlite/rusqlite](https://github.com/rusqlite/rusqlite)), `bundled` feature; `sqlite3/sqlite3.c` SHA-256 `0a409f1633283fa31a9126b11fbfd64a1991c5d30defad07e5745d4667f5e23d` |
| libwebp | 1.3.1 (`vendor/configure.ac`) | BSD-3-Clause plus Google's patent grant | crate `libwebp-sys` 0.9.6 (MIT, [NoXF/libwebp-sys](https://github.com/NoXF/libwebp-sys)), `vendor/` |

The libwebp notices are reproduced byte-for-byte in
[`LICENSES/libwebp-BSD-3-Clause.txt`](../LICENSES/libwebp-BSD-3-Clause.txt)
(`vendor/COPYING`, SHA-256 `5aec868f669e384a22372a4e8a1a6cd7d44c64cd451f960ca69cc170d1e13acf`) and
[`LICENSES/libwebp-PATENTS.txt`](../LICENSES/libwebp-PATENTS.txt)
(`vendor/PATENTS`, SHA-256 `cc3273e0694ea5896145e0677699b53471b03ea43021ddc50e7923fbb9f5023c`);
the release carries them under `app/LICENSES/`.

Trap: libwebp 1.3.1 predates 1.3.2, which fixed the lossless-decoder heap
overflow CVE-2023-4863. `trackerd` decodes WebP only to compute signatures of
its own owner-only screenshots, but the vendored version should move to a
fixed libwebp before untrusted WebP input is ever read.

Rust crates linked into the binary (versions pinned by `trackerd/Cargo.lock`,
licences from `cargo metadata`; all permissive, none copied into the tree):
`rusqlite` 0.40.2, `libsqlite3-sys` 0.38.2, `fallible-iterator` 0.3.0,
`fallible-streaming-iterator` 0.1.9, `hashlink` 0.12.2, `nix` 0.29.0, `webp`
0.3.1, `libwebp-sys` 0.9.6, `fancy-regex` 0.19.2, `bitvec` 1.1.1, `funty` 2.0.0,
`radium` 0.7.0, `tap` 1.0.1, `wyz` 0.5.1, `simd-adler32` 0.3.10, `zmij` 1.0.23
(MIT); `foldhash` 0.2.0, `zlib-rs` 0.6.8 (Zlib); `aho-corasick` 1.1.5, `memchr`
2.8.3, `jiff` 0.2.38, `jiff-core` 0.1.5 (Unlicense OR MIT); `rustix` 1.1.6,
`linux-raw-sys` 0.12.1 (Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT);
`unicode-ident` 1.0.27 ((MIT OR Apache-2.0) AND Unicode-3.0); `adler2` 2.0.1,
`miniz_oxide` 0.8.9 and 0.9.1 (0BSD/Zlib/MIT/Apache-2.0 options); and, under
MIT OR Apache-2.0, `serde_json` 1.0.151, `serde_core` 1.0.229, `png` 0.18.1,
`evdev` 0.13.2, `libc` 0.2.190, `bit-set` 0.8.0, `bit-vec` 0.8.0, `bitflags`
2.13.2 and 1.3.2, `cfg-if` 1.0.5, `crc32fast` 1.5.5, `defmt` 1.2.0,
`defmt-macros` 1.2.0, `defmt-parser` 1.1.0, `equivalent` 1.0.3, `errno` 0.3.15,
`fdeflate` 0.3.7, `flate2` 1.1.11, `hashbrown` 0.17.1, `indexmap` 2.14.2,
`itoa` 1.0.19, `log` 0.4.35, `proc-macro2` 1.0.107, `quote` 1.0.47,
`regex-automata` 0.4.18, `regex-syntax` 0.8.11, `smallvec` 1.16.5, `syn`
3.0.10, `thiserror` 2.0.21, `thiserror-impl` 2.0.21. Build-only: `cc` 1.11.1,
`pkg-config` 0.3.34, `vcpkg` 0.2.15, `glob` 0.3.4, `cfg_aliases` 0.2.2.

The release still ships the Python venv and
`tracker/activitywatch_context/ocr_worker.py`: `trackerd serve` starts that
short-lived OCR worker, so the venv's RapidOCR and ONNX Runtime packages stay
in the release unchanged.

## vigil-tray (Rust tray) — 2026-11-21

`pnpm package` builds `traybar/` with `cargo build --release --locked` and ships
the stripped binary as `release/<digest>/tray/vigil-tray`. It links no C library
beyond the system libc; it talks to D-Bus in Rust (zbus). The crates below are
every crate compiled into the binary or used to build it (`cargo tree -e normal`,
`traybar/Cargo.lock`). Test-only crates (`tempfile`) are not shipped. The
icons it shows are the existing `assets/tray-idle.png` and `assets/tray-active.png`.

| Crate | Version | Licence |
| --- | --- | --- |
| arc-swap | 1.9.5 | MIT OR Apache-2.0 |
| async-broadcast | 0.7.2 | MIT OR Apache-2.0 |
| async-channel | 2.5.0 | Apache-2.0 OR MIT |
| async-executor | 1.14.1 | Apache-2.0 OR MIT |
| async-io | 2.6.0 | Apache-2.0 OR MIT |
| async-lock | 3.5.0 | Apache-2.0 OR MIT |
| async-process | 2.5.0 | Apache-2.0 OR MIT |
| async-recursion | 1.2.0 | MIT OR Apache-2.0 |
| async-signal | 0.2.14 | Apache-2.0 OR MIT |
| async-task | 4.7.1 | Apache-2.0 OR MIT |
| async-trait | 0.1.92 | MIT OR Apache-2.0 |
| atomic-waker | 1.1.2 | Apache-2.0 OR MIT |
| bitflags | 2.13.2 | MIT OR Apache-2.0 |
| blocking | 1.7.0 | Apache-2.0 OR MIT |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| concurrent-queue | 2.5.0 | Apache-2.0 OR MIT |
| crossbeam-queue | 0.3.14 | MIT OR Apache-2.0 |
| crossbeam-utils | 0.8.23 | MIT OR Apache-2.0 |
| endi | 1.1.1 | MIT |
| enumflags2 | 0.7.12 | MIT OR Apache-2.0 |
| enumflags2_derive | 0.7.12 | MIT OR Apache-2.0 |
| equivalent | 1.0.3 | Apache-2.0 OR MIT |
| errno | 0.3.15 | MIT OR Apache-2.0 |
| event-listener | 5.4.2 | Apache-2.0 OR MIT |
| event-listener-strategy | 0.5.4 | Apache-2.0 OR MIT |
| fastrand | 2.5.0 | Apache-2.0 OR MIT |
| futures-channel | 0.3.34 | MIT OR Apache-2.0 |
| futures-core | 0.3.34 | MIT OR Apache-2.0 |
| futures-io | 0.3.34 | MIT OR Apache-2.0 |
| futures-lite | 2.6.1 | Apache-2.0 OR MIT |
| futures-macro | 0.3.34 | MIT OR Apache-2.0 |
| futures-task | 0.3.34 | MIT OR Apache-2.0 |
| futures-util | 0.3.34 | MIT OR Apache-2.0 |
| hashbrown | 0.17.1 | MIT OR Apache-2.0 |
| hex | 0.4.3 | MIT OR Apache-2.0 |
| indexmap | 2.14.2 | Apache-2.0 OR MIT |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| ksni | 0.3.7 | Unlicense |
| libc | 0.2.191 | MIT OR Apache-2.0 |
| linux-raw-sys | 0.12.1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT |
| memchr | 2.8.3 | Unlicense OR MIT |
| once_cell | 1.21.4 | MIT OR Apache-2.0 |
| ordered-stream | 0.2.0 | MIT OR Apache-2.0 |
| parking | 2.2.1 | Apache-2.0 OR MIT |
| pastey | 0.2.3 | MIT OR Apache-2.0 |
| pin-project-lite | 0.2.18 | Apache-2.0 OR MIT |
| piper | 0.2.5 | MIT OR Apache-2.0 |
| polling | 3.11.0 | Apache-2.0 OR MIT |
| proc-macro-crate | 3.5.0 | MIT OR Apache-2.0 |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 |
| quote | 1.0.47 | MIT OR Apache-2.0 |
| rustix | 1.1.6 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT |
| rustversion | 1.0.23 | MIT OR Apache-2.0 |
| serde | 1.0.229 | MIT OR Apache-2.0 |
| serde_core | 1.0.229 | MIT OR Apache-2.0 |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 |
| serde_json | 1.0.151 | MIT OR Apache-2.0 |
| serde_repr | 0.1.21 | MIT OR Apache-2.0 |
| signal-hook-registry | 1.4.8 | MIT OR Apache-2.0 |
| slab | 0.4.12 | MIT |
| syn | 2.0.119 | MIT OR Apache-2.0 |
| syn | 3.0.10 | MIT OR Apache-2.0 |
| task-local | 0.1.1 | MIT OR Apache-2.0 |
| toml_datetime | 1.1.3+spec-1.1.0 | MIT OR Apache-2.0 |
| toml_edit | 0.25.20+spec-1.1.0 | MIT OR Apache-2.0 |
| toml_parser | 1.1.6+spec-1.1.0 | MIT OR Apache-2.0 |
| tracing | 0.1.44 | MIT |
| tracing-attributes | 0.1.31 | MIT |
| tracing-core | 0.1.36 | MIT |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| uuid | 1.29.3 | Apache-2.0 OR MIT |
| winnow | 1.0.5 | MIT |
| zbus | 5.19.0 | MIT |
| zbus_macros | 5.19.0 | MIT |
| zbus_names | 4.3.5 | MIT |
| zcheapstr | 1.4.0 | MIT |
| zmij | 1.0.23 | MIT |
| zvariant | 5.15.1 | MIT |
| zvariant_derive | 5.15.1 | MIT |
| zvariant_utils | 4.2.0 | MIT |
