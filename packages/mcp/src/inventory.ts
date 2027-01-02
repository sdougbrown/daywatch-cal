import {
  formatDate,
  getActiveDayInterval,
  getActiveWeekInterval,
  isFreeRange,
  parseDate,
  type DateRange,
  type RangeEvaluator,
} from '@daywatch/cal';
import { buildDayDetailModel } from '@daywatch/cal-models';

import { isValidIsoDate } from './dispatch.js';
import type { CalendarSession } from './state.js';

export interface AttendeeInfo {
  email: string;
  name?: string;
  role?: string;
  status?: string;
}

export interface OrganizerInfo {
  email: string;
  name?: string;
}

export interface ListRangeRow {
  calendar_id: string;
  range_id: string;
  label: string;
  series_id?: string;
  from_date?: string;
  to_date?: string | null;
  unbounded?: boolean;
  recurrence_summary?: string;
  start_time?: string;
  end_time?: string;
  all_day: boolean;
  timezone?: string | null;
  occurrence_count?: number;
  first_occurrence?: string;
  last_occurrence?: string;
  location?: string;
  status?: string;
  transparent?: boolean;
  has_attendees?: boolean;
  organizer_email?: string;
}

export interface ListRangeEntry {
  row: ListRangeRow;
  ranges: DateRange[];
  isPattern: boolean;
}

export interface DayDetailTimeSlot {
  start_time: string;
  end_time: string | null;
  end_date?: string;
  duration: number | null;
  range_id: string;
  label: string;
}

export interface DayDetailAllDayRange {
  range_id: string;
  label: string;
  is_start: boolean;
  is_end: boolean;
  is_continuation: boolean;
  display_type?: string;
}

export interface SharedEventRow {
  id: string;
  label: string;
  start_time?: string;
  end_time?: string;
  recurrence_summary?: string;
  found_in_calendars: string[];
  attendees?: AttendeeInfo[];
  organizer?: OrganizerInfo;
}

export type OccurrenceUnit = 'events' | 'days';

export const MAX_COUNT_WINDOW_DAYS = 731;
export const MAX_LABEL_MATCH_LENGTH = 256;

export function parseDateArgument(value: string): Date {
  if (!isValidIsoDate(value)) {
    throw new Error(`Invalid ISO date "${value}". Expected YYYY-MM-DD.`);
  }
  const { year, month, day } = parseDate(value);
  return new Date(year, month, day);
}

export function shiftDay(dateStr: string, delta: number): string {
  const next = parseDateArgument(dateStr);
  next.setDate(next.getDate() + delta);
  return formatDate(next);
}

export function dayDiff(fromStr: string, toStr: string): number {
  const fromUtc = Date.parse(`${fromStr}T00:00:00Z`);
  const toUtc = Date.parse(`${toStr}T00:00:00Z`);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

export function collectUniqueLabels(
  ranges: DateRange[],
  limit: number,
): { labels: string[]; hasMore: boolean } {
  const labels = [...new Set(ranges.map((range) => range.label))];
  return {
    labels: labels.slice(0, limit),
    hasMore: labels.length > limit,
  };
}

export function getRangeDateWindow(range: DateRange): { from: string; to: string } | undefined {
  if (range.dates?.length) {
    const sortedDates = [...range.dates].sort();
    return {
      from: sortedDates[0],
      to: sortedDates[sortedDates.length - 1],
    };
  }

  const dates = [range.fromDate, range.toDate]
    .filter((value): value is string => Boolean(value))
    .sort();
  if (dates.length > 0) {
    return {
      from: dates[0],
      to: dates[dates.length - 1],
    };
  }

  return undefined;
}

function getMetadataRecord(range: DateRange): Record<string, unknown> | undefined {
  if (!range.metadata || typeof range.metadata !== 'object' || Array.isArray(range.metadata)) {
    return undefined;
  }
  return range.metadata;
}

function readAttendees(value: unknown): AttendeeInfo[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const attendees = value.flatMap((item): AttendeeInfo[] => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return [];
    }

    const record = item as Record<string, unknown>;
    if (typeof record.email !== 'string' || record.email.trim() === '') {
      return [];
    }

    return [
      {
        email: record.email,
        ...(typeof record.name === 'string' && record.name.trim() !== ''
          ? { name: record.name }
          : {}),
        ...(typeof record.role === 'string' && record.role.trim() !== ''
          ? { role: record.role }
          : {}),
        ...(typeof record.status === 'string' && record.status.trim() !== ''
          ? { status: record.status }
          : {}),
      },
    ];
  });

  return attendees.length > 0 ? attendees : undefined;
}

function readOrganizer(value: unknown): OrganizerInfo | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  if (typeof record.email !== 'string' || record.email.trim() === '') {
    return undefined;
  }

  return {
    email: record.email,
    ...(typeof record.name === 'string' && record.name.trim() !== '' ? { name: record.name } : {}),
  };
}

function getRangeAttendees(range: DateRange): AttendeeInfo[] | undefined {
  return readAttendees(getMetadataRecord(range)?.attendees);
}

function getRangeOrganizer(range: DateRange): OrganizerInfo | undefined {
  return readOrganizer(getMetadataRecord(range)?.organizer);
}

function mergeAttendees(ranges: DateRange[]): AttendeeInfo[] | undefined {
  const attendeesByEmail = new Map<string, AttendeeInfo>();

  for (const range of ranges) {
    for (const attendee of getRangeAttendees(range) ?? []) {
      if (!attendeesByEmail.has(attendee.email)) {
        attendeesByEmail.set(attendee.email, attendee);
      }
    }
  }

  const attendees = [...attendeesByEmail.values()];
  return attendees.length > 0 ? attendees : undefined;
}

function getFirstOrganizer(ranges: DateRange[]): OrganizerInfo | undefined {
  for (const range of ranges) {
    const organizer = getRangeOrganizer(range);
    if (organizer) {
      return organizer;
    }
  }

  return undefined;
}

export function buildRecurrenceSummary(range: DateRange): string | undefined {
  const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekdays = range.everyWeekday?.length
    ? range.everyWeekday.map((day) => weekdayLabels[day] ?? String(day)).join(', ')
    : undefined;
  const dayInterval = getActiveDayInterval(range);
  const weekInterval = getActiveWeekInterval(range);

  if (dayInterval !== undefined || weekInterval !== undefined) {
    const intervals: string[] = [];
    if (dayInterval !== undefined) intervals.push(`every ${dayInterval} days`);
    if (weekInterval !== undefined) intervals.push(`every ${weekInterval} weeks`);
    const intervalLabel = intervals.join(' and ');

    if (weekdays) {
      return `${intervalLabel} on ${weekdays}`;
    }
    if (range.everyDate?.length) {
      return `${intervalLabel} on days ${range.everyDate.join(', ')}`;
    }
    if (range.everyMonth?.length) {
      return `${intervalLabel} in months ${range.everyMonth.join(', ')}`;
    }
    return intervalLabel;
  }

  if (weekdays) {
    return `weekly on ${weekdays}`;
  }
  if (range.everyDate?.length) {
    return `monthly on ${range.everyDate.join(', ')}`;
  }
  if (range.everyMonth?.length) {
    return `yearly in months ${range.everyMonth.join(', ')}`;
  }

  return undefined;
}

export function rangeOverlapsDateFilter(range: DateRange, from?: string, to?: string): boolean {
  if (!from && !to) {
    return true;
  }

  if (range.dates?.length) {
    return range.dates.some(
      (date) => (from === undefined || date >= from) && (to === undefined || date <= to),
    );
  }

  if (from !== undefined && range.toDate && range.toDate < from) {
    return false;
  }

  if (to !== undefined && range.fromDate && range.fromDate > to) {
    return false;
  }

  return true;
}

export function hasRecurrencePattern(range: DateRange): boolean {
  return Boolean(
    range.everyWeekday?.length ||
    range.everyDate?.length ||
    range.everyMonth?.length ||
    range.everyHour?.length ||
    getActiveDayInterval(range) !== undefined ||
    getActiveWeekInterval(range) !== undefined,
  );
}

function getSeriesId(range: DateRange): string | undefined {
  const metadata = getMetadataRecord(range);
  const seriesId = metadata?.recurringEventId ?? metadata?.seriesMasterId;
  return typeof seriesId === 'string' && seriesId !== '' ? seriesId : undefined;
}

function countByUnit(occurrenceDates: string[], unit: OccurrenceUnit): number {
  return unit === 'days' ? new Set(occurrenceDates).size : occurrenceDates.length;
}

function buildListRangeRow(calendarId: string, range: DateRange, isPattern: boolean): ListRangeRow {
  const window = getRangeDateWindow(range);
  const unbounded = isPattern && !range.toDate && !range.dates?.length;
  const recurrenceSummary = buildRecurrenceSummary(range);
  const metadata = getMetadataRecord(range);
  const attendees = getRangeAttendees(range);
  const organizer = getRangeOrganizer(range);

  return {
    calendar_id: calendarId,
    range_id: range.id,
    label: range.label,
    ...(window?.from ? { from_date: window.from } : {}),
    ...(unbounded ? { to_date: null, unbounded: true } : window?.to ? { to_date: window.to } : {}),
    ...(recurrenceSummary ? { recurrence_summary: recurrenceSummary } : {}),
    ...(range.startTime ? { start_time: range.startTime } : {}),
    ...(range.endTime ? { end_time: range.endTime } : {}),
    all_day: !range.startTime && !range.everyHour?.length,
    ...(range.timezone !== undefined ? { timezone: range.timezone } : {}),
    ...(range.dates?.length
      ? { occurrence_count: range.dates.length }
      : isPattern
        ? {}
        : { occurrence_count: 1 }),
    ...(typeof metadata?.location === 'string' ? { location: metadata.location } : {}),
    ...(typeof metadata?.status === 'string' ? { status: metadata.status } : {}),
    ...(isFreeRange(range) ? { transparent: true } : {}),
    ...(attendees ? { has_attendees: true } : {}),
    ...(organizer ? { organizer_email: organizer.email } : {}),
  };
}

function buildSeriesGroupEntry(
  calendarId: string,
  seriesId: string,
  instances: DateRange[],
  unit: OccurrenceUnit,
): ListRangeEntry {
  const sorted = [...instances].sort((left, right) =>
    (getRangeDateWindow(left)?.from ?? '').localeCompare(getRangeDateWindow(right)?.from ?? ''),
  );
  const representative = sorted[0];
  const fromDates = sorted
    .map((range) => getRangeDateWindow(range)?.from)
    .filter((value): value is string => Boolean(value));
  const toDates = sorted
    .map((range) => getRangeDateWindow(range)?.to)
    .filter((value): value is string => Boolean(value))
    .sort();

  return {
    row: {
      ...buildListRangeRow(calendarId, representative, hasRecurrencePattern(representative)),
      series_id: seriesId,
      ...(fromDates.length > 0 ? { from_date: fromDates[0] } : {}),
      ...(toDates.length > 0 ? { to_date: toDates[toDates.length - 1] } : {}),
      occurrence_count: unit === 'days' ? countByUnit(fromDates, 'days') : sorted.length,
    },
    ranges: sorted,
    isPattern: false,
  };
}

export function buildListRangeEntries(
  session: CalendarSession,
  calendarIds: string[],
  options: { labelRegex?: RegExp; groupBy: 'series' | 'none'; unit: OccurrenceUnit },
): ListRangeEntry[] {
  const entries: ListRangeEntry[] = [];

  for (const calendarId of calendarIds) {
    const calendar = session.calendars.get(calendarId)!;
    const labelRegex = options.labelRegex;
    const matching = labelRegex
      ? calendar.ranges.filter((range) => labelRegex.test(range.label))
      : calendar.ranges;

    const seriesGroups = new Map<string, DateRange[]>();

    for (const range of matching) {
      const seriesId = options.groupBy === 'series' ? getSeriesId(range) : undefined;
      if (!seriesId) {
        const isPattern = hasRecurrencePattern(range);
        entries.push({
          row: buildListRangeRow(calendarId, range, isPattern),
          ranges: [range],
          isPattern,
        });
        continue;
      }

      const group = seriesGroups.get(seriesId);
      if (group) {
        group.push(range);
      } else {
        seriesGroups.set(seriesId, [range]);
      }
    }

    for (const [seriesId, instances] of seriesGroups) {
      entries.push(buildSeriesGroupEntry(calendarId, seriesId, instances, options.unit));
    }
  }

  return entries;
}

export function annotateOccurrences(
  evaluator: RangeEvaluator,
  entry: ListRangeEntry,
  from: string,
  to: string,
  unit: OccurrenceUnit,
): ListRangeRow {
  const withOccurrenceDates = (occurrenceDates: string[]): ListRangeRow => ({
    ...entry.row,
    occurrence_count: countByUnit(occurrenceDates, unit),
    ...(occurrenceDates.length > 0
      ? {
          first_occurrence: occurrenceDates[0],
          last_occurrence: occurrenceDates[occurrenceDates.length - 1],
        }
      : {}),
  });

  if (entry.row.series_id) {
    const overlapping = entry.ranges.filter((range) => rangeOverlapsDateFilter(range, from, to));
    return withOccurrenceDates(
      overlapping
        .map((range) => getRangeDateWindow(range)?.from)
        .filter((value): value is string => Boolean(value))
        .sort(),
    );
  }

  const range = entry.ranges[0];

  if (range.dates?.length) {
    return withOccurrenceDates(range.dates.filter((date) => date >= from && date <= to).sort());
  }

  if (entry.isPattern) {
    const occurrences = evaluator.expand(range, parseDateArgument(from), parseDateArgument(to));
    return withOccurrenceDates(occurrences.map((occurrence) => occurrence.date).sort());
  }

  const window = getRangeDateWindow(range);
  return withOccurrenceDates(
    window && rangeOverlapsDateFilter(range, from, to) ? [window.from] : [],
  );
}

export function buildDayDetail(
  evaluator: RangeEvaluator,
  ranges: DateRange[],
  date: string,
): { time_slots: DayDetailTimeSlot[]; all_day_ranges: DayDetailAllDayRange[] } {
  const model = buildDayDetailModel(date, ranges, evaluator);

  return {
    time_slots: model.timeSlots.map((slot) => ({
      start_time: slot.startTime,
      end_time: slot.endTime,
      ...(slot.endDate !== undefined ? { end_date: slot.endDate } : {}),
      duration: slot.duration,
      range_id: slot.rangeId,
      label: slot.label,
    })),
    all_day_ranges: model.allDayRanges.map((info) => ({
      range_id: info.rangeId,
      label: info.label,
      is_start: info.isStart,
      is_end: info.isEnd,
      is_continuation: info.isContinuation,
      ...(info.displayType !== undefined ? { display_type: info.displayType } : {}),
    })),
  };
}

export function buildSharedEvents(
  session: CalendarSession,
  calendarIds: string[],
  from?: string,
  to?: string,
): SharedEventRow[] {
  const sharedEvents: SharedEventRow[] = [];

  for (const [id, entries] of session.groupRangesByIdAcrossCalendars(calendarIds)) {
    const filteredEntries = entries.filter((entry) =>
      rangeOverlapsDateFilter(entry.range, from, to),
    );
    const distinctCalendars = [...new Set(filteredEntries.map((entry) => entry.calendarId))].sort();

    if (distinctCalendars.length < 2) {
      continue;
    }

    const representative = filteredEntries[0].range;
    const ranges = filteredEntries.map((entry) => entry.range);
    const attendees = mergeAttendees(ranges);
    const organizer = getFirstOrganizer(ranges);
    const recurrenceSummary = buildRecurrenceSummary(representative);

    sharedEvents.push({
      id,
      label: representative.label,
      ...(representative.startTime ? { start_time: representative.startTime } : {}),
      ...(representative.endTime ? { end_time: representative.endTime } : {}),
      ...(recurrenceSummary ? { recurrence_summary: recurrenceSummary } : {}),
      found_in_calendars: distinctCalendars,
      ...(attendees ? { attendees } : {}),
      ...(organizer ? { organizer } : {}),
    });
  }

  sharedEvents.sort(
    (left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id),
  );

  return sharedEvents;
}
