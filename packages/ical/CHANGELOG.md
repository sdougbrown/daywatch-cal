# @daywatch/ical

## 0.3.0

### Minor Changes

- 876bb68: Use `everyDays` and an optional `dayAnchor` to repeat a range every N calendar days. Validate and summarize these ranges, and round-trip simple day intervals through iCalendar.

### Patch Changes

- Updated dependencies [876bb68]
  - @daywatch/cal@0.7.0

## 0.2.3

### Patch Changes

- Updated dependencies [59ee2e5]
  - @daywatch/cal@0.6.0

## 0.2.2

### Patch Changes

- Updated dependencies [7379794]
- Updated dependencies [e51343e]
- Updated dependencies [6452113]
  - @daywatch/cal@0.5.0

## 0.2.1

### Patch Changes

- c16b8b2: Export `everyWeeks` recurrences as `FREQ=WEEKLY;INTERVAL=n` with DTSTART on the first matching date on or after `fromDate`. Shapes a weekly rule cannot represent, such as `everyDate` or `everyMonth` combined with an interval, are skipped with a warning.
- Updated dependencies [1ccc2f7]
  - @daywatch/cal@0.4.0

## 0.2.0

### Minor Changes

- Version bump across all published packages

### Patch Changes

- 83838a8: Conflict detection is now free/busy-aware. Ranges, occurrences and conflict participants carry an optional `transparency` signal (`'opaque'` | `'transparent'`, absent = busy): busy all-day spans occupy the full day and conflict with anything on that day, transparent ranges never occupy time or conflict, and emitted `Conflict` participants carry `allDay`/`transparency`/`eventType` metadata so callers can grade severity. The gcal and msft adapters now load transparent/free events with the flag carried through instead of dropping them (`includeTransparent`/`includeFree` are deprecated no-ops), the ics parser sets `transparency: 'transparent'` from `TRANSP:TRANSPARENT`, and cal-rules admits `transparency` as a known range key.
- Updated dependencies [83838a8]
- Updated dependencies [832c856]
- Updated dependencies
  - @daywatch/cal@0.3.0

## 0.1.5

### Patch Changes

- Republish. `0.1.3` and `0.1.4` were tagged in git but never reached npm: the `Publish` workflow's `workflow_run` trigger matched the display name `CI`, which was renamed to `CI (JS)`, so publishing stopped on 2026-05-16. This release carries both.

## 0.1.4

### Patch Changes

- ea6a078: Resolve `rrulestr` through whichever export the runtime provides, so `RRULE`s with `INTERVAL` > 1 load under both Node ESM (named export only on the CJS interop default) and Bun strict resolution (named export on the namespace, including `bun build --compile`).

## 0.1.3

### Patch Changes

- d88fdcb: `addMinutes("23:00", 120)` previously returned `null`, silently dropping end times that crossed midnight. Downstream, `endTime` became `null`, causing broken conflict detection, free-slot finding, and scoring.
- b694eb1: Implement `fixedBetween` semantics in both evaluators

  `fixedBetween: true` on a `DateRange` now correctly matches every day between `fromDate` and `toDate`, bypassing recurrence filters (`everyWeekday`, `everyDate`, `everyMonth`) while still respecting exclusions (`exceptDates`, `exceptBetween`). Previously this property was only used by the iCal RRULE mapper and was silently ignored at evaluation time.

  Fixes #16.

## 0.1.2

### Patch Changes

- 90cb858: Use a namespace import for `rrule` so the package resolves cleanly under stricter ESM resolvers (notably Bun, including `bun build --compile`). Node behavior is unchanged — `const { rrulestr } = rrulePkg` still produces the same binding.
- Updated dependencies [a459f4b]
  - @daywatch/cal@0.2.0

## 0.1.1

### Initial release

- Added .ics parsing and generation adapters between VEVENT data and daywatch DateRange[] values.
- Introduced two-tier RRULE handling with direct native mapping plus expansion fallback for complex recurrence patterns.
