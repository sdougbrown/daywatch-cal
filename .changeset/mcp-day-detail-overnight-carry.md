---
'@daywatch/mcp': patch
---

Carry overnight and multi-day duration continuations (busy and transparent) into the MCP `day_detail` tool by delegating to `RangeEvaluator.getTimedEntriesForDay(..., { includeFree: true })`, and stop misclassifying DST-gapped timed ranges as all-day ranges.
