# Local MCP server

Vigil includes a local, read-only Model Context Protocol (MCP) server for assistants that support stdio. Start Vigil first with `pnpm start`; then configure your assistant to run `node mcp/vigil-mcp.mjs`, or run `pnpm mcp` from the repository root. The server has no external dependencies and opens no listening port.

Replace `/abs/path/to/Vigil` with the absolute path to your checkout in the examples below. Keep the configuration local to your own machine.

## Claude Code

```sh
claude mcp add vigil -- node /abs/path/to/Vigil/mcp/vigil-mcp.mjs
```

## Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.vigil]
command = "node"
args = ["/abs/path/to/Vigil/mcp/vigil-mcp.mjs"]
```

## Cursor

Add to `.cursor/mcp.json` in the project, or merge into your existing MCP configuration:

```json
{
  "mcpServers": {
    "vigil": {
      "command": "node",
      "args": ["/abs/path/to/Vigil/mcp/vigil-mcp.mjs"]
    }
  }
}
```

## Claude Desktop

Add to your `claude_desktop_config.json`, merging with any existing servers:

```json
{
  "mcpServers": {
    "vigil": {
      "command": "node",
      "args": ["/abs/path/to/Vigil/mcp/vigil-mcp.mjs"]
    }
  }
}
```

Restart the client or reload its MCP configuration if required. The location of the Claude Desktop configuration depends on your operating system.

## Tools

Each tool provides bounded, read-only queries. Consult the tool schema in your client for its arguments and limits.

| Tool | Purpose |
| --- | --- |
| `vigil_status` | Read tracker status. |
| `vigil_day_summary` | Read a day's activity summary. |
| `vigil_period_summary` | Read an activity summary for a period. |
| `vigil_categories_and_rules` | Read categories and classification rules. |
| `vigil_checkins` | Read interval check-ins. |
| `vigil_journal_and_habits` | Read journal and habit data; journal free-text is redacted by default. |

## Configuration and privacy

- `VIGIL_APP_URL` selects the local dashboard URL; the default is `http://127.0.0.1:5610/`.
- `VIGIL_TOKEN_PATH` overrides the dashboard token path; by default the server reads `~/.config/vigil/app-token` privately. Do not paste the token into client configuration, logs or chat.
- `VIGIL_MCP_ALLOW_JOURNAL_TEXT=1` allows journal free-text in responses. Leave it unset to redact free-text. Only enable it if you want the connected assistant to receive those entries.

The MCP process uses stdio and does not expose a listening port. It exposes no write tools. Activity, category names and other returned data can still be sensitive: your assistant and its model provider may receive tool responses. Review the client's privacy settings before connecting, and do not assume a remote model runs locally.

## First query

With Vigil running, ask your assistant: “Use `vigil_status` to tell me whether Vigil is available. Do not display credentials.” Confirm that it calls the tool and reports the returned status. If it cannot connect, check the app URL, token path, absolute script path and client MCP logs without sharing the token.
