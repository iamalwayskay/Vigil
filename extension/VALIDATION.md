# Implementation validation

- All three builds generated valid JSON manifests and resolvable entrypoints, imports,
  scripts, styles and assets. The build removes stale output and is deterministic.
- Focused rule/tracker/build suite: **31 passed, 0 failed, 0 skipped** with
  `pnpm exec npx tsx --test test/rules.test.mjs test/extension-tracker.test.mjs test/extension-build.test.mjs`.
  The pnpm wrapper supplies the repository's pinned Node runtime; plain npx from
  the repository root is rejected by npm's devEngines check on the system Node.
- Native installer dry-run succeeded; isolated-root installation and Linux/macOS/
  Windows manifest planning passed. Native host subprocess framing, oversized-input
  rejection, pairing and read-only state behavior passed against temporary fixtures.
- `git diff --check` passed. Source and bundles contain no personal home path,
  legacy display name, embedded signing key or unsafe HTML insertion.
- Chromium rendered the actual built popup, options and blocked page at 1440px and
  390px using fixture WebExtension APIs. Save, invalid-domain validation, connection
  error, tracking toggle and horizontal-overflow checks passed. Screenshots are in
  `/tmp/vigil-extension-ui/` in the implementation environment.
- Full project Node suite: **409 passed, 91 failed, 0 skipped (500 total)**.
  Failures include absent service templates, capture/tracker sources and migration
  scripts on this branch, plus legacy cutover tests referencing removed bridge files.
  These are outside the assigned extension/three-test-file ownership. `scripts/verify`
  stops at the Node stage; Rust stages were not reached.

Not checked: installed Chromium extension execution (this machine's branded Chrome
rejects unpacked-extension automation), real Firefox/Safari execution, Xcode conversion,
Windows/macOS host execution, and live daemon integration. No live service, token,
existing browser profile or system registration was changed. Independent visual
review is pending with the lead; this implementation helper did not spawn helpers.

Platform limits are explicit: 20-second alarms may be clamped/delayed by browsers;
Safari's containing-app native messaging is not a desktop native-host manifest.
Safari uses the authenticated HTTP fallback until a containing-app relay is supplied.
