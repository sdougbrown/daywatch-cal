# @daywatch/mcp

MCP server for calendar computation. Analyze schedules, find conflicts, free time, and simulate schedule changes — powered by `@daywatch/cal`.

Works with any MCP client that supports stdio transport, including Claude Desktop, Claude Code, Codex, and Poo.

## What this does

`@daywatch/mcp` exposes calendar ingestion, inspection, analysis, and simulation through **4 action-enum tools** backed by Umpire (`@umpire/core` + `@umpire/write`) and `@daywatch/cal-rules`:

- Load `.ics`, Google Calendar JSON, Microsoft Graph JSON, or `DateRange[]` from inline text, local disk paths, or `https`/`webcal` feed URLs
- Inspect loaded calendars, series-grouped ranges, single-day detail (including overnight and multi-day continuations), and recurrence expansions
- Find conflicts, open time across days and calendars, shared meetings by UID, and schedule quality scores
- Preview and atomically apply schedule changes in-session, then export back to `.ics`

## Quick start

Run the server over stdio:

```bash
npx @daywatch/mcp
```

## Standalone binary (no Node required)

Prebuilt single-file executables are published on each [GitHub Release](https://github.com/sdougbrown/daywatch-cal/releases) alongside `sha256sums.txt`:

| Platform | Asset |
| --- | --- |
| macOS (Apple Silicon) | `daywatch-mcp-darwin-arm64` |
| macOS (Intel) | `daywatch-mcp-darwin-x64` |
| Linux (x64) | `daywatch-mcp-linux-x64` |
| Linux (arm64) | `daywatch-mcp-linux-arm64` |
| Windows (x64) | `daywatch-mcp-windows-x64.exe` |

```bash
chmod +x ./daywatch-mcp-darwin-arm64
xattr -d com.apple.quarantine ./daywatch-mcp-darwin-arm64 2>/dev/null || true
```

## Configuration

### Claude Desktop / Claude Code

```json
{
  "mcpServers": {
    "daywatch-cal": {
      "command": "npx",
      "args": ["-y", "@daywatch/mcp"],
      "env": {}
    }
  }
}
```

### Codex

```toml
[mcp_servers.daywatch_cal]
command = "npx"
args = ["-y", "@daywatch/mcp"]
```

## Tools

Each tool routes via an `action` enum with flat JSON Schemas (`additionalProperties: false`) and MCP tool annotations:

| Tool | Actions | Annotations |
| --- | --- | --- |
| **`calendar`** | `load`, `remove`, `set_timezone`, `export_ics` | `idempotentHint: true`, `openWorldHint: true` |
| **`inspect`** | `calendars`, `ranges`, `day`, `expand` | `readOnlyHint: true`, `idempotentHint: true` |
| **`find`** | `conflicts`, `free_slots`, `shared_events`, `score` | `readOnlyHint: true`, `idempotentHint: true` |
| **`changes`** | `preview`, `apply` | `readOnlyHint: false`, `destructiveHint: false` |

## Workflow

1. **Load** calendars with `calendar(action: "load", ...)` using `data`, `path`, or `url`
2. **Inspect** inventory or a specific day with `inspect(action: "calendars" | "ranges" | "day" | "expand")`
3. **Analyze** with `find(action: "conflicts" | "free_slots" | "shared_events" | "score")`
4. **Simulate & commit** with `changes(action: "preview" | "apply", changes: [...])`
5. **Export** with `calendar(action: "export_ics")`

## Session model

Calendar data persists for the conversation session:

- Multiple calendars can be loaded with distinct IDs and analyzed together or individually
- Unloading uses `calendar(action: "remove", id)` or `all: true`; default timezone uses `calendar(action: "set_timezone", timezone)` (queries also accept per-call `timezone` overrides)
- `changes(action: "apply")` mutates only in-memory session state, atomically

## Window auto-detection

When loading `.ics` data without explicit `window_from`/`window_to`, the server parses a recent-to-near-future window and falls back to `detectDataWindow` when few ranges match and the detected window yields more. Passing explicit `window_from`/`window_to` always honors the requested window.

## License

MIT
