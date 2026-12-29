import type { DateRange } from '@daywatch/cal';
import { RangeEvaluator } from '@daywatch/cal';

export type CalendarSource = 'ics' | 'ranges' | 'gcal' | 'msft';

export interface LoadedCalendar {
  ranges: DateRange[];
  source: CalendarSource;
  /**
   * Date window the source data was clipped to at parse time (ics only).
   * null for gcal/msft/ranges sources, which are loaded without clipping.
   */
  effectiveWindow: { from: string; to: string } | null;
}

export interface CalendarRangeEntry {
  calendarId: string;
  range: DateRange;
}

export interface CalendarSummaryRow {
  id: string;
  source: CalendarSource;
  range_count: number;
  labels: string[];
  has_more_labels: boolean;
  effective_window: { from: string; to: string } | null;
}

export class CalendarSession {
  calendars: Map<string, LoadedCalendar>;
  timezone: string;
  evaluator: RangeEvaluator;
  private nextCalendarNumber: number;

  constructor(timezone?: string) {
    this.timezone = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.evaluator = new RangeEvaluator(this.timezone);
    this.calendars = new Map();
    this.nextCalendarNumber = 1;
  }

  setTimezone(timezone: string): void {
    this.timezone = timezone;
    this.evaluator = new RangeEvaluator(timezone);
  }

  getEvaluator(timezone?: string): { evaluator: RangeEvaluator; timezone: string } {
    if (!timezone || timezone === this.timezone) {
      return { evaluator: this.evaluator, timezone: this.timezone };
    }
    return { evaluator: new RangeEvaluator(timezone), timezone };
  }

  createCalendarId(id?: string): string {
    if (id && id.trim()) {
      return id;
    }

    let nextId = `calendar-${this.nextCalendarNumber}`;
    while (this.calendars.has(nextId)) {
      this.nextCalendarNumber += 1;
      nextId = `calendar-${this.nextCalendarNumber}`;
    }

    this.nextCalendarNumber += 1;
    return nextId;
  }

  loadCalendar(
    id: string,
    ranges: DateRange[],
    source: CalendarSource,
    effectiveWindow: { from: string; to: string } | null = null,
  ): void {
    const calendarId = this.createCalendarId(id);
    this.calendars.set(calendarId, {
      ranges: [...ranges],
      source,
      effectiveWindow,
    });
  }

  removeCalendar(id: string): boolean {
    return this.calendars.delete(id);
  }

  clear(): number {
    const removed = this.calendars.size;
    this.calendars.clear();
    return removed;
  }

  requireCalendars(calendarIds?: string[]): string[] {
    if (!calendarIds || calendarIds.length === 0) {
      return [...this.calendars.keys()];
    }

    const uniqueIds = [...new Set(calendarIds)];
    const missing = uniqueIds.filter((calendarId) => !this.calendars.has(calendarId));
    if (missing.length > 0) {
      throw new Error(
        `Unknown calendar id${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`,
      );
    }

    return uniqueIds;
  }

  getAllRanges(calendarIds?: string[]): DateRange[] {
    if (!calendarIds || calendarIds.length === 0) {
      return [...this.calendars.values()].flatMap((calendar) => calendar.ranges);
    }

    const selectedIds = new Set(calendarIds);
    const ranges: DateRange[] = [];

    for (const [calendarId, calendar] of this.calendars.entries()) {
      if (selectedIds.has(calendarId)) {
        ranges.push(...calendar.ranges);
      }
    }

    return ranges;
  }

  getRangeEntries(calendarIds?: string[]): CalendarRangeEntry[] {
    if (!calendarIds || calendarIds.length === 0) {
      return [...this.calendars.entries()].flatMap(([calendarId, calendar]) =>
        calendar.ranges.map((range) => ({ calendarId, range })),
      );
    }

    const selectedIds = new Set(calendarIds);
    const entries: CalendarRangeEntry[] = [];

    for (const [calendarId, calendar] of this.calendars.entries()) {
      if (!selectedIds.has(calendarId)) {
        continue;
      }

      entries.push(...calendar.ranges.map((range) => ({ calendarId, range })));
    }

    return entries;
  }

  groupRangesByIdAcrossCalendars(calendarIds?: string[]): Map<string, CalendarRangeEntry[]> {
    const grouped = new Map<string, CalendarRangeEntry[]>();

    for (const entry of this.getRangeEntries(calendarIds)) {
      const existing = grouped.get(entry.range.id);
      if (existing) {
        existing.push(entry);
      } else {
        grouped.set(entry.range.id, [entry]);
      }
    }

    return grouped;
  }

  cloneCalendars(): Map<string, LoadedCalendar> {
    const cloned = new Map<string, LoadedCalendar>();
    for (const [id, calendar] of this.calendars.entries()) {
      cloned.set(id, {
        source: calendar.source,
        effectiveWindow: calendar.effectiveWindow ? { ...calendar.effectiveWindow } : null,
        ranges: calendar.ranges.map((range) => structuredClone(range)),
      });
    }
    return cloned;
  }

  replaceCalendars(next: Map<string, LoadedCalendar>): void {
    this.calendars = next;
  }

  findRangeCalendar(rangeId: string): string | undefined {
    for (const [calendarId, calendar] of this.calendars.entries()) {
      if (calendar.ranges.some((range) => range.id === rangeId)) {
        return calendarId;
      }
    }

    return undefined;
  }

  updateRange(rangeId: string, updates: Partial<DateRange>): boolean {
    for (const calendar of this.calendars.values()) {
      const rangeIndex = calendar.ranges.findIndex((range) => range.id === rangeId);
      if (rangeIndex === -1) {
        continue;
      }

      calendar.ranges[rangeIndex] = {
        ...calendar.ranges[rangeIndex],
        ...updates,
      };

      return true;
    }

    return false;
  }

  removeRange(rangeId: string): boolean {
    for (const calendar of this.calendars.values()) {
      const originalLength = calendar.ranges.length;
      calendar.ranges = calendar.ranges.filter((range) => range.id !== rangeId);
      if (calendar.ranges.length !== originalLength) {
        return true;
      }
    }

    return false;
  }

  addRange(calendarId: string, range: DateRange): void {
    const calendar = this.calendars.get(calendarId);
    if (calendar) {
      calendar.ranges.push(range);
      return;
    }

    this.calendars.set(calendarId, {
      ranges: [range],
      source: 'ranges',
      effectiveWindow: null,
    });
  }

  getCalendarSummary(): CalendarSummaryRow[] {
    return [...this.calendars.entries()].map(([id, calendar]) => {
      const labels = [...new Set(calendar.ranges.map((range) => range.label))];

      return {
        id,
        source: calendar.source,
        range_count: calendar.ranges.length,
        labels: labels.slice(0, 30),
        has_more_labels: labels.length > 30,
        effective_window: calendar.effectiveWindow,
      };
    });
  }
}
