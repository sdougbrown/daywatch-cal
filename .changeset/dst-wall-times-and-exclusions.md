---
'@daywatch/cal': patch
---

Resolve daylight-saving wall times from the offsets bracketing the instant so events near a clock change are kept and `buildDate` returns the right instant, choosing the earlier occurrence for a repeated hour. Drop `exceptDates` and `exceptBetween` days when expanding a range with an explicit `dates` list.
