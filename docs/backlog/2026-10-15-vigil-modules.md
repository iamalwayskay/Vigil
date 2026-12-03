# Vigil Modular Backlog

This backlog contains deliberately excluded modules. None is part of the active
Dayflow-parity release, and none may add a startup job, navigation entry or
background resource cost until separately designed and approved.

## Local intelligence

- Local-model provider integration.
- Generated daily and weekly summaries.
- Stand-up and accomplishment generation.
- Chat, Ask and cited Q&A.
- Evidence-backed critique and recommendations.

## Audio and meetings

- Separate microphone and system-audio tracks.
- Voice activity detection and local transcription.
- Device rebinding, speaker-side attribution and meeting summaries.

## Automated management

- Coach, intervene and enforce proposal workflows.
- Authority ceilings, arbitration and additional action mappings.
- Automatic planned-versus-observed recommendations.

## Extended observation and integrations

- Rootless network context in the user-facing timeline.
- General OCR search beyond deterministic activity grouping.
- MCP, external APIs, integrations and automation.
- Optional encrypted device sync or remote storage.

## Promotion rule

A module moves out of this file only with its own design, resource budget,
privacy boundary, failing tests and explicit approval. Promotion cannot weaken
the Dayflow release's idle CPU, memory, GPU, disk or pause guarantees while the
module is off: disabled modules must have zero startup/background cost. Every
promoted module also needs a separately approved enabled-state resource budget;
AI or audio work is not expected to fit the base idle envelope while running.
