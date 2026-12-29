---
'@daywatch/cal': minor
'@daywatch/cal-models': patch
---

Carry overnight and multi-day duration continuations into `buildDayDetailModel` so day-detail views (`useDayDetail`, `createDayDetail`) match `findConflicts`, `findFreeSlots`, `scoreSchedule`, and `isInRange`. Add an optional `{ includeFree?: boolean }` option to `RangeEvaluator.getTimedEntriesForDay` so day-detail views include transparent (free) events alongside busy ones without duplicating continuous multi-day spans.
