---
'@daywatch/ical': patch
---

Export `everyWeeks` recurrences as `FREQ=WEEKLY;INTERVAL=n` with DTSTART on the first matching date on or after `fromDate`. Shapes a weekly rule cannot represent, such as `everyDate` or `everyMonth` combined with an interval, are skipped with a warning.
