import type {
  TimelineGridConfig,
  TimelineSlot,
  PositionedEvent,
  CalendarEvent,
  ComputeEventPositionsOptions,
} from './types.js';
import { formatDate, formatDateInTimezone, formatTime, getDayMinutes } from './time.js';
import type { DayMinutes } from './time.js';

function resolveEventDayMinutes(
  event: CalendarEvent,
  date?: string,
  timezone?: string,
): DayMinutes | null {
  const targetDate =
    date ?? (timezone ? formatDateInTimezone(event.start, timezone) : formatDate(event.start));
  return getDayMinutes(event.start, event.end, targetDate, timezone);
}

interface PositionedSpan {
  positioned: PositionedEvent;
  startMin: number;
  endMin: number;
}

/**
 * TimelineGrid — produces the data structure for rendering hourly/timeline
 * day views. Handles event positioning including overlap detection for
 * side-by-side concurrent events.
 */
export class TimelineGrid {
  slots: TimelineSlot[];

  private date: string;
  private startHour: number;
  private endHour: number;
  private intervalMinutes: number;
  private events: CalendarEvent[];
  private userTimezone?: string;

  constructor(config: TimelineGridConfig) {
    this.date = config.date;
    this.startHour = config.startHour ?? 0;
    this.endHour = config.endHour ?? 24;
    this.intervalMinutes = config.intervalMinutes ?? 60;
    this.events = config.events;
    this.userTimezone = config.userTimezone;
    this.slots = this.generate();
  }

  private generate(): TimelineSlot[] {
    const slots: TimelineSlot[] = [];
    const positionedSpans = computePositionedSpans(this.events, this.startHour, this.endHour, {
      date: this.date,
      timezone: this.userTimezone,
    });

    let currentMinutes = this.startHour * 60;
    const endMinutes = this.endHour * 60;

    while (currentMinutes < endMinutes) {
      const hour = Math.floor(currentMinutes / 60);
      const minute = currentMinutes % 60;
      const time = formatTime(hour, minute);

      // Find events that overlap this slot
      const slotEnd = currentMinutes + this.intervalMinutes;
      const overlapping = positionedSpans
        .filter(({ startMin, endMin }) => startMin < slotEnd && endMin > currentMinutes)
        .map(({ positioned }) => positioned);

      slots.push({
        time,
        hour,
        minute,
        events: overlapping,
      });

      currentMinutes += this.intervalMinutes;
    }

    return slots;
  }
}

/**
 * Compute positioned events with column assignments for overlapping events.
 * Uses a greedy column-assignment algorithm.
 */
export function computeEventPositions(
  events: CalendarEvent[],
  startHour: number = 0,
  endHour: number = 24,
  options?: ComputeEventPositionsOptions,
): PositionedEvent[] {
  return computePositionedSpans(events, startHour, endHour, options).map(
    ({ positioned }) => positioned,
  );
}

function computePositionedSpans(
  events: CalendarEvent[],
  startHour: number,
  endHour: number,
  options?: ComputeEventPositionsOptions,
): PositionedSpan[] {
  if (events.length === 0) return [];

  const totalMinutes = (endHour - startHour) * 60;
  if (totalMinutes <= 0) return [];
  const timelineStart = startHour * 60;
  const timelineEnd = endHour * 60;
  const date = options?.date;
  const timezone = options?.timezone;

  const entries: Array<{ event: CalendarEvent; startMin: number; endMin: number }> = [];
  for (const event of events) {
    const span = resolveEventDayMinutes(event, date, timezone);
    if (!span) continue;
    entries.push({ event, startMin: span.startMinutes, endMin: span.endMinutes });
  }
  if (entries.length === 0) return [];

  // Sort by start time, then by duration (longer first)
  entries.sort((a, b) => {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin;
    return b.endMin - b.startMin - (a.endMin - a.startMin); // Longer events first
  });

  // Assign columns using a greedy approach
  // Track when each column becomes free
  const columnEnds: number[] = [];
  const assignments: Array<{
    event: CalendarEvent;
    column: number;
    startMin: number;
    endMin: number;
  }> = [];

  for (const entry of entries) {
    // Find the first available column
    let assignedColumn = -1;
    for (let col = 0; col < columnEnds.length; col++) {
      if (columnEnds[col] <= entry.startMin) {
        assignedColumn = col;
        columnEnds[col] = entry.endMin;
        break;
      }
    }

    if (assignedColumn === -1) {
      assignedColumn = columnEnds.length;
      columnEnds.push(entry.endMin);
    }

    assignments.push({
      event: entry.event,
      column: assignedColumn,
      startMin: entry.startMin,
      endMin: entry.endMin,
    });
  }

  // Compute total columns for each group of overlapping events
  // We need to find connected components of overlapping events
  const groups = findOverlapGroups(assignments);

  const positioned: PositionedSpan[] = [];

  for (const group of groups) {
    const maxColumn = Math.max(...group.map((a) => a.column)) + 1;

    for (const assignment of group) {
      const clippedStart = Math.min(timelineEnd, Math.max(timelineStart, assignment.startMin));
      const clippedEnd = Math.min(timelineEnd, Math.max(clippedStart, assignment.endMin));
      const top = ((clippedStart - timelineStart) / totalMinutes) * 100;
      const height = ((clippedEnd - clippedStart) / totalMinutes) * 100;

      positioned.push({
        positioned: {
          event: assignment.event,
          top,
          height,
          column: assignment.column,
          totalColumns: maxColumn,
        },
        startMin: assignment.startMin,
        endMin: assignment.endMin,
      });
    }
  }

  return positioned;
}

/**
 * Find groups of events that overlap with each other (connected components).
 */
function findOverlapGroups(
  assignments: Array<{
    event: CalendarEvent;
    column: number;
    startMin: number;
    endMin: number;
  }>,
): Array<
  Array<{
    event: CalendarEvent;
    column: number;
    startMin: number;
    endMin: number;
  }>
> {
  if (assignments.length === 0) return [];

  const sorted = [...assignments].sort((a, b) => a.startMin - b.startMin);
  const groups: Array<Array<(typeof sorted)[number]>> = [];
  let currentGroup: Array<(typeof sorted)[number]> = [sorted[0]];
  let groupEnd = sorted[0].endMin;

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].startMin < groupEnd) {
      // Overlaps with current group
      currentGroup.push(sorted[i]);
      groupEnd = Math.max(groupEnd, sorted[i].endMin);
    } else {
      // New group
      groups.push(currentGroup);
      currentGroup = [sorted[i]];
      groupEnd = sorted[i].endMin;
    }
  }

  groups.push(currentGroup);
  return groups;
}
