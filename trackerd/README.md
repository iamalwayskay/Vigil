# trackerd

Rust port of Vigil's Python tracker (`tracker/activitywatch_context/`), at
behavioural parity: same SQLite store and migrations, same `tracker.sock` API
bytes, same collector and Decision Router requests, same screenshot files.
Not wired into packaging or systemd units; the cutover is a separate step.

## Commands

One binary, one subcommand per Python entry point:

| `trackerd …` | Python entry point | Unit today |
|---|---|---|
| `serve` | `python -m activitywatch_context.service` | `vigil-tracker.service` |
| `classify [--database P] [--limit 96]` | `python -m activitywatch_context.worker` | `vigil-classifier.service` |
| `watchdog` | `python -m activitywatch_context.watchdog` | `vigil-tracker-watchdog.service` |
| `backfill --database P [--settings URL] [--replace]` | `activitywatch_context.backfill` | none |
| `reconcile --start D --end D [--database P]` | `activitywatch_context.reconcile` | none |
| `web --database P --screens D (--socket P \| --port N) …` | `start_dashboard()` alone | parity tests only |

Hidden helpers used by the parity tools: `init-store PATH`, `signature WEBP…`,
`convert-webp PNG WEBP`, `input-probe SECONDS` (lists the classified input
devices and prints aggregate pulse counts; no grab).

Cutover prerequisites: the unit must set `VIGIL_TRACKER_ASSETS`,
`VIGIL_CAPTURE_HELPER`, `VIGIL_OCR_PYTHON` and `PYTHONPATH` (release
`tracker/`). Unset, the binary falls back to compiled-in source-tree paths.
`src/dayflow.html` and `src/context.html` are byte copies of the `web.py`
strings; only the parity tool guards them against drift.

`watchdog` restarts the real collector unit. Never run it outside its unit.

## Environment

Same variables as the Python units, plus overrides that keep the Python
defaults when unset:

| Variable | Default | Use |
|---|---|---|
| `XDG_DATA_HOME` | `~/.local/share` | store root (`activitywatch-context/`) for `serve` |
| `VIGIL_TRACKER_SOCKET` | unset → TCP 127.0.0.1:5600 | private socket (mode 0600) |
| `VIGIL_CAPTURE_HELPER` | `tracker/native/vigil-context-capture` (source tree) | resident KWin helper; the unit must set it |
| `VIGIL_TRACKER_ASSETS` | `tracker/activitywatch_context/static` (source tree) | Dayflow `/assets/`; the unit must set it |
| `VIGIL_OCR_WORKER` | unset | whole OCR worker argv (space separated), for a future Rust worker |
| `VIGIL_OCR_PYTHON` | `python3` | interpreter for `-m activitywatch_context.ocr_worker` (needs `PYTHONPATH` to the release `tracker/`) |
| `VIGIL_COLLECTOR_URL` | `http://127.0.0.1:5602` | collector base (loopback only) |
| `VIGIL_DECIDER_URL` | `http://127.0.0.1:8100` | Decision Router base (loopback only) |
| `VIGIL_ACTIVITY_UNIT` | `app-activitywatch@autostart.service` | watchdog target unit |

## Dependencies

`rusqlite` (bundled SQLite), `serde_json` (`preserve_order`, `float_roundtrip`),
`jiff` (system tz database, civil days and DST), `png`, `webp` (libwebp,
vendored 1.3.1), `evdev` (raw input device reads), `fancy-regex` (Python-style
rule regexes), `rustix` (safe flock, poll, umask, clocks), `libc` (glibc
`malloc_trim` and `mallopt` only). No async runtime, no HTTP framework: the
socket server and the loopback HTTP client are small hand-written HTTP/1.0/1.1
code in `src/web.rs` and `src/http.rs`.

SQLite (bundled) and libwebp (vendored) are statically linked into the binary;
`docs/THIRD-PARTY.md` does not list them yet (a packaging decision).

The only `unsafe` is in `src/memory.rs`: two commented FFI calls into glibc.
`configure_allocator()` (two arenas, fixed 128 KiB mmap threshold) runs at
startup, and `malloc_trim(0)` runs after each socket request and each capture
cycle. Without them freed request and frame buffers stay resident (88 MB
measured after seven day reads).

## Verification

```sh
CARGO_BUILD_JOBS=2 ionice -c3 nice -n 10 cargo test --manifest-path trackerd/Cargo.toml
CARGO_BUILD_JOBS=2 ionice -c3 nice -n 10 cargo build --release --manifest-path trackerd/Cargo.toml
# read routes: Python and Rust web APIs on two read-only copies of the real store
python3 trackerd/tests/parity/parity.py --work <scratch>/parity --rust trackerd/target/release/trackerd \
  --extra-day 2026-10-24 --extra-day 2026-10-25 --extra-day 2026-10-26
# write routes: classifier + publish (mock router/collector) and reconcile
python3 trackerd/tests/parity/parity_writes.py --work <scratch>/writes --rust trackerd/target/release/trackerd \
  --reconcile 2026-11-12:2026-11-13 --reconcile 2026-10-25:2026-10-26
# capture loop side by side (fake helper and OCR worker) and memory
python3 trackerd/tests/parity/parity_service.py --work <scratch>/service --rust trackerd/target/release/trackerd --images <dir>
```

Further tools: `parity_backfill.py` (backfill on two copies),
`electron_client.py` (drives the socket with `electron/tracker-client.mjs` and
`renderer-readback.mjs`; `--impl py|rs`, `--collector-down`), and
`memory_probe.py` (RSS of `trackerd web` across repeated day reads).

All tools copy the live store with read-only SQLite backups, read the
collector with GET only and replay it to both services, use private sockets
and a temp `XDG_RUNTIME_DIR`, and never call `systemctl`.

## Deliberate differences from Python

- The classifier never runs `systemctl --user start decision-router.service`;
  the router is external infrastructure. Python starts it when inactive.
- `wait_for_decider` sleeps 2 s when the router answers but is not ready;
  Python retries that case in a tight loop.
- The card reader's SQLite page cache is 4 MB; Python sets 64 MB.
- The socket server bounds concurrent connections (16) and gives each client
  a 30 s read timeout; Python's `ThreadingMixIn` is unbounded with no timeout.
- `Server:` and `Date:` response headers differ (the bodies, status codes and
  `Content-Type` are identical).
- A non-UTF-8 byte in a probe's output is decoded lossily; Python's
  `text=True` would raise and lose that cycle.
- glibc allocator tuning and trimming (see Dependencies); Python has none.
- The watchdog's `systemctl`/`journalctl` calls have timeouts (60 s, restart
  120 s); Python's have none.
- One HTTP response body from the collector or router is capped at 256 MB;
  Python reads without a bound.
- `thumbnail` and `resample` work on the frame in place instead of copying it
  (same output bytes; lower peak).

## Python string tables

`src/pytables.rs` holds CPython 3.12's `str.isprintable()` and `str.isspace()`
ranges (used by `repr()` in the classifier prompt and by `strip()`). Regenerate
with the reference interpreter if it changes:

```sh
tracker/.venv/bin/python - <<'PY'
import sys, unicodedata
def ranges(pred):
    out, start = [], None
    for cp in range(0x110000):
        hit = pred(chr(cp))
        if hit and start is None: start = cp
        if not hit and start is not None: out.append((start, cp - 1)); start = None
    if start is not None: out.append((start, 0x10FFFF))
    return out
print(len(ranges(lambda c: not c.isprintable())), len(ranges(str.isspace)), unicodedata.unidata_version)
PY
```

## Test map

Every Python test in `tracker/tests/` (135) and its Rust port. 124 are ported;
11 are not, each with the reason. Ported in weaker form:
`test_classifier_uses_balanced_queue…` (no mock store),
`test_worker_drains_without_requiring_an_afk_state` (runs the real classify
path against a mock router instead of patching `maybe_classify`),
`test_capture_uses_resident_kwin_without_spawning_spectacle` (fake helper
script instead of patched `subprocess`), and the calendar test (no node part). The Rust suite also has 8 unit tests for the
Python-compatibility helpers (`src/py.rs`, `src/pytime.rs`, `src/http.rs`).

| Python test (module) | Rust test |
|---|---|
| `test_category_from_rules_does_not_misread_a_video_mentioned_inside_discord` (test_backfill) | `tests/test_backfill.rs` `test_category_from_rules_does_not_misread_a_video_mentioned_inside_discord` |
| `test_category_from_rules_marks_unmatched_activity_as_uncategorized` (test_backfill) | `tests/test_backfill.rs` `test_category_from_rules_marks_unmatched_activity_as_uncategorized` |
| `test_category_from_rules_uses_activitywatch_rules_before_fallback` (test_backfill) | `tests/test_backfill.rs` `test_category_from_rules_uses_activitywatch_rules_before_fallback` |
| `test_change_is_pending_until_cycle_boundary_and_persists` (test_capture_policy) | `tests/test_capture_policy.rs` `test_change_is_pending_until_cycle_boundary_and_persists` |
| `test_default_retains_current_capture_and_no_file_is_created` (test_capture_policy) | `tests/test_capture_policy.rs` `test_default_retains_current_capture_and_no_file_is_created` |
| `test_input_permission_boundary_does_not_merge_unknown_counts_as_zero` (test_capture_policy) | `tests/test_capture_policy.rs` `test_input_permission_boundary_does_not_merge_unknown_counts_as_zero` |
| `test_private_socket_api_saves_policy_and_reports_applied_state` (test_capture_policy) | `tests/test_web.rs` `test_private_socket_api_saves_policy_and_reports_applied_state` |
| `test_rejects_unknown_sources_and_wrong_boolean_without_write` (test_capture_policy) | `tests/test_capture_policy.rs` `test_rejects_unknown_sources_and_wrong_boolean_without_write` |
| `test_abstention_is_not_a_failure_and_invalid_bounds_are_rejected` (test_classification_status) | `tests/test_classification_status.rs` `test_abstention_is_not_a_failure_and_invalid_bounds_are_rejected` |
| `test_batched_request_exception_records_its_pending_rows_only` (test_classification_status) | `tests/test_classification_status.rs` `test_batched_request_exception_records_its_pending_rows_only` |
| `test_failure_is_durable_private_and_clears_on_success_without_changing_evidence` (test_classification_status) | `tests/test_classification_status.rs` `test_failure_is_durable_private_and_clears_on_success_without_changing_evidence` |
| `test_foreground_request_exception_records_the_failed_observation` (test_classification_status) | `tests/test_classification_status.rs` `test_foreground_request_exception_records_the_failed_observation` |
| `test_malformed_model_answer_is_recorded_as_a_failure_not_an_abstention` (test_classification_status) | `tests/test_classification_status.rs` `test_malformed_model_answer_is_recorded_as_a_failure_not_an_abstention` |
| `test_read_only_classification_endpoint_reports_the_store` (test_classification_status) | `tests/test_classification_status.rs` `test_read_only_classification_endpoint_reports_the_store` |
| `test_repeated_failures_back_off_then_an_explicit_retry_reopens_them` (test_classification_status) | `tests/test_classification_status.rs` `test_repeated_failures_back_off_then_an_explicit_retry_reopens_them` |
| `test_retry_endpoint_clears_recorded_failures` (test_classification_status) | `tests/test_classification_status.rs` `test_retry_endpoint_clears_recorded_failures` |
| `test_capture_command_uses_the_entire_desktop_not_only_the_active_window` (test_core) | `tests/test_core.rs` `test_capture_command_uses_the_entire_desktop_not_only_the_active_window` |
| `test_capture_environment_recovers_wayland_after_service_started_before_login` (test_core) | `tests/test_core.rs` `test_capture_environment_recovers_wayland_after_service_started_before_login` |
| `test_capture_occurs_on_context_change_or_minute_boundary` (test_core) | `tests/test_core.rs` `test_capture_occurs_on_context_change_or_minute_boundary` |
| `test_capture_uses_resident_kwin_without_spawning_spectacle` (test_core) | `tests/test_service.rs` `test_capture_uses_resident_kwin_without_spawning_spectacle` |
| `test_category_choices_use_one_stable_dayflow_schema` (test_core) | `tests/test_core.rs` `test_category_choices_use_one_stable_dayflow_schema` |
| `test_cleanup_enforces_byte_ceiling_oldest_first` (test_core) | `tests/test_core.rs` `test_cleanup_enforces_byte_ceiling_oldest_first` |
| `test_cleanup_prunes_only_aged_unreferenced_and_stale_raw_files` (test_core) | `tests/test_core.rs` `test_cleanup_prunes_only_aged_unreferenced_and_stale_raw_files` |
| `test_cleanup_removes_only_expired_screenshots` (test_core) | `tests/test_core.rs` `test_cleanup_removes_only_expired_screenshots` |
| `test_close_decisions_abstain_instead_of_guessing` (test_core) | `tests/test_core.rs` `test_close_decisions_abstain_instead_of_guessing` |
| `test_decider_request_includes_presence_and_focused_output_without_raw_input` (test_core) | `tests/test_core.rs` `test_decider_request_includes_presence_and_focused_output_without_raw_input` |
| `test_decider_request_uses_only_foreground_ocr_for_classification` (test_core) | `tests/test_core.rs` `test_decider_request_uses_only_foreground_ocr_for_classification` |
| `test_decision_parser_keeps_probability_as_confidence` (test_core) | `tests/test_core.rs` `test_decision_parser_keeps_probability_as_confidence` |
| `test_dominant_decider_choice_is_kept_without_a_false_70_percent_gate` (test_core) | `tests/test_core.rs` `test_dominant_decider_choice_is_kept_without_a_false_70_percent_gate` |
| `test_failed_desktop_capture_is_non_fatal_and_removes_partial_files` (test_core) | `tests/test_service.rs` `test_failed_desktop_capture_is_non_fatal_and_removes_partial_files` |
| `test_foreground_ocr_uses_a_passive_active_window_capture` (test_core) | `tests/test_core.rs` `test_foreground_ocr_uses_a_passive_active_window_capture` |
| `test_kwin_capture_helper_stays_resident_across_requests` (test_core) | `tests/test_service.rs` `test_kwin_capture_helper_stays_resident_across_requests` |
| `test_ocr_text_does_not_invent_display_labels_for_one_screen` (test_core) | `tests/test_core.rs` `test_ocr_text_does_not_invent_display_labels_for_one_screen` |
| `test_ocr_text_keeps_two_wide_desktop_displays_separate` (test_core) | `tests/test_core.rs` `test_ocr_text_keeps_two_wide_desktop_displays_separate` |
| `test_only_loopback_endpoints_are_accepted` (test_core) | `tests/test_core.rs` `test_only_loopback_endpoints_are_accepted` |
| `test_private_storage_normalizes_existing_owner_paths_without_following_links` (test_core) | `tests/test_core.rs` `test_private_storage_normalizes_existing_owner_paths_without_following_links` |
| `test_published_classifier_metadata_does_not_call_rules_a_model` (test_core) | `tests/test_core.rs` `test_published_classifier_metadata_does_not_call_rules_a_model` |
| `test_signature_distance_ignores_tiny_changes_but_detects_scene_changes` (test_core) | `tests/test_core.rs` `test_signature_distance_ignores_tiny_changes_but_detects_scene_changes` |
| `test_system_interval_publishes_an_additive_afk_correction` (test_core) | `tests/test_service.rs` `test_system_interval_publishes_an_additive_afk_correction` |
| `test_tracker_store_startup_reconciles_missing_screenshot_references` (test_core) | `tests/test_service.rs` `test_tracker_store_startup_reconciles_missing_screenshot_references` |
| `test_no_images_starts_no_process` (test_ocr_worker) | `tests/test_ocr_worker.rs` `test_no_images_starts_no_process` |
| `test_one_worker_process_recognises_every_image` (test_ocr_worker) | `tests/test_ocr_worker.rs` `test_one_worker_process_recognises_every_image` |
| `test_resident_service_never_loads_the_ocr_engine` (test_ocr_worker) | `tests/test_ocr_worker.rs` `test_resident_service_never_loads_the_ocr_engine` (checks `Cargo.lock` links no OCR/ONNX crate) |
| `test_worker_failure_yields_empty_text_for_every_image` (test_ocr_worker) | `tests/test_ocr_worker.rs` `test_worker_failure_yields_empty_text_for_every_image` |
| `test_worker_reports_one_result_for_each_image_and_survives_a_bad_one` (test_ocr_worker) | Not ported: tests `recognise_with`, which runs inside the Python OCR worker. The worker stays Python by design (no OCR engine in the resident Rust process). |
| `test_already_recovered_activitywatch_event_is_not_reimported` (test_reconcile) | `tests/test_reconcile.rs` `test_already_recovered_activitywatch_event_is_not_reimported` |
| `test_historical_media_recovery_uses_only_explicit_foreground_media_during_afk` (test_reconcile) | `tests/test_reconcile.rs` `test_historical_media_recovery_uses_only_explicit_foreground_media_during_afk` |
| `test_only_active_window_events_without_nearby_context_are_recovered` (test_reconcile) | `tests/test_reconcile.rs` `test_only_active_window_events_without_nearby_context_are_recovered` |
| `test_recovery_import_is_idempotent_and_marks_missing_visual_evidence` (test_reconcile) | `tests/test_reconcile.rs` `test_recovery_import_is_idempotent_and_marks_missing_visual_evidence` |
| `test_activitywatch_watchdog_is_installed_and_enabled` (test_service_unit) | Not ported: reads the donor unit files `tracker/systemd/*` and `tracker/install.sh`, not tracker code. Rust units are not wired yet (cutover is the orchestrator's step). |
| `test_capture_has_priority_over_background_classification` (test_service_unit) | Not ported: same as above (donor unit file text). |
| `test_dashboard_service_survives_graphical_session_target_stops` (test_service_unit) | Not ported: same as above (donor unit file text). |
| `test_desktop_probe_reads_lock_and_output_without_interactive_window_picker` (test_signals) | `tests/test_signals.rs` `test_desktop_probe_reads_lock_and_output_without_interactive_window_picker` |
| `test_desktop_probe_returns_unknown_instead_of_stopping_capture` (test_signals) | `tests/test_signals.rs` `test_desktop_probe_returns_unknown_instead_of_stopping_capture` |
| `test_device_classifier_rejects_virtual_devices_and_accepts_real_inputs` (test_signals) | `tests/test_signals.rs` `test_device_classifier_rejects_virtual_devices_and_accepts_real_inputs` |
| `test_interaction_counter_keeps_only_aggregate_counts_and_drains` (test_signals) | `tests/test_signals.rs` `test_interaction_counter_keeps_only_aggregate_counts_and_drains` |
| `test_lock_boundary_emits_one_afk_interval_on_unlock` (test_signals) | `tests/test_signals.rs` `test_lock_boundary_emits_one_afk_interval_on_unlock` |
| `test_media_probe_requires_playing_foreground_media` (test_signals) | `tests/test_signals.rs` `test_media_probe_requires_playing_foreground_media` |
| `test_slow_but_equal_clocks_do_not_create_a_suspend_interval` (test_signals) | `tests/test_signals.rs` `test_slow_but_equal_clocks_do_not_create_a_suspend_interval` |
| `test_suspend_gap_emits_only_the_time_missing_from_monotonic_clock` (test_signals) | `tests/test_signals.rs` `test_suspend_gap_emits_only_the_time_missing_from_monotonic_clock` |
| `test_calendar_range_queries_use_timestamp_index` (test_store) | `tests/test_store.rs` `test_calendar_range_queries_use_timestamp_index` |
| `test_duplicate_image_for_same_window_extends_observation` (test_store) | `tests/test_store.rs` `test_duplicate_image_for_same_window_extends_observation` |
| `test_exact_recovered_title_decision_propagates_only_to_recovered_rows` (test_store) | `tests/test_store.rs` `test_exact_recovered_title_decision_propagates_only_to_recovered_rows` |
| `test_integrity_gate_accepts_a_healthy_store` (test_store) | `tests/test_store.rs` `test_integrity_gate_accepts_a_healthy_store` |
| `test_integrity_gate_fails_closed_when_the_deadline_is_exhausted` (test_store) | `tests/test_store.rs` `test_integrity_gate_fails_closed_when_the_deadline_is_exhausted` |
| `test_integrity_gate_rejects_foreign_key_violations` (test_store) | `tests/test_store.rs` `test_integrity_gate_rejects_foreign_key_violations` |
| `test_latest_classified_uses_event_time_not_late_recovery_insert_order` (test_store) | `tests/test_store.rs` `test_latest_classified_uses_event_time_not_late_recovery_insert_order` |
| `test_manual_review_updates_only_the_named_observations` (test_store) | `tests/test_store.rs` `test_manual_review_updates_only_the_named_observations` |
| `test_merged_observation_sums_input_pulses_and_keeps_focus_metadata` (test_store) | `tests/test_store.rs` `test_merged_observation_sums_input_pulses_and_keeps_focus_metadata` |
| `test_missing_screenshot_references_are_cleared_without_losing_ocr` (test_store) | `tests/test_store.rs` `test_missing_screenshot_references_are_cleared_without_losing_ocr` |
| `test_observation_retains_foreground_ocr_and_media_evidence` (test_store) | `tests/test_store.rs` `test_observation_retains_foreground_ocr_and_media_evidence` |
| `test_pending_for_classification_balances_old_backlog_with_recent_activity` (test_store) | `tests/test_store.rs` `test_pending_for_classification_balances_old_backlog_with_recent_activity` |
| `test_pending_observation_round_trip_and_classification` (test_store) | `tests/test_store.rs` `test_pending_observation_round_trip_and_classification` |
| `test_published_observation_is_not_extended` (test_store) | `tests/test_store.rs` `test_published_observation_is_not_extended` |
| `test_screenshot_paths_returns_only_distinct_nonempty_references` (test_store) | `tests/test_store.rs` `test_screenshot_paths_returns_only_distinct_nonempty_references` |
| `test_system_intervals_are_a_durable_publish_outbox` (test_store) | `tests/test_store.rs` `test_system_intervals_are_a_durable_publish_outbox` |
| `test_title_only_history_reuses_exact_decision_but_live_foreground_ocr_does_not` (test_store) | `tests/test_store.rs` `test_title_only_history_reuses_exact_decision_but_live_foreground_ocr_does_not` |
| `test_build_day_aggregates_attention_evidence_across_a_merged_session` (test_timeline) | `tests/test_timeline.rs` `test_build_day_aggregates_attention_evidence_across_a_merged_session` |
| `test_build_day_counts_overlapping_cards_once` (test_timeline) | `tests/test_timeline.rs` `test_build_day_counts_overlapping_cards_once` |
| `test_build_day_excludes_window_time_while_activitywatch_reports_afk` (test_timeline) | `tests/test_timeline.rs` `test_build_day_excludes_window_time_while_activitywatch_reports_afk` |
| `test_build_day_groups_contiguous_title_changes_into_one_application_session` (test_timeline) | `tests/test_timeline.rs` `test_build_day_groups_contiguous_title_changes_into_one_application_session` |
| `test_build_day_groups_unclassified_title_churn_inside_one_application_session` (test_timeline) | `tests/test_timeline.rs` `test_build_day_groups_unclassified_title_churn_inside_one_application_session` |
| `test_build_day_keeps_bounded_browser_media_and_presence_provenance` (test_timeline) | `tests/test_timeline.rs` `test_build_day_keeps_bounded_browser_media_and_presence_provenance` |
| `test_build_day_keeps_focus_output_and_aggregate_input_as_evidence_only` (test_timeline) | `tests/test_timeline.rs` `test_build_day_keeps_focus_output_and_aggregate_input_as_evidence_only` |
| `test_build_day_keeps_manually_reviewed_learning_video_out_of_distraction` (test_timeline) | `tests/test_timeline.rs` `test_build_day_keeps_manually_reviewed_learning_video_out_of_distraction` |
| `test_build_day_matches_context_to_the_same_window_title_before_nearest_app_row` (test_timeline) | `tests/test_timeline.rs` `test_build_day_matches_context_to_the_same_window_title_before_nearest_app_row` |
| `test_build_day_merges_adjacent_window_events_and_joins_context_media` (test_timeline) | `tests/test_timeline.rs` `test_build_day_merges_adjacent_window_events_and_joins_context_media` |
| `test_build_day_never_fills_a_gap_while_grouping_matching_activity` (test_timeline) | `tests/test_timeline.rs` `test_build_day_never_fills_a_gap_while_grouping_matching_activity` |
| `test_build_day_prefers_decider_category_and_marks_its_source` (test_timeline) | `tests/test_timeline.rs` `test_build_day_prefers_decider_category_and_marks_its_source` |
| `test_build_day_recovers_input_backed_time_after_afk_watcher_stalls` (test_timeline) | `tests/test_timeline.rs` `test_build_day_recovers_input_backed_time_after_afk_watcher_stalls` |
| `test_build_day_reports_raw_window_coverage_and_exact_outage_gaps` (test_timeline) | `tests/test_timeline.rs` `test_build_day_reports_raw_window_coverage_and_exact_outage_gaps` |
| `test_build_day_uses_the_same_high_confidence_defaults_as_activitywatch` (test_timeline) | `tests/test_timeline.rs` `test_build_day_uses_the_same_high_confidence_defaults_as_activitywatch` |
| `test_explicit_uncategorized_evidence_is_not_overridden_by_an_app_guess` (test_timeline) | `tests/test_timeline.rs` `test_explicit_uncategorized_evidence_is_not_overridden_by_an_app_guess` |
| `test_persisted_decider_choice_is_used_and_ambiguous_apps_still_abstain` (test_timeline) | `tests/test_timeline.rs` `test_persisted_decider_choice_is_used_and_ambiguous_apps_still_abstain` |
| `test_playing_foreground_media_overrides_input_afk_but_not_screen_lock` (test_timeline) | `tests/test_timeline.rs` `test_playing_foreground_media_overrides_input_afk_but_not_screen_lock` |
| `test_reviewed_learning_and_theology_titles_override_later_decider_video_labels` (test_timeline) | `tests/test_timeline.rs` `test_reviewed_learning_and_theology_titles_override_later_decider_video_labels` |
| `test_current_heartbeat_does_not_restart` (test_watchdog) | `tests/test_watchdog.rs` `test_current_heartbeat_does_not_restart` |
| `test_missing_heartbeat_restarts_activitywatch` (test_watchdog) | `tests/test_watchdog.rs` `test_missing_heartbeat_restarts_activitywatch` |
| `test_old_not_afk_event_without_errors_is_allowed` (test_watchdog) | `tests/test_watchdog.rs` `test_old_not_afk_event_without_errors_is_allowed` |
| `test_wayland_broken_pipe_restarts_activitywatch` (test_watchdog) | `tests/test_watchdog.rs` `test_wayland_broken_pipe_restarts_activitywatch` |
| `test_activitywatch_api_get_is_proxied_to_the_internal_engine` (test_web) | `tests/test_web.rs` `test_activitywatch_api_get_is_proxied_to_the_internal_engine` |
| `test_activitywatch_api_post_preserves_method_body_status_and_content_type` (test_web) | `tests/test_web.rs` `test_activitywatch_api_post_preserves_method_body_status_and_content_type` |
| `test_card_reader_keeps_one_sqlite_page_cache_across_refreshes` (test_web) | `tests/test_web.rs` `test_card_reader_keeps_one_sqlite_page_cache_across_refreshes` |
| `test_cards_can_be_bounded_to_one_day_for_timeline_clients` (test_web) | `tests/test_web.rs` `test_cards_can_be_bounded_to_one_day_for_timeline_clients` |
| `test_context_page_links_back_to_dayflow` (test_web) | `tests/test_web.rs` `test_context_page_links_back_to_dayflow` |
| `test_correction_endpoint_marks_only_bounded_observation_ids_as_reviewed` (test_web) | `tests/test_web.rs` `test_correction_endpoint_marks_only_bounded_observation_ids_as_reviewed` |
| `test_dayflow_explains_who_assigned_each_category` (test_web) | Not ported: runs `dayflow.js` functions under node. That is JavaScript in the unchanged static asset, which `trackerd` serves byte-for-byte (`/assets/dayflow.js` is identical in the parity run). |
| `test_dayflow_export_draws_a_fixed_wide_summary_card_without_dom_cloning` (test_web) | `tests/test_web.rs` `test_dayflow_export_draws_a_fixed_wide_summary_card_without_dom_cloning` |
| `test_dayflow_formats_monitor_and_privacy_safe_input_evidence` (test_web) | Not ported: runs `dayflow.js` functions under node. That is JavaScript in the unchanged static asset, which `trackerd` serves byte-for-byte (`/assets/dayflow.js` is identical in the parity run). |
| `test_dayflow_keeps_dictation_and_ocr_on_the_exact_activity` (test_web) | Not ported: runs `dayflow.js` functions under node. That is JavaScript in the unchanged static asset, which `trackerd` serves byte-for-byte (`/assets/dayflow.js` is identical in the parity run). |
| `test_dayflow_neutral_review_card_uses_a_short_percentage_metric` (test_web) | `tests/test_web.rs` `test_dayflow_neutral_review_card_uses_a_short_percentage_metric` |
| `test_dayflow_page_exposes_goal_editing_and_png_export_controls` (test_web) | `tests/test_web.rs` `test_dayflow_page_exposes_goal_editing_and_png_export_controls` |
| `test_dayflow_page_has_shareable_day_dial` (test_web) | `tests/test_web.rs` `test_dayflow_page_has_shareable_day_dial` |
| `test_dayflow_renders_timestamped_screen_text_as_clickable_evidence` (test_web) | `tests/test_web.rs` `test_dayflow_renders_timestamped_screen_text_as_clickable_evidence` |
| `test_dayflow_review_has_a_completed_local_review_state` (test_web) | `tests/test_web.rs` `test_dayflow_review_has_a_completed_local_review_state` |
| `test_dayflow_review_uses_the_dayflow_card_state_not_internal_model_status` (test_web) | `tests/test_web.rs` `test_dayflow_review_uses_the_dayflow_card_state_not_internal_model_status` |
| `test_dayflow_short_activities_show_seconds_instead_of_zero_length_times` (test_web) | Not ported: runs `dayflow.js` functions under node. That is JavaScript in the unchanged static asset, which `trackerd` serves byte-for-byte (`/assets/dayflow.js` is identical in the parity run). |
| `test_dayflow_summary_is_wider_and_scrolls_without_a_visible_scrollbar` (test_web) | `tests/test_web.rs` `test_dayflow_summary_is_wider_and_scrolls_without_a_visible_scrollbar` |
| `test_dayflow_summary_keeps_distraction_visible_and_review_cards_explain_the_day` (test_web) | `tests/test_web.rs` `test_dayflow_summary_keeps_distraction_visible_and_review_cards_explain_the_day` |
| `test_dayflow_summary_type_is_sized_for_the_export_card` (test_web) | `tests/test_web.rs` `test_dayflow_summary_type_is_sized_for_the_export_card` |
| `test_dayflow_timeline_keeps_repeated_windows_at_their_exact_times` (test_web) | Not ported: runs `dayflow.js` functions under node. That is JavaScript in the unchanged static asset, which `trackerd` serves byte-for-byte (`/assets/dayflow.js` is identical in the parity run). |
| `test_dayflow_timeline_zoom_uses_bounded_presentation_presets` (test_web) | Not ported: runs `dayflow.js` functions under node. That is JavaScript in the unchanged static asset, which `trackerd` serves byte-for-byte (`/assets/dayflow.js` is identical in the parity run). |
| `test_dayflow_uses_a_midnight_calendar_day_and_exposes_a_date_picker` (test_web) | `tests/test_web.rs` `test_dayflow_uses_a_midnight_calendar_day_and_exposes_a_date_picker` (page and CSS checks; the node `calendarBounds` probe is JavaScript and not ported) |
| `test_dayflow_uses_one_minute_basis_for_used_remaining_and_over_budget` (test_web) | Not ported: runs `dayflow.js` functions under node. That is JavaScript in the unchanged static asset, which `trackerd` serves byte-for-byte (`/assets/dayflow.js` is identical in the parity run). |
| `test_goals_reject_invalid_days_and_out_of_range_targets` (test_web) | `tests/test_web.rs` `test_goals_reject_invalid_days_and_out_of_range_targets` |
| `test_goals_use_dayflow_defaults_and_carry_the_latest_plan_forward` (test_web) | `tests/test_web.rs` `test_goals_use_dayflow_defaults_and_carry_the_latest_plan_forward` |
| `test_local_dictation_history_is_joined_to_the_activity_at_that_time` (test_web) | `tests/test_web.rs` `test_local_dictation_history_is_joined_to_the_activity_at_that_time` |
| `test_recent_cards_are_newest_first_and_expose_only_screen_basename` (test_web) | `tests/test_web.rs` `test_recent_cards_are_newest_first_and_expose_only_screen_basename` |
| `test_recent_cards_expose_attention_telemetry_without_private_paths` (test_web) | `tests/test_web.rs` `test_recent_cards_expose_attention_telemetry_without_private_paths` |
| `test_root_serves_dayflow_as_the_primary_interface` (test_web) | `tests/test_web.rs` `test_root_serves_dayflow_as_the_primary_interface` |
| `test_screenshot_path_cannot_escape_storage_root` (test_web) | `tests/test_web.rs` `test_screenshot_path_cannot_escape_storage_root` |
| `test_unix_socket_serves_the_private_tracker_and_is_removed_on_close` (test_web) | `tests/test_web.rs` `test_unix_socket_serves_the_private_tracker_and_is_removed_on_close` |
| `test_classifier_uses_balanced_queue_instead_of_oldest_only` (test_worker) | `tests/test_worker.rs` `test_classifier_uses_balanced_queue_instead_of_oldest_only` (no mock store: asserts 0 results and no model request on an empty store) |
| `test_readiness_uses_router_health_because_it_starts_cpu_backends_lazily` (test_worker) | `tests/test_worker.rs` `test_readiness_uses_router_health_because_it_starts_cpu_backends_lazily` |
| `test_worker_drains_without_requiring_an_afk_state` (test_worker) | `tests/test_worker.rs` `test_worker_drains_without_requiring_an_afk_state` |


## Results (2026-11-13, this machine)

- `cargo test`: 140 passed, 0 failed (124 ported Python tests + 16 helper and review-fix tests).
- Read parity (`parity.py`): 123 checks, 0 differences. Ten real days
  (2026-11-07…13 and the 24–26 Oct DST change) return byte-identical
  `/api/day` bodies (190 KB–4.7 MB each); fresh and legacy-migrated schemas
  are identical; mutation routes and the resulting rows and files match.
  Day reads: Python 7.8 s, Rust 1.7 s.
- Write parity (`parity_writes.py`): 0 differences. 193 decider requests and
  180 collector POSTs byte-identical; observations and failure rows identical
  after two classifier rounds and three reconcile ranges.
- Backfill parity: identical on all 33,924 rows (normal and `--replace`).
- Capture loop (`parity_service.py`): scripted observations identical in every
  column except id, timestamp and screenshot path; owner-only lossy WebP; a
  run with 105 s title holds (heartbeat captures, unchanged frames deleted)
  and a socket pause/resume left the same rows, the same 3 screenshot files
  and the same policy file.
- Image pipeline: WebP files byte-identical to Pillow's on 10 synthetic frames
  (two displays, one display, odd sizes, real alpha); 60/60 signatures of real
  screenshots identical.
- Memory of `trackerd serve` on a temp copy, input capture off (the live
  policy has it on): 10.8 MB RSS idle, 16.0 MB after seven day reads plus
  capture cycles, samples up to 28 MB during reads (Python in the same run:
  68 MB and 140 MB). Transient peaks: about 50 MB during a day read; 40 MB
  per capture (5120×1440 frame decode, measured with `/usr/bin/time -v
  trackerd convert-webp`); VmHWM 56 MB over a full run after the frame
  copy was removed (80 MB before).
- Electron client (`electron_client.py`): `TrackerClient` and
  `createRendererReadback` accept the Rust day, goals, cards, policy,
  evidence and screenshot responses, exactly as for Python. Collector down:
  identical errors (503 day reads, 502 proxied paths).
- Not verified: the real KWin helper, the real OCR worker, `watchdog` main,
  the real Decision Router, the TCP 5600 fallback, collector down at `serve`
  startup, lock and suspend intervals inside the loop (unit-tested only), and
  a live soak. Rule regexes and Unicode `lower()`/JSON edge cases are verified
  only against current data (20 live classes, this store).
