import { dayIndex, weekIndex } from '../src/index.js';
import {
  parseTime,
  formatTime,
  timeToMinutes,
  minutesToTime,
  addMinutes,
  parseDate,
  formatDate,
  getDayOfWeek,
  daysInMonth,
  compareDates,
  dateRange,
  convertTime,
  buildDate,
  formatDateInTimezone,
  getTimeInTimezone,
  getDayMinutes,
} from '../src/time.js';

describe('time utilities', () => {
  describe('parseTime', () => {
    it('parses HH:mm format', () => {
      expect(parseTime('06:30')).toEqual({ hour: 6, minute: 30 });
      expect(parseTime('00:00')).toEqual({ hour: 0, minute: 0 });
      expect(parseTime('23:59')).toEqual({ hour: 23, minute: 59 });
    });
  });

  describe('formatTime', () => {
    it('formats with zero-padding', () => {
      expect(formatTime(6, 5)).toBe('06:05');
      expect(formatTime(0, 0)).toBe('00:00');
      expect(formatTime(23, 59)).toBe('23:59');
    });
  });

  describe('timeToMinutes / minutesToTime', () => {
    it('converts between minutes and time strings', () => {
      expect(timeToMinutes('06:30')).toBe(390);
      expect(timeToMinutes('00:00')).toBe(0);
      expect(timeToMinutes('23:59')).toBe(1439);
      expect(minutesToTime(390)).toBe('06:30');
      expect(minutesToTime(0)).toBe('00:00');
    });
  });

  describe('addMinutes', () => {
    it('adds minutes to a time on the same day', () => {
      expect(addMinutes('2026-03-21', '06:00', 120)).toEqual({ date: '2026-03-21', time: '08:00' });
      expect(addMinutes('2026-03-21', '09:30', 45)).toEqual({ date: '2026-03-21', time: '10:15' });
    });

    it('returns next day when result crosses midnight', () => {
      expect(addMinutes('2026-03-21', '23:00', 120)).toEqual({ date: '2026-03-22', time: '01:00' });
    });

    it('returns next day at exactly midnight', () => {
      expect(addMinutes('2026-03-21', '23:00', 60)).toEqual({ date: '2026-03-22', time: '00:00' });
    });

    it('handles crossing exactly one midnight', () => {
      expect(addMinutes('2026-03-21', '22:00', 150)).toEqual({ date: '2026-03-22', time: '00:30' });
    });

    it('handles crossing two midnights (48+ hour duration)', () => {
      expect(addMinutes('2026-03-21', '12:00', 2880)).toEqual({
        date: '2026-03-23',
        time: '12:00',
      });
    });

    it('handles midnight boundary (22:00 + 120 = 00:00 next day)', () => {
      expect(addMinutes('2026-03-21', '22:00', 120)).toEqual({ date: '2026-03-22', time: '00:00' });
    });
  });

  describe('parseDate', () => {
    it('parses YYYY-MM-DD with 0-indexed month', () => {
      expect(parseDate('2026-03-21')).toEqual({
        year: 2026,
        month: 2,
        day: 21,
      });
      expect(parseDate('2026-01-01')).toEqual({ year: 2026, month: 0, day: 1 });
    });
  });

  describe('formatDate', () => {
    it('formats Date to YYYY-MM-DD', () => {
      expect(formatDate(new Date(2026, 2, 21))).toBe('2026-03-21');
      expect(formatDate(new Date(2026, 0, 1))).toBe('2026-01-01');
    });
  });

  describe('getDayOfWeek', () => {
    it('returns correct day of week', () => {
      // 2026-03-21 is a Saturday
      expect(getDayOfWeek('2026-03-21')).toBe(6);
      // 2026-03-23 is a Monday
      expect(getDayOfWeek('2026-03-23')).toBe(1);
    });
  });

  describe('dayIndex', () => {
    it('counts signed days from 1970-01-01 by default', () => {
      expect(dayIndex('1969-12-31')).toBe(-1);
      expect(dayIndex('1970-01-01')).toBe(0);
      expect(dayIndex('1970-01-04')).toBe(3);
    });

    it('counts civil days across leap days, DST changes and early years', () => {
      expect(dayIndex('2024-02-28', '2024-03-01')).toBe(-2);
      expect(dayIndex('2026-03-09', '2026-03-07')).toBe(2);
      expect(dayIndex('2026-11-02', '2026-10-31')).toBe(2);
      expect(dayIndex('0100-01-01', '0099-12-31')).toBe(1);
    });
  });

  describe('weekIndex', () => {
    it('uses the week containing 1969-12-29 as default week 0', () => {
      expect(weekIndex('1969-12-29')).toBe(0);
      expect(weekIndex('1970-01-01')).toBe(0);
      expect(weekIndex('1970-01-04')).toBe(0); // Sunday edge
      expect(weekIndex('1970-01-05')).toBe(1); // Monday edge
      expect(weekIndex('1970-01-11')).toBe(1);
    });

    it('returns signed indices for weeks before the anchor', () => {
      expect(weekIndex('1969-12-28', '1969-12-29')).toBe(-1);
      expect(weekIndex('1969-12-22', '1969-12-29')).toBe(-1);
      expect(weekIndex('2025-12-22', '2026-01-05')).toBe(-2);
      expect(weekIndex('2025-12-29', '2026-01-05')).toBe(-1);
      expect(weekIndex('2026-01-04', '2026-01-05')).toBe(-1);
    });

    it('aligns a non-Monday anchor to its Monday', () => {
      // 2026-01-07 is a Wednesday; its week starts Monday 2026-01-05.
      expect(weekIndex('2026-01-05', '2026-01-07')).toBe(0);
      expect(weekIndex('2026-01-07', '2026-01-07')).toBe(0);
      expect(weekIndex('2026-01-11', '2026-01-07')).toBe(0); // Sunday edge
      expect(weekIndex('2026-01-12', '2026-01-07')).toBe(1); // Monday edge
    });

    it('counts UTC days across DST transitions', () => {
      expect(weekIndex('2026-03-08', '2026-03-02')).toBe(0); // spring forward
      expect(weekIndex('2026-03-09', '2026-03-02')).toBe(1);
      expect(weekIndex('2026-11-01', '2026-10-26')).toBe(0); // fall back
      expect(weekIndex('2026-11-02', '2026-10-26')).toBe(1);
    });

    it('does not remap years 0-99 like Date does', () => {
      expect(weekIndex('0050-01-05')).toBeLessThan(weekIndex('1950-01-05'));
      expect(weekIndex('0050-01-03', '0050-01-03')).toBe(0);
      expect(weekIndex('0050-01-10', '0050-01-03')).toBe(1);
    });
  });

  describe('daysInMonth', () => {
    it('returns correct day counts', () => {
      expect(daysInMonth(2026, 1)).toBe(28); // Feb non-leap
      expect(daysInMonth(2024, 1)).toBe(29); // Feb leap
      expect(daysInMonth(2026, 0)).toBe(31); // Jan
      expect(daysInMonth(2026, 3)).toBe(30); // Apr
    });
  });

  describe('compareDates', () => {
    it('compares date strings correctly', () => {
      expect(compareDates('2026-03-01', '2026-03-15')).toBe(-1);
      expect(compareDates('2026-03-15', '2026-03-01')).toBe(1);
      expect(compareDates('2026-03-15', '2026-03-15')).toBe(0);
    });
  });

  describe('dateRange', () => {
    it('generates inclusive date range', () => {
      const range = dateRange('2026-03-01', '2026-03-05');
      expect(range).toEqual(['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05']);
    });

    it('returns single date when from equals to', () => {
      expect(dateRange('2026-03-01', '2026-03-01')).toEqual(['2026-03-01']);
    });

    it('returns empty when from is after to', () => {
      expect(dateRange('2026-03-05', '2026-03-01')).toEqual([]);
    });
  });

  describe('timezone helpers', () => {
    it('converts UTC time to America/New_York', () => {
      expect(convertTime('2026-03-21', '14:00', 'UTC', 'America/New_York')).toBe('10:00');
    });

    it('returns null for a spring-forward DST gap', () => {
      expect(convertTime('2026-03-08', '02:30', 'America/New_York', 'UTC')).toBeNull();
    });

    it('returns null for a spring-forward DST gap when source and target timezone match', () => {
      expect(convertTime('2026-03-08', '02:30', 'America/New_York', 'America/New_York')).toBeNull();
    });

    it('builds UTC dates without shifting the instant', () => {
      expect(buildDate('2026-03-21', '14:00', 'UTC').toISOString()).toBe(
        '2026-03-21T14:00:00.000Z',
      );
    });

    it('formats dates in a specific timezone', () => {
      expect(formatDateInTimezone(new Date('2026-03-21T01:30:00.000Z'), 'America/New_York')).toBe(
        '2026-03-20',
      );
    });

    it('reads clock time in a specific timezone', () => {
      expect(getTimeInTimezone(new Date('2026-03-21T14:45:00.000Z'), 'America/New_York')).toEqual({
        hour: 10,
        minute: 45,
      });
    });

    it('converts every hour of 2026-03-08 in New York, dropping only 02:xx', () => {
      for (let hour = 0; hour < 24; hour++) {
        for (const minute of [0, 30]) {
          const time = formatTime(hour, minute);
          const result = convertTime('2026-03-08', time, 'America/New_York', 'UTC');
          if (hour === 2) {
            expect(result, time).toBeNull();
          } else {
            const offsetHours = hour < 2 ? 5 : 4;
            expect(result, time).toBe(formatTime((hour + offsetHours) % 24, minute));
          }
        }
      }
    });

    it('converts every hour of 2026-11-01 in New York, choosing the earlier repeated hour', () => {
      for (let hour = 0; hour < 24; hour++) {
        for (const minute of [0, 30]) {
          const time = formatTime(hour, minute);
          const offsetHours = hour <= 1 ? 4 : 5;
          expect(convertTime('2026-11-01', time, 'America/New_York', 'UTC'), time).toBe(
            formatTime((hour + offsetHours) % 24, minute),
          );
        }
      }
    });

    it('converts Berlin and London across a spring-forward gap and an eastern fall-back', () => {
      expect(convertTime('2026-03-29', '01:30', 'Europe/Berlin', 'UTC')).toBe('00:30');
      expect(convertTime('2026-03-29', '02:30', 'Europe/Berlin', 'UTC')).toBeNull();
      expect(convertTime('2026-10-25', '01:30', 'Europe/London', 'UTC')).toBe('00:30');
    });

    it('handles a half-hour offset timezone', () => {
      expect(convertTime('2026-06-15', '12:00', 'Asia/Kolkata', 'UTC')).toBe('06:30');
      expect(convertTime('2026-06-15', '12:00', 'UTC', 'Asia/Kolkata')).toBe('17:30');
    });

    it('handles Australia/Lord_Howe with its 30-minute clock change', () => {
      // Autumn fold on 2026-04-05: 02:00 LHDT (UTC+11) falls back to 01:30 LHST
      // (UTC+10:30), so 01:30 happens twice and the first is 14:30 UTC.
      expect(convertTime('2026-04-05', '01:30', 'Australia/Lord_Howe', 'UTC')).toBe('14:30');
      // Spring-forward on 2026-10-04: 02:00 LHST jumps to 02:30 LHDT, skipping
      // 02:00..02:29; 01:30 is still LHST and 02:30 is LHDT.
      expect(convertTime('2026-10-04', '01:30', 'Australia/Lord_Howe', 'UTC')).toBe('15:00');
      expect(convertTime('2026-10-04', '02:15', 'Australia/Lord_Howe', 'UTC')).toBeNull();
      expect(convertTime('2026-10-04', '02:30', 'Australia/Lord_Howe', 'UTC')).toBe('15:30');
    });

    it('builds dates across clock changes on both sides of UTC', () => {
      expect(buildDate('2026-03-08', '03:30', 'America/New_York').toISOString()).toBe(
        '2026-03-08T07:30:00.000Z',
      );
      expect(buildDate('2026-03-08', '06:30', 'America/New_York').toISOString()).toBe(
        '2026-03-08T10:30:00.000Z',
      );
      expect(buildDate('2026-11-01', '01:30', 'America/New_York').toISOString()).toBe(
        '2026-11-01T05:30:00.000Z',
      );
      expect(buildDate('2026-11-01', '05:30', 'America/New_York').toISOString()).toBe(
        '2026-11-01T10:30:00.000Z',
      );
      expect(buildDate('2026-03-29', '01:30', 'Europe/Berlin').toISOString()).toBe(
        '2026-03-29T00:30:00.000Z',
      );
      expect(buildDate('2026-03-29', '03:30', 'Europe/Berlin').toISOString()).toBe(
        '2026-03-29T01:30:00.000Z',
      );
      expect(buildDate('2026-10-25', '01:30', 'Europe/London').toISOString()).toBe(
        '2026-10-25T00:30:00.000Z',
      );
      expect(buildDate('2026-10-25', '02:30', 'Europe/London').toISOString()).toBe(
        '2026-10-25T02:30:00.000Z',
      );
    });

    it('still returns a Date for a wall time skipped by a clock change', () => {
      // A skipped wall time has no instant; buildDate reads the wall time as
      // UTC and shifts by the zone's offset at that instant.
      expect(buildDate('2026-03-08', '02:30', 'America/New_York').toISOString()).toBe(
        '2026-03-08T07:30:00.000Z',
      );
      expect(buildDate('2026-03-29', '02:30', 'Europe/Berlin').toISOString()).toBe(
        '2026-03-29T00:30:00.000Z',
      );
    });

    it('builds dates in a half-hour offset timezone', () => {
      expect(buildDate('2026-06-15', '12:00', 'Asia/Kolkata').toISOString()).toBe(
        '2026-06-15T06:30:00.000Z',
      );
      expect(buildDate('2026-06-15', '00:00', 'Asia/Kolkata').toISOString()).toBe(
        '2026-06-14T18:30:00.000Z',
      );
    });

    it('builds dates across Australia/Lord_Howe 30-minute clock changes', () => {
      expect(buildDate('2026-04-05', '01:30', 'Australia/Lord_Howe').toISOString()).toBe(
        '2026-04-04T14:30:00.000Z',
      );
      expect(buildDate('2026-04-05', '02:00', 'Australia/Lord_Howe').toISOString()).toBe(
        '2026-04-04T15:30:00.000Z',
      );
      expect(buildDate('2026-10-04', '01:30', 'Australia/Lord_Howe').toISOString()).toBe(
        '2026-10-03T15:00:00.000Z',
      );
      expect(buildDate('2026-10-04', '02:30', 'Australia/Lord_Howe').toISOString()).toBe(
        '2026-10-03T15:30:00.000Z',
      );
    });
  });

  describe('getDayMinutes', () => {
    it('computes start and end minutes in the given timezone', () => {
      expect(
        getDayMinutes(
          new Date('2026-03-02T14:00:00Z'),
          new Date('2026-03-02T15:30:00Z'),
          '2026-03-02',
          'America/Chicago',
        ),
      ).toEqual({ startMinutes: 480, endMinutes: 570 });
    });

    it('uses elapsed time when the autumn DST fold moves wall time backward', () => {
      // 01:30 CDT -> 01:15 CST in America/Chicago (45 elapsed minutes)
      expect(
        getDayMinutes(
          new Date('2026-11-01T06:30:00Z'),
          new Date('2026-11-01T07:15:00Z'),
          '2026-11-01',
          'America/Chicago',
        ),
      ).toEqual({ startMinutes: 90, endMinutes: 135 });
    });

    it('uses elapsed time when the autumn DST fold repeats the exact wall minute', () => {
      // 01:30 CDT -> 01:30 CST in America/Chicago (60 elapsed minutes)
      expect(
        getDayMinutes(
          new Date('2026-11-01T06:30:00Z'),
          new Date('2026-11-01T07:30:00Z'),
          '2026-11-01',
          'America/Chicago',
        ),
      ).toEqual({ startMinutes: 90, endMinutes: 150 });
    });

    it('keeps wall-clock endpoints after a fold when wall time advances so back-to-back events align', () => {
      // 00:30 CDT (05:30Z) -> 09:00 CST (15:00Z): 9.5 elapsed hours, ends at the 09:00 wall tick
      // so a 09:00-10:00 event does not falsely overlap it on a 24-hour grid.
      expect(
        getDayMinutes(
          new Date('2026-11-01T05:30:00Z'),
          new Date('2026-11-01T15:00:00Z'),
          '2026-11-01',
          'America/Chicago',
        ),
      ).toEqual({ startMinutes: 30, endMinutes: 540 });
    });

    it('uses elapsed time when a midnight fold ends at 00:00 on the same day', () => {
      // America/Havana falls back at 01:00 CDT -> 00:00 CST on 2026-11-01
      // 00:30 CDT (04:30Z) -> 00:00 CST (05:00Z) = 30 elapsed minutes
      expect(
        getDayMinutes(
          new Date('2026-11-01T04:30:00Z'),
          new Date('2026-11-01T05:00:00Z'),
          '2026-11-01',
          'America/Havana',
        ),
      ).toEqual({ startMinutes: 30, endMinutes: 60 });
    });

    it('handles overnight intervals ending at midnight DST transitions', () => {
      // America/Havana fall-back: 2026-10-31 23:30 CDT -> second midnight 2026-11-01 00:00 CST
      // covers 00:00..01:00 CDT on 2026-11-01 (60 minutes).
      expect(
        getDayMinutes(
          new Date('2026-11-01T03:30:00Z'),
          new Date('2026-11-01T05:00:00Z'),
          '2026-11-01',
          'America/Havana',
        ),
      ).toEqual({ startMinutes: 0, endMinutes: 60 });

      // America/Havana spring-forward: 2026-03-07 23:30 CST -> 2026-03-08 01:00 CDT
      // ends at the exact boundary of 2026-03-08 (0 elapsed minutes on 2026-03-08).
      expect(
        getDayMinutes(
          new Date('2026-03-08T04:30:00Z'),
          new Date('2026-03-08T05:00:00Z'),
          '2026-03-08',
          'America/Havana',
        ),
      ).toBeNull();
    });

    it('keeps the wall-clock span across the spring-forward DST jump', () => {
      // 01:30 CST -> 03:15 CDT in America/Chicago (45 elapsed, 105 wall minutes)
      expect(
        getDayMinutes(
          new Date('2026-03-08T07:30:00Z'),
          new Date('2026-03-08T08:15:00Z'),
          '2026-03-08',
          'America/Chicago',
        ),
      ).toEqual({ startMinutes: 90, endMinutes: 195 });
    });

    it('clips multi-day intervals and excludes off-day or midnight-ending intervals', () => {
      // 2026-03-01 23:00 CST -> 2026-03-03 01:30 CST
      const start = new Date('2026-03-02T05:00:00Z');
      const end = new Date('2026-03-03T07:30:00Z');
      expect(getDayMinutes(start, end, '2026-02-28', 'America/Chicago')).toBeNull();
      expect(getDayMinutes(start, end, '2026-03-01', 'America/Chicago')).toEqual({
        startMinutes: 1380,
        endMinutes: 1440,
      });
      expect(getDayMinutes(start, end, '2026-03-02', 'America/Chicago')).toEqual({
        startMinutes: 0,
        endMinutes: 1440,
      });
      expect(getDayMinutes(start, end, '2026-03-03', 'America/Chicago')).toEqual({
        startMinutes: 0,
        endMinutes: 90,
      });
      expect(getDayMinutes(start, end, '2026-03-04', 'America/Chicago')).toBeNull();

      // Ends at exact midnight of 2026-03-02 -> belongs only to 2026-03-01
      const midnightEnd = new Date('2026-03-02T06:00:00Z');
      expect(getDayMinutes(start, midnightEnd, '2026-03-01', 'America/Chicago')).toEqual({
        startMinutes: 1380,
        endMinutes: 1440,
      });
      expect(getDayMinutes(start, midnightEnd, '2026-03-02', 'America/Chicago')).toBeNull();
    });

    it('applies default duration when end is null and caps at 1440', () => {
      const late = new Date('2026-03-03T05:45:00Z'); // 2026-03-02 23:45 CST
      expect(getDayMinutes(late, null, '2026-03-02', 'America/Chicago')).toEqual({
        startMinutes: 1425,
        endMinutes: 1440,
      });
      expect(getDayMinutes(late, null, '2026-03-03', 'America/Chicago')).toBeNull();
    });

    it('never returns endMinutes below startMinutes for inverted instants', () => {
      const start = new Date('2026-03-02T16:00:00Z');
      const end = new Date('2026-03-02T15:00:00Z');
      expect(getDayMinutes(start, end, '2026-03-02', 'America/Chicago')).toEqual({
        startMinutes: 600,
        endMinutes: 600,
      });

      // Inverted instants inside an autumn fold where end has a higher wall minute
      expect(
        getDayMinutes(
          new Date('2026-11-01T07:15:00Z'), // 01:15 CST
          new Date('2026-11-01T06:30:00Z'), // 01:30 CDT (45 min earlier)
          '2026-11-01',
          'America/Chicago',
        ),
      ).toEqual({ startMinutes: 75, endMinutes: 75 });

      // Negative defaultDurationMinutes clamps to 0
      expect(
        getDayMinutes(new Date('2026-03-02T14:00:00Z'), null, '2026-03-02', 'America/Chicago', -15),
      ).toEqual({ startMinutes: 480, endMinutes: 480 });
    });
  });
});
