/**
 * Internal time/date utilities for daywatch-cal.
 * Uses Intl.DateTimeFormat for timezone conversion — no external dependencies.
 */

const TWO_DIGITS = Array.from({ length: 100 }, (_, index) => String(index).padStart(2, '0'));
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const dateTimePartsFormatterCache = new Map<string, Intl.DateTimeFormat>();
const zonedDateTimePartsCache = new Map<string, ZonedDateTimeParts>();
const timezoneOffsetCache = new Map<string, number>();
const timeConversionCache = new Map<string, string | null>();

interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function parseTwoDigits(value: string, start: number): number {
  return (value.charCodeAt(start) - 48) * 10 + (value.charCodeAt(start + 1) - 48);
}

function getDateTimePartsFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = dateTimePartsFormatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    dateTimePartsFormatterCache.set(timezone, formatter);
  }
  return formatter;
}

function getZonedDateTimeParts(date: Date, timezone: string): ZonedDateTimeParts {
  const cacheKey = `${timezone}|${date.getTime()}`;
  const cached = zonedDateTimePartsCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of getDateTimePartsFormatter(timezone).formatToParts(date)) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value);
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
    }
  }

  const parts = { year, month, day, hour, minute, second };
  zonedDateTimePartsCache.set(cacheKey, parts);
  return parts;
}

/** Parse "HH:mm" into { hour, minute } */
export function parseTime(time: string): { hour: number; minute: number } {
  return {
    hour: parseTwoDigits(time, 0),
    minute: parseTwoDigits(time, 3),
  };
}

/** Format { hour, minute } into "HH:mm" */
export function formatTime(hour: number, minute: number): string {
  return `${TWO_DIGITS[hour] ?? String(hour).padStart(2, '0')}:${TWO_DIGITS[minute] ?? String(minute).padStart(2, '0')}`;
}

/** Convert minutes since midnight to "HH:mm" */
export function minutesToTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return formatTime(h, m);
}

/** Convert "HH:mm" to minutes since midnight */
export function timeToMinutes(time: string): number {
  return parseTwoDigits(time, 0) * 60 + parseTwoDigits(time, 3);
}

export interface AddMinutesResult {
  date: string;
  time: string;
}

export function addMinutes(date: string, time: string, minutes: number): AddMinutesResult {
  const { year, month, day } = parseDate(date);
  const { hour, minute } = parseTime(time);
  const next = new Date(year, month, day, hour, minute);
  next.setMinutes(next.getMinutes() + minutes);

  return {
    date: formatDate(next),
    time: formatTime(next.getHours(), next.getMinutes()),
  };
}

/** Parse "YYYY-MM-DD" into { year, month, day } */
export function parseDate(date: string): {
  year: number;
  month: number;
  day: number;
} {
  const year =
    (date.charCodeAt(0) - 48) * 1000 +
    (date.charCodeAt(1) - 48) * 100 +
    (date.charCodeAt(2) - 48) * 10 +
    (date.charCodeAt(3) - 48);
  return {
    year,
    month: parseTwoDigits(date, 5) - 1,
    day: parseTwoDigits(date, 8),
  };
}

/** Format a Date to "YYYY-MM-DD" */
export function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = TWO_DIGITS[date.getMonth() + 1];
  const d = TWO_DIGITS[date.getDate()];
  return `${y}-${m}-${d}`;
}

/** Get the day of week (0=Sunday) for a "YYYY-MM-DD" string */
export function getDayOfWeek(dateStr: string): number {
  const { year, month, day } = parseDate(dateStr);
  return new Date(year, month, day).getDay();
}

/** Signed calendar days since `anchor` (default 1970-01-01), using UTC date-only strings. */
export function dayIndex(date: string, anchor?: string): number {
  return (Date.parse(date) - (anchor === undefined ? 0 : Date.parse(anchor))) / MS_PER_DAY;
}

const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;
const EPOCH_WEEK_MONDAY = Date.parse('1969-12-29');

function epochWeekIndex(date: string): number {
  // ISO date-only strings parse at midnight UTC, independent of local DST.
  return Math.floor((Date.parse(date) - EPOCH_WEEK_MONDAY) / MS_PER_WEEK);
}

/**
 * Signed Monday-aligned week index for a "YYYY-MM-DD" date. Week 0 is the week
 * containing `anchor` (default 1969-12-29), aligned to its Monday; dates in
 * earlier weeks are negative.
 */
export function weekIndex(date: string, anchor?: string): number {
  return epochWeekIndex(date) - (anchor === undefined ? 0 : epochWeekIndex(anchor));
}

/** Get the number of days in a given month (0-indexed month) */
export function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/** Compare two "YYYY-MM-DD" strings. Returns -1, 0, or 1. */
export function compareDates(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Generate all dates (as "YYYY-MM-DD") between from and to, inclusive. */
export function dateRange(from: string, to: string): string[] {
  const dates: string[] = [];
  const { year: fy, month: fm, day: fd } = parseDate(from);
  const { year: ty, month: tm, day: td } = parseDate(to);
  const start = new Date(fy, fm, fd);
  const end = new Date(ty, tm, td);

  const current = new Date(start);
  while (current <= end) {
    dates.push(formatDate(current));
    current.setDate(current.getDate() + 1);
  }

  return dates;
}

/** Get today's date as "YYYY-MM-DD" in a given timezone (or local if not specified). */
export function getToday(timezone?: string): string {
  if (timezone) {
    return formatDateInTimezone(new Date(), timezone);
  }
  return formatDate(new Date());
}

/**
 * Format a Date as "YYYY-MM-DD" in a specific timezone using Intl.DateTimeFormat.
 */
export function formatDateInTimezone(date: Date, timezone: string): string {
  const parts = getZonedDateTimeParts(date, timezone);
  return `${parts.year}-${TWO_DIGITS[parts.month]}-${TWO_DIGITS[parts.day]}`;
}

/**
 * Get the hour and minute of a Date in a specific timezone.
 */
export function getTimeInTimezone(date: Date, timezone: string): { hour: number; minute: number } {
  const parts = getZonedDateTimeParts(date, timezone);
  return { hour: parts.hour, minute: parts.minute };
}

const MINUTES_PER_DAY = 24 * 60;

export interface DayMinutes {
  /** Start minute from midnight on the target day (0..1440). */
  startMinutes: number;
  /** End minute from midnight on the target day (0..1440), always >= startMinutes. */
  endMinutes: number;
}

function wallDateAndMinutes(instant: Date, timezone?: string): { date: string; minutes: number } {
  if (timezone) {
    const parts = getZonedDateTimeParts(instant, timezone);
    return {
      date: `${parts.year}-${TWO_DIGITS[parts.month]}-${TWO_DIGITS[parts.day]}`,
      minutes: parts.hour * 60 + parts.minute,
    };
  }
  return {
    date: formatDate(instant),
    minutes: instant.getHours() * 60 + instant.getMinutes(),
  };
}

/**
 * Compute an interval's start and end minutes on a calendar day (`YYYY-MM-DD`).
 *
 * Clips multi-day intervals to `[0, 1440]` on `date` and returns `null` when
 * the interval does not overlap `date` (including an earlier-day interval that
 * ends at the exact start of `date`). Coordinates lie on a 24-hour wall-clock
 * axis: when wall-clock `end > start`, wall endpoints are preserved so events
 * align with their clock ticks and back-to-back events after a DST transition
 * do not falsely overlap. Only when an autumn fold makes wall-clock
 * `endMinutes <= startMinutes` while `end > start` does it fall back to
 * elapsed minutes from `startMinutes`. Across a spring-forward jump, it keeps
 * the wall-clock span on the 24-hour axis.
 *
 * When `timezone` is omitted, reads local wall time via `Date`.
 */
export function getDayMinutes(
  start: Date,
  end: Date | null,
  date: string,
  timezone?: string,
  defaultDurationMinutes: number = 30,
): DayMinutes | null {
  const startWall = wallDateAndMinutes(start, timezone);
  if (startWall.date > date) return null;

  if (end === null) {
    if (startWall.date !== date) return null;
    const startMinutes = startWall.minutes;
    const endMinutes = Math.min(
      MINUTES_PER_DAY,
      startMinutes + Math.max(0, defaultDurationMinutes),
    );
    return { startMinutes, endMinutes };
  }

  if (end.getTime() < start.getTime()) {
    return startWall.date === date
      ? { startMinutes: startWall.minutes, endMinutes: startWall.minutes }
      : null;
  }

  const endWall = wallDateAndMinutes(end, timezone);
  if (endWall.date < date) return null;

  const startMinutes = startWall.date < date ? 0 : startWall.minutes;
  let endMinutes: number;

  if (endWall.date > date) {
    endMinutes = MINUTES_PER_DAY;
  } else if (startWall.date < date) {
    const prevWall = wallDateAndMinutes(new Date(end.getTime() - 1), timezone);
    // An earlier-day interval ending at the start boundary of `date` belongs
    // only to the previous day (covers 00:00 and midnight DST transitions).
    if (prevWall.date < date) {
      return null;
    }
    // Second 00:00 after a midnight fall-back fold covers the repeated hour.
    endMinutes =
      endWall.minutes === 0 && prevWall.minutes > 0
        ? Math.min(MINUTES_PER_DAY, prevWall.minutes + 1)
        : endWall.minutes;
  } else {
    endMinutes = endWall.minutes;
    if (endMinutes <= startMinutes && end.getTime() > start.getTime()) {
      const elapsed = Math.round((end.getTime() - start.getTime()) / 60_000);
      endMinutes = Math.min(MINUTES_PER_DAY, startMinutes + elapsed);
    } else if (endMinutes < startMinutes) {
      endMinutes = startMinutes;
    }
  }

  return { startMinutes, endMinutes };
}

/**
 * Convert a time from one timezone to another on a given date.
 * Returns the converted time as "HH:mm", or null if the time doesn't exist
 * (e.g., spring-forward DST gap).
 */
export function convertTime(
  dateStr: string,
  time: string,
  fromTimezone: string,
  toTimezone: string,
): string | null {
  const cacheKey = `${dateStr}|${time}|${fromTimezone}|${toTimezone}`;
  if (timeConversionCache.has(cacheKey)) {
    return timeConversionCache.get(cacheKey)!;
  }

  const { year, month, day } = parseDate(dateStr);
  const { hour, minute } = parseTime(time);

  const actualUtc = wallTimeToUtcInstant(year, month, day, hour, minute, fromTimezone);
  if (actualUtc === null) {
    timeConversionCache.set(cacheKey, null);
    return null; // Time doesn't exist in source timezone (DST gap)
  }

  const targetTime = getTimeInTimezone(actualUtc, toTimezone);
  const converted = formatTime(targetTime.hour, targetTime.minute);
  timeConversionCache.set(cacheKey, converted);
  return converted;
}

/**
 * Get the UTC offset of a timezone in minutes at a given instant.
 * Positive means behind UTC (e.g., UTC-5 returns 300).
 */
function getTimezoneOffset(date: Date, timezone: string): number {
  const cacheKey = `${timezone}|${date.getTime()}`;
  const cached = timezoneOffsetCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const parts = getZonedDateTimeParts(date, timezone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const offset = Math.round((date.getTime() - asUtc) / 60000);
  timezoneOffsetCache.set(cacheKey, offset);
  return offset;
}

/**
 * Turn a wall time in a timezone into its UTC instant. Returns null when a
 * clock change skips the wall time. A repeated wall time resolves to its
 * earlier instant.
 */
function wallTimeToUtcInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date | null {
  const wallAsUtcMs = Date.UTC(year, month, day, hour, minute);
  const beforeOffset = getTimezoneOffset(new Date(wallAsUtcMs - MS_PER_DAY), timezone);
  const afterOffset = getTimezoneOffset(new Date(wallAsUtcMs + MS_PER_DAY), timezone);
  const offsets = beforeOffset === afterOffset ? [beforeOffset] : [beforeOffset, afterOffset];

  let earliest: Date | null = null;
  for (const offset of offsets) {
    const candidate = new Date(wallAsUtcMs + offset * 60000);
    const parts = getZonedDateTimeParts(candidate, timezone);
    if (
      parts.year !== year ||
      parts.month !== month + 1 ||
      parts.day !== day ||
      parts.hour !== hour ||
      parts.minute !== minute
    ) {
      continue;
    }

    if (earliest === null || candidate.getTime() < earliest.getTime()) {
      earliest = candidate;
    }
  }

  return earliest;
}

/**
 * Build a Date object from a date string and time string in a given timezone.
 * If timezone is null/undefined (floating), uses local time.
 */
export function buildDate(dateStr: string, time: string | null, timezone?: string | null): Date {
  const { year, month, day } = parseDate(dateStr);

  if (!time) {
    return new Date(year, month, day);
  }

  const { hour, minute } = parseTime(time);

  if (!timezone) {
    // Floating — local time
    return new Date(year, month, day, hour, minute);
  }

  const instant = wallTimeToUtcInstant(year, month, day, hour, minute, timezone);
  if (instant !== null) {
    return instant;
  }

  // A clock change skips this wall time, so no instant matches it. Return the
  // wall time treated as UTC, shifted by the zone's offset at that UTC instant.
  const wallAsUtcMs = Date.UTC(year, month, day, hour, minute);
  const offset = getTimezoneOffset(new Date(wallAsUtcMs), timezone);
  return new Date(wallAsUtcMs + offset * 60000);
}
