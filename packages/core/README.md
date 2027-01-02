# @daywatch/cal

Headless calendar state management library. Zero dependencies. Framework-agnostic.

A modern TypeScript rewrite of the concepts from [reckoning](https://github.com/sdougbrown/reckoning), extended with sub-day time support, hourly recurrence, timezone handling, and agent-ready scheduling primitives.

## What this does

daywatch-cal is a **computation library**, not a UI library. It tells you *what* and *when* — your app decides *how it looks*.

- **DateRange evaluation** — does a date/time fall within a range? Supports explicit dates, day-of-week/month/week recurrence, hourly recurrence (`everyHour` or `startTime`/`repeatEvery`), and timezone conversion.
- **Calendar grid generation** — produces Month/Week/Day data structures for rendering, with configurable fidelity (year/month/week/day) so you only compute what you need.
- **Timeline positioning** — computes event positions for hourly views with overlap detection and column assignment.
- **Span detection** — groups contiguous days into spans with lane assignment for consistent multi-day bar rendering.
- **Conflict detection** — finds overlapping timed ranges on a given day or across a window.
- **Free slot detection** — finds gaps in a schedule where new events could fit.
- **Schedule scoring** — computes quality metrics (conflicts, free time, focus blocks, context switches) for evaluating rearrangements.
- **Event normalization** — converts DateRanges into a flat `CalendarEvent[]` that can be merged with imported calendar events.

## Install

```
npm install @daywatch/cal
```

## Quick start

```typescript
import { RangeEvaluator, CalendarGrid } from '@daywatch/cal';
import type { DateRange } from '@daywatch/cal';

// Define some ranges
const ranges: DateRange[] = [
  {
    id: 'standup',
    label: 'Daily Standup',
    everyWeekday: [1, 2, 3, 4, 5],  // Mon-Fri
    startTime: '09:00',
    endTime: '09:15',
    timezone: 'UTC',
  },
  {
    id: 'meds',
    label: 'Medication',
    everyHour: [8, 14, 20],  // 8am, 2pm, 8pm
    duration: 5,
  },
  {
    id: 'vacation',
    label: 'Spring Break',
    fromDate: '2026-03-23',
    toDate: '2026-03-27',
    fixedBetween: true,
  },
];

// Evaluate ranges
const evaluator = new RangeEvaluator('America/New_York');

// Check if a date is in a range
evaluator.isDateInRange('2026-03-25', ranges[2]); // true (vacation)

// Expand occurrences in a window
const occurrences = evaluator.expand(ranges[0], new Date(2026, 2, 23), new Date(2026, 2, 27));
// → [{ date: '2026-03-23', startTime: '04:00', ... }, ...]  (UTC→ET converted)

// Find conflicts
const conflicts = evaluator.findConflicts(ranges, '2026-03-23');

// Find free slots
const freeSlots = evaluator.findFreeSlots(ranges, '2026-03-23', {
  dayStart: '09:00',
  dayEnd: '17:00',
  minDuration: 30,
});

// Generate a calendar grid
const grid = new CalendarGrid({
  focusDate: '2026-03-15',
  numberOfMonths: 1,
  ranges,
  fidelity: 'month',  // skip time slot computation
  weekStartsOn: 1,    // Monday
  userTimezone: 'America/New_York',
});

grid.months[0].weeks[0].days[0].ranges;
// → [{ rangeId: '...', label: '...', isStart: true, isEnd: false, ... }]
```

## Core concepts

### DateRange

The fundamental data model. Defines a set of dates and/or times using explicit values or recurrence patterns.

**Day-level** (from original Reckoning):
- `dates` — explicit date list
- `everyWeekday` — days of week (0=Sun, 6=Sat)
- `everyDate` — days of month (1-31)
- `everyMonth` — months (1-12)
- `everyDays` — positive integer interval in calendar days. Omit it or set it to `1` for no restriction.
- `dayAnchor` — optional `YYYY-MM-DD` date for day 0 of `everyDays`. Defaults to `1970-01-01`.
- `everyWeeks` — recurrence interval in weeks; values greater than 1 select every Nth week. `1` or absent is a no-op.
- `weekAnchor` — optional `YYYY-MM-DD` anchor for `everyWeeks`; the week containing it (aligned to its Monday) is week 0. Defaults to the week containing 1969-12-29.
- `fromDate` / `toDate` — date bounds
- `fixedBetween` — match every day inside the bounds, bypassing recurrence filters

**Sub-day** (two mutually exclusive approaches):
- `everyHour` — explicit hours list, e.g. `[6, 14, 22]`
- `startTime` / `endTime` / `repeatEvery` / `duration` — interval-based

Day and time fields combine as AND: `everyWeekday: [1,3,5]` + `everyHour: [9,17]` means "9am and 5pm on Mon/Wed/Fri." `everyWeeks` joins the same AND: `everyWeeks: 2` with `everyWeekday: [1]` means "every other Monday," counted from the anchor week. Active weeks match every day, minus any exclusions or bounds.

For example, `{ everyDays: 3, dayAnchor: '2026-01-05' }` matches January 2, 5, 8, and so on. The anchor sets the rhythm, not a lower bound. Use `fromDate` to set the first eligible day. Other selectors (including `everyWeeks`), bounds, and exclusions narrow the matches without restarting the count. `fixedBetween: true` or a non-empty `dates` list bypasses both intervals.

`weekIndex()` exposes the same Monday-aligned calculation used for `everyWeeks`:

```typescript
import { weekIndex } from '@daywatch/cal';

const biweekly: DateRange = {
  id: 'biweekly',
  label: 'Biweekly planning',
  everyWeeks: 2,
  weekAnchor: '2026-01-05', // this week is week 0
  everyWeekday: [1],
  fromDate: '2026-01-05',
  toDate: '2026-01-18',
};
// → 2026-01-05 matches; 2026-01-12 (the following week) does not

weekIndex('2026-01-12', '2026-01-05'); // 1
weekIndex('2025-12-29', '2026-01-05'); // -1
```

### Timezone handling

- **UTC** (`timezone: 'UTC'`): Times are converted to the user's timezone via `Intl.DateTimeFormat`. Default for API-sourced ranges.
- **Floating** (`timezone: null`): Times are as-is, no conversion. "9am" means 9am wherever you are.
- **Specific timezone**: Converted to user's timezone.

### View fidelity

`CalendarGrid` accepts a `fidelity` option to control how much it computes per day:

| Fidelity | What's computed | Use case |
|---|---|---|
| `'year'` | `hasActivity` boolean only | Year overview, heatmaps |
| `'month'` | `ranges[]` (span info) | Month grid |
| `'week'` | `ranges[]` + `timeSlots[]` | Week view |
| `'day'` | `ranges[]` + `timeSlots[]` | Day detail |

### No styling

This library carries identifiers (`rangeId`, `sourceId`), not colors or CSS. Your app maps range IDs to colors via its own palette/theme system.

## API reference

### Classes

- **`RangeEvaluator`** — `isDateInRange()`, `isInRange()`, `expand()`, `expandDay()`, `computeSpans()`, `findConflicts()`, `findConflictsInWindow()`, `findFreeSlots()`, `findNextFreeSlot()`
- **`CalendarGrid`** — Month/week/day grid generation with navigation (`next()`, `prev()`, `goTo()`)
- **`TimelineGrid`** — Hourly timeline with event positioning and overlap detection
- **`YearGrid`** — Lightweight year-level view with per-day range counts

### Functions

- **`scoreSchedule()`** — Schedule quality metrics
- **`dayIndex(date, anchor?)`** — Signed calendar days since the anchor (default `1970-01-01`), unaffected by daylight saving time
- **`getActiveDayInterval(range)`** — Day interval the evaluator applies, or `undefined` if inactive
- **`weekIndex()`** — Signed Monday-aligned week index for a date, with an optional anchor date (default week 0: 1969-12-29)
- **`resolveDisplayType()`** — Auto-resolve display hints based on range type and view fidelity
- **`fromDateRange()`** / **`expandToEvents()`** — Convert ranges to normalized `CalendarEvent[]`
- **`computeEventPositions()`** — Standalone overlap detection for timeline views
- **`getDayMinutes()`** — Compute an interval's start and end minutes on a day in an IANA timezone, using elapsed time across autumn DST folds

## License

MIT
