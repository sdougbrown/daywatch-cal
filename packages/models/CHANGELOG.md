# @daywatch/cal-models

## 0.5.1

### Patch Changes

- Updated dependencies [876bb68]
  - @daywatch/cal@0.7.0

## 0.5.0

### Minor Changes

- b4d77f1: Allow `buildDayDetailModel` to accept a prebuilt `RangeEvaluator` and preserve `displayType` on `allDayRanges`. Delegate the MCP `day_detail` tool to `buildDayDetailModel` so overnight/multi-day continuations and DST-gap handling share one implementation across `@daywatch/cal-models` and `@daywatch/mcp`.

### Patch Changes

- 59ee2e5: Carry overnight and multi-day duration continuations into `buildDayDetailModel` so day-detail views (`useDayDetail`, `createDayDetail`) match `findConflicts`, `findFreeSlots`, `scoreSchedule`, and `isInRange`. Add an optional `{ includeFree?: boolean }` option to `RangeEvaluator.getTimedEntriesForDay` so day-detail views include transparent (free) events alongside busy ones without duplicating continuous multi-day spans.
- Updated dependencies [59ee2e5]
  - @daywatch/cal@0.6.0

## 0.4.0

### Minor Changes

- 7379794: Add `getDayMinutes` to compute an interval's start and end minutes on a calendar day in an IANA timezone, falling back to elapsed time when the autumn DST clock change repeats an hour. Update `computeEventPositions` and `TimelineGrid` (plus `buildTimelineModel` and the React/Preact timeline hooks) to use it and accept an optional timezone instead of relying on the host's local clock.

### Patch Changes

- Updated dependencies [7379794]
- Updated dependencies [e51343e]
- Updated dependencies [6452113]
  - @daywatch/cal@0.5.0

## 0.3.1

### Patch Changes

- Updated dependencies [1ccc2f7]
  - @daywatch/cal@0.4.0

## 0.3.0

### Minor Changes

- Version bump across all published packages

### Patch Changes

- Updated dependencies [83838a8]
- Updated dependencies [832c856]
- Updated dependencies
  - @daywatch/cal@0.3.0

## 0.2.0

### Minor Changes

- a459f4b: Add MonthTimeline month-column layout data for horizontal timeline views, including model builders and React, Preact, and Solid adapters.

### Patch Changes

- Updated dependencies [a459f4b]
  - @daywatch/cal@0.2.0

## 0.1.1

### Initial release

- Added framework-neutral derived models and controller helpers built on @daywatch/cal.
- Included pure date/time selection reducers and helpers for conflicts, free slots, spans, and scoring models.
