import { TimelineGrid } from '@daywatch/cal';
import type { CalendarEvent, TimelineSlot } from '@daywatch/cal';

export interface TimelineModelConfig {
  /** Which day (YYYY-MM-DD) */
  date: string;
  /** Normalized events for this day */
  events: CalendarEvent[];
  /** Start hour (0-23). Default: 0 */
  startHour?: number;
  /** End hour (1-24). Default: 24 */
  endHour?: number;
  /** Slot granularity in minutes: 15, 30, or 60. Default: 60 */
  intervalMinutes?: number;
  /** IANA timezone for reading event wall times. Default: runtime local timezone */
  userTimezone?: string;
}

export interface TimelineModel {
  /** Timeline slots with positioned events */
  slots: TimelineSlot[];
}

export function buildTimelineModel(config: TimelineModelConfig): TimelineModel {
  const { date, events, startHour, endHour, intervalMinutes, userTimezone } = config;

  const grid = new TimelineGrid({
    date,
    events,
    startHour,
    endHour,
    intervalMinutes,
    userTimezone,
  });

  return { slots: grid.slots };
}
