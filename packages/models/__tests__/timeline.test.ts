import { TimelineGrid } from '@daywatch/cal';
import type { CalendarEvent } from '@daywatch/cal';
import { buildTimelineModel } from '../src/timeline.js';

describe('buildTimelineModel', () => {
  it('matches TimelineGrid slot generation', () => {
    const events: CalendarEvent[] = [
      {
        id: 'event-1',
        title: 'Meeting',
        start: new Date(2026, 2, 23, 9, 0),
        end: new Date(2026, 2, 23, 10, 30),
        allDay: false,
        source: 'native',
        sourceId: 'range-1',
        editable: true,
      },
    ];

    const model = buildTimelineModel({
      date: '2026-03-23',
      events,
      startHour: 8,
      endHour: 12,
      intervalMinutes: 60,
    });

    const grid = new TimelineGrid({
      date: '2026-03-23',
      events,
      startHour: 8,
      endHour: 12,
      intervalMinutes: 60,
    });

    expect(model.slots).toEqual(grid.slots);
  });

  it('forwards userTimezone to TimelineGrid', () => {
    const events: CalendarEvent[] = [
      {
        id: 'event-tz',
        title: 'Folded',
        start: new Date('2026-11-01T06:30:00Z'), // 01:30 CDT in America/Chicago
        end: new Date('2026-11-01T07:15:00Z'), // 01:15 CST (45 elapsed min)
        allDay: false,
        source: 'native',
        sourceId: 'range-1',
        editable: true,
      },
    ];

    const model = buildTimelineModel({
      date: '2026-11-01',
      events,
      startHour: 0,
      endHour: 4,
      intervalMinutes: 60,
      userTimezone: 'America/Chicago',
    });

    expect(model.slots[1].events).toHaveLength(1);
    expect(model.slots[2].events).toHaveLength(1);
    expect(model.slots[1].events[0].height).toBeCloseTo((45 / 240) * 100, 6);
  });
});
