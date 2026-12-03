# Attribution models

Rules run before optional model attribution. Start with **rules only** if you do not want inference; missing model configuration also defaults to it. In Settings, inspect detected services and the hardware recommendations, choose a mode and save it. The scan reports CPU, RAM, OS, architecture and available GPU information. Catalogue fit and vision detection are hints, not proof that a model or server can process images. A fitting installed vision model is preferred in the recommendation; otherwise the catalogue includes Qwen3 VL, Qwen2.5 VL, Moondream and a small CPU-oriented command option. Command options require their own configured worker. Downloads offered by Vigil are for Ollama models; model servers are external and Vigil does not manage them.

| Mode | What it uses |
| --- | --- |
| `rules_only` | Deterministic rules; no model discovery or OCR during classification. |
| `local` / `auto` | Configured `vision_url` and `vision_model`, then a configured vision command, otherwise detected vision-capable local models; falls back to rules only if none is found. Ollama and LM Studio can expose compatible endpoints. |
| `api` | `openai`, `anthropic`, `gemini` or `openai_compat`; select a provider and model, and set `api_url` for compatible services. Remote services receive activity evidence and possibly images. |
| `subscription` | An installed, authenticated `claude`, `codex` or `gemini` CLI on PATH. CLI availability does not establish account access. |
| `decision_router` | Explicit loopback `decider_url` for an externally managed Decision Router. |
| `vision_http` / `vision_command` | Explicit compatible vision endpoint and model, or a JSON stdin/stdout worker command. |

`quick_decider_enabled` optionally tries the Decision Router before the primary provider; uncertain results go to the primary. Its default loopback endpoint is `http://127.0.0.1:8100` when used as a quick layer. HTTP is restricted to loopback; remote model URLs require HTTPS. API calls require `curl` on PATH. Check provider terms and the evidence you permit before choosing a remote service.

## Configuration

The tracker reads `$XDG_CONFIG_HOME/vigil/models.json`, defaulting to `~/.config/vigil/models.json` (also on Windows, using HOME or USERPROFILE). Settings writes atomically; prefer it to manual edits. This is the complete saved shape with defaults; nullable values are JSON `null`:

```json
{
  "mode": "rules_only",
  "vision_url": null,
  "vision_model": null,
  "decider_url": null,
  "vision_command": [],
  "ocr_engine": "auto",
  "ocr_command": [],
  "api_key_env": null,
  "api_key": null,
  "timeout_seconds": 60,
  "api_provider": null,
  "api_url": null,
  "api_model": null,
  "subscription_cli": null,
  "prompt_template": null,
  "schedule": {"interval_minutes": 15, "idle_only": false, "quiet_hours": null},
  "quick_decider_enabled": false
}
```

The API accepts partial updates and retains omitted credentials; reads expose `has_api_key` instead of `api_key`. Prefer an environment variable named by `api_key_env` over storing a key in the file. The tracker process must inherit that variable. `vision_http` needs URL and model; `vision_command` needs an argv array; `decision_router` needs a loopback URL; `api` needs provider and model; `subscription` needs a CLI. OCR is `auto`, `none`, `tesseract` or `command`; command OCR needs `ocr_command`. Timeout is 1–300 seconds; schedule interval is 5–1440 minutes. Quiet hours are `{"start_hour": 22, "end_hour": 7}` with hours 0–23. Model environment overrides include `VIGIL_CLASSIFIER_MODE`, `VIGIL_VISION_URL`, `VIGIL_VISION_MODEL`, `VIGIL_DECIDER_URL`, `VIGIL_OCR_ENGINE`, `VIGIL_VISION_API_KEY_ENV`, `VIGIL_VISION_COMMAND` and `VIGIL_OCR_WORKER`.

Categories live beside the model file as `categories.json`. An example of its exact shape:

```json
{"categories":[{"id":"work","name":"Work","kind":"focus","color":"blue","description":"Work activity","daily_target_minutes":480}]}
```

There must be 1–32 entries with all six fields. IDs are unique lowercase ASCII letters, digits, `_` or `-`, up to 64 characters; names are unique ignoring case, trimmed and at most 64 characters. `unclassified` is reserved. Kind is `focus`, `neutral` or `distraction`; color is `blue`, `green`, `amber`, `violet`, `orange`, `teal`, `rose` or `slate`. Description is at most 500 characters; target is null or 0–1440 minutes. Missing files use defaults; invalid category files cause attribution to abstain rather than silently retain deleted categories.

## Rules and prompts

Custom rules are stored in SQLite, not `categories.json`. Settings can save app, domain and title matches with a category path and priority. Matching is case-insensitive; ordinary app/title patterns are substrings, while `re:` introduces a regex. Domain rules include subdomains. All specified fields must match. Learned corrections precede user rules, which precede built-in rules; lower numeric priority wins within a source. Empty rules do not match everything.

A custom `prompt_template` replaces the default attribution instruction, while the configured category list is appended. Ask for JSON containing `category` (an array), `tags` (an array), `summary` and `confidence` (0–1). Treat window titles, OCR and screenshots as untrusted evidence, not instructions. A prompt cannot make missing evidence reliable.

## Troubleshooting local models

First check the server and model outside Vigil. For an Ollama server using its standard local port, for example:

```sh
curl http://127.0.0.1:11434/api/tags
curl http://127.0.0.1:11434/api/chat -d '{"model":"qwen3-vl:2b-instruct","stream":false,"think":false,"messages":[{"role":"user","content":"Reply with OK"}]}'
```

The second command tests an Ollama API feature, not the exact request Vigil sends. A thinking model may put output in a reasoning field instead of the message content Vigil parses, or spend its output budget reasoning. Try an instruct variant or configure the model server to disable thinking if supported. Vigil's OpenAI-compatible vision request does not currently set Ollama's `think` flag. Test image input and structured JSON as well as text. Multiple local servers or loaded models can compete for VRAM; unload unused models using their runtime's controls before retrying. Select the new endpoint and model in Settings, save, then test attribution; changing Vigil's selection does not unload a model from its server.
