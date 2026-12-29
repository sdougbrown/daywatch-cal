import type { DateRange } from '@daywatch/cal';

import { CalendarSession } from '../src/state.js';

function makeRange(id: string, label: string, overrides: Partial<DateRange> = {}): DateRange {
  return {
    id,
    label,
    dates: ['2026-03-26'],
    ...overrides,
  };
}

describe('CalendarSession', () => {
  it('loadCalendar accumulates calendars and flattens their ranges', () => {
    const session = new CalendarSession('UTC');

    session.loadCalendar('work', [makeRange('meeting', 'Meeting')], 'ranges');
    session.loadCalendar('personal', [makeRange('gym', 'Gym')], 'ics');

    expect(session.calendars.size).toBe(2);
    expect(session.getAllRanges().map((range) => range.id)).toEqual(['meeting', 'gym']);
  });

  it('getAllRanges filters by calendar id', () => {
    const session = new CalendarSession('UTC');

    session.loadCalendar('work', [makeRange('meeting', 'Meeting')], 'ranges');
    session.loadCalendar('personal', [makeRange('gym', 'Gym')], 'ics');

    expect(session.getAllRanges(['personal'])).toEqual([makeRange('gym', 'Gym')]);
    expect(session.getAllRanges(['missing'])).toEqual([]);
  });

  it('groups ranges with matching ids across calendars', () => {
    const session = new CalendarSession('UTC');

    session.loadCalendar(
      'alice',
      [makeRange('shared', 'Shared Sync'), makeRange('solo-a', 'Alice Solo')],
      'ranges',
    );
    session.loadCalendar(
      'bob',
      [makeRange('shared', 'Shared Sync'), makeRange('solo-b', 'Bob Solo')],
      'ranges',
    );

    expect(session.getRangeEntries(['alice'])).toEqual([
      { calendarId: 'alice', range: makeRange('shared', 'Shared Sync') },
      { calendarId: 'alice', range: makeRange('solo-a', 'Alice Solo') },
    ]);

    expect([...session.groupRangesByIdAcrossCalendars().entries()]).toEqual([
      [
        'shared',
        [
          { calendarId: 'alice', range: makeRange('shared', 'Shared Sync') },
          { calendarId: 'bob', range: makeRange('shared', 'Shared Sync') },
        ],
      ],
      ['solo-a', [{ calendarId: 'alice', range: makeRange('solo-a', 'Alice Solo') }]],
      ['solo-b', [{ calendarId: 'bob', range: makeRange('solo-b', 'Bob Solo') }]],
    ]);
  });

  it('getCalendarSummary returns capped unique labels with a has_more_labels flag', () => {
    const session = new CalendarSession('UTC');

    session.loadCalendar(
      'work',
      [
        makeRange('planning', 'Planning'),
        makeRange('retro', 'Planning', { dates: ['2026-03-27'] }),
        makeRange('focus', 'Focus'),
        ...Array.from({ length: 31 }, (_, index) => makeRange(`label-${index}`, `Label ${index}`)),
      ],
      'ranges',
    );

    expect(session.getCalendarSummary()).toEqual([
      {
        id: 'work',
        source: 'ranges',
        range_count: 34,
        labels: [
          'Planning',
          'Focus',
          ...Array.from({ length: 28 }, (_, index) => `Label ${index}`),
        ],
        has_more_labels: true,
        effective_window: null,
      },
    ]);
  });

  it('removes calendars, clears session, validates calendar ids, and scopes timezone overrides', () => {
    const session = new CalendarSession('UTC');
    session.loadCalendar('work', [makeRange('meeting', 'Meeting')], 'ranges');
    session.loadCalendar('personal', [makeRange('gym', 'Gym')], 'ics');

    expect(session.requireCalendars(['work'])).toEqual(['work']);
    expect(() => session.requireCalendars(['missing'])).toThrow('Unknown calendar id: missing');

    const scoped = session.getEvaluator('America/New_York');
    expect(scoped.timezone).toBe('America/New_York');
    expect(session.timezone).toBe('UTC');

    session.setTimezone('America/Chicago');
    expect(session.timezone).toBe('America/Chicago');

    expect(session.removeCalendar('work')).toBe(true);
    expect(session.removeCalendar('work')).toBe(false);
    expect(session.clear()).toBe(1);
    expect(session.calendars.size).toBe(0);
  });

  it('stores the effective parse window when provided', () => {
    const session = new CalendarSession('UTC');

    session.loadCalendar('school', [makeRange('term', 'Term')], 'ics', {
      from: '2025-08-01',
      to: '2026-06-30',
    });
    session.loadCalendar('work', [makeRange('meeting', 'Meeting')], 'gcal');

    expect(session.calendars.get('school')?.effectiveWindow).toEqual({
      from: '2025-08-01',
      to: '2026-06-30',
    });
    expect(session.calendars.get('work')?.effectiveWindow).toBeNull();
    expect(session.getCalendarSummary()).toEqual([
      expect.objectContaining({
        id: 'school',
        effective_window: { from: '2025-08-01', to: '2026-06-30' },
      }),
      expect.objectContaining({ id: 'work', effective_window: null }),
    ]);
  });

  it('createCalendarId generates sequential default ids', () => {
    const session = new CalendarSession('UTC');

    const first = session.createCalendarId();
    session.loadCalendar(first, [makeRange('meeting', 'Meeting')], 'ranges');
    const second = session.createCalendarId();

    expect(first).toBe('calendar-1');
    expect(second).toBe('calendar-2');
  });

  it('finds, updates, removes, and adds ranges by calendar', () => {
    const session = new CalendarSession('UTC');

    session.loadCalendar('work', [makeRange('meeting', 'Meeting')], 'ranges');
    session.loadCalendar('personal', [makeRange('gym', 'Gym')], 'ics');

    expect(session.findRangeCalendar('meeting')).toBe('work');
    expect(session.findRangeCalendar('gym')).toBe('personal');
    expect(session.findRangeCalendar('missing')).toBeUndefined();

    expect(session.updateRange('meeting', { startTime: '10:00', endTime: '11:00' })).toBe(true);
    expect(session.getAllRanges(['work'])).toEqual([
      makeRange('meeting', 'Meeting', {
        startTime: '10:00',
        endTime: '11:00',
      }),
    ]);

    expect(session.removeRange('gym')).toBe(true);
    expect(session.getAllRanges(['personal'])).toEqual([]);
    expect(session.removeRange('missing')).toBe(false);

    session.addRange(
      'personal',
      makeRange('lunch', 'Lunch', { startTime: '12:00', endTime: '13:00' }),
    );
    expect(session.getAllRanges(['personal'])).toEqual([
      makeRange('lunch', 'Lunch', {
        startTime: '12:00',
        endTime: '13:00',
      }),
    ]);
  });
});
