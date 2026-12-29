---
'@daywatch/cal-models': minor
'@daywatch/mcp': patch
---

Allow `buildDayDetailModel` to accept a prebuilt `RangeEvaluator` and preserve `displayType` on `allDayRanges`. Delegate the MCP `day_detail` tool to `buildDayDetailModel` so overnight/multi-day continuations and DST-gap handling share one implementation across `@daywatch/cal-models` and `@daywatch/mcp`.
