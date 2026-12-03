# Vigil evidence envelope v1 / database v11

The database stores the opt-in KDE app-only Window foundation and the rootless
Network source while retaining older evidence envelopes. The SQL authorities are
[`0001_evidence.sql`](../../capture/migrations/0001_evidence.sql) and
[`0002_observation.sql`](../../capture/migrations/0002_observation.sql), plus
[`0003_browser_enrollment.sql`](../../capture/migrations/0003_browser_enrollment.sql),
[`0004_network_observation.sql`](../../capture/migrations/0004_network_observation.sql),
[`0005_timeline_snapshot.sql`](../../capture/migrations/0005_timeline_snapshot.sql),
[`0006_idle_and_sessions_timeline.sql`](../../capture/migrations/0006_idle_and_sessions_timeline.sql),
[`0007_review.sql`](../../capture/migrations/0007_review.sql),
[`0008_journal_kind.sql`](../../capture/migrations/0008_journal_kind.sql),
[`0009_target_direction.sql`](../../capture/migrations/0009_target_direction.sql),
[`0010_management.sql`](../../capture/migrations/0010_management.sql), and
[`0011_data_controls.sql`](../../capture/migrations/0011_data_controls.sql).
`PRAGMA user_version=11` and the latest `schema_migration` must agree; evidence
envelopes retain `schemaVersion: 1`. Portal/video libraries and a dormant Screen
lifecycle are present, but the current KDE context is intentionally insufficient
to authorize visual capture. Schema 4 clears Browser enrollment/configuration,
admits Network and inert Idle source kinds, and adds Network projections without
deleting historical Browser evidence or FTS rows. Schema 5 adds a durable,
monotonically increasing timeline generation so retention and SQLite rowid reuse
cannot admit later inserts into an existing cursor snapshot, plus one-time closure
generations that preserve the first page's as-of boundary. Schemas 6–9 add Idle
and run timelines plus revisioned review, correction, target and Journal data.
Schema 10 adds management policy, drift, proposal, decision, guarded action,
override, audit and captured-evidence deletion state. Schema 11 adds a global
data-control revision, evidence holds, derived-deletion previews, export and
reprocessing jobs, and immutable data-control audit. No production chooser,
installation, service activation or live collection is performed by this
contract change.
Raw keys, button identities, text input, clipboard content, pointer positions,
and individual input-event timestamps have no payload fields.

## Storage and ownership

The Rust service owns one SQLite writer connection and an exclusive `writer.lock`.
SQLite uses WAL, synchronous FULL, foreign keys ON, a 5000 ms busy timeout and
1000-page automatic WAL checkpoints. Sequential migration through version 11
runs in one immediate transaction. The v2 and v4 table
rebuilds temporarily disable foreign-key
enforcement outside that transaction, copy explicit event rowids, check all
foreign keys before commit and restore enforcement on both success and failure.
Existing contentless FTS, pins, media, sessions, health, privacy rules/decisions,
settings and retention history stay in place. Failure rolls back to the previous
schema; future versions are rejected without downgrade. Database v2 aliases its
event rowid to an integer primary key so compaction cannot change FTS identity.
Startup validates paths, runs `quick_check`, recovers interrupted sessions and
pending deletion, inventories media, and runs `integrity_check` before serving.

Defaults are `$XDG_STATE_HOME/vigil/evidence.sqlite3`,
`$XDG_DATA_HOME/vigil/media`, `$XDG_CONFIG_HOME/vigil/config.toml`, and
`$XDG_RUNTIME_DIR/vigil/capture.sock`; unset state/data/config homes use
`~/.local/state`, `~/.local/share`, `~/.config`. Runtime is mandatory. Config can
override state/data roots; the service fixes its public socket to the runtime XDG
path. The installed unit permits writes only in the default state/data roots plus
its managed runtime directory, so custom data roots require corresponding unit
configuration before use. Directories are 0700, regular files and socket 0600.
Symlinks, unsafe ancestors and non-owner files are rejected. Already-private config
needs no chmod and can remain under the unit's read-only home mount.

## Tables and columns

`TEXT` IDs are UUID strings, with SQL length checks where noted by the migration.
Wall-clock times are signed epoch milliseconds. Monotonic nanoseconds are decimal
`TEXT` in SQLite to preserve the full `u64` range. JSON envelopes expose camelCase
names, `schemaVersion: 1`, `sourceId`, both clocks, and UUID provenance references.
Projection tables inherit provenance from their referenced event or JSON contract;
they do not all duplicate envelope columns.

| Table | Columns and contract |
|---|---|
| `schema_migration` | `version INTEGER` positive primary key; `applied_at INTEGER` required migration wall time. |
| `capture_session` | `id TEXT` primary key; `schema_version INTEGER=1`; nonblank `source_id TEXT`; `started_at INTEGER`, `started_monotonic_ns TEXT` required; nullable `ended_at INTEGER`, `ended_monotonic_ns TEXT`; `state TEXT` is `running`, `stopped` or `crashed`. Running has no end clocks; closed states require both. This is process bookkeeping, independent of the capture admission state. |
| `media_object` | `id TEXT` primary key; required `hash TEXT` BLAKE3, `class TEXT`, `extension TEXT`, `mime TEXT`, unique `relative_path TEXT`, nonnegative `size_bytes INTEGER`, `created_at INTEGER`; nullable `expires_at INTEGER`; required `state TEXT`. Unique `(class,hash,extension)`. Classes: `screen`, `audio_mic`, `audio_system`, `export`, `synthetic`; only synthetic bytes enter the Phase 2 diagnostic. States: `ready`, `orphaned`, `missing`, `deleting`, `delete_failed`, `retained_metadata`. |
| `evidence_event` | `rowid INTEGER` primary key; unique non-null UUID `id TEXT`; nullable `session_id TEXT` foreign key; required `kind TEXT` (the original kinds plus `network_connection` and `network_gap`), `wall_time_ms INTEGER`, `monotonic_ns TEXT`, nonblank `source_id TEXT`, `privacy TEXT` (`accepted`, `excluded`), `schema_version INTEGER=1`; required valid `event_json TEXT`, `payload_json TEXT`, JSON-array `provenance_json TEXT`; nullable `media_id TEXT` foreign key and `expires_at INTEGER`. Historical `browser_interval` remains valid. Excluded observation payloads are rejected before insertion; content-free gaps are accepted evidence of absence. |
| `source_health` | `source_id TEXT` primary key, nonblank; required `event_id TEXT` foreign key and valid `health_json TEXT`. Latest health projection; health carries source, status, fixed error code and clocks. |
| `privacy_rule` | `id TEXT` primary key; required valid `rule_json TEXT`; `enabled INTEGER` constrained to 0/1, default 1. Historical definitions are immutable; changed definitions require a new UUID. |
| `capture_setting` | `name TEXT` primary key (`privacy` or `retention`); valid required `value_json TEXT`; `schema_version INTEGER=1`, `source_id TEXT='vigil-capture'`, `wall_time_ms INTEGER`, `monotonic_ns TEXT` required. Complete durable settings snapshots. |
| `browser_profile_enrollment` | Historical schema-v3 compatibility table. Migration 4 empties it and there is no production API that can repopulate it. Historical Browser evidence is independent and remains readable. |
| `privacy_decision` | `id TEXT` primary key; required `event_id TEXT` foreign key with delete cascade; nullable `rule_id TEXT` foreign key; required `decision TEXT` (`accepted`, `excluded`). Ingest writes accepted abstract decisions atomically with evidence. No excluded payload/audit is persisted. |
| `retention_policy` | `id TEXT` primary key, required valid `policy_json TEXT`. Reserved schema table; the current API stores the active policy array in `capture_setting`, not here. |
| `retention_job` | `id TEXT` primary key; nullable `policy_id TEXT` foreign key; required `started_at INTEGER`; nullable `ended_at INTEGER`; `state TEXT` (`running`, `completed`, `failed`), valid `result_json TEXT` required. Reserved schema table; current engine returns reports without writing job rows. |
| `pinned_evidence` | `event_id TEXT` primary key and restrictive foreign key; required `pinned_at INTEGER`. Pins exempt evidence and referenced media from eviction. |
| `evidence_fts` | FTS5 virtual table `text`, `content=''`, with `rowid=evidence_event.rowid`. Indexes accepted synthetic labels and window/browser interval text described below; other event projections are empty. Contentless indexing avoids storing a second retrievable text copy. SQLite manages its `evidence_fts_data`, `evidence_fts_idx`, `evidence_fts_docsize`, and `evidence_fts_config` shadow tables. |

## Observation wire and context contract

[`observation.rs`](../../capture/src/observation.rs) defines closed typed payloads;
`decode_payload` and `decode_context` cap wire input at 65,536 bytes before parsing
and return only `OBSERVATION_REJECTED`. All nested structures reject unknown
fields. No raw serde diagnostic belongs in producer logs or API responses.

Every observation has a `stamp`: non-nil `sourceInstance`, `bootId`, `sessionId`
UUIDs; positive `sequence`, `contextEpoch`, `captureGeneration`; unsigned
`policyGeneration`; `observedAt` and `receivedAt`, each containing signed epoch
`wallTimeMs` and unsigned `monotonicNs`. Receipt cannot precede observation on the
monotonic clock. These OS boot/session identities are distinct from the database's
process `capture_session`. Source IDs are bounded to 255 bytes, provenance to 64
UUIDs. The receiver owns receipt clocks; `ContextCorrelator::update` replaces any
adapter-supplied receipt values with its caller's authoritative clock reading.

| Kind | Additional fields and bounds |
|---|---|
| `screen_frame` | Non-nil `mediaId`, `portalSource` UUIDs, `width`/`height` 1–32768 and at most 67,108,864 total pixels; `cursorMode` is `hidden`, `embedded`, or `metadata`. Media must be ready and in the `screen` class. New video records additionally require the validated `acquisition` object below; older records omit it unchanged. |
| `window_interval` | `startedAt`, nullable `endedAt`; `appId` ≤255 bytes, nullable `processName` ≤255 bytes and nullable `title` ≤4096 bytes. |
| `browser_interval` | Same interval clocks; non-nil `profileId`, validated ASCII `domain` ≤253 bytes, nonblank `url` ≤4096 bytes and nullable `title` ≤4096 bytes. There is no private-content persistence option. |
| `input_bucket` | Both endpoint clocks; duration 1–60 seconds; closed `capabilities` and `counts` structures for `keys`, `clicks`, `scrolls`, `movement`. Each supported aggregate has a count 0–1,000,000; unsupported counters must be null/absent, never zero. No per-input event list exists. |
| `idle_interval` | Interval clocks and `state`: `active`, `idle`, or `locked`. |
| `network_connection` | Non-nil `connectionId`; normalized `applicationId` ≤255 bytes; protocol `tcp`, `udp_connected`, or `udp_unconnected`; nullable paired remote IP/port; nullable all-or-none hostname/source/confidence; first/last and nullable disappearance dual clocks; nullable paired cumulative byte counters; traffic evidence `none` or `counter_delta`; and fixed coverage. A connection row describes sampled socket presence, not exact lifetime or continuous traffic. |
| `network_traffic_delta` | Internal child projection, not a standalone evidence envelope: connection ID, boot/session UUIDs, strictly ordered start/end dual clocks and a positive sent/received counter delta. Only these bounded intervals may support a traffic claim or foreground correlation. |
| `network_gap` | Interval clocks, nullable affected-socket count and one fixed reason: `poll_late`, `diagnostic_unavailable`, `permission_denied`, `proc_race`, `locked`, `suspended`, `observer_failure`, `ambiguous_ownership`, or `restart`. |
| `observation_gap` | Interval clocks and only a bounded `reason`: `unavailable`, `paused`, `excluded`, `locked`, `suspended`, `restart`, `adapter_disconnected`, `permission_revoked`. No candidate title, URL or diagnostic string. |

Network samples rootless Linux socket metadata every 500 ms. A socket wholly
between samples is unobservable; only known lateness, loss or incompleteness
creates a gap. Socket cookies are the preferred continuity identity. Missing
cookies force `identity_unverified` coverage and short-lived rows instead of an
invented continuous connection. Hostnames are optional enrichment with source
`os_resolver`, `resolver_cache`, or `user_alias` and confidence `exact`,
`correlated`, or `ambiguous`. HTTPS, Firefox DNS-over-HTTPS and Encrypted Client
Hello can prevent domain recovery; no Network payload contains a URL, tab or page
title, and no packet content is captured.

Video acquisition metadata is stored in immutable `event_json` and survives normal
event readback without a database migration. It contains `portalGeneration`,
`nodeId`, optional `serial` and `portalId`, nullable logical `position` and
`logicalSize`, nullable positive finite `scale` (at most 64), nullable `transform`
(0–7), negotiated `width`, `height`, `stride`, `format` (`rgb` or `rgba`) and
`cursorMode`. Negative logical origins are retained; absent geometry stays null.
New frame dimensions are at most 8192 on either axis, at most 16,777,216 pixels,
with a positive packed-pixel-compatible stride and at most 64 MiB of input bytes.
Layout/caps changes stop that branch and require a fresh authorised generation.
The stamp retains source instance, sequence, context/policy/capture generations,
boot/session identity and acquisition/receipt clocks. `portalSource` identifies
the branch; the portal's stream identity remains in `acquisition`.

Video ingestion assigns the canonical evidence sequence from one checked,
monotonic allocator per exact source instance/generation, shared by all monitor
branches. Candidate-local counters are not durable evidence sequence numbers;
rejected candidates may consume numbers. Allocation order does not promise
commit order. Overflow and stale source tokens fail closed.

Each monitor branch owns one in-memory adaptive sampler. Its dependency-free
signature is an area-averaged 32×32 integer BT.601 luma thumbnail; alpha and row
padding are ignored. A frame is materially different when mean absolute luma
delta is at least 6/255 or at least 3% of cells differ by 20 or more. This
signature only suppresses redundant encoding. It is never persisted and never
substitutes for the exact BLAKE3 media identity.

The first frame, any source/boot/session/capture/policy/portal/layout identity
change, any context epoch change, material visual change, and 30 seconds since
the last persisted keyframe select a keyframe. Repeats do not move that quiet
origin. Pull, classification, admission, the keyframe-or-coverage transaction,
and sampler commit are serialized per branch. Sampler state advances only after
the store succeeds and occupies 1,296 bytes on the recorded Task 5 build.

Portal authority is held through media persistence and the SQLite transaction.
Explicit close/cancellation drains admitted work before publishing invalidation.
A transport Closed/loss notification immediately prevents new admission; existing
admitted work may finish before the lifecycle driver's gate-protected local
revocation completes. No commit survives return from close/cancel/wait_closed.
Public leases expose neither a borrowed descriptor nor a separate target. The
internal joint constructor uses the authorized FD plus only `path` for v3–v5
node IDs or only `target-object` for v6 serials.

Each source tracks at most 16 weak branch health probes. A failed monitor records
content-free degradation while an authorized healthy peer may continue writing;
the final failed branch disables source admission. Global state stays degraded
for partial failure. Branches hold only weak supervisor references, and fallback
teardown releases pipelines and duplicate descriptors before transport/session
and the owning remote, even after a failed state transition or closer.

Video dependencies are pinned to GStreamer Rust core/video 0.25.4 and app 0.25.2,
native API `v1_24` (development packages `libgstreamer1.0-dev` and
`libgstreamer-plugins-base1.0-dev`). Encoding uses pure Rust `image-webp` 0.2.4:
VP8L lossless, predictor enabled, no ICC/EXIF/XMP. Row padding is excluded from
encoding; BLAKE3 addresses the resulting exact WebP bytes. One portal owner
authorises at most 16 distinct branches. Each uses 2–4 PipeWire buffers, a
one-buffer queue and a one-buffer dropping appsink; conversion uses one thread.
The native caps bound each dimension to 8192; mapped frames over the tighter
pixel/byte limits are rejected before copying or encoding. Native plugin memory
and thread pools remain additional to these application-owned bounds.

The driver must explicitly start/poll/stop branches and register their closers.
Error/EOS invalidates buffered samples and reports a content-free source gap;
privacy/context suppression drops only that frame and returns its bounded reason,
with no evidence/media rows. A fresh context can admit later frames. These modules
do not connect to a portal or enable a source during service startup.

PipeWire 1.2.4's actual source contract distinguishes v6 serial targets
(`target-object`) from v3–v5 portal node IDs (`path`). Both always carry the
authorised remote FD and owner generation together. The older task brief's
`target-object` wording for node IDs was corrected against upstream
[`gstpipewiresrc.c`](https://github.com/PipeWire/pipewire/blob/1.2.4/src/gst/gstpipewiresrc.c#L846)
and [`pw_stream_connect`](https://github.com/PipeWire/pipewire/blob/1.2.4/src/pipewire/stream.c#L1827);
setting both could select the wrong target. Neither permits a default remote.

Text fields reject controls. Closed intervals cannot end before they start or
after receipt. Wall-clock reversals do not change monotonic ordering. Public Rust
payloads are validated again at the store boundary, so manual construction cannot
bypass payload limits. Database storage methods remain low-level trusted writer
operations, not producer-facing admission APIs.

`ContextCorrelator` is a pure validation component with no persistence or source
ownership. It binds one source instance, boot, session and capture generation.
Each update advances both sequence and epoch; replay, regression, invalid update
or disconnect invalidates the prior context. A source restart needs a fresh
binding. A request carries the expected epoch/policy generation and acquisition
start/end dual clocks. The entire acquisition must fit the epoch's confirmed
`observedAt.monotonicNs..validThroughNs` span. `validThroughNs` cannot be in the
future relative to receipt. Both observation and receipt must be fresh within the
caller's positive maximum age, capped at five seconds. Delayed receipt cannot
renew old context. Short acquisitions spanning a privacy schedule boundary check
both acquisition wall times; large wall-clock discontinuities fail closed.

`ContextRequest` is an internal Rust request, not a deserializable wire message.
Its trusted caller supplies `acquisition_kind`; no caller-controlled visual flag
exists. `Screen` requires complete visual coverage and checks every surface;
`Window`, `Browser`, and `Input` check the focused surface. Synthetic and Session
acquisitions are outside this surface-content correlator and fail unavailable.
Only Window/Browser adapter contexts establish a supported surface relationship.
Either may supply correlated context for the four acquisition kinds, but Window
acquisition requires a nonblank app ID (≤255 bytes), and Browser acquisition
requires a validated domain and nonblank URL. An ordinary Window update lacking
browser metadata cannot admit Browser acquisition. Privacy `SourceKind` rules
always evaluate the acquisition kind; adapter kind remains context provenance
and cannot substitute for the requested kind. The caller must derive acquisition
kind from the evidence it is admitting, never from adapter-provided metadata.

Context contains at most 32 surfaces (focused first), explicit complete-visibility
and complete-private-state capabilities, and nullable per-surface private state.
Missing, disconnected, stale, locked, private, unknown-private, mismatched epoch,
session or generation returns only a bounded gap reason. Screen checks require
complete visibility and evaluate every surface. A focused-only adapter cannot
establish screen safety. Missing fields needed to evaluate any enabled exclusion
also suppress admission. Missing input capabilities never imply zero activity.
Privacy rules accept the additional source kinds `screen`, `window`, `browser`,
`input`, `session` without changing legacy synthetic semantics.

This check is not a reusable capture permit. Screen producers must hold/recheck
context and privacy/capture generations through the existing atomic ingestion
boundary before encoding or media commit. The KDE app-only Window recorder does
so under the hub and privacy read guards through its SQLite transaction; this
does not independently assert Screen safety or live deployment readiness.

## KDE app-only Window authority

`[desktop]` is optional and strict: `backend = "kde"` and
`expected_version = "5.27.11"` are the only accepted values. It contains no
runtime path. An absent section leaves Window onboarding unavailable and causes
no session-bus or script activity. Registration alone is also inert; only an
explicit capture Start verifies the runtime, opens the session bus and attempts
to load the script. The singleton KWin script/hub permits exactly one enabled
Window source configuration.

Production derives `vigil-context.js` and its manifest beside the current
executable. Both are bounded, owner-only regular files in the same owner-controlled
release directory; symlinks, multiple links, substitutions, path escape and a
SHA-256 mismatch fail closed. The deterministic builder embeds exact KWin
`5.27.11`. Before the receiver is exported or the script loaded, the service
captures KWin's unique bus owner, obtains bounded support information directly
from that owner and requires exactly one matching version line. Support text is
never logged. The runtime registration protocol is independently fixed at
`RegisterKde("1")`.

The desktop hub authenticates distinct Window producer and Screen consumer
tokens against the same boot, login session and capture generation. A KDE update
contains exactly one focused app ID; process name and title stay absent and the
adapter asserts neither complete visibility nor complete private state. Therefore
the lease cannot authorize Screen capture through the existing visual admission
path. Window admission requires a current unlocked binding and exact privacy
generation. Enabled app/process/title exclusion rules are evaluated fail-closed
when their Window field is unavailable; browser domain/URL rules do not govern
app-only Window evidence. The privacy read guard and hub generation remain held
through interval replacement. An exclusion persists only a content-free gap and
never the excluded app ID.

## Dormant Screen lifecycle and restore readback

Production registers one inert Screen factory after the evidence store and media
boundary are available. Factory construction, registration, status/onboarding,
task creation and capture setup perform no portal, D-Bus, PipeWire or GStreamer
operation. Screen onboarding remains `unavailable`, with setup/start/restore all
false, because KDE's focused app-only context proves neither complete visible
surface enumeration nor private-window state. A direct configured Start also
checks the same authenticated dual-token desktop lease before constructing
`AshpdTransport`; therefore it cannot open a chooser in the current production
configuration. `ContextCorrelator` screen requirements are unchanged.

The deferred driver owns cancellation, one portal session and at most 16 monitor
branches. Portal streams are bound only by an owner-local index; target, version,
generation and authorized FD are resolved together inside `PortalOwner`. No raw
FD or separate production target lookup escapes. If a future tested desktop
provider supplies complete context, readiness is published only after at least
one branch reaches confirmed Playing. One bounded scheduler polls and ingests
every live monitor while holding the generation-bound complete context through
the commit; partial monitor failure keeps a healthy peer and reports degraded,
final failure closes the source, and cancellation prevents late readiness.
Driver completion is published before it reports failure back to the supervisor,
so the supervisor's synchronous close cannot wait on the reporting driver itself.
Panic and task abort publish terminal failure. An unresponsive close attempt
returns a bounded failure without falsely claiming that the driver exited.

Restore availability is a non-secret in-memory UUID set seeded by a
non-consuming query joining enabled Screen configuration to `available` token
rows. Readback never consumes token content. Attempting restore removes the UUID
from memory before portal negotiation; it is re-added only after a fresh durable
query proves successful replacement. Explicit revoke, portal revoke and source
removal erase content durably and in memory. Configuration replacement prunes
the cache only after its source transaction commits. Store or cache-lock failure
clears affected readback and reports restore unavailable. Token values are never
serialized or logged.

## Database v5 observation projections

Every evidence projection derives schema, source and provenance from its event.
`observation_event` adds the stamp columns and a unique
`(source_instance,boot_id,session_id,sequence)` constraint. Its source/time index
supports readback. Decimal clocks/generations retain unsigned precision.

| Projection | Ownership and expiry |
|---|---|
| `screen_frame` | Event/media/source IDs and bounded dimensions/cursor mode; restrictive media FK. |
| `observation_interval` | Window/browser/idle kind and paired start/end clocks. Null endpoints mean open; indexed by kind/start time for open readback. |
| `input_bucket` | Endpoint clocks, boolean capability columns and nullable bounded counters; SQL requires capability/count presence to agree. |
| `observation_gap` | Endpoint clocks and fixed reason enum. |
| `frame_coverage` | Mutable through-clocks and bounded repeat count, keyed to an existing frame. Initial coverage is inserted atomically with an ingested screen event. A repeat updates only this row after matching the retained ready-media screen event, source/boot/session/context/capture/policy/portal identities, strictly advancing a Rust-parsed unsigned monotonic clock, non-regressing wall clock and the 1,000,000,000 repeat ceiling. Missing legacy coverage, retained media, a bounded repeat ceiling or a zero-row update promotes the current candidate to a new keyframe. Coverage cascades with its frame and cannot recreate deleted evidence. |
| `observation_current` | View of the latest retained interval per source/kind, only when open. This is evidence readback, not proof of an active producer; lifecycle restart closure is Task 2. |
| `observation_source_config` | Bounded source ID; kind `screen`, `window`, `network`, `input`, `idle`, or `session`; explicit enabled boolean defaulting off; schema 1 and update dual clocks. Migration 4 deletes Browser rows and configures no new source. |
| `portal_restore_token` | UUID row/source identity, bounded token, update dual clocks, optional restrictive `replacement_of` lineage. `available` requires a token; `pending_consumed`, `consumed`, `revoked` require token absence. At most one available token per source and one replacement per prior row. Restore readback is non-consuming; selection atomically consumes before an attempt and replacement becomes available only after successful Start. Removal/revoke clears content rather than reusing it. Token content is neither returned nor logged. |
| `network_connection` | One accepted Network evidence event owns an application/socket observation with protocol, nullable endpoint/hostname provenance, bounded observation clocks, optional cumulative counters, traffic-evidence state and coverage. |
| `network_traffic_delta` | Positive counter changes keyed to a connection, boot/session identity and bounded start/end clocks. It cascades with its connection and is indexed by wall-time bounds. |
| `network_gap` | One content-free Network gap event owns a bounded loss/incompleteness interval and optional affected-socket count. |
| `timeline_snapshot_state` | Singleton nonnegative high-water generation. Evidence-event, traffic-delta and one-time projection-closure triggers advance it monotonically or abort at signed-64-bit exhaustion. |
| `timeline_event_generation` | One unique positive generation for each evidence event; cascades when that event is deleted. Existing rows are backfilled in original rowid order. |
| `timeline_traffic_generation` | One unique positive generation for each Network traffic delta; cascades when that delta is deleted. Existing rows are backfilled after event generations. |
| `timeline_closure_generation` | One unique positive commit generation for each closed Window interval, connection, Network gap or observation gap. Existing closed rows are backfilled; later cursors use the closure while earlier cursors continue to project the row as open at their authenticated wall-time cutoff. Closure bounds are immutable. |

All projection event IDs are non-null. Evidence→observation→kind/coverage FKs
cascade on metadata expiry and restrict updates. Config/token lineage FKs restrict
deletion. Pins continue to restrict evidence deletion and protect referenced
media. Expiring metadata never unlinks media implicitly; shared and retained-media
identities remain valid independently.

Original FTS text is defined once in `EvidencePayload::search_text`: synthetic
label; window `appId + " " + processName-or-empty + " " + title-or-empty`; browser
`domain + " " + url + " " + title-or-empty`; all other kinds empty. Retention parses
the immutable original event and uses this same projection for contentless FTS
deletion. FTS removal, dependent cascades and evidence deletion share one
transaction; failure restores all of them. Mutable coverage never contributes
search text. All observation envelopes belong to the existing `metadata` policy;
screen bytes independently use `screen` retention.

## Database v10 management contract

Management records critique and bounded proposals; it does not grant a general
command channel. `management_policy_revision` is append-only configuration with
authority `observe`, `coach`, `intervene`, or `enforce` and an explicit set of
enabled action classes. `management_drift_evaluation` fixes the day bounds,
configuration/correction revisions, coverage threshold, grace/cooldown and pause
state used to evaluate drift. `management_proposal` binds the target, actual and
target values, direction/unit, evidence IDs, coverage, recommendation, expiry and
optional typed action to an immutable proposal hash. The only executable mapping
in this schema is `app_close`, derived from a violated maximum
`application_minutes` target; other target types remain recommendations.

`management_decision` idempotently binds `confirm` or `dismiss` to the proposal
ID/hash, configuration revision and correction high-water. `management_action`
stores the proposal-owned typed payload/hash and its `queued`, `claimed`,
`succeeded`, `failed`, `outcome_unknown`, or `expired` lifecycle.
`management_override` records later user overrides. `management_guard_dispatcher`
stores the last strictly increasing decimal nonce for the single fixed guard
dispatcher. `management_audit` is append-only decision/action/override/deletion
history. `management_delete_preview` stores the scope and exact evidence,
derived-row and referenced-media snapshot for captured-evidence deletion.

Authority is enforced server-side: Observe records drift only; Coach may expose
recommendations but cannot confirm or queue; Intervene persists an explicit
confirm/dismiss decision but does not execute it; Enforce queues only a still
active, unexpired proposal whose action class is enabled. Claim revalidates the
current policy, proposal/config/correction basis, evidence, hashes, expiry and
rate limits. Guard claim/ack/outcome requests use the owner-only root secret,
fixed dispatcher identity and authenticated monotonic nonce. There is no shell,
path, caller-selected PID or cgroup payload.

## Database v11 local-data controls

`data_control_state` is the singleton compare-and-swap revision shared by pin,
derived deletion, export and reprocessing mutations. `data_operation_hold`
prevents evidence selected by an export or reprocessing job from disappearing
mid-operation. `derived_delete_preview` binds revision, bounded scope, selected
classes, exact IDs/counts, hash and expiry; the commit re-resolves all of them.
Only `review_corrections` and `journal_links` are derived-delete classes—raw
evidence is not deleted by that operation. `reprocess_job` stores an idempotent,
at-most-1,000-evidence `search_index` rebuild with recoverable progress.
`export_job` stores an idempotent, at-most-1,000-evidence bundle request and its
private `export` media object. `data_control_audit` is immutable for pin,
derived-delete, export and reprocess operations.

Exports are selected by evidence IDs or a bounded time range. The manifest holds
accepted canonical evidence, corrections, Journal links and linked entries;
excluded evidence omits its payload. Media is included only when requested and
ready. Retrieval is by opaque export job ID, reopens the fixed-root media object,
and verifies its class, path, hash and size before returning bytes; neither the
API nor renderer accepts an output path. The desktop chooses a save destination
through its native save dialog. Reprocessing rebuilds the contentless evidence
FTS from canonical payload projection in bounded batches and resumes interrupted
work after restart. Interrupted exports fail and release their holds.

Unless explicitly stated, foreign keys restrict update/delete. Nullable media
references never authorize bytes that are absent or unvalidated. JSON evidence and
provenance remain immutable when media is evicted: `media_object.state` becomes
`retained_metadata`; there is no `evidence_event.media_state` column.

## Indexes

| Index | Keys / restriction |
|---|---|
| `capture_session_active` | Unique constant `(1)` where `ended_at IS NULL`: at most one open process session. |
| `media_class_state` | `(class,state)` |
| `media_retention_eligibility` | `(state,expires_at,created_at,id)` |
| `evidence_wall_time` | `(wall_time_ms,id)` |
| `evidence_source_time` | `(source_id,wall_time_ms)` |
| `evidence_retention_eligibility` | `(expires_at,wall_time_ms,id)` |
| `evidence_media` | `(media_id)` |
| `network_connection_application_time` | `(application_id,last_wall_ms)` |
| `network_traffic_delta_time` | `(started_wall_ms,ended_wall_ms)` |

SQLite also creates automatic unique indexes for primary keys, media relative
paths and `(class,hash,extension)`, and maintains the FTS5 internal indexes.

## Retention and settings

Policies use `{class,maxAgeDays,maxBytes,evictionPriority,enabled}`. Null limits
mean unlimited; negative limits, repeated/unknown classes and overflowing ages
are rejected. API PUT replaces the complete array, and GET reloads the durable
snapshot. An empty array is valid. Default policies are:

| Classes | Age | Quota | Priority | Enabled |
|---|---|---|---|---|
| `screen` | 30 days | unlimited | 3 | yes |
| `audio_mic`, `audio_system` | 30 days | unlimited | 2 | yes |
| `export`, `synthetic` | unlimited | unlimited | 0 | yes |
| `metadata`, `ocr`, `transcript`, `activity`, `correction`, `journal`, `review` | unlimited | unlimited | 0 | yes |

Planning checks age before quota, oldest first, then higher priority under disk
pressure. Pressure means free space below max(5 GiB, 10%); critical means below
max(1 GiB, 2%). A critical application calls the admission coordinator to stop the
largest enabled media class before deletion. Pins and shared references are
rechecked at application time. Finite metadata policies remove eligible logical
rows and their FTS/dependent projections separately; byte counts refer to logical
JSON sizes, not reclaimed SQLite file space. Only the `metadata` class has Phase 2
event rows; later classes have no records yet. The engine is tested with injected
disk readings. Production obtains capacity and available bytes from Linux
`fstatvfs` on the validated data-root descriptor. It runs retention once after
startup repair/settings reload and queues a sweep after every successful policy
PUT. One dedicated blocking thread and one coalesced pending request serialize
sweeps; no per-request worker or async executor performs this filesystem work.
The media lock is acquired nonblocking, so contention becomes a visible failure
instead of an indefinite wait. SQLite retains its bounded busy timeout. Retention
has no periodic timer; startup and policy updates are its execution triggers. The
Network producer has its own 500 ms observation cadence only after explicit source
setup and capture start.

Critical disk closes the controller's media admission gate before deletion,
including for previously issued media permits at their commit boundary. Phase 2
has one synthetic media producer, so the coordinator conservatively gates all
media rather than claiming that a real source has paused. Metadata and health
admission remain available and the capture state does not change. A successful
healthy sweep reopens media; failures preserve/close the gate. Blocked media
submission returns `SOURCE_UNAVAILABLE`. `/v1/status` exposes that gate and the
retention run state, counters and fixed redacted error code. A partial report with
failed deletions is reported as failure, never success.

Privacy settings store `{generation,rules}`. Rules carry
`{id,priority,enabled,matcher,action,schemaVersion}` and sort by `(priority,id)`.
Matchers cover synthetic source kind, app/process equality, window-title substring,
domain boundary, literal URL prefix, UTC schedule (including overnight), locked
state, and configured global pause. App/process/title comparisons use Unicode
lowercase. Invalid settings retain the previous generation. Durable installation
commits definitions and snapshot before atomically activating the new generation.

Network exclusions use a separately compiled revision in the same durable privacy
snapshot. Matchers are exact normalized application ID, session state, remote IP,
canonical CIDR or hostname suffix. Rules are evaluated before persistence while
the revision remains held through the connection/delta transaction. Excluded
Network candidates create no endpoint, hostname, gap, evidence, FTS or diagnostic
payload row.

TOML `max_request_kib` controls the production API body cap, with accepted bounds
1–1024 KiB and default 127 KiB. `raw_media_days` sets the default screen/audio age;
optional `metadata_days` sets the default logical metadata/derived-class ages.
Absent metadata age means unlimited. A durable API retention snapshot replaces
these defaults, including an intentionally empty array. This precedence survives
restart; editing TOML does not silently overwrite an API policy. Config supports
no source definitions.

## Unix HTTP API

The fixed public socket is `$XDG_RUNTIME_DIR/vigil/capture.sock` (0600), with an
exclusive `capture.sock.lock`. Startup refuses a live or unsafe existing socket;
owned stale sockets are removed safely. Renderer code has no socket access; the
Electron main-process client is `electron/capture-client.mjs`.

Every response is `{ok,data,error,requestId}`. Success has `error:null`; errors have
`data:null,error:{code}`. A valid UUID `X-Request-Id` is echoed; otherwise a new UUID
is created. Body limit defaults to 127 KiB (bounded TOML override), deadline 30 seconds, with at most 64 connections
and eight blocking workers. One request per connection; responses close it.

| Method and path | Request / successful data |
|---|---|
| `GET /v1/status` | Production returns `{state,sources,session,currentInterval,onboarding,mediaAdmissionClosed,retention:{phase,report,error}}`; fresh capture state is `stopped`. Each source readback contains its UUID, instance, kind, configured flag, generation, phase, recording flag, capabilities, fixed health reason and context-availability flag. `onboarding` contains exactly one closed service-derived entry for each of `screen`, `window`, `idle`, `network`, and `input`: `{kind,readiness,canSetup,canStart,canRestore,sourceId}`. Readiness is `ready`, `unavailable`, or `unsupported`; actions are false unless the registered factory, every durable source of that kind, and the safe session make the operation truthful. `sourceId` is non-null only for a unique setup candidate. Retention phase is `queued`, `running`, `complete`, or `failed`. |
| `PUT /v1/capture/setup` | JSON `{sources:[{id,kind,enabled}]}` → `{state}`. Replaces the durable source set only while stopped or paused. Unknown fields and duplicate/nil IDs are rejected. |
| `POST /v1/capture/start` | JSON `{}` → `{state}`. Requires a safe current graphical session and at least one configured source; unavailable sources never become recording readback. |
| `POST /v1/capture/stop` | JSON `{}` → `{state}`. Invalidates source generations, closes producers and leaves capture stopped. |
| `POST /v1/capture/pause` | JSON `{}` → `{state}`. Running/degraded transitions close registered sources and drain admissions; already pausing/paused is idempotent. A stopped service rejects pause. |
| `POST /v1/capture/resume` | JSON `{}` → `{state}`. Paused transitions to starting and reopens only configured sources available in the current safe session. |
| `GET /v1/privacy` | `{generation,rules}` |
| `PUT /v1/privacy` | JSON `{rules:[...]}` → committed `{generation,rules}` |
| `GET /v1/privacy/classic` / `PUT /v1/privacy/classic` | Exact classic privacy readback `{generation,rules}`; mutation is `{expectedGeneration,rules}` and uses generation CAS. Rules can match source kind, application, process, Window title, historical Browser domain/URL prefix, schedule, lock state or global pause. |
| `GET /v1/privacy/network` / `PUT /v1/privacy/network` | Exact Network readback `{revision,provenance,rules}`; mutation is `{expectedRevision,rules}` and uses revision CAS. Matchers are application ID, session state, remote IP/CIDR or hostname suffix. Rules are compiled before atomic activation and successful writes mint provenance. |
| `GET /v1/retention` | `{policies:[...]}` |
| `PUT /v1/retention` | JSON `{policies:[...]}` → committed `{policies:[...]}` and a queued sweep. PUT acknowledges durable configuration; inspect status for application completion/failure. |
| `GET /v1/data/storage` | Logical payload bytes/counts for `screen`, `audio_mic`, `audio_system`, `export`, `synthetic`, `metadata`, `ocr`, `transcript`, `activity`, `correction`, `journal`, and `review`, with `basis:"logical_payload_bytes"`. Unsupported classes truthfully report zero. |
| `GET /v1/source-health[?limit=<1..100>&before=<wall-ms>:<uuid>]` | Bounded newest-first durable source-health history with an opaque continuation boundary. |
| `GET /v1/management/health` | Management evaluation/guard queue health and lag readback. |
| `GET /v1/management` / `PUT /v1/management` | Policy, active proposals and decision/action/audit readback; mutation supplies `{expectedRevision,authority,enabledActionClasses}`. Drift thresholds remain in revisioned review targets/configuration. |
| `POST /v1/management/proposals/decisions` | `{idempotencyKey,proposalId,proposalHash,configRevision,correctionHighWater,decision}` where decision is `confirm` or `dismiss`; the server derives any action from the bound proposal. |
| `POST /v1/management/overrides` | Records a bounded reason against a completed proposal-owned action; it is audit history, not an arbitrary command. |
| `GET /v1/data/status` | Counts raw evidence, derived rows and pending management actions. |
| `POST /v1/data/delete-preview` / `POST /v1/data/delete-commit` | Two-stage captured-evidence deletion. Commit requires the preview ID/hash and exact unexpired scope. Pinned evidence is excluded. Dependent projections are deleted transactionally; unreferenced media is queued for retention cleanup, so commit does not claim bytes are already erased. |
| `GET /v1/evidence/<uuid>` | Bounded evidence detail with envelope/provenance, pin state, correction and Journal-link summaries, and media metadata. Excluded evidence has no payload; no media path or content is returned. |
| `PUT /v1/evidence/<uuid>/pin` | `{expectedRevision,pinned}` uses the global data-control revision and returns the new revision/pin state. Pins protect evidence and referenced media from retention and destructive selection. |
| `POST /v1/data/derived-delete-preview` / `POST /v1/data/derived-delete-commit` | Preview `{expectedRevision,scope,classes}` then commit `{previewId,previewHash}`. Scope is evidence IDs or a time range; only correction and Journal-link derivatives are eligible, and pinned/held evidence is excluded. |
| `POST /v1/jobs/reprocess` / `GET /v1/jobs/<uuid>` | `{idempotencyKey,expectedRevision,scope,processors:["search_index"]}` creates a bounded job; status exposes processed/total/error and timestamps. No arbitrary processor is accepted. |
| `POST /v1/data/exports` / `GET /v1/data/exports/<uuid>` | `{idempotencyKey,expectedRevision,scope,includeMedia}` creates an owner-only bounded export; status exposes availability and verified size, not a filesystem path. |
| `GET /v1/data/exports/<uuid>/content` | Returns verified `application/vnd.vigil.evidence` bytes for a completed opaque job ID. It is the sole non-envelope success response and accepts no caller path. |
| `POST /v1/guard/claim` / `POST /v1/guard/ack` / `POST /v1/guard/outcome` | Owner-authenticated, nonce-protected fixed-dispatcher protocol for proposal-owned Enforce actions. Every stage revalidates hashes and lifecycle; outcome is recorded explicitly, including unknown outcome. |
| `GET /v1/timeline?from=<ms>&to=<ms>[&cursor=<opaque>]` | Fixed display-only projection for a nonnegative interval no longer than 24 hours. Returns `{from,to,rows,nextCursor,samplingLimitMs:500,claims:{urls:false,tabs:false,pageTitles:false}}`, at most 200 insertion-fenced, as-of rows per page and under the server response cap. Rows are `focus`, `connection`, bounded counter-proven `traffic`, same-boot/session `correlation`, or `gap`. Connection rows never expose mutable cumulative byte totals; immutable bounded traffic deltas are the byte evidence. Window/Network correlation canonicalizes the application basename, lowercase form, optional `.desktop` suffix and known Firefox Developer Edition aliases. The opaque cursor is integrity-tagged and bound to the exact range, durable generation, first-page wall-time cutoff and unique last sort key. Inserts after that generation cannot enter later pages and mutable bounds are clipped to that cutoff; retention deletes may remove rows that have not yet been returned. |

Unknown paths/methods use `NOT_FOUND` (404); oversized bodies use
`REQUEST_TOO_LARGE` (413). `SERVICE_UNAVAILABLE`, `STORE_READ_ONLY`, and
`SOURCE_UNAVAILABLE` use 503; `REVISION_CONFLICT` uses 409. `CAPTURE_PAUSED`,
`INVALID_RANGE`, `PRIVACY_REJECTED`, `LIMIT_EXCEEDED`, and `INVALID_REQUEST` use
400. The last includes malformed JSON, wrong content
type and invalid state transitions. Internal paths, SQL and payload details are
never returned. The Electron client additionally uses local `INVALID_RESPONSE`
for malformed, mismatched or oversized responses; transport errors/timeouts use
`SERVICE_UNAVAILABLE`. Its default response bound is 256 KiB, configurable by
the main-process caller. Desktop status polling has a 1.5-second deadline.
Mutation transport has no client deadline: the service applies its bounded
pre-commit deadline, while a request that wins commitment is allowed to return its
definite result unless the Unix peer closes. Before renderer IPC, status is checked again against a
closed, bounded field contract. Unexpected fields—including titles and URLs—make
the whole readback unavailable. Renderer “recording” requires a connected, fresh,
unlocked, awake, logged-in session; running/degraded global state; and a configured
source with the service recording flag, recording phase, and non-zero generation
and instance.
The desktop serializes each setup/start/stop/pause/resume/revoke transaction as a
fresh pre-read, its fixed mutation sequence, and a fresh post-read. Polls cannot
publish a superseded snapshot while a mutation is pending. Transport success is
not action success: the final normalized readback must prove the requested setup
projection, revoke projection, exact pause/stop state, or continuing start/resume
progress. If start/resume progress is absent from the final readback, the desktop
requests stop and publishes one last fresh safe readback.
No ingest or arbitrary search/query endpoint is exposed. Timeline remains a
closed display projection. Evidence detail and export are explicit, bounded,
owner-only data controls rather than general SQL/media access.

Captured-evidence deletion is deliberately narrower than whole-app purge. It
removes selected unpinned evidence and dependent projections, then schedules
only newly unreferenced media for the retention worker's crash-safe deletion.
Pinned or operation-held evidence and shared media remain. Task 14 owns the
separate whole-app purge that first stops/disables the service and removes all
Vigil state, data, configuration, runtime and unit artifacts; no Task 13 route
claims to perform that operation.

These schemas and routes are implemented and testable offline, but they do not
authorize activation. The installed `vigil-capture.service` remains disabled and
inactive, no source is configured by default, and no live KDE/Network/native
acceptance has been performed. Window titles are available only when the
policy-gated KDE focused-app source supplies them. Network hostnames are nullable
connection context—not browsing intent, active-tab identity, URL or page title.

## Atomic and lifecycle boundaries

1. Admission obtains a generation permit. Privacy evaluation happens before any
   candidate write. Exclusion drops the candidate without evidence, media, FTS,
   queue, audit or diagnostic payload output.
2. Accepted ingest holds a privacy read guard and rechecks its capture permit
   while holding the controller lock. It writes a private `.part`, fsyncs it and
   parent directories, hashes it, renames without replacement and syncs both
   directories. Only then does one SQLite transaction register media, evidence,
   FTS, initial frame coverage and the abstract privacy decision. Acknowledgment
   follows commit. A perceptual repeat performs no WebP encoding and creates no
   media, event, FTS or privacy row; it extends only mutable coverage under the
   same portal, context, privacy, source and capture authority. Its original
   `event_json` and historical privacy decision remain immutable.
3. Privacy activation waits for that boundary; a returned update applies to every
   later submission. API mutation gates arbitrate deadline cancellation against
   the final mutation boundary, avoiding commits after a reported cancellation.
4. Rename-before-registration death leaves durable bytes without an accepted
   event. Startup repair inventories one orphan without deleting it; stale parts
   are removed only under exclusive media ownership. Missing files get explicit
   state. Retention commits `deleting`, unlinks and syncs, then commits
   `retained_metadata`; failures become `delete_failed` or remain recoverable
   pending intent. Shared/pinned media wins before deletion intent commits.
5. Hard pause invalidates permits, closes sources, drains accepted work, and keeps
   admission closed. Resume commits one completed pause interval. Source failures
   leave failed state and fixed health codes. Signal shutdown permanently closes
   admission, waits for any concurrent pause, does not reclose already-paused
   sources, and closes the process session before exit. Socket drop removes only
   the inode this process owns. Process-wide panic output is fixed redacted text.
6. `--repair-once` repairs and checks integrity without binding a socket or opening
   a new session. Normal mode opens one process session but begins capture
   `stopped`. An unclosed session is marked `crashed` at next startup; it never
   authorizes resumed capture. The default release excludes `vigil-synthetic` and
   its crash injection, which require `test-support`.

## Task 5 sampler benchmark

The ignored benchmark is release-only, single-threaded after five warm-up passes,
and measures 100 signatures over bounded RGB fixtures. Command:

```bash
cargo test --release --manifest-path capture/Cargo.toml --test sampler benchmark_sampler_1080p_and_4k -- --ignored --nocapture --test-threads=1
```

On AMD Ryzen 7 9800X3D (8 cores/16 threads), Linux 7.0.0-38-generic and Rust
1.96.0, 1080p measured 2.947 ms/frame with +0.004 MiB RSS and 4K measured
10.964 ms/frame with +0.000 MiB RSS. Retained sampler state was 1,296 bytes.
These are below the hard ceilings of 25 ms/frame at 1080p, 100 ms/frame at 4K,
16 MiB additional RSS and 16 KiB retained state. Timing remains outside the
normal verification gate.
