import { TimelineGrid, computeEventPositions } from '../src/timeline.js';
import type { CalendarEvent } from '../src/types.js';

function makeEvent(
  id: string,
  startHour: number,
  startMinute: number,
  endHour: number,
  endMinute: number,
): CalendarEvent {
  return {
    id,
    title: id,
    start: new Date(2026, 2, 21, startHour, startMinute),
    end: new Date(2026, 2, 21, endHour, endMinute),
    allDay: false,
    source: 'native',
    sourceId: id,
    editable: true,
  };
}

describe('TimelineGrid', () => {
  it('generates correct number of slots', () => {
    const grid = new TimelineGrid({
      date: '2026-03-21',
      events: [],
      startHour: 8,
      endHour: 18,
      intervalMinutes: 60,
    });

    // 8am to 6pm = 10 hours = 10 slots at 60min granularity
    expect(grid.slots).toHaveLength(10);
    expect(grid.slots[0].time).toBe('08:00');
    expect(grid.slots[9].time).toBe('17:00');
  });

  it('generates 30-minute slots', () => {
    const grid = new TimelineGrid({
      date: '2026-03-21',
      events: [],
      startHour: 9,
      endHour: 10,
      intervalMinutes: 30,
    });

    expect(grid.slots).toHaveLength(2);
    expect(grid.slots[0].time).toBe('09:00');
    expect(grid.slots[1].time).toBe('09:30');
  });

  it('generates 15-minute slots', () => {
    const grid = new TimelineGrid({
      date: '2026-03-21',
      events: [],
      startHour: 9,
      endHour: 10,
      intervalMinutes: 15,
    });

    expect(grid.slots).toHaveLength(4);
  });

  it('places events in overlapping slots', () => {
    const event = makeEvent('meeting', 9, 0, 10, 30);

    const grid = new TimelineGrid({
      date: '2026-03-21',
      events: [event],
      startHour: 8,
      endHour: 12,
      intervalMinutes: 60,
    });

    // 8:00 slot — no events
    expect(grid.slots[0].events).toHaveLength(0);
    // 9:00 slot — event starts here
    expect(grid.slots[1].events).toHaveLength(1);
    // 10:00 slot — event still here (ends at 10:30)
    expect(grid.slots[2].events).toHaveLength(1);
    // 11:00 slot — event ended
    expect(grid.slots[3].events).toHaveLength(0);
  });

  it('defaults to full day (0-24) with 60min slots', () => {
    const grid = new TimelineGrid({
      date: '2026-03-21',
      events: [],
    });

    expect(grid.slots).toHaveLength(24);
    expect(grid.slots[0].time).toBe('00:00');
    expect(grid.slots[23].time).toBe('23:00');
  });
});

describe('computeEventPositions', () => {
  it('positions non-overlapping events in column 0', () => {
    const events = [makeEvent('a', 9, 0, 10, 0), makeEvent('b', 11, 0, 12, 0)];

    const positioned = computeEventPositions(events, 0, 24);
    expect(positioned).toHaveLength(2);
    expect(positioned[0].column).toBe(0);
    expect(positioned[1].column).toBe(0);
    expect(positioned[0].totalColumns).toBe(1);
    expect(positioned[1].totalColumns).toBe(1);
  });

  it('assigns separate columns to overlapping events', () => {
    const events = [makeEvent('a', 9, 0, 11, 0), makeEvent('b', 10, 0, 12, 0)];

    const positioned = computeEventPositions(events, 0, 24);
    expect(positioned).toHaveLength(2);

    const columns = positioned.map((p) => p.column).sort();
    expect(columns).toEqual([0, 1]);
    expect(positioned[0].totalColumns).toBe(2);
    expect(positioned[1].totalColumns).toBe(2);
  });

  it('handles three overlapping events', () => {
    const events = [
      makeEvent('a', 9, 0, 12, 0),
      makeEvent('b', 10, 0, 13, 0),
      makeEvent('c', 11, 0, 14, 0),
    ];

    const positioned = computeEventPositions(events, 0, 24);
    expect(positioned).toHaveLength(3);

    const columns = positioned.map((p) => p.column).sort();
    expect(columns).toEqual([0, 1, 2]);
    expect(positioned[0].totalColumns).toBe(3);
  });

  it('calculates top and height as percentages', () => {
    const events = [makeEvent('a', 6, 0, 12, 0)]; // 6am-noon on a 0-24 grid

    const positioned = computeEventPositions(events, 0, 24);
    expect(positioned[0].top).toBe(25); // 6/24 = 25%
    expect(positioned[0].height).toBe(25); // 6 hours / 24 hours = 25%
  });

  it('calculates positions for custom hour range', () => {
    const events = [makeEvent('a', 9, 0, 10, 0)]; // 1 hour event

    const positioned = computeEventPositions(events, 8, 18); // 10 hour window
    expect(positioned[0].top).toBe(10); // 1 hour into 10 hour window = 10%
    expect(positioned[0].height).toBe(10); // 1 hour of 10 hour window = 10%
  });

  it('returns empty for empty input', () => {
    expect(computeEventPositions([])).toEqual([]);
  });

  it('reuses columns when earlier events end', () => {
    const events = [
      makeEvent('a', 9, 0, 10, 0), // column 0, ends at 10
      makeEvent('b', 9, 0, 10, 0), // column 1, overlaps with a
      makeEvent('c', 10, 30, 12, 0), // column 0, both a and b have ended
    ];

    const positioned = computeEventPositions(events, 0, 24);
    expect(positioned).toHaveLength(3);

    // Events a and b overlap, so 2 columns for that group
    // Event c starts after both a and b end, so it gets its own group
    const eventC = positioned.find((p) => p.event.id === 'c');
    expect(eventC?.column).toBe(0);
    expect(eventC?.totalColumns).toBe(1);
  });

  it('uses elapsed time instead of negative height across the autumn DST fold', () => {
    // 2026-11-01 in America/Chicago: 01:30 CDT -> 01:15 CST (45 elapsed minutes)
    const folded: CalendarEvent = {
      id: 'folded',
      title: 'Folded',
      start: new Date('2026-11-01T06:30:00Z'),
      end: new Date('2026-11-01T07:15:00Z'),
      allDay: false,
      source: 'native',
      sourceId: 'folded',
      editable: true,
    };

    const positioned = computeEventPositions([folded], 0, 24, {
      date: '2026-11-01',
      timezone: 'America/Chicago',
    });

    expect(positioned).toHaveLength(1);
    expect(positioned[0].top).toBeCloseTo((90 / 1440) * 100, 6);
    expect(positioned[0].height).toBeCloseTo((45 / 1440) * 100, 6);
  });

  it('handles equal wall times across the autumn DST fold', () => {
    // 01:30 CDT -> 01:30 CST (60 elapsed minutes)
    const repeated: CalendarEvent = {
      id: 'repeated',
      title: 'Repeated',
      start: new Date('2026-11-01T06:30:00Z'),
      end: new Date('2026-11-01T07:30:00Z'),
      allDay: false,
      source: 'native',
      sourceId: 'repeated',
      editable: true,
    };

    const positioned = computeEventPositions([repeated], 0, 24, {
      date: '2026-11-01',
      timezone: 'America/Chicago',
    });

    expect(positioned).toHaveLength(1);
    expect(positioned[0].top).toBeCloseTo((90 / 1440) * 100, 6);
    expect(positioned[0].height).toBeCloseTo((60 / 1440) * 100, 6);
  });

  it('keeps wall-clock span across the spring-forward DST jump', () => {
    // 2026-03-08 in America/Chicago: 01:30 CST -> 03:15 CDT (45 elapsed minutes, 105 wall-clock minutes)
    const jumped: CalendarEvent = {
      id: 'jumped',
      title: 'Jumped',
      start: new Date('2026-03-08T07:30:00Z'),
      end: new Date('2026-03-08T08:15:00Z'),
      allDay: false,
      source: 'native',
      sourceId: 'jumped',
      editable: true,
    };

    const positioned = computeEventPositions([jumped], 0, 24, {
      date: '2026-03-08',
      timezone: 'America/Chicago',
    });

    expect(positioned).toHaveLength(1);
    expect(positioned[0].top).toBeCloseTo((90 / 1440) * 100, 6);
    expect(positioned[0].height).toBeCloseTo((105 / 1440) * 100, 6);
  });

  it('uses explicit timezone instead of host timezone', () => {
    const meeting: CalendarEvent = {
      id: 'meeting',
      title: 'Meeting',
      start: new Date('2026-03-02T14:00:00Z'), // 08:00 CST in Chicago, 23:00 JST in Tokyo
      end: new Date('2026-03-02T15:00:00Z'), // 09:00 CST in Chicago, 00:00+1 JST in Tokyo
      allDay: false,
      source: 'native',
      sourceId: 'meeting',
      editable: true,
    };

    const chicago = computeEventPositions([meeting], 0, 24, {
      date: '2026-03-02',
      timezone: 'America/Chicago',
    });
    const tokyo = computeEventPositions([meeting], 0, 24, {
      date: '2026-03-02',
      timezone: 'Asia/Tokyo',
    });

    expect(chicago).toHaveLength(1);
    expect(chicago[0].top).toBeCloseTo((480 / 1440) * 100, 6);
    expect(chicago[0].height).toBeCloseTo((60 / 1440) * 100, 6);

    expect(tokyo).toHaveLength(1);
    expect(tokyo[0].top).toBeCloseTo(((23 * 60) / 1440) * 100, 6);
    expect(tokyo[0].height).toBeCloseTo((60 / 1440) * 100, 6);
  });

  it('produces non-negative height across the autumn DST fold without explicit options', () => {
    const originalTz = process.env.TZ;
    process.env.TZ = 'America/Chicago';
    try {
      const folded: CalendarEvent = {
        id: 'folded-local',
        title: 'Folded local',
        start: new Date('2026-11-01T06:30:00Z'),
        end: new Date('2026-11-01T07:15:00Z'),
        allDay: false,
        source: 'native',
        sourceId: 'folded-local',
        editable: true,
      };

      const positioned = computeEventPositions([folded], 0, 24);
      expect(positioned).toHaveLength(1);
      expect(positioned[0].top).toBeCloseTo((90 / 1440) * 100, 6);
      expect(positioned[0].height).toBeCloseTo((45 / 1440) * 100, 6);
    } finally {
      if (originalTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTz;
      }
    }
  });

  it('clips overnight events to the requested date and excludes off-day events', () => {
    const events: CalendarEvent[] = [
      {
        id: 'from-yesterday',
        title: 'From yesterday',
        start: new Date('2026-03-02T05:00:00Z'), // 2026-03-01 23:00 CST
        end: new Date('2026-03-02T07:30:00Z'), // 2026-03-02 01:30 CST
        allDay: false,
        source: 'native',
        sourceId: 'from-yesterday',
        editable: true,
      },
      {
        id: 'into-tomorrow',
        title: 'Into tomorrow',
        start: new Date('2026-03-03T05:00:00Z'), // 2026-03-02 23:00 CST
        end: new Date('2026-03-03T07:00:00Z'), // 2026-03-03 01:00 CST
        allDay: false,
        source: 'native',
        sourceId: 'into-tomorrow',
        editable: true,
      },
      {
        id: 'ended-at-midnight',
        title: 'Ended at midnight',
        start: new Date('2026-03-02T05:00:00Z'), // 2026-03-01 23:00 CST
        end: new Date('2026-03-02T06:00:00Z'), // 2026-03-02 00:00 CST
        allDay: false,
        source: 'native',
        sourceId: 'ended-at-midnight',
        editable: true,
      },
    ];

    const positioned = computeEventPositions(events, 0, 24, {
      date: '2026-03-02',
      timezone: 'America/Chicago',
    });

    expect(positioned.map((p) => p.event.id)).toEqual(['from-yesterday', 'into-tomorrow']);
    expect(positioned[0].top).toBe(0);
    expect(positioned[0].height).toBeCloseTo((90 / 1440) * 100, 6);
    expect(positioned[1].top).toBeCloseTo(((23 * 60) / 1440) * 100, 6);
    expect(positioned[1].height).toBeCloseTo((60 / 1440) * 100, 6);
  });

  it('TimelineGrid respects userTimezone across the autumn DST fold', () => {
    const folded: CalendarEvent = {
      id: 'folded',
      title: 'Folded',
      start: new Date('2026-11-01T06:30:00Z'), // 01:30 CDT
      end: new Date('2026-11-01T07:15:00Z'), // 01:15 CST (45 min -> 01:30..02:15 on fixed grid)
      allDay: false,
      source: 'native',
      sourceId: 'folded',
      editable: true,
    };

    const grid = new TimelineGrid({
      date: '2026-11-01',
      events: [folded],
      startHour: 0,
      endHour: 4,
      intervalMinutes: 60,
      userTimezone: 'America/Chicago',
    });

    expect(grid.slots[0].events).toHaveLength(0); // 00:00
    expect(grid.slots[1].events).toHaveLength(1); // 01:00
    expect(grid.slots[2].events).toHaveLength(1); // 02:00 (01:30 + 45m = 02:15)
    expect(grid.slots[3].events).toHaveLength(0); // 03:00
    expect(grid.slots[1].events[0].height).toBeCloseTo((45 / 240) * 100, 6);
  });

  it('clips events against custom startHour/endHour windows without negative height', () => {
    const overnight: CalendarEvent = {
      id: 'overnight',
      title: 'Overnight',
      start: new Date('2026-03-02T05:00:00Z'), // 2026-03-01 23:00 CST
      end: new Date('2026-03-02T16:00:00Z'), // 2026-03-02 10:00 CST
      allDay: false,
      source: 'native',
      sourceId: 'overnight',
      editable: true,
    };
    const afterWindow: CalendarEvent = {
      id: 'late',
      title: 'Late',
      start: new Date('2026-03-03T02:00:00Z'), // 2026-03-02 20:00 CST
      end: new Date('2026-03-03T03:00:00Z'), // 2026-03-02 21:00 CST
      allDay: false,
      source: 'native',
      sourceId: 'late',
      editable: true,
    };

    const positioned = computeEventPositions([overnight, afterWindow], 8, 18, {
      date: '2026-03-02',
      timezone: 'America/Chicago',
    });

    const ov = positioned.find((p) => p.event.id === 'overnight');
    const late = positioned.find((p) => p.event.id === 'late');
    expect(ov?.top).toBe(0);
    expect(ov?.height).toBeCloseTo(20, 6); // 08:00..10:00 of 10h window
    expect(late?.top).toBe(100);
    expect(late?.height).toBe(0);
    expect(computeEventPositions([overnight], 18, 8)).toEqual([]);
  });
});
