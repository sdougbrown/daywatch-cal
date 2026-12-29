---
'@daywatch/mcp': minor
---

Refactor the `@daywatch/mcp` toolset from 16 tools into 4 action-enum tools (`calendar`, `inspect`, `find`, `changes`) backed by `@umpire/core` + `@umpire/write` action dispatch and `@daywatch/cal-rules` strict `DateRange` validation. Adds MCP tool annotations, normalizes `snake_case` request/response contracts, adds calendar unload and explicit timezone management (`remove`, `set_timezone`, per-query `timezone` overrides), enforces fail-closed calendar ID checks everywhere, fixes explicit `.ics` window preservation, unifies `{ events }` loading across inline and file inputs, and fixes shared-UID parity and `duration` reconciliation across `changes(action: "preview" | "apply")`.
