import ICAL from 'ical.js';
import { vi } from 'vitest';

import { RangeEvaluator, type DateRange } from '@daywatch/cal';

import { DEFAULT_PRODID } from '../src/constants.js';
import { generateICS } from '../src/generate.js';
import { parseICS } from '../src/parse.js';

function expandDates(range: DateRange, from: string, to: string): string[] | undefined {
  const [parsed] = parseICS(generateICS([range]), {
    from: new Date(`${from}T00:00:00`),
    to: new Date(`${to}T00:00:00`),
  });
  return parsed?.dates;
}

function byUid(
  calendar: InstanceType<typeof ICAL.Component>,
  uid: string,
): InstanceType<typeof ICAL.Component> {
  const event = calendar
    .getAllSubcomponents('vevent')
    .find((item) => item.getFirstPropertyValue('uid') === uid);
  if (!event) {
    throw new Error(`Missing VEVENT ${uid}`);
  }
  return event;
}

describe('generateICS', () => {
  it('generates a valid VCALENDAR wrapper with calendar metadata', () => {
    const ics = generateICS([], { calendarName: 'Work Calendar' });
    const calendar = new ICAL.Component(ICAL.parse(ics));

    expect(calendar.name).toBe('vcalendar');
    expect(calendar.getFirstPropertyValue('version')).toBe('2.0');
    expect(calendar.getFirstPropertyValue('prodid')).toBe(DEFAULT_PRODID);
    expect(calendar.getFirstPropertyValue('x-wr-calname')).toBe('Work Calendar');
  });

  it('exports single events, spans, RRULEs, timezones, and EXDATE values', () => {
    const ranges: DateRange[] = [
      {
        id: 'holiday',
        label: 'Holiday',
        title: 'One day off',
        dates: ['2026-03-21'],
      },
      {
        id: 'trip',
        label: 'Conference Trip',
        title: 'Travel and conference',
        fromDate: '2026-03-24',
        toDate: '2026-03-26',
      },
      {
        id: 'weekly-class',
        label: 'Class',
        title: 'Recurring class',
        fromDate: '2026-03-02',
        toDate: '2026-04-17',
        everyWeekday: [1, 3, 5],
        exceptDates: ['2026-03-16', '2026-03-20'],
        startTime: '09:00',
        endTime: '10:00',
        duration: 60,
        timezone: 'America/Toronto',
      },
      {
        id: 'paydays',
        label: 'Paydays',
        fromDate: '2026-01-01',
        toDate: '2026-03-15',
        everyDate: [1, 15],
      },
      {
        id: 'fixed-timed',
        label: 'Daily Office Hours',
        fromDate: '2026-03-10',
        toDate: '2026-03-12',
        fixedBetween: true,
        everyWeekday: [1],
        startTime: '09:00',
        endTime: '10:00',
      },
      {
        id: 'fixed-timed-plain',
        label: 'Daily Standup',
        fromDate: '2026-03-10',
        toDate: '2026-03-12',
        fixedBetween: true,
        startTime: '11:00',
        endTime: '11:30',
      },
      {
        id: 'fixed-timed-open',
        label: 'Open Daily Hold',
        fromDate: '2026-03-10',
        fixedBetween: true,
        startTime: '13:00',
        endTime: '13:30',
      },
      {
        id: 'fixed-span',
        label: 'Spring Break',
        fromDate: '2026-03-10',
        toDate: '2026-03-12',
        fixedBetween: true,
        everyWeekday: [1],
      },
      {
        id: 'fixed-span-excluded',
        label: 'Reading Week',
        fromDate: '2026-03-10',
        toDate: '2026-03-14',
        fixedBetween: true,
        exceptDates: ['2026-03-12'],
        exceptBetween: [['2026-03-13', '2026-03-14']],
      },
    ];

    const calendar = new ICAL.Component(ICAL.parse(generateICS(ranges)));

    expect(calendar.getAllSubcomponents('vevent')).toHaveLength(9);

    const holiday = byUid(calendar, 'holiday');
    expect(holiday.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART;VALUE=DATE:20260321');
    expect(holiday.getFirstProperty('dtend')).toBeNull();

    const trip = byUid(calendar, 'trip');
    expect(trip.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART;VALUE=DATE:20260324');
    expect(trip.getFirstProperty('dtend')?.toICALString()).toBe('DTEND;VALUE=DATE:20260327');

    const weeklyClass = byUid(calendar, 'weekly-class');
    expect(weeklyClass.getFirstProperty('dtstart')?.toICALString()).toBe(
      'DTSTART;TZID=America/Toronto:20260302T090000',
    );
    expect(weeklyClass.getFirstProperty('dtend')?.toICALString()).toBe(
      'DTEND;TZID=America/Toronto:20260302T100000',
    );
    expect(weeklyClass.getFirstPropertyValue('rrule')?.toString()).toBe(
      'FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20260417T090000',
    );

    const exdate = weeklyClass.getFirstProperty('exdate');
    expect(exdate?.getFirstParameter('tzid')).toBe('America/Toronto');
    expect(exdate?.getValues().map((value) => value.toICALString())).toEqual([
      '20260316T090000',
      '20260320T090000',
    ]);

    const paydays = byUid(calendar, 'paydays');
    expect(paydays.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART;VALUE=DATE:20260101');
    expect(paydays.getFirstProperty('rrule')?.toICALString()).toBe(
      'RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15;UNTIL=20260315',
    );

    const fixedTimed = byUid(calendar, 'fixed-timed');
    expect(fixedTimed.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART:20260310T090000');
    expect(fixedTimed.getFirstProperty('rrule')?.toICALString()).toBe(
      'RRULE:FREQ=DAILY;UNTIL=20260312T090000',
    );
    expect(fixedTimed.getFirstProperty('dtend')?.toICALString()).toBe('DTEND:20260310T100000');

    const fixedTimedPlain = byUid(calendar, 'fixed-timed-plain');
    expect(fixedTimedPlain.getFirstProperty('rrule')?.toICALString()).toBe(
      'RRULE:FREQ=DAILY;UNTIL=20260312T110000',
    );
    expect(fixedTimedPlain.getFirstProperty('dtend')?.toICALString()).toBe('DTEND:20260310T113000');

    const fixedTimedOpen = byUid(calendar, 'fixed-timed-open');
    expect(fixedTimedOpen.getFirstProperty('dtstart')?.toICALString()).toBe(
      'DTSTART:20260310T130000',
    );
    expect(fixedTimedOpen.getFirstProperty('rrule')?.toICALString()).toBe('RRULE:FREQ=DAILY');
    expect(fixedTimedOpen.getFirstProperty('dtend')?.toICALString()).toBe('DTEND:20260310T133000');

    const fixedSpan = byUid(calendar, 'fixed-span');
    expect(fixedSpan.getFirstProperty('dtstart')?.toICALString()).toBe(
      'DTSTART;VALUE=DATE:20260310',
    );
    expect(fixedSpan.getFirstProperty('dtend')?.toICALString()).toBe('DTEND;VALUE=DATE:20260313');
    expect(fixedSpan.getFirstProperty('rrule')).toBeNull();

    const fixedSpanExcluded = byUid(calendar, 'fixed-span-excluded');
    expect(fixedSpanExcluded.getFirstProperty('rrule')?.toICALString()).toBe(
      'RRULE:FREQ=DAILY;UNTIL=20260314',
    );
    expect(fixedSpanExcluded.getFirstProperty('dtend')).toBeNull();
    expect(fixedSpanExcluded.getFirstProperty('exdate')?.toICALString()).toBe(
      'EXDATE;VALUE=DATE:20260312,20260313,20260314',
    );
  });

  it('exports TRANSP:TRANSPARENT from the canonical transparency field, with legacy metadata fallback', () => {
    const ranges: DateRange[] = [
      {
        id: 'free-canonical',
        label: 'Free',
        dates: ['2026-03-21'],
        transparency: 'transparent',
      },
      {
        id: 'free-legacy',
        label: 'Free Legacy',
        dates: ['2026-03-22'],
        metadata: { transparent: true },
      },
      {
        id: 'opaque',
        label: 'Opaque',
        dates: ['2026-03-23'],
        transparency: 'opaque',
      },
      {
        id: 'absent',
        label: 'Absent',
        dates: ['2026-03-24'],
      },
    ];

    const calendar = new ICAL.Component(ICAL.parse(generateICS(ranges)));

    const freeCanonical = byUid(calendar, 'free-canonical');
    expect(freeCanonical.getFirstPropertyValue('transp')).toBe('TRANSPARENT');

    const freeLegacy = byUid(calendar, 'free-legacy');
    expect(freeLegacy.getFirstPropertyValue('transp')).toBe('TRANSPARENT');

    const opaque = byUid(calendar, 'opaque');
    expect(opaque.getFirstProperty('transp')).toBeNull();

    const absent = byUid(calendar, 'absent');
    expect(absent.getFirstProperty('transp')).toBeNull();
  });

  it('does not emit TRANSP when an explicit opaque transparency overrides legacy metadata', () => {
    const ranges: DateRange[] = [
      {
        id: 'contradictory',
        label: 'Contradictory',
        dates: ['2026-03-25'],
        transparency: 'opaque',
        metadata: { transparent: true },
      },
    ];

    const calendar = new ICAL.Component(ICAL.parse(generateICS(ranges)));
    const event = byUid(calendar, 'contradictory');
    expect(event.getFirstProperty('transp')).toBeNull();
  });

  describe('every Nth day', () => {
    const window = { from: new Date(2026, 0, 1), to: new Date(2026, 0, 31) };
    const range: DateRange = {
      id: 'third-day',
      label: 'Every third day',
      everyDays: 3,
      dayAnchor: '2026-01-05',
      fromDate: '2026-01-06',
      toDate: '2026-01-20',
    };

    it('round-trips the first in-phase date, interval, bounds and exclusions', () => {
      const original = {
        ...range,
        exceptDates: ['2026-01-11'],
        exceptBetween: [['2026-01-13', '2026-01-15']],
      } satisfies DateRange;
      const ics = generateICS([original]);
      expect(ics).toContain('DTSTART;VALUE=DATE:20260108');
      expect(ics).toContain('RRULE:FREQ=DAILY;INTERVAL=3;UNTIL=20260120');
      const [parsed] = parseICS(ics, window);
      expect(parsed).toMatchObject({
        everyDays: 3,
        dayAnchor: '2026-01-08',
        fromDate: '2026-01-08',
        toDate: '2026-01-20',
      });
      expect(
        new RangeEvaluator('UTC').getMatchingDates(parsed, '2026-01-01', '2026-01-31'),
      ).toEqual(['2026-01-08', '2026-01-17', '2026-01-20']);
      expect(generateICS([parsed])).toContain('RRULE:FREQ=DAILY;INTERVAL=3;UNTIL=20260120');
    });

    it('preserves pre-anchor timed occurrences and the default epoch phase', () => {
      const ics = generateICS([
        { ...range, fromDate: '2026-01-01', startTime: '09:00', duration: 60 },
      ]);
      expect(ics).toContain('DTSTART:20260102T090000');
      expect(ics).toContain('DTEND:20260102T100000');
      expect(parseICS(ics, window)[0]).toMatchObject({
        everyDays: 3,
        dayAnchor: '2026-01-02',
        startTime: '09:00',
      });
      expect(
        generateICS([{ id: 'epoch', label: 'Epoch', everyDays: 3, fromDate: '1970-01-02' }]),
      ).toContain('DTSTART;VALUE=DATE:19700104');
    });

    it('warns and skips unsupported combinations or missing in-bounds starts', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const invalid = [
        { everyWeeks: 2 },
        { everyWeekday: [1] },
        { everyMonth: [1] },
        { everyDate: [8] },
        { everyHour: [9] },
        { startTime: '09:00', repeatEvery: 30 },
        { toDate: '2026-01-07' },
      ];
      const ics = generateICS([
        ...invalid.map((fields) => ({ ...range, ...fields })),
        { id: 'missing', label: 'No lower bound', everyDays: 2 },
      ]);
      expect(ics).not.toContain('BEGIN:VEVENT');
      expect(warn).toHaveBeenCalledTimes(invalid.length + 1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('requires fromDate'));
      warn.mockRestore();
    });

    it('does not export a daily interval for fixed, explicit or no-op ranges', () => {
      const ics = generateICS([
        { ...range, fixedBetween: true },
        { ...range, id: 'explicit', dates: ['2026-01-06'] },
        { ...range, id: 'weekly', everyDays: 1, everyWeekday: [5] },
      ]);
      expect(new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents('vevent')).toHaveLength(3);
      expect(ics).not.toContain('INTERVAL=');
      expect(ics).toContain('FREQ=WEEKLY;BYDAY=FR');
    });
  });

  describe('every Nth week', () => {
    it('exports an all-weekday weekly interval with its phase anchored at fromDate', () => {
      const range: DateRange = {
        id: 'fortnight-all-days',
        label: 'Fortnight On Call',
        fromDate: '2026-01-05',
        toDate: '2026-01-25',
        everyWeeks: 2,
        weekAnchor: '2026-01-05',
      };

      const calendar = new ICAL.Component(ICAL.parse(generateICS([range])));
      const event = byUid(calendar, 'fortnight-all-days');

      expect(event.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART;VALUE=DATE:20260105');
      expect(event.getFirstProperty('rrule')?.toICALString()).toBe(
        'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO,TU,WE,TH,FR,SA;UNTIL=20260125',
      );
      expect(expandDates(range, '2026-01-01', '2026-02-01')).toEqual([
        '2026-01-05',
        '2026-01-06',
        '2026-01-07',
        '2026-01-08',
        '2026-01-09',
        '2026-01-10',
        '2026-01-11',
        '2026-01-19',
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
        '2026-01-23',
        '2026-01-24',
        '2026-01-25',
      ]);
    });

    it('starts at the first matching date on or after a nonmatching fromDate', () => {
      // fromDate is Tuesday in an active week, so the Monday before it cannot be
      // the DTSTART; the phase-correct first occurrence is two weeks later.
      const range: DateRange = {
        id: 'fortnight-monday',
        label: 'Fortnight Monday',
        fromDate: '2026-01-06',
        toDate: '2026-02-15',
        everyWeeks: 2,
        weekAnchor: '2026-01-05',
        everyWeekday: [1],
      };

      const calendar = new ICAL.Component(ICAL.parse(generateICS([range])));
      const event = byUid(calendar, 'fortnight-monday');

      expect(event.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART;VALUE=DATE:20260119');
      expect(event.getFirstProperty('rrule')?.toICALString()).toBe(
        'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;UNTIL=20260215',
      );
      expect(expandDates(range, '2026-01-06', '2026-02-15')).toEqual(['2026-01-19', '2026-02-02']);
    });

    it('aligns the interval phase to a custom weekAnchor', () => {
      const range: DateRange = {
        id: 'custom-anchor-wednesday',
        label: 'Alternating Wednesday',
        fromDate: '2026-01-05',
        toDate: '2026-02-15',
        everyWeeks: 2,
        weekAnchor: '2026-01-12',
        everyWeekday: [3],
      };

      const calendar = new ICAL.Component(ICAL.parse(generateICS([range])));
      const event = byUid(calendar, 'custom-anchor-wednesday');

      expect(event.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART;VALUE=DATE:20260114');
      expect(event.getFirstProperty('rrule')?.toICALString()).toBe(
        'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=20260215',
      );
      expect(expandDates(range, '2026-01-01', '2026-02-15')).toEqual([
        '2026-01-14',
        '2026-01-28',
        '2026-02-11',
      ]);
    });

    it('keeps times, UNTIL bounds, and EXDATE exclusions on the interval rule', () => {
      const range: DateRange = {
        id: 'fortnight-class',
        label: 'Alternating Class',
        fromDate: '2026-01-05',
        toDate: '2026-03-01',
        everyWeeks: 2,
        weekAnchor: '2026-01-05',
        everyWeekday: [1, 4],
        startTime: '09:00',
        endTime: '10:00',
        timezone: 'America/Toronto',
        exceptDates: ['2026-01-05', '2026-01-08'],
        exceptBetween: [['2026-02-02', '2026-02-02']],
      };

      const calendar = new ICAL.Component(ICAL.parse(generateICS([range])));
      const event = byUid(calendar, 'fortnight-class');

      expect(event.getFirstProperty('dtstart')?.toICALString()).toBe(
        'DTSTART;TZID=America/Toronto:20260105T090000',
      );
      expect(event.getFirstProperty('dtend')?.toICALString()).toBe(
        'DTEND;TZID=America/Toronto:20260105T100000',
      );
      expect(event.getFirstProperty('rrule')?.toICALString()).toBe(
        'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20260301T090000',
      );
      expect(event.getFirstProperty('exdate')?.toICALString()).toBe(
        'EXDATE;TZID=America/Toronto:20260105T090000,20260108T090000,20260202T090000',
      );
      expect(expandDates(range, '2026-01-01', '2026-03-01')).toEqual([
        '2026-01-19',
        '2026-01-22',
        '2026-02-05',
        '2026-02-16',
        '2026-02-19',
      ]);
    });

    it('matches core range evaluation on the exported occurrences', () => {
      const cases: { range: DateRange; from: string; to: string }[] = [
        {
          range: {
            id: 'oracle-all-days',
            label: 'All Days',
            fromDate: '2026-01-05',
            toDate: '2026-02-22',
            everyWeeks: 3,
          },
          from: '2026-01-05',
          to: '2026-02-22',
        },
        {
          range: {
            id: 'oracle-weekdays',
            label: 'Mon Wed',
            fromDate: '2026-01-07',
            toDate: '2026-03-01',
            everyWeeks: 2,
            weekAnchor: '2026-01-05',
            everyWeekday: [1, 3],
            exceptDates: ['2026-01-19'],
          },
          from: '2026-01-07',
          to: '2026-03-01',
        },
        {
          range: {
            id: 'oracle-negative-index',
            label: 'Before Anchor',
            fromDate: '2025-12-22',
            toDate: '2026-01-18',
            everyWeeks: 2,
            weekAnchor: '2026-01-05',
            everyWeekday: [2],
          },
          from: '2025-12-22',
          to: '2026-01-18',
        },
        {
          // A Sunday DTSTART would split the week differently if the interval
          // counted Sunday-based weeks.
          range: {
            id: 'oracle-sunday-start',
            label: 'Sunday And Monday',
            fromDate: '2026-01-11',
            toDate: '2026-02-08',
            everyWeeks: 2,
            weekAnchor: '2026-01-05',
            everyWeekday: [0, 1],
          },
          from: '2026-01-11',
          to: '2026-02-08',
        },
      ];
      const evaluator = new RangeEvaluator('UTC');

      for (const { range, from, to } of cases) {
        expect(expandDates(range, from, to)).toEqual(evaluator.getMatchingDates(range, from, to));
      }
    });

    it('warns and skips shapes that cannot be represented as a weekly interval', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ranges: DateRange[] = [
        {
          id: 'interval-with-every-date',
          label: 'Interval And Day Of Month',
          fromDate: '2026-01-05',
          toDate: '2026-03-01',
          everyWeeks: 2,
          everyDate: [1],
        },
        {
          id: 'interval-with-every-month',
          label: 'Interval And Month',
          fromDate: '2026-01-05',
          toDate: '2026-03-01',
          everyWeeks: 2,
          everyMonth: [2],
        },
        {
          id: 'interval-without-from-date',
          label: 'Interval Without Start',
          toDate: '2026-03-01',
          everyWeeks: 2,
          everyWeekday: [1],
        },
        {
          id: 'interval-past-end',
          label: 'Interval Past End',
          fromDate: '2026-01-06',
          toDate: '2026-01-08',
          everyWeeks: 2,
          weekAnchor: '2026-01-05',
          everyWeekday: [1],
        },
        {
          id: 'interval-kept',
          label: 'Kept',
          fromDate: '2026-01-05',
          toDate: '2026-01-18',
          everyWeeks: 2,
          weekAnchor: '2026-01-05',
          everyWeekday: [1],
        },
        {
          id: 'interval-with-hour-pattern',
          label: 'Interval With Multiple Slots',
          fromDate: '2026-01-05',
          everyWeeks: 2,
          everyHour: [9, 15],
        },
      ];

      const calendar = new ICAL.Component(ICAL.parse(generateICS(ranges)));

      expect(calendar.getAllSubcomponents('vevent')).toHaveLength(1);
      expect(byUid(calendar, 'interval-kept')).toBeDefined();
      expect(warn).toHaveBeenCalledTimes(5);
      expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
        expect.stringContaining('interval-with-every-date'),
        expect.stringContaining('interval-with-every-month'),
        expect.stringContaining('interval-without-from-date'),
        expect.stringContaining('interval-past-end'),
        expect.stringContaining('interval-with-hour-pattern'),
      ]);

      warn.mockRestore();
    });

    it('leaves the fixedBetween and single-week paths unchanged', () => {
      const ranges: DateRange[] = [
        {
          id: 'fixed-with-interval',
          label: 'Fixed With Interval',
          fromDate: '2026-03-10',
          toDate: '2026-03-12',
          fixedBetween: true,
          everyWeeks: 2,
          weekAnchor: '2026-01-05',
        },
        {
          id: 'fixed-timed-with-interval',
          label: 'Fixed Timed With Interval',
          fromDate: '2026-03-10',
          toDate: '2026-03-12',
          fixedBetween: true,
          everyWeeks: 2,
          startTime: '09:00',
          endTime: '10:00',
        },
        {
          id: 'single-week-interval',
          label: 'Single Week Interval',
          fromDate: '2026-01-06',
          toDate: '2026-02-03',
          everyWeeks: 1,
          weekAnchor: '2026-01-12',
          everyWeekday: [2],
        },
        {
          id: 'explicit-date-interval',
          label: 'Explicit Date Interval',
          dates: ['2026-01-13'],
          everyWeeks: 2,
          weekAnchor: '2026-01-05',
        },
      ];

      const calendar = new ICAL.Component(ICAL.parse(generateICS(ranges)));

      const fixed = byUid(calendar, 'fixed-with-interval');
      expect(fixed.getFirstProperty('dtstart')?.toICALString()).toBe('DTSTART;VALUE=DATE:20260310');
      expect(fixed.getFirstProperty('dtend')?.toICALString()).toBe('DTEND;VALUE=DATE:20260313');
      expect(fixed.getFirstProperty('rrule')).toBeNull();

      const fixedTimed = byUid(calendar, 'fixed-timed-with-interval');
      expect(fixedTimed.getFirstProperty('rrule')?.toICALString()).toBe(
        'RRULE:FREQ=DAILY;UNTIL=20260312T090000',
      );

      const singleWeek = byUid(calendar, 'single-week-interval');
      expect(singleWeek.getFirstProperty('dtstart')?.toICALString()).toBe(
        'DTSTART;VALUE=DATE:20260106',
      );
      expect(singleWeek.getFirstProperty('rrule')?.toICALString()).toBe(
        'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260203',
      );

      const explicitDate = byUid(calendar, 'explicit-date-interval');
      expect(explicitDate.getFirstProperty('dtstart')?.toICALString()).toBe(
        'DTSTART;VALUE=DATE:20260113',
      );
      expect(explicitDate.getFirstProperty('rrule')).toBeNull();
    });
  });
});
