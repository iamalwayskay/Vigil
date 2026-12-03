# Optional, short-lived OCR and vision adapters

Vigil needs no Python environment for OCR or tagging. The default classifier is
`rules_only`; default OCR is `auto` (an explicit command, otherwise native
Tesseract if installed, otherwise empty OCR). No adapter is started until work
exists, and no worker or model process is kept alive by Vigil.

`~/.config/vigil/models.json` (or `$XDG_CONFIG_HOME/vigil/models.json`):

```json
{
  "mode": "rules_only",
  "ocr_engine": "auto",
  "timeout_seconds": 60
}
```

Modes: `rules_only`, `vision_http`, `vision_command`, `decision_router`, `auto`.
OCR engines: `auto`, `tesseract`, `command`, `none`. Unknown values disable the
adapter. Environment overrides: `VIGIL_CLASSIFIER_MODE`, `VIGIL_VISION_URL`,
`VIGIL_VISION_MODEL`, `VIGIL_DECIDER_URL`, `VIGIL_OCR_ENGINE`,
`VIGIL_VISION_COMMAND`, `VIGIL_OCR_WORKER`, `VIGIL_VISION_API_KEY_ENV`.
Commands may be JSON argv arrays (recommended for paths containing spaces) or
simple whitespace-separated argv; they never pass through a shell.

## Native Tesseract

Install the OS `tesseract` package and the relevant language data. Vigil runs
`tesseract <image> stdout --psm 6 tsv` and parses word boxes as pixel corners.
There is no Python dependency. `none` returns blank OCR without launching a
process. An explicitly selected failing engine returns a failure for retry;
it is not confused with a successfully blank image.

## OCR command protocol

Set `ocr_engine` to `command` and `ocr_command` to an argv array, or set
`VIGIL_OCR_WORKER`. Vigil appends image paths to argv, invokes once per batch,
and expects stdout to contain one JSON array in the same order:

```json
[{"boxes": [[[10,20],[110,20],[110,40],[10,40]]], "texts": ["Example"]}]
```

Coordinates are original-image pixels. Diagnostic output goes to stderr.
Exit after writing JSON. Apple Vision, Windows OCR, PaddleOCR-VL, LightOnOCR,
Florence-2, and other local tools can implement this protocol. Vigil does not
install or supervise any of them. The standalone example scripts in this
folder require their optional packages in your chosen Python interpreter;
Vigil creates no `.venv`. They import models only when invoked, batch the
supplied images, and exit, releasing their model memory.

## Image HTTP classification

```json
{
  "mode": "vision_http",
  "vision_url": "http://127.0.0.1:11434/v1",
  "vision_model": "moondream:latest"
}
```

Uses OpenAI-compatible `/v1/chat/completions` with an actual PNG/JPEG/WebP
screenshot as a base64 data URL and app/title/domain/foreground OCR context.
The model returns `category` (path array or string), `tags` (string array),
`summary` (string), and `confidence` (0–1). Responses are validated before use.
The adapter returns all fields; the existing observation store persists
category, confidence and source. Tags/summary are available to adapter callers.

Ollama, llama.cpp, LM Studio and vLLM must already be running with a model that
supports images. `auto` lists installed models on loopback ports 11434, 1234
and 8080 concurrently (one-second deadline); it prefers names suggesting
vision/OCR capability and otherwise uses `rules_only`. Name detection is a
hint, not proof that the server accepts images. Configured URL/model values
are authoritative. Listing never downloads or loads a model. An optional
explicit `decider_url` is probed via `/health`; Decision Router is never a
mandatory fallback. Default `rules_only` does no discovery or model networking.

A user-selected HTTPS endpoint is supported through short-lived system `curl`
with TLS verification. Set `api_key_env` to the name of an environment variable
containing a subscription key; do not save keys in this file. Keys are passed
to curl on stdin, not in process arguments. Plain HTTP is restricted to loopback.
Screenshots are transmitted only when an HTTP adapter is explicitly selected
(or configured with `auto`).

## Vision command protocol

```json
{"mode":"vision_command", "vision_command":["/absolute/path/to/worker"]}
```

One stdin JSON document per invocation:

```json
{"protocol":"vigil.vision.v1", "items":[{"image":"data:image/png;base64,...", "context":{"app":"kate", "title":"main.rs", "browser_domain":"", "browser_url":"", "ocr_text":"", "categories":[]}}]}
```

Return `{"items":[{"category":["Development"], "tags":["rust"],
"summary":"Editing Rust", "confidence":0.95}]}` on stdout, then exit.
A single direct decision object is also accepted. The worker sends up to 16 unmatched activities per invocation (up to 32 MiB
of encoded images), loading a local model once for that batch. Workers run in a private process group; worker descendants are stopped on
completion or timeout. Output is bounded and timed out workers are killed and
reaped. No model framework is linked into the tracker.

## Rules

Database `category_rules` source precedence is learned corrections, user rules,
then built-ins; lower numeric priority and then id break ties. All supplied
match fields must match. App/title use case-insensitive substring matching;
`re:`/`regex:` prefixes select regexes (legacy regex syntax is also recognised).
Domain literals match the exact domain and its subdomains, never suffix lookalikes.
Invalid regexes and malformed categories are ignored. Regex input, pattern length
and backtracking are bounded. The Rust `CategoryRule` interface also supports
URL and foreground OCR matches without requiring new database columns.
Existing ActivityWatch custom classes run after database custom rules and before
conservative built-ins. Unmatched activity is saved as Unclassified with zero
confidence; a missing model is not recorded as a classification failure.
