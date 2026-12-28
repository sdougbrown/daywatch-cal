---
'@daywatch/cal': minor
'@daywatch/cal-models': minor
'@daywatch/cal-react': minor
'@daywatch/cal-preact': minor
---

Add `getDayMinutes` to compute an interval's start and end minutes on a calendar day in an IANA timezone, falling back to elapsed time when the autumn DST clock change repeats an hour. Update `computeEventPositions` and `TimelineGrid` (plus `buildTimelineModel` and the React/Preact timeline hooks) to use it and accept an optional timezone instead of relying on the host's local clock.
