import type {
  DateRange,
  Occurrence,
  TimeSlot,
  SpanInfo,
  Conflict,
  ConflictRangeRef,
  FreeSlot,
  TimedEntry,
} from './types.js';
import type { AddMinutesResult } from './time.js';
import {
  parseDate,
  getDayOfWeek,
  dayIndex,
  weekIndex,
  daysInMonth,
  compareDates,
  dateRange,
  formatTime,
  timeToMinutes,
  minutesToTime,
  addMinutes,
  convertTime,
  formatDate,
} from './time.js';

interface CompiledRange {
  dates?: readonly string[];
  datesSet?: Set<string>;
  exceptDatesSet?: Set<string>;
  exceptBetween?: readonly [string, string][];
  weekdayLookup?: Uint8Array;
  dateLookup?: Uint8Array;
  monthLookup?: Uint8Array;
  dayInterval?: number;
  dayAnchor?: string;
  weekInterval?: number;
  weekAnchor?: string;
  hasRecurrence: boolean;
  hasTimeFields: boolean;
  fixedBetween: boolean;
}

const MINUTES_PER_DAY = 1440;

/**
 * How far back to look for an event still running on a day. It keeps a
 * nonsense duration from turning one day's lookup into an endless walk.
 */
const MAX_CARRY_DAYS = 366;

function buildLookup(size: number, values: readonly number[]): Uint8Array {
  const lookup = new Uint8Array(size);

  for (const value of values) {
    if (value >= 0 && value < size) {
      lookup[value] = 1;
    }
  }

  return lookup;
}

/**
 * Free/busy predicate for a DateRange. A range is free when its
 * transparency is 'transparent', or — when transparency is undeclared —
 * when the legacy `metadata.transparent` flag is set (back-compat).
 * Free ranges never occupy time: occupancy computation skips them and
 * they never conflict.
 */
export function isFreeRange(range: DateRange): boolean {
  return (
    range.transparency === 'transparent' ||
    (range.transparency === undefined && range.metadata?.transparent === true)
  );
}

function activeInterval(range: DateRange, interval: number | undefined): number | undefined {
  if (range.fixedBetween || range.dates?.length) {
    return undefined;
  }
  return interval !== undefined && interval > 1 ? interval : undefined;
}

/** Day interval applied by the evaluator, or undefined when recurrence does not apply. */
export function getActiveDayInterval(range: DateRange): number | undefined {
  return activeInterval(range, range.everyDays);
}

/** Week interval applied by the evaluator, or undefined when recurrence does not apply. */
export function getActiveWeekInterval(range: DateRange): number | undefined {
  return activeInterval(range, range.everyWeeks);
}

/**
 * RangeEvaluator — the core computation engine of daywatch-cal.
 *
 * Determines whether dates/times fall within a DateRange and expands
 * ranges into concrete occurrences within a given window.
 */
export class RangeEvaluator {
  private userTimezone: string;
  private compiledRanges = new WeakMap<DateRange, CompiledRange>();

  constructor(userTimezone?: string) {
    this.userTimezone = userTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  /**
   * Check if a date (YYYY-MM-DD) falls within a range's day-level criteria.
   */
  isDateInRange(dateStr: string, range: DateRange): boolean {
    const compiled = this.getCompiledRange(range);

    // Check fromDate / toDate bounds first
    if (!this.isDateInBounds(dateStr, range)) {
      return false;
    }

    if (this.isDateExcluded(dateStr, compiled)) {
      return false;
    }

    // fixedBetween — match every day in the fromDate/toDate window
    if (compiled.fixedBetween) {
      return true;
    }

    // Explicit dates list
    if (compiled.datesSet) {
      return compiled.datesSet.has(dateStr);
    }

    // Recurrence patterns — if any are set, ALL set patterns must match (AND)
    if (!compiled.hasRecurrence) {
      // No day-level recurrence and no explicit dates — range applies to all days in bounds
      return true;
    }

    if (compiled.weekdayLookup) {
      const weekday = getDayOfWeek(dateStr);
      if (!compiled.weekdayLookup[weekday]) {
        return false;
      }
    }

    if (compiled.dateLookup || compiled.monthLookup) {
      const { month, day } = parseDate(dateStr);

      if (compiled.dateLookup && !compiled.dateLookup[day]) {
        return false;
      }

      if (compiled.monthLookup && !compiled.monthLookup[month + 1]) {
        return false;
      }
    }

    return this.matchesIntervals(dateStr, compiled);
  }

  /**
   * Get all time occurrences for a range on a specific day.
   * Returns empty array for all-day ranges (check isDateInRange instead).
   */
  getTimeSlots(dateStr: string, range: DateRange): TimeSlot[] {
    if (!this.hasTimeFields(range)) {
      return [];
    }

    const slots: TimeSlot[] = [];

    if (range.everyHour) {
      for (const hour of range.everyHour) {
        const startTime = formatTime(hour, 0);
        const resolved = this.resolveTime(dateStr, startTime, range.timezone);
        if (resolved === null) continue; // DST gap

        let endTime: string | null = null;
        let endDate: string | undefined = undefined;
        let duration: number | null = range.duration ?? null;
        if (duration) {
          const result: AddMinutesResult = addMinutes(dateStr, resolved, duration);
          endTime = result.time;
          if (result.date !== dateStr) {
            endDate = result.date;
          }
        }

        slots.push({
          startTime: resolved,
          endTime,
          endDate,
          duration,
          rangeId: range.id,
          label: range.label,
        });
      }
    } else if (range.startTime) {
      const resolvedStart = this.resolveTime(dateStr, range.startTime, range.timezone);
      if (resolvedStart === null) return slots; // DST gap

      const compiled = this.getCompiledRange(range);
      // A continuous multi-day block (fromDate@startTime -> toDate@endTime),
      // e.g. a week-long on-call shift. Distinguished from a daily time window
      // repeated over a date range (same fromDate/toDate/startTime/endTime
      // shape) by `duration`: a span's duration overflows its first day.
      // Adapters that emit such events MUST set `duration` (the .ics parser
      // and the gcal/msft adapters do).
      const isContinuousSpan = this.isContinuousSpan(range, compiled, timeToMinutes(resolvedStart));

      if (isContinuousSpan) {
        // One continuous block from fromDate@startTime to toDate@endTime —
        // e.g. a multi-day on-call shift. Interior days are fully occupied;
        // the first and last days are partial. Applying the boundary times
        // to every day (the single-block branch below) would collapse the
        // span to a zero-width point per day and hide every overlap.
        const startTime = dateStr === range.fromDate ? resolvedStart : '00:00';
        const endTime =
          dateStr === range.toDate
            ? range.endTime
              ? (this.resolveTime(dateStr, range.endTime, range.timezone) ?? '24:00')
              : '24:00'
            : '24:00';

        slots.push({
          startTime,
          endTime,
          duration: timeToMinutes(endTime) - timeToMinutes(startTime),
          rangeId: range.id,
          label: range.label,
        });
      } else if (range.repeatEvery) {
        const endBoundary = range.endTime
          ? (this.resolveTime(dateStr, range.endTime, range.timezone) ?? '24:00')
          : '24:00';
        const endMinutes = timeToMinutes(endBoundary);
        let currentMinutes = timeToMinutes(resolvedStart);

        while (currentMinutes < endMinutes) {
          const startTime = formatTime(Math.floor(currentMinutes / 60), currentMinutes % 60);
          let endTime: string | null = null;
          let endDate: string | undefined = undefined;
          let duration: number | null = range.duration ?? null;
          if (duration) {
            const result: AddMinutesResult = addMinutes(dateStr, startTime, duration);
            endTime = result.time;
            if (result.date !== dateStr) {
              endDate = result.date;
            }
          }

          slots.push({
            startTime,
            endTime,
            endDate,
            duration,
            rangeId: range.id,
            label: range.label,
          });

          currentMinutes += range.repeatEvery;
        }
      } else {
        // Single time block
        let endTime: string | null = null;
        let endDate: string | undefined = undefined;
        if (range.endTime) {
          endTime = this.resolveTime(dateStr, range.endTime, range.timezone);
        }

        let duration: number | null = range.duration ?? null;
        if (!duration && endTime) {
          duration = timeToMinutes(endTime) - timeToMinutes(resolvedStart);
        }
        if (!endTime && duration) {
          const result: AddMinutesResult = addMinutes(dateStr, resolvedStart, duration);
          endTime = result.time;
          if (result.date !== dateStr) {
            endDate = result.date;
          }
        }

        slots.push({
          startTime: resolvedStart,
          endTime,
          endDate,
          duration,
          rangeId: range.id,
          label: range.label,
        });
      }
    }

    // Sort by start time
    slots.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));

    return slots;
  }

  /**
   * Expand all timed slots for a specific day across multiple ranges and
   * precompute minute offsets for downstream conflict/free-slot scoring and
   * day-detail views.
   * Free ('transparent') ranges are skipped by default — they never occupy
   * time. Pass `{ includeFree: true }` to include free ranges as well. Legacy
   * `metadata.transparent` is honored as a free signal only when `transparency`
   * is undeclared (back-compat). All-day ranges (no time fields) are emitted
   * with allDay: true and a 00:00–24:00 slot. Each entry carries the index of
   * the source range in the input array, so callers can resolve per-range state
   * without re-keying by id.
   *
   * An event that began on an earlier day and still runs on `date` is emitted
   * from 00:00 to its end, or to 24:00 when it runs on. An event that begins on
   * `date` keeps its full length, so its endMinutes can pass 1440.
   */
  getTimedEntriesForDay(
    ranges: DateRange[],
    date: string,
    options?: { includeFree?: boolean },
  ): TimedEntry[] {
    const includeFree = options?.includeFree ?? false;
    const entries: TimedEntry[] = [];

    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index];
      // Free — never occupies time unless explicitly requested.
      if (!includeFree && isFreeRange(range)) {
        continue;
      }

      if (!this.hasTimeFields(range)) {
        if (!this.isDateInRange(date, range)) continue;
        entries.push({
          slot: {
            startTime: '00:00',
            endTime: '24:00',
            duration: 1440,
            rangeId: range.id,
            label: range.label,
          },
          startMinutes: 0,
          endMinutes: 1440, // full day
          allDay: true,
          rangeIndex: index,
        });
        continue;
      }

      if (this.isDateInRange(date, range)) {
        for (const slot of this.getTimeSlots(date, range)) {
          entries.push({
            slot,
            startMinutes: timeToMinutes(slot.startTime),
            endMinutes: this.slotEndMinutes(slot),
            allDay: false,
            rangeIndex: index,
          });
        }
      }

      for (const endMinutes of this.carriedEndMinutes(date, range)) {
        entries.push({
          slot: {
            startTime: '00:00',
            endTime: minutesToTime(endMinutes),
            duration: endMinutes,
            rangeId: range.id,
            label: range.label,
          },
          startMinutes: 0,
          endMinutes,
          allDay: false,
          rangeIndex: index,
        });
      }
    }

    entries.sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);
    return entries;
  }

  /**
   * Check if a specific datetime falls within a range (both day and time criteria).
   */
  isInRange(datetime: Date, range: DateRange): boolean {
    const dateStr = formatDate(datetime);

    if (!this.hasTimeFields(range)) {
      return this.isDateInRange(dateStr, range); // All-day range, day match is sufficient
    }

    const hour = datetime.getHours();
    const minute = datetime.getMinutes();
    const timeStr = formatTime(hour, minute);
    const currentMinutes = timeToMinutes(timeStr);

    if (this.isDateInRange(dateStr, range)) {
      const slots = this.getTimeSlots(dateStr, range);
      for (const slot of slots) {
        const slotStart = timeToMinutes(slot.startTime);
        const slotEnd = this.slotEndMinutes(slot);

        if (currentMinutes >= slotStart && currentMinutes < slotEnd) {
          return true;
        }

        // Point-in-time occurrence (no duration/end) — exact match
        if (!slot.endTime && !slot.duration && currentMinutes === slotStart) {
          return true;
        }
      }
    }

    for (const endMinutes of this.carriedEndMinutes(dateStr, range)) {
      if (currentMinutes < endMinutes) {
        return true;
      }
    }

    return false;
  }

  /**
   * Expand a DateRange into all concrete occurrences within a date window.
   * This is the core computation described in the plan's Addendum C.
   */
  getMatchingDates(range: DateRange, fromStr: string, toStr: string): string[] {
    return this.getCandidateDays(range, fromStr, toStr);
  }

  /**
   * Expand a DateRange into all concrete occurrences within a date window.
   * This is the core computation described in the plan's Addendum C.
   */
  expand(range: DateRange, from: Date, to: Date): Occurrence[] {
    const fromStr = formatDate(from);
    const toStr = formatDate(to);

    // Step 1: Generate candidate days
    const candidateDays = this.getMatchingDates(range, fromStr, toStr);

    // Step 2: Generate occurrences for each day
    const occurrences: Occurrence[] = [];

    for (const day of candidateDays) {
      if (this.hasTimeFields(range)) {
        const slots = this.getTimeSlots(day, range);
        for (const slot of slots) {
          occurrences.push({
            date: day,
            startTime: slot.startTime,
            endTime: slot.endTime,
            endDate: slot.endDate,
            rangeId: range.id,
            label: range.label,
            allDay: false,
            ...(range.displayType !== undefined ? { displayType: range.displayType } : {}),
            ...(range.transparency !== undefined ? { transparency: range.transparency } : {}),
          });
        }
      } else {
        occurrences.push({
          date: day,
          startTime: null,
          endTime: null,
          rangeId: range.id,
          label: range.label,
          allDay: true,
          ...(range.displayType !== undefined ? { displayType: range.displayType } : {}),
          ...(range.transparency !== undefined ? { transparency: range.transparency } : {}),
        });
      }
    }

    return occurrences;
  }

  /**
   * Expand a DateRange for a single day — convenience for day/week views.
   */
  expandDay(range: DateRange, dateStr: string): TimeSlot[] {
    if (!this.isDateInRange(dateStr, range)) {
      return [];
    }
    return this.getTimeSlots(dateStr, range);
  }

  /**
   * Compute contiguous spans for multiple ranges within a date window.
   * Groups consecutive matching days into SpanInfo objects, assigns lanes
   * using greedy interval scheduling, and computes overlap metrics.
   */
  computeSpans(ranges: DateRange[], from: Date, to: Date): SpanInfo[] {
    const fromStr = formatDate(from);
    const toStr = formatDate(to);

    // Step 1: For each range, find matching days and group into contiguous spans
    interface RawSpan {
      rangeId: string;
      label: string;
      displayType?: string;
      startDate: string;
      endDate: string;
      days: string[];
    }

    const allSpans: RawSpan[] = [];

    for (const range of ranges) {
      const candidateDays = this.getCandidateDays(range, fromStr, toStr);
      if (candidateDays.length === 0) continue;

      // Group consecutive days into contiguous spans
      let spanStart = candidateDays[0];
      let prevDate = candidateDays[0];
      let spanDays = [candidateDays[0]];

      for (let i = 1; i < candidateDays.length; i++) {
        const day = candidateDays[i];
        if (this.isNextDay(prevDate, day)) {
          spanDays.push(day);
          prevDate = day;
        } else {
          // End previous span, start new one
          allSpans.push({
            rangeId: range.id,
            label: range.label,
            displayType: range.displayType,
            startDate: spanStart,
            endDate: prevDate,
            days: spanDays,
          });
          spanStart = day;
          prevDate = day;
          spanDays = [day];
        }
      }
      // Push final span
      allSpans.push({
        rangeId: range.id,
        label: range.label,
        displayType: range.displayType,
        startDate: spanStart,
        endDate: prevDate,
        days: spanDays,
      });
    }

    if (allSpans.length === 0) return [];

    // Step 2: Build day-indexed overlap map (day -> list of span indices)
    const dayToSpans = new Map<string, number[]>();
    for (let i = 0; i < allSpans.length; i++) {
      for (const day of allSpans[i].days) {
        const list = dayToSpans.get(day);
        if (list) {
          list.push(i);
        } else {
          dayToSpans.set(day, [i]);
        }
      }
    }

    // Step 3: Assign lanes using greedy interval scheduling
    const sortedIndices = allSpans
      .map((_, i) => i)
      .sort((a, b) => {
        const cmp = compareDates(allSpans[a].startDate, allSpans[b].startDate);
        if (cmp !== 0) return cmp;
        return compareDates(allSpans[a].endDate, allSpans[b].endDate);
      });

    const lanes = Array.from({ length: allSpans.length }, () => -1);
    const laneEndDates: string[] = [];

    for (const idx of sortedIndices) {
      const span = allSpans[idx];
      let assigned = -1;
      for (let lane = 0; lane < laneEndDates.length; lane++) {
        if (compareDates(laneEndDates[lane], span.startDate) < 0) {
          assigned = lane;
          break;
        }
      }
      if (assigned === -1) {
        assigned = laneEndDates.length;
        laneEndDates.push(span.endDate);
      } else {
        laneEndDates[assigned] = span.endDate;
      }
      lanes[idx] = assigned;
    }

    // Step 4: Compute maxOverlap per span and totalLanes for overlap groups
    const maxOverlaps = Array.from({ length: allSpans.length }, () => 1);
    for (let i = 0; i < allSpans.length; i++) {
      for (const day of allSpans[i].days) {
        const overlapping = dayToSpans.get(day)!;
        if (overlapping.length > maxOverlaps[i]) {
          maxOverlaps[i] = overlapping.length;
        }
      }
    }

    // Build overlap groups via BFS on shared-day adjacency
    const spanNeighbors = new Map<number, Set<number>>();
    for (const spanIndices of dayToSpans.values()) {
      if (spanIndices.length > 1) {
        for (const a of spanIndices) {
          if (!spanNeighbors.has(a)) spanNeighbors.set(a, new Set());
          for (const b of spanIndices) {
            if (a !== b) spanNeighbors.get(a)!.add(b);
          }
        }
      }
    }

    const visited = new Set<number>();
    const componentOf = Array.from({ length: allSpans.length }, () => -1);
    const components: number[][] = [];

    for (let i = 0; i < allSpans.length; i++) {
      if (visited.has(i)) continue;
      const component: number[] = [];
      const queue = [i];
      visited.add(i);
      while (queue.length > 0) {
        const node = queue.shift()!;
        component.push(node);
        const neighbors = spanNeighbors.get(node);
        if (neighbors) {
          for (const n of neighbors) {
            if (!visited.has(n)) {
              visited.add(n);
              queue.push(n);
            }
          }
        }
      }
      const compIdx = components.length;
      components.push(component);
      for (const idx of component) {
        componentOf[idx] = compIdx;
      }
    }

    const componentTotalLanes = components.map((comp) => {
      const usedLanes = new Set(comp.map((idx) => lanes[idx]));
      return usedLanes.size;
    });

    // Step 5: Build SpanInfo results, sorted by startDate then lane
    const results: SpanInfo[] = [];
    for (let i = 0; i < allSpans.length; i++) {
      const span = allSpans[i];
      results.push({
        rangeId: span.rangeId,
        label: span.label,
        ...(span.displayType !== undefined ? { displayType: span.displayType } : {}),
        startDate: span.startDate,
        endDate: span.endDate,
        length: span.days.length,
        maxOverlap: maxOverlaps[i],
        lane: lanes[i],
        totalLanes: componentTotalLanes[componentOf[i]],
      });
    }

    results.sort((a, b) => {
      const cmp = compareDates(a.startDate, b.startDate);
      if (cmp !== 0) return cmp;
      return a.lane - b.lane;
    });

    return results;
  }

  /**
   * Find time-level conflicts among ranges on a single date.
   * Timed ranges conflict when they overlap. Busy all-day spans occupy the
   * full day (00:00–24:00) and conflict with anything on that day; free
   * ('transparent') spans never occupy time and never conflict. Each side of
   * a conflict carries the range's allDay/eventType metadata when present so
   * callers can grade severity.
   */
  findConflicts(ranges: DateRange[], date: string): Conflict[] {
    const toRef = (range: DateRange, label: string, allDay: boolean): ConflictRangeRef => {
      return {
        id: range.id,
        label,
        ...(allDay ? { allDay: true } : {}),
        ...(range.eventType !== undefined ? { eventType: range.eventType } : {}),
      };
    };

    const slots = this.getTimedEntriesForDay(ranges, date)
      .map((entry) => ({
        rangeIndex: entry.rangeIndex,
        label: entry.slot.label,
        startMinutes: entry.startMinutes,
        endMinutes: entry.endMinutes,
        ref: toRef(ranges[entry.rangeIndex], entry.slot.label, entry.allDay),
      }))
      // Zero-width entries (no endTime and no duration) never occupy time.
      .filter((slot) => slot.endMinutes > slot.startMinutes)
      .sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);

    // Sweep-line: find overlapping pairs from different ranges
    const conflicts: Conflict[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < slots.length; i++) {
      for (let j = i + 1; j < slots.length; j++) {
        // Since sorted by start, slots[j].startMinutes >= slots[i].startMinutes
        if (slots[j].startMinutes >= slots[i].endMinutes) break; // no more overlaps with i

        // Same source range — not a conflict
        if (slots[i].rangeIndex === slots[j].rangeIndex) continue;

        // Deduplicate: use sorted pair key
        const pairKey =
          slots[i].rangeIndex < slots[j].rangeIndex
            ? `${slots[i].rangeIndex}|${slots[j].rangeIndex}`
            : `${slots[j].rangeIndex}|${slots[i].rangeIndex}`;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);

        const overlapStart = Math.max(slots[i].startMinutes, slots[j].startMinutes);
        // The next day reports whatever overlaps after midnight.
        const overlapEnd = Math.min(slots[i].endMinutes, slots[j].endMinutes, MINUTES_PER_DAY);

        conflicts.push({
          rangeA: slots[i].ref,
          rangeB: slots[j].ref,
          date,
          overlapStart: formatTime(Math.floor(overlapStart / 60), overlapStart % 60),
          overlapEnd: formatTime(Math.floor(overlapEnd / 60), overlapEnd % 60),
        });
      }
    }

    return conflicts;
  }

  /**
   * Find time-level conflicts across a date window.
   */
  findConflictsInWindow(ranges: DateRange[], from: Date, to: Date): Conflict[] {
    const fromStr = formatDate(from);
    const toStr = formatDate(to);
    const days = dateRange(fromStr, toStr);

    const allConflicts: Conflict[] = [];
    for (const day of days) {
      const dayConflicts = this.findConflicts(ranges, day);
      for (const c of dayConflicts) {
        allConflicts.push(c);
      }
    }

    return allConflicts;
  }

  /**
   * Find free (unoccupied) time slots on a given date by analysing all ranges.
   *
   * Busy all-day spans occupy the full day (00:00–24:00); free
   * ('transparent') spans never occupy time.
   *
   * Algorithm:
   * 1. Expand all ranges for the date into time slots (using getTimeSlots)
   * 2. Collect occupied intervals as [startMinutes, endMinutes] pairs
   * 3. Merge overlapping intervals
   * 4. Walk from dayStart to dayEnd — gaps between merged intervals are free slots
   * 5. Filter by minDuration
   */
  findFreeSlots(
    ranges: DateRange[],
    date: string,
    options?: {
      minDuration?: number;
      dayStart?: string;
      dayEnd?: string;
    },
  ): FreeSlot[] {
    const minDuration = options?.minDuration ?? 15;
    const dayStartMin = timeToMinutes(options?.dayStart ?? '00:00');
    const dayEndMin = timeToMinutes(options?.dayEnd ?? '24:00');

    // Step 1-2: Collect all occupied intervals for this date (busy all-day
    // ranges arrive as 00:00–24:00 entries from the accessor)
    const occupied: [number, number][] = [];
    for (const entry of this.getTimedEntriesForDay(ranges, date)) {
      if (entry.endMinutes > entry.startMinutes) {
        occupied.push([entry.startMinutes, entry.endMinutes]);
      }
    }

    // Step 3: Sort and merge overlapping intervals
    occupied.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: [number, number][] = [];
    for (const interval of occupied) {
      if (merged.length > 0 && interval[0] <= merged[merged.length - 1][1]) {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], interval[1]);
      } else {
        merged.push([interval[0], interval[1]]);
      }
    }

    // Step 4: Walk from dayStart to dayEnd, gaps are free slots
    const freeSlots: FreeSlot[] = [];
    let cursor = dayStartMin;

    for (const [start, end] of merged) {
      // Clamp interval to the search window
      const clampedStart = Math.max(start, dayStartMin);
      const clampedEnd = Math.min(end, dayEndMin);

      if (clampedStart > cursor) {
        const gapEnd = Math.min(clampedStart, dayEndMin);
        const duration = gapEnd - cursor;
        if (duration >= minDuration) {
          freeSlots.push({
            date,
            startTime: minutesToTime(cursor),
            endTime: minutesToTime(gapEnd),
            duration,
          });
        }
      }
      cursor = Math.max(cursor, clampedEnd);
    }

    // Trailing gap after last occupied interval
    if (cursor < dayEndMin) {
      const duration = dayEndMin - cursor;
      if (duration >= minDuration) {
        freeSlots.push({
          date,
          startTime: minutesToTime(cursor),
          endTime: minutesToTime(dayEndMin),
          duration,
        });
      }
    }

    return freeSlots;
  }

  /**
   * Find the next free slot of at least `duration` minutes, searching day by day
   * from `from` to `to`.
   */
  findNextFreeSlot(
    ranges: DateRange[],
    from: Date,
    to: Date,
    duration: number,
    options?: {
      dayStart?: string;
      dayEnd?: string;
    },
  ): FreeSlot | null {
    const fromStr = formatDate(from);
    const toStr = formatDate(to);
    const days = dateRange(fromStr, toStr);

    for (const day of days) {
      const slots = this.findFreeSlots(ranges, day, {
        minDuration: duration,
        dayStart: options?.dayStart,
        dayEnd: options?.dayEnd,
      });
      for (const slot of slots) {
        if (slot.duration >= duration) {
          return slot;
        }
      }
    }

    return null;
  }

  // === Private helpers ===

  /**
   * A slot's end, in minutes from midnight on the day it starts. A duration
   * that passes midnight wins over endTime, which is only a clock time on some
   * later day.
   */
  private slotEndMinutes(slot: TimeSlot): number {
    const startMinutes = timeToMinutes(slot.startTime);
    const durationEnd = startMinutes + (slot.duration ?? 0);
    if (durationEnd >= MINUTES_PER_DAY || !slot.endTime) return durationEnd;
    return timeToMinutes(slot.endTime) + (slot.endDate ? MINUTES_PER_DAY : 0);
  }

  /**
   * Whether `range` is a continuous multi-day timed span (one block from
   * `fromDate@startTime` to `toDate@endTime`) rather than a per-day window.
   * Passing `startMinutes = 0` checks whether the range is unconditionally a
   * continuous span regardless of resolved start time.
   */
  private isContinuousSpan(
    range: DateRange,
    compiled: CompiledRange,
    startMinutes: number = 0,
  ): boolean {
    return (
      !range.everyHour &&
      range.startTime != null &&
      !range.repeatEvery &&
      !compiled.hasRecurrence &&
      !compiled.datesSet &&
      range.fromDate != null &&
      range.toDate != null &&
      range.fromDate !== range.toDate &&
      range.duration != null &&
      startMinutes + range.duration > MINUTES_PER_DAY
    );
  }

  /**
   * Where each event that began before `date` and still runs on it ends, in
   * minutes from midnight on `date`, capped at 24:00. Only a duration can carry
   * an event past midnight; a continuous span already emits a slot per day.
   */
  private carriedEndMinutes(date: string, range: DateRange): number[] {
    const duration = range.duration ?? 0;
    const compiled = this.getCompiledRange(range);
    if (this.isContinuousSpan(range, compiled)) {
      return [];
    }

    const ends: number[] = [];
    const { year, month, day } = parseDate(date);

    for (let back = 1; back <= MAX_CARRY_DAYS; back++) {
      const offset = back * MINUTES_PER_DAY;
      // Even a 23:59 start would have ended by now.
      if (MINUTES_PER_DAY - 1 + duration <= offset) break;

      const startDate = formatDate(new Date(year, month, day - back));
      if (range.fromDate && compareDates(startDate, range.fromDate) < 0) break;
      if (!this.isDateInRange(startDate, range)) continue;

      for (const slot of this.getTimeSlots(startDate, range)) {
        const endMinutes = this.slotEndMinutes(slot) - offset;
        if (endMinutes > 0) ends.push(Math.min(endMinutes, MINUTES_PER_DAY));
      }
    }

    return ends;
  }

  /**
   * Check if dateB is exactly the day after dateA.
   */
  private isNextDay(dateA: string, dateB: string): boolean {
    const { year, month, day } = parseDate(dateA);
    const d = new Date(year, month, day + 1);
    return formatDate(d) === dateB;
  }

  private isDateExcluded(dateStr: string, compiled: CompiledRange): boolean {
    if (compiled.exceptDatesSet?.has(dateStr)) {
      return true;
    }

    if (compiled.exceptBetween) {
      for (const [from, to] of compiled.exceptBetween) {
        if (compareDates(dateStr, from) >= 0 && compareDates(dateStr, to) <= 0) {
          return true;
        }
      }
    }

    return false;
  }

  private isDateInBounds(dateStr: string, range: DateRange): boolean {
    if (range.fromDate && compareDates(dateStr, range.fromDate) < 0) return false;
    if (range.toDate && compareDates(dateStr, range.toDate) > 0) return false;
    return true;
  }

  private getCandidateDays(range: DateRange, fromStr: string, toStr: string): string[] {
    const compiled = this.getCompiledRange(range);

    // Determine the effective window
    let effectiveFrom = fromStr;
    let effectiveTo = toStr;

    if (range.fromDate && compareDates(range.fromDate, effectiveFrom) > 0) {
      effectiveFrom = range.fromDate;
    }
    if (range.toDate && compareDates(range.toDate, effectiveTo) < 0) {
      effectiveTo = range.toDate;
    }

    if (compareDates(effectiveFrom, effectiveTo) > 0) {
      return []; // No overlap between range bounds and query window
    }

    // fixedBetween — return every day within the effective window
    if (compiled.fixedBetween) {
      const allDays = dateRange(effectiveFrom, effectiveTo);
      if (!compiled.exceptDatesSet && !compiled.exceptBetween) {
        return allDays;
      }
      return allDays.filter((day) => !this.isDateExcluded(day, compiled));
    }

    // Explicit dates — filter to the window and drop excluded days
    if (compiled.dates) {
      return compiled.dates.filter(
        (d) =>
          compareDates(d, effectiveFrom) >= 0 &&
          compareDates(d, effectiveTo) <= 0 &&
          !this.isDateExcluded(d, compiled),
      );
    }

    if (!compiled.hasRecurrence) {
      const allDays = dateRange(effectiveFrom, effectiveTo);
      if (!compiled.exceptDatesSet && !compiled.exceptBetween) {
        return allDays;
      }
      return allDays.filter((day) => !this.isDateExcluded(day, compiled));
    }

    let days: string[];
    if (compiled.dateLookup) {
      days = this.generateCandidateDaysByDayOfMonth(effectiveFrom, effectiveTo, compiled);
    } else if (compiled.weekdayLookup) {
      days = this.generateCandidateDaysByWeekday(effectiveFrom, effectiveTo, compiled);
    } else if (compiled.monthLookup) {
      days = this.generateCandidateDaysByMonth(effectiveFrom, effectiveTo, compiled);
    } else {
      days = dateRange(effectiveFrom, effectiveTo).filter(
        (day) => !this.isDateExcluded(day, compiled),
      );
    }

    return compiled.dayInterval === undefined && compiled.weekInterval === undefined
      ? days
      : days.filter((day) => this.matchesIntervals(day, compiled));
  }

  private matchesIntervals(dateStr: string, compiled: CompiledRange): boolean {
    return (
      (compiled.dayInterval === undefined ||
        dayIndex(dateStr, compiled.dayAnchor) % compiled.dayInterval === 0) &&
      (compiled.weekInterval === undefined ||
        weekIndex(dateStr, compiled.weekAnchor) % compiled.weekInterval === 0)
    );
  }

  private hasTimeFields(range: DateRange): boolean {
    return this.getCompiledRange(range).hasTimeFields;
  }

  private generateCandidateDaysByDayOfMonth(
    fromStr: string,
    toStr: string,
    compiled: CompiledRange,
  ): string[] {
    const results: string[] = [];

    this.forEachMonthInRange(fromStr, toStr, (year, month, startDay, endDay) => {
      if (compiled.monthLookup && !compiled.monthLookup[month + 1]) {
        return;
      }

      const maxDay = daysInMonth(year, month);

      for (let day = startDay; day <= endDay; day++) {
        if (!compiled.dateLookup![day] || day > maxDay) {
          continue;
        }

        if (
          compiled.weekdayLookup &&
          !compiled.weekdayLookup[new Date(year, month, day).getDay()]
        ) {
          continue;
        }

        const dateStr = formatDate(new Date(year, month, day));
        if (!this.isDateExcluded(dateStr, compiled)) {
          results.push(dateStr);
        }
      }
    });

    return results;
  }

  private generateCandidateDaysByWeekday(
    fromStr: string,
    toStr: string,
    compiled: CompiledRange,
  ): string[] {
    const results: string[] = [];

    this.forEachMonthInRange(fromStr, toStr, (year, month, startDay, endDay) => {
      if (compiled.monthLookup && !compiled.monthLookup[month + 1]) {
        return;
      }

      const firstWeekday = new Date(year, month, 1).getDay();

      for (let weekday = 0; weekday < 7; weekday++) {
        if (!compiled.weekdayLookup![weekday]) continue;

        let day = 1 + ((weekday - firstWeekday + 7) % 7);
        if (day < startDay) {
          day += Math.ceil((startDay - day) / 7) * 7;
        }

        for (; day <= endDay; day += 7) {
          const dateStr = formatDate(new Date(year, month, day));
          if (!this.isDateExcluded(dateStr, compiled)) {
            results.push(dateStr);
          }
        }
      }
    });

    results.sort(compareDates);
    return results;
  }

  private generateCandidateDaysByMonth(
    fromStr: string,
    toStr: string,
    compiled: CompiledRange,
  ): string[] {
    const results: string[] = [];

    this.forEachMonthInRange(fromStr, toStr, (year, month, startDay, endDay) => {
      if (!compiled.monthLookup![month + 1]) {
        return;
      }

      const monthFrom = formatDate(new Date(year, month, startDay));
      const monthTo = formatDate(new Date(year, month, endDay));
      const days = dateRange(monthFrom, monthTo);

      if (!compiled.exceptDatesSet && !compiled.exceptBetween) {
        results.push(...days);
        return;
      }

      for (const day of days) {
        if (!this.isDateExcluded(day, compiled)) {
          results.push(day);
        }
      }
    });

    return results;
  }

  private forEachMonthInRange(
    fromStr: string,
    toStr: string,
    visit: (year: number, month: number, startDay: number, endDay: number) => void,
  ): void {
    const from = parseDate(fromStr);
    const to = parseDate(toStr);

    let year = from.year;
    let month = from.month;

    while (year < to.year || (year === to.year && month <= to.month)) {
      const startDay = year === from.year && month === from.month ? from.day : 1;
      const endDay = year === to.year && month === to.month ? to.day : daysInMonth(year, month);

      visit(year, month, startDay, endDay);

      month++;
      if (month === 12) {
        month = 0;
        year++;
      }
    }
  }

  private getCompiledRange(range: DateRange): CompiledRange {
    const cached = this.compiledRanges.get(range);
    if (cached) {
      return cached;
    }

    const dayInterval = getActiveDayInterval(range);
    const weekInterval = getActiveWeekInterval(range);

    const compiled: CompiledRange = {
      ...(range.dates && range.dates.length > 0
        ? {
            dates: range.dates,
            datesSet: new Set(range.dates),
          }
        : {}),
      ...(range.exceptDates && range.exceptDates.length > 0
        ? { exceptDatesSet: new Set(range.exceptDates) }
        : {}),
      ...(range.exceptBetween && range.exceptBetween.length > 0
        ? { exceptBetween: range.exceptBetween }
        : {}),
      ...(range.everyWeekday ? { weekdayLookup: buildLookup(7, range.everyWeekday) } : {}),
      ...(range.everyDate ? { dateLookup: buildLookup(32, range.everyDate) } : {}),
      ...(range.everyMonth ? { monthLookup: buildLookup(13, range.everyMonth) } : {}),
      ...(dayInterval !== undefined ? { dayInterval } : {}),
      ...(dayInterval !== undefined && range.dayAnchor !== undefined
        ? { dayAnchor: range.dayAnchor }
        : {}),
      ...(weekInterval !== undefined ? { weekInterval } : {}),
      ...(weekInterval !== undefined && range.weekAnchor !== undefined
        ? { weekAnchor: range.weekAnchor }
        : {}),
      hasRecurrence: !!(
        range.everyWeekday ||
        range.everyDate ||
        range.everyMonth ||
        dayInterval !== undefined ||
        weekInterval !== undefined
      ),
      hasTimeFields: !!(range.everyHour || range.startTime),
      fixedBetween: !!range.fixedBetween,
    };

    this.compiledRanges.set(range, compiled);
    return compiled;
  }

  /**
   * Resolve a time in the range's timezone to the user's timezone.
   * Returns null if the time doesn't exist (DST spring-forward gap).
   * Returns the time unchanged if the range has no timezone (floating).
   */
  private resolveTime(dateStr: string, time: string, timezone?: string | null): string | null {
    if (!timezone) {
      return time; // Floating — no conversion
    }
    return convertTime(dateStr, time, timezone, this.userTimezone);
  }
}
