# Tracker storage

The former capture-service schema and `/v1` API described on this page belonged to a retired implementation and are not the contract for the current tracker. Do not use its old migrations or endpoints for new integrations.

The current Rust tracker owns `context.sqlite3` and screenshot files. Its schema and migrations are maintained in [trackerd/src/store.rs](../../trackerd/src/store.rs), with journal tables and operations in [trackerd/src/journal.rs](../../trackerd/src/journal.rs). The private tracker API is implemented in [trackerd/src/web.rs](../../trackerd/src/web.rs). Dashboard clients use the bounded channel table in [shared/app-channels.mjs](../../shared/app-channels.mjs), rather than directly accessing the database.

See [Getting started](../GETTING-STARTED.md) for data paths and [Architecture](../ARCHITECTURE.md) for ownership and privacy boundaries. For assistant queries, use the read-only [MCP server](../MCP.md).
