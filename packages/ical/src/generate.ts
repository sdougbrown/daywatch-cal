import {
  dayIndex,
  getActiveDayInterval,
  getActiveWeekInterval,
  getDayOfWeek,
  isFreeRange,
  weekIndex,
  type DateRange,
} from '@daywatch/cal';
import ICAL from 'ical.js';

import { DEFAULT_PRODID } from './constants.js';
import { buildRRuleFromDateRange, getWeeklyWeekdays } from './rrule-mapping.js';

interface GenerateOptions {
  calendarName?: string;
}

function parseDate(date: string): { year: number; month: number; day: number } {
  const [year, month, day] = date.split('-').map(Number);
  return { year, month, day };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDateParts(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function formatDate(date: Date): string {
  return formatDateParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function addDays(date: string, offset: number): string {
  const { year, month, day } = parseDate(date);
  const next = new Date(Date.UTC(year, month - 1, day));
  next.setUTCDate(next.getUTCDate() + offset);
  return formatDate(next);
}

function dateRange(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let current = from; current <= to; current = addDays(current, 1)) {
    dates.push(current);
  }
  return dates;
}

function formatTime(date: Date): string {
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function addMinutesUTC(
  date: string,
  time: string,
  minutes: number,
): { date: string; time: string } {
  const { year, month, day } = parseDate(date);
  const [hour, minute] = time.split(':').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day, hour, minute));
  next.setUTCMinutes(next.getUTCMinutes() + minutes);
  return { date: formatDate(next), time: formatTime(next) };
}

function hasRecurrence(range: DateRange): boolean {
  return Boolean(
    range.everyWeekday?.length ||
    range.everyDate?.length ||
    range.everyMonth?.length ||
    getActiveDayInterval(range) !== undefined ||
    getActiveWeekInterval(range) !== undefined,
  );
}

function shouldExportRRule(range: DateRange): boolean {
  if (range.fixedBetween) {
    return Boolean(range.startTime || range.exceptDates?.length || range.exceptBetween?.length);
  }

  return hasRecurrence(range);
}

type IntervalAnchor =
  | { kind: 'not-applicable' }
  | { kind: 'resolved'; date: string }
  | { kind: 'unsupported'; reason: string };

function mondayOffset(date: string): number {
  return (getDayOfWeek(date) + 6) % 7;
}

function stepsToNextMultiple(index: number, interval: number): number {
  const remainder = -index % interval;
  return remainder < 0 ? remainder + interval : remainder;
}

function firstMatchingWeekday(
  fromDate: string,
  weekdays: ReadonlySet<number>,
  everyWeeks: number,
  weekAnchor: string | undefined,
): string | null {
  const startOffset = mondayOffset(fromDate);
  const monday = addDays(fromDate, -startOffset);
  let weeksAhead = stepsToNextMultiple(weekIndex(fromDate, weekAnchor), everyWeeks);

  // Scan the rest of fromDate's week when it is active, then the next active
  // week, which always contains every selected weekday.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let offset = weeksAhead === 0 ? startOffset : 0; offset < 7; offset += 1) {
      const date = addDays(monday, weeksAhead * 7 + offset);
      if (weekdays.has(getDayOfWeek(date))) {
        return date;
      }
    }

    if (weeksAhead !== 0) {
      break;
    }

    weeksAhead = everyWeeks;
  }

  return null;
}

/**
 * RFC 5545 takes the interval phase from DTSTART, not from a separate anchor.
 * Start on the first in-phase date and apply exclusions separately via EXDATE.
 */
function resolveIntervalAnchor(range: DateRange): IntervalAnchor {
  const everyDays = getActiveDayInterval(range);
  const everyWeeks = getActiveWeekInterval(range);
  const interval = everyDays ?? everyWeeks;
  if (interval === undefined) {
    return { kind: 'not-applicable' };
  }

  const frequency = everyDays !== undefined ? 'daily' : 'weekly';
  if (
    everyDays !== undefined &&
    (everyWeeks !== undefined || range.everyWeekday || range.everyDate || range.everyMonth)
  ) {
    return {
      kind: 'unsupported',
      reason:
        'daily interval export does not support everyWeeks, everyWeekday, everyDate or everyMonth',
    };
  }

  if (range.everyDate?.length) {
    return { kind: 'unsupported', reason: 'FREQ=WEEKLY cannot carry everyDate' };
  }

  if (range.everyMonth?.length) {
    return { kind: 'unsupported', reason: 'weekly interval export does not support everyMonth' };
  }

  if (range.everyHour?.length || range.repeatEvery) {
    return {
      kind: 'unsupported',
      reason: `${frequency} interval export does not support sub-day recurrence`,
    };
  }

  if (!range.fromDate) {
    return { kind: 'unsupported', reason: `${frequency} interval export requires fromDate` };
  }

  const date =
    everyWeeks !== undefined
      ? firstMatchingWeekday(
          range.fromDate,
          new Set(getWeeklyWeekdays(range)),
          everyWeeks,
          range.weekAnchor,
        )
      : addDays(
          range.fromDate,
          stepsToNextMultiple(dayIndex(range.fromDate, range.dayAnchor), interval),
        );
  if (!date || date.length !== 10 || (range.toDate && date > range.toDate)) {
    return { kind: 'unsupported', reason: 'no matching date inside the range bounds' };
  }

  return { kind: 'resolved', date };
}

function getAnchorDate(range: DateRange): string | null {
  if (range.dates?.length === 1) {
    return range.dates[0];
  }

  if (range.dates?.length && range.dates.length > 1) {
    console.warn(
      `Skipping DateRange ${range.id}: multiple explicit dates are not supported for export`,
    );
    return null;
  }

  return range.fromDate ?? null;
}

function createTime(
  date: string,
  time: string | null,
  timezone?: string | null,
): InstanceType<typeof ICAL.Time> {
  const { year, month, day } = parseDate(date);

  if (!time) {
    return ICAL.Time.fromData({ year, month, day, isDate: true });
  }

  const [hour, minute] = time.split(':').map(Number);
  const zone = timezone === 'UTC' ? ICAL.Timezone.utcTimezone : undefined;

  return ICAL.Time.fromData(
    {
      year,
      month,
      day,
      hour,
      minute,
      second: 0,
      isDate: false,
    },
    zone,
  );
}

function createDateProperty(
  name: string,
  date: string,
  time: string | null,
  timezone?: string | null,
): InstanceType<typeof ICAL.Property> {
  const property = new ICAL.Property(name);
  if (!time) {
    property.resetType('date');
  }

  property.setValue(createTime(date, time, timezone));

  if (time && timezone && timezone !== 'UTC') {
    property.setParameter('tzid', timezone);
  }

  return property;
}

function addEventEnd(
  component: InstanceType<typeof ICAL.Component>,
  range: DateRange,
  anchorDate: string,
  recurrence: boolean,
): void {
  if (!range.startTime) {
    if (!recurrence && range.fromDate && range.toDate) {
      component.addProperty(createDateProperty('dtend', addDays(range.toDate, 1), null));
    }
    return;
  }

  if (recurrence || (range.dates?.length === 1 && !range.fromDate && !range.toDate)) {
    if (range.endTime) {
      component.addProperty(createDateProperty('dtend', anchorDate, range.endTime, range.timezone));
      return;
    }

    if (range.duration) {
      const end = addMinutesUTC(anchorDate, range.startTime, range.duration);
      component.addProperty(createDateProperty('dtend', end.date, end.time, range.timezone));
    }
    return;
  }

  if (range.toDate) {
    if (range.endTime) {
      component.addProperty(
        createDateProperty('dtend', range.toDate, range.endTime, range.timezone),
      );
      return;
    }

    if (range.duration) {
      const end = addMinutesUTC(range.toDate, range.startTime, range.duration);
      component.addProperty(createDateProperty('dtend', end.date, end.time, range.timezone));
    }
  }
}

function addExceptDates(component: InstanceType<typeof ICAL.Component>, range: DateRange): void {
  const excludedDates = new Set(range.exceptDates ?? []);
  for (const [from, to] of range.exceptBetween ?? []) {
    for (const date of dateRange(from, to)) {
      excludedDates.add(date);
    }
  }

  if (excludedDates.size === 0) {
    return;
  }

  const dates = [...excludedDates].sort();
  const property = new ICAL.Property('exdate');
  if (!range.startTime) {
    property.resetType('date');
    property.setValues(dates.map((date) => createTime(date, null)));
  } else {
    const startTime = range.startTime;
    property.setValues(dates.map((date) => createTime(date, startTime, range.timezone)));
    if (range.timezone && range.timezone !== 'UTC') {
      property.setParameter('tzid', range.timezone);
    }
  }

  component.addProperty(property);
}

function buildEvent(range: DateRange): InstanceType<typeof ICAL.Component> | null {
  const interval = resolveIntervalAnchor(range);
  if (interval.kind === 'unsupported') {
    console.warn(`Skipping DateRange ${range.id}: ${interval.reason}`);
    return null;
  }

  const recurrence = shouldExportRRule(range);
  const anchorDate = interval.kind === 'resolved' ? interval.date : getAnchorDate(range);
  if (!anchorDate) {
    console.warn(`Skipping DateRange ${range.id}: export requires a single anchor date`);
    return null;
  }

  const component = new ICAL.Component('vevent');
  component.addPropertyWithValue('uid', range.id);
  component.addPropertyWithValue('summary', range.label);

  if (range.title) {
    component.addPropertyWithValue('description', range.title);
  }

  const metadata = range.metadata;
  if (isFreeRange(range)) {
    component.addPropertyWithValue('transp', 'TRANSPARENT');
  }

  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    if (
      metadata.status === 'tentative' ||
      metadata.status === 'confirmed' ||
      metadata.status === 'cancelled'
    ) {
      component.addPropertyWithValue('status', metadata.status.toUpperCase());
    }
  }

  component.addProperty(
    createDateProperty('dtstart', anchorDate, range.startTime ?? null, range.timezone),
  );
  addEventEnd(component, range, anchorDate, recurrence);

  if (recurrence) {
    const rule = buildRRuleFromDateRange(range);
    if (!rule) {
      console.warn(`Skipping DateRange ${range.id}: recurrence pattern cannot be exported`);
      return null;
    }

    component.addPropertyWithValue('rrule', rule);
  }

  addExceptDates(component, range);

  return component;
}

export function generateICS(ranges: DateRange[], options: GenerateOptions = {}): string {
  const calendar = new ICAL.Component('vcalendar');
  calendar.addPropertyWithValue('prodid', DEFAULT_PRODID);
  calendar.addPropertyWithValue('version', '2.0');
  calendar.addPropertyWithValue('calscale', 'GREGORIAN');

  if (options.calendarName) {
    calendar.addPropertyWithValue('x-wr-calname', options.calendarName);
  }

  for (const range of ranges) {
    const event = buildEvent(range);
    if (event) {
      calendar.addSubcomponent(event);
    }
  }

  return calendar.toString();
}
