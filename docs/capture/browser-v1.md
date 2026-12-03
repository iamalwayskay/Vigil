# Browser activity protocol v1

Phase 3 Task 8 implements the Chrome path using the existing pinned extension
`gmhlnfhhckcbnpffhgalemdlekdccdii` and native host `com.timewatcher.bridge`.
No extension permissions, content scripts, guard configuration, or installed
identity changed. Firefox has no verified manifest or supported runtime here.

## Consent and transport

The production browser factory is registered but has **no enrolled profiles**.
`BrowserHub::configure` is the explicit consent integration boundary for a profile
UUID, configured source UUID, and optional title field. It is callable only while
stopped/paused. No browser message or public API route can enroll itself. Task 9
onboarding and Task 10 consent/deployment remain separate acceptance work.

The extension stores only `vigilProfileId`, an opaque random UUID, in local
storage. Each service-worker lifetime gets a new random source-instance UUID.
Neither identifier grants consent. Chrome passes the extension origin to the
native host; the launcher forwards that argument and the host accepts only the
pinned origin. The existing private, same-user Unix API authenticates the local
bridge boundary. This is not isolation from malicious processes of the same UID.

Native frames are native-endian unsigned u32 length followed by strict UTF-8 JSON.
Capture frames and responses are capped at 16,384 bytes. Existing guard policy
output retains Chrome's 1 MiB native-output ceiling, preserving large legacy
allow/block lists. Guard policy backpressure keeps a dirty flag and re-reads the
current policy after drain; it never accumulates a queue of policies. A capture
failure cannot invoke enforcement, write guard state/config, or supply guard
policy. Stdout contains framed messages only.

Capture forwarding uses only `POST /v1/browser` on
`$XDG_RUNTIME_DIR/vigil/capture.sock`, with a 1.5 second host deadline and bounded
response decoding. The host permits one request at a time. Contending activity or
ACK cancels the old request and invalidates capture; poll contention is skipped.
There is no activity backlog. Native shutdown cancels the request. The extension
retries a fresh hello after 1, 2, 4, 8, 16, then at most 30 seconds; it retains the
guard connection when only capture is unavailable.

## Handshake and replacement

Messages have `version: 1` and separate types:

- `guard-policy-request`: read-only legacy guard snapshot; reply is `{policy}`.
- `capture-hello`: pinned `extensionId`, enrolled `profileId`, worker
  `sourceInstance`. Reply is a `capture-policy` with a fresh `connection` and
  unguessable `nonce`, privacy `generation`, profile/instance binding,
  `phase: prepare`, `consent`, `paused`, `allowedFields`, and compiled ordered rules.
- `capture-policy-ack`: connection, nonce, generation. Activity remains denied
  until an `active` policy reply. Initial ACK persists a content-free restart gap
  before marking the configured source ready; the gap remains open until accepted
  activity. Failed activation revokes the connection and requires a fresh hello.
  A never-ready producer still holds the policy barrier; a previously recording
  source is stopped through the supervisor, even if health persistence fails.
  If its first ACK instead satisfies a pending policy barrier, commit issues a
  fresh prepare nonce for the separate activation ACK. Barrier ACK alone cannot
  advertise active or authorize activity.
- `capture-poll`: connection only; the host polls once per second. The extension
  immediately clears authority on any new prepare, pause, or disconnect.
- `capture-activity`: connection, nonce, generation, profile/instance,
  strictly consecutive `sequence` and `contextEpoch`, `private: false`,
  domain, URL, nullable title. Successful receipt is `capture-result`.
- `capture-gap`: the same identity/sequence fields, with a bounded gap reason and
  no URL/title. `capture-disconnect` irreversibly revokes its connection nonce,
  ACK, wire sequence, and context without pretending to be a positive source stop.
  Malformed attributable frames and failed authenticated activity do the same.
  Polls, replayed ACKs, and queued activity cannot revive revoked authority; only
  a fresh hello can establish another connection and nonce.

Replacing privacy rules prepares every connected producer, closes current
intervals, rotates nonces, and rejects old-generation input before waiting. All
producers must ACK, or the supervisor must close and drain their receiver source.
The API waits up to two seconds. An unreachable producer, failed prepare, or failed
durable install rolls back to the prior policy and revokes the attempted
connections; producers need a fresh hello and ACK. Revoked producers remain in
the barrier until a confirmed supervisor stop or recovery after rollback. A later
prepare never gives a revoked connection another nonce. Marking context
unavailable or revoking a nonce alone never satisfies this barrier.
New hellos are rejected during prepare. Privacy activation still uses the existing
definite mutation handshake. Browser API requests wait cancellably for the hub
mutex and win the mutation gate before changing producer state or evidence.

## Focus, privacy, and evidence

Only the active tab of an actually focused normal browser window is eligible.
Tabs activation/update/removal/replacement, discard state, URL/title updates, and
window focus/removal trigger fresh reads. `WINDOW_ID_NONE` overrides stale window
readback and emits a content-free gap. `lastFocusedWindow` is never consulted.
Async reads are protected by event epochs; only a dirty flag survives a busy
producer. A receipt drains that flag rather than creating an activity loop.

Private/incognito and discarded tabs are rejected before their URL/title fields
are read. URL/domain exclusion checks precede title access; conservatively, these
exclusions also suppress candidates a preceding permissive title rule might have
accepted. Remaining ordered rules are evaluated before native messaging. Missing
app/process/title exclusion fields fail closed. Only HTTP(S), normalized ASCII
domains, no userinfo, and bounded whole fields are supported; unsupported input is
a gap, never a truncated privacy matcher input. No URL/title is stored by the
activity extension or logged. The service separately checks domain/URL agreement,
profile field consent, current privacy rules, and session/source admission.

The receiver binds browser identity to the supervisor's boot/session/source token.
Receipt wall/monotonic clocks are authoritative; browser timestamps cannot claim
past coverage. Browser wire sequences restart at handshake boundaries, while a
separate receiver sequence remains monotonic for the source generation across
reconnects and policy replacement. Context is `SourceKind::Browser`, focused-only,
and never claims complete screen visibility. It cannot authorize screen capture.
Accepted intervals and privacy decisions pass the supervisor permit and the
single-writer store. Interval projection, evidence, FTS, privacy audit, healthy
source projection, and closure of that source's same-boot gaps commit in one
SQLite transaction. Any failed write leaves the prior gap open and rolls back
the candidate and health update. Exclusions leave no candidate content in evidence
or FTS.

The one-second service watchdog positively stops a producer after five seconds of
silence. Its unfinished interval closes at the last observed receipt, not at the
timeout. A subsequent enrolled hello may use the supervisor's existing
intent-checked rebind, which rotates all configured sources; explicit pause/stop,
lock, suspend, logout, and stale session state cannot be overridden by a browser.
This uses the existing all-source rebind contract rather than inventing a second
partial restart mechanism.

## Verification and provenance

All Task 8 verification is synthetic: pure extension state, the actual service
worker with injected Chrome APIs, native framing, temporary Unix sockets,
temporary SQLite databases, source lifecycle, policy races, and legacy DNR tests.
No installed browser/extension/native host was run, no history accessed, no real
profile enrolled, and no installed service or guard state changed.

This implementation is original repository code. API reference anchors are the
[Chrome tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs),
[windows API](https://developer.chrome.com/docs/extensions/reference/api/windows),
[native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging),
and [service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle).
The parent source record is [Wayland observation sources](../research/wayland-observation-sources.md).
