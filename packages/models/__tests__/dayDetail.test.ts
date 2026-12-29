import { RangeEvaluator, type DateRange } from '@daywatch/cal';
import { buildDayDetailModel } from '../src/dayDetail.js';

describe('buildDayDetailModel', () => {
  it('returns timed slots and all-day span flags for a date', () => {
    const timedRange: DateRange = {
      id: 'timed',
      label: 'Workout',
      dates: ['2026-03-23'],
      startTime: '09:00',
      endTime: '10:00',
    };
    const allDayRange: DateRange = {
      id: 'all-day',
      label: 'Conference',
      fromDate: '2026-03-22',
      toDate: '2026-03-24',
    };

    const detail = buildDayDetailModel('2026-03-23', [timedRange, allDayRange]);

    expect(detail.timeSlots).toEqual([
      {
        startTime: '09:00',
        endTime: '10:00',
        duration: 60,
        rangeId: 'timed',
        label: 'Workout',
      },
    ]);
    expect(detail.allDayRanges).toEqual([
      {
        rangeId: 'all-day',
        label: 'Conference',
        isStart: false,
        isEnd: false,
        isContinuation: true,
      },
    ]);
  });

  it('carries overnight duration continuations into the spill day sorted before later slots', () => {
    const lateShift: DateRange = {
      id: 'late',
      label: 'Late shift',
      dates: ['2026-12-28'],
      startTime: '23:00',
      duration: 120,
    };
    const morningStandup: DateRange = {
      id: 'standup',
      label: 'Standup',
      dates: ['2026-12-29'],
      startTime: '09:00',
      endTime: '09:30',
    };

    const detail = buildDayDetailModel('2026-12-29', [morningStandup, lateShift], 'UTC');

    expect(detail.timeSlots).toEqual([
      {
        startTime: '00:00',
        endTime: '01:00',
        duration: 60,
        rangeId: 'late',
        label: 'Late shift',
      },
      {
        startTime: '09:00',
        endTime: '09:30',
        duration: 30,
        rangeId: 'standup',
        label: 'Standup',
      },
    ]);
    expect(detail.allDayRanges).toEqual([]);
  });

  it('carries multi-day duration continuations across interior and final days', () => {
    const hackathon: DateRange = {
      id: 'hack',
      label: 'Hackathon',
      dates: ['2026-04-01'],
      startTime: '09:00',
      duration: 4320,
    };

    expect(buildDayDetailModel('2026-04-02', [hackathon], 'UTC')).toEqual({
      timeSlots: [
        {
          startTime: '00:00',
          endTime: '24:00',
          duration: 1440,
          rangeId: 'hack',
          label: 'Hackathon',
        },
      ],
      allDayRanges: [],
    });

    expect(buildDayDetailModel('2026-04-04', [hackathon], 'UTC')).toEqual({
      timeSlots: [
        {
          startTime: '00:00',
          endTime: '09:00',
          duration: 540,
          rangeId: 'hack',
          label: 'Hackathon',
        },
      ],
      allDayRanges: [],
    });

    expect(buildDayDetailModel('2026-04-05', [hackathon], 'UTC')).toEqual({
      timeSlots: [],
      allDayRanges: [],
    });
  });

  it('includes both carried and newly starting slots for recurring overnight ranges', () => {
    const nightWatch: DateRange = {
      id: 'watch',
      label: 'Night watch',
      fromDate: '2026-04-01',
      toDate: '2026-04-02',
      everyWeekday: [3, 4],
      startTime: '23:00',
      endTime: '01:00',
      duration: 120,
    };

    expect(buildDayDetailModel('2026-04-02', [nightWatch], 'UTC').timeSlots).toEqual([
      {
        startTime: '00:00',
        endTime: '01:00',
        duration: 60,
        rangeId: 'watch',
        label: 'Night watch',
      },
      {
        startTime: '23:00',
        endTime: '01:00',
        duration: 120,
        rangeId: 'watch',
        label: 'Night watch',
      },
    ]);

    expect(buildDayDetailModel('2026-04-03', [nightWatch], 'UTC').timeSlots).toEqual([
      {
        startTime: '00:00',
        endTime: '01:00',
        duration: 60,
        rangeId: 'watch',
        label: 'Night watch',
      },
    ]);
  });

  it('preserves transparent overnight continuations and transparent all-day ranges', () => {
    const transparentOvernight: DateRange = {
      id: 'fyi-night',
      label: 'On-call FYI',
      dates: ['2026-12-28'],
      startTime: '23:00',
      duration: 120,
      transparency: 'transparent',
    };
    const legacyTransparentOvernight: DateRange = {
      id: 'legacy-night',
      label: 'Legacy FYI',
      dates: ['2026-12-28'],
      startTime: '23:30',
      duration: 120,
      metadata: { transparent: true },
    };
    const transparentAllDay: DateRange = {
      id: 'holiday',
      label: 'Holiday',
      dates: ['2026-12-29'],
      transparency: 'transparent',
    };

    const detail = buildDayDetailModel(
      '2026-12-29',
      [transparentOvernight, legacyTransparentOvernight, transparentAllDay],
      'UTC',
    );

    expect(detail.timeSlots).toEqual([
      {
        startTime: '00:00',
        endTime: '01:00',
        duration: 60,
        rangeId: 'fyi-night',
        label: 'On-call FYI',
      },
      {
        startTime: '00:00',
        endTime: '01:30',
        duration: 90,
        rangeId: 'legacy-night',
        label: 'Legacy FYI',
      },
    ]);
    expect(detail.allDayRanges).toEqual([
      {
        rangeId: 'holiday',
        label: 'Holiday',
        isStart: true,
        isEnd: true,
        isContinuation: false,
      },
    ]);
  });

  it('does not duplicate slots for continuous multi-day timed spans', () => {
    const onCall: DateRange = {
      id: 'on-call',
      label: 'On-call',
      fromDate: '2026-03-20',
      toDate: '2026-03-22',
      startTime: '09:00',
      endTime: '10:00',
      duration: 2940,
    };

    const slotsByDay = ['2026-03-20', '2026-03-21', '2026-03-22', '2026-03-23'].map((d) =>
      buildDayDetailModel(d, [onCall], 'UTC').timeSlots.map((s) => `${s.startTime}-${s.endTime}`),
    );

    expect(slotsByDay).toEqual([['09:00-24:00'], ['00:00-24:00'], ['00:00-10:00'], []]);
  });

  it('handles exact-midnight endings, timezone-converted carry, and DST-gapped timed ranges', () => {
    const endsAtMidnight: DateRange = {
      id: 'midnight',
      label: 'Late show',
      dates: ['2026-12-28'],
      startTime: '22:00',
      endTime: '00:00',
      duration: 120,
    };
    expect(buildDayDetailModel('2026-12-29', [endsAtMidnight], 'UTC')).toEqual({
      timeSlots: [],
      allDayRanges: [],
    });

    // 22:30 America/Chicago resolves to 23:30 America/New_York; 90m spills 00:00–01:00 on the next day.
    const tzOvernight: DateRange = {
      id: 'tz-carry',
      label: 'Deploy window',
      dates: ['2026-12-28'],
      startTime: '22:30',
      duration: 90,
      timezone: 'America/Chicago',
    };
    expect(buildDayDetailModel('2026-12-29', [tzOvernight], 'America/New_York').timeSlots).toEqual([
      {
        startTime: '00:00',
        endTime: '01:00',
        duration: 60,
        rangeId: 'tz-carry',
        label: 'Deploy window',
      },
    ]);

    // 02:30 does not exist on US spring-forward day; a timed range must not leak into allDayRanges.
    const dstGap: DateRange = {
      id: 'dst-gap',
      label: 'Skipped job',
      dates: ['2026-03-08'],
      startTime: '02:30',
      duration: 60,
      timezone: 'America/New_York',
    };
    expect(buildDayDetailModel('2026-03-08', [dstGap], 'America/New_York')).toEqual({
      timeSlots: [],
      allDayRanges: [],
    });
  });

  it('preserves displayType on all-day ranges and accepts a prebuilt RangeEvaluator', () => {
    const evaluator = new RangeEvaluator('UTC');
    const span: DateRange = {
      id: 'trip',
      label: 'Trip',
      fromDate: '2026-03-22',
      toDate: '2026-03-24',
      displayType: 'span',
    };

    expect(buildDayDetailModel('2026-03-23', [span], evaluator).allDayRanges).toEqual([
      {
        rangeId: 'trip',
        label: 'Trip',
        isStart: false,
        isEnd: false,
        isContinuation: true,
        displayType: 'span',
      },
    ]);
  });
});
