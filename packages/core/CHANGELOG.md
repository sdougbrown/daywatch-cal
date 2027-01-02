# @daywatch/cal

## 0.7.0

### Minor Changes

- 876bb68: Use `everyDays` and an optional `dayAnchor` to repeat a range every N calendar days. Validate and summarize these ranges, and round-trip simple day intervals through iCalendar.

## 0.6.0

### Minor Changes

- 59ee2e5: Carry overnight and multi-day duration continuations into `buildDayDetailModel` so day-detail views (`useDayDetail`, `createDayDetail`) match `findConflicts`, `findFreeSlots`, `scoreSchedule`, and `isInRange`. Add an optional `{ includeFree?: boolean }` option to `RangeEvaluator.getTimedEntriesForDay` so day-detail views include transparent (free) events alongside busy ones without duplicating continuous multi-day spans.

## 0.5.0

### Minor Changes

- 7379794: Add `getDayMinutes` to compute an interval's start and end minutes on a calendar day in an IANA timezone, falling back to elapsed time when the autumn DST clock change repeats an hour. Update `computeEventPositions` and `TimelineGrid` (plus `buildTimelineModel` and the React/Preact timeline hooks) to use it and accept an optional timezone instead of relying on the host's local clock.

### Patch Changes

- e51343e: Resolve daylight-saving wall times from the offsets bracketing the instant so events near a clock change are kept and `buildDate` returns the right instant, choosing the earlier occurrence for a repeated hour. Drop `exceptDates` and `exceptBetween` days when expanding a range with an explicit `dates` list.
- 6452113: Count the hours an overnight or multi-day event runs past midnight. `findConflicts`, `findFreeSlots`, `findNextFreeSlot`, `scoreSchedule`, and `isInRange` used to see such an event only on the day it began. Repeating overnight events with both `endTime` and `duration`, as calendar imports emit them, no longer count as zero-length. An overlap that runs past midnight ends at `24:00` on the first day, and the next day reports the rest.

## 0.4.0

### Minor Changes

- 1ccc2f7: Support recurrence every N weeks with an optional Monday-aligned date anchor. Export `weekIndex` so callers can use the same week calculation.

## 0.3.0

### Minor Changes

- 83838a8: Conflict detection is now free/busy-aware. Ranges, occurrences and conflict participants carry an optional `transparency` signal (`'opaque'` | `'transparent'`, absent = busy): busy all-day spans occupy the full day and conflict with anything on that day, transparent ranges never occupy time or conflict, and emitted `Conflict` participants carry `allDay`/`transparency`/`eventType` metadata so callers can grade severity. The gcal and msft adapters now load transparent/free events with the flag carried through instead of dropping them (`includeTransparent`/`includeFree` are deprecated no-ops), the ics parser sets `transparency: 'transparent'` from `TRANSP:TRANSPARENT`, and cal-rules admits `transparency` as a known range key.
- 832c856: gcal adapter: accept the raw Google Calendar API format. Declined events (response on the `self` attendee) and uppercase `WORKING_LOCATION`/`BIRTHDAY` event types were loaded as busy time, and the UTC offset in `dateTime` was dropped, so events organized in another zone landed at the wrong time. Offset-bearing dateTimes are now re-expressed in the range's zone, or pinned to UTC when `timeZone` is absent, so no offset-bearing time stays floating.
- Version bump across all published packages

## 0.2.2

### Patch Changes

- 584c9fc: Fix conflict/occupancy detection for continuous multi-day timed events (e.g. a week-long on-call shift, or a multi-day OOO) — including those loaded from Google Calendar / Outlook, which is the common case.

  Such an event is one block from `fromDate@startTime` to `toDate@endTime`, but `getTimeSlots` was applying the boundary times to every day, collapsing the span to a zero-width point (`12:00→12:00`). Interior days registered no occupancy, so `findConflicts` (and free-slot / day-detail) missed every overlap. `getTimeSlots` now expands a continuous span correctly: first day `startTime→24:00`, interior days `00:00→24:00`, last day `00:00→endTime`.

  A continuous span shares the same `fromDate/toDate/startTime/endTime` shape as a _daily window repeated over a date range_; they're told apart by `duration` (a span's duration overflows its first day). The `.ics` parser already set `duration`, but the **gcal and msft adapters did not** — so multi-day events loaded from those sources were indistinguishable from daily windows and hit the bug. Both adapters now set `duration` (total elapsed minutes), matching the `.ics` parser.

  Ported to the Rust evaluator; shared conformance fixture `conflicts/multi_day_span.json` plus adapter and evaluator unit tests keep the engines in lockstep.

## 0.2.1

### Patch Changes

- d88fdcb: `addMinutes("23:00", 120)` previously returned `null`, silently dropping end times that crossed midnight. Downstream, `endTime` became `null`, causing broken conflict detection, free-slot finding, and scoring.
- 7f05fde: Validate timezone-qualified times even when the source and user timezones match, so nonexistent spring-forward local times are omitted correctly.
- b694eb1: Implement `fixedBetween` semantics in both evaluators

  `fixedBetween: true` on a `DateRange` now correctly matches every day between `fromDate` and `toDate`, bypassing recurrence filters (`everyWeekday`, `everyDate`, `everyMonth`) while still respecting exclusions (`exceptDates`, `exceptBetween`). Previously this property was only used by the iCal RRULE mapper and was silently ignored at evaluation time.

  Fixes #16.

## 0.2.0

### Minor Changes

- a459f4b: Add MonthTimeline month-column layout data for horizontal timeline views, including model builders and React, Preact, and Solid adapters.

## 0.1.1

### Initial release

- Introduced headless calendar computation primitives with DateRange evaluation and recurrence support.
- Added calendar/timeline generation plus conflict detection, free-slot finding, and schedule scoring helpers.
