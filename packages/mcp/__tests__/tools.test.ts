import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DateRange } from '@daywatch/cal';
import type { GCalEvent, MsftGraphEvent } from '@daywatch/cal-adapters';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';

import { handleToolCall } from '../src/server.js';
import { CalendarSession } from '../src/state.js';

const testRanges: DateRange[] = [
  {
    id: 'standup',
    label: 'Daily Standup',
    everyWeekday: [1, 2, 3, 4, 5],
    startTime: '09:00',
    endTime: '09:30',
    duration: 30,
  },
  {
    id: 'review',
    label: 'Code Review',
    dates: ['2026-03-25'],
    startTime: '09:15',
    endTime: '10:00',
    duration: 45,
  },
  {
    id: 'holiday',
    label: 'Holiday',
    dates: ['2026-03-21'],
  },
  {
    id: 'sprint',
    label: 'Sprint Planning',
    everyWeekday: [1],
    startTime: '14:00',
    endTime: '15:00',
    duration: 60,
    fromDate: '2026-03-01',
    toDate: '2026-06-30',
  },
];

function getTextContent(result: CallToolResult): string {
  const entry = result.content.find((item) => item.type === 'text');
  if (!entry) {
    throw new Error('Expected text content in tool result.');
  }

  return entry.text;
}

function parseJsonContent<T>(result: CallToolResult): T {
  return JSON.parse(getTextContent(result)) as T;
}

function createLoadedSession(): CalendarSession {
  const session = new CalendarSession('UTC');
  session.loadCalendar('work', testRanges, 'ranges');
  return session;
}

describe('handleToolCall (action-enum toolset)', () => {
  describe('calendar', () => {
    it('loads DateRange JSON and returns session metadata', async () => {
      const session = new CalendarSession('UTC');

      const result = await handleToolCall(session, 'calendar', {
        action: 'load',
        source: 'ranges',
        data: JSON.stringify(testRanges),
        id: 'work',
      });

      expect(result.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          calendars_loaded: number;
          ranges_loaded: number;
          calendar_id: string;
          source: string;
          timezone: string;
          effective_window: { from: string; to: string } | null;
          detected_data_window: { from: string; to: string } | null;
          sample_labels: string[];
          has_more_labels: boolean;
        }>(result),
      ).toEqual({
        calendars_loaded: 1,
        ranges_loaded: 4,
        calendar_id: 'work',
        source: 'ranges',
        timezone: 'UTC',
        effective_window: null,
        detected_data_window: null,
        sample_labels: ['Daily Standup', 'Code Review', 'Holiday', 'Sprint Planning'],
        has_more_labels: false,
      });
    });

    it('auto-detects an alternate data window when loading ICS without an explicit window', async () => {
      const session = new CalendarSession('UTC');

      const result = await handleToolCall(session, 'calendar', {
        action: 'load',
        source: 'ics',
        data: [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:school-day',
          'DTSTART;VALUE=DATE:20240901',
          'DTEND;VALUE=DATE:20240902',
          'SUMMARY:First Day of School',
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n'),
        id: 'school',
      });

      expect(result.isError).toBeUndefined();
      const body = parseJsonContent<{
        ranges_loaded: number;
        effective_window: { from: string; to: string };
        detected_data_window: { from: string; to: string };
        sample_labels: string[];
      }>(result);
      expect(body.ranges_loaded).toBe(1);
      expect(body.sample_labels).toEqual(['First Day of School']);
      expect(body.effective_window).toEqual(body.detected_data_window);
    });

    it('loads Google Calendar JSON, keeping transparent events as free and surfacing busy all-day conflicts', async () => {
      const session = new CalendarSession('UTC');
      const gcalEvents: GCalEvent[] = [
        {
          id: 'ooo',
          summary: 'Out of office',
          status: 'confirmed',
          eventType: 'outOfOffice',
          start: { date: '2026-03-25' },
          end: { date: '2026-03-26' },
        },
        {
          id: 'fyi',
          summary: 'Launch window FYI',
          status: 'confirmed',
          transparency: 'transparent',
          start: { dateTime: '2026-03-25T10:00:00Z', timeZone: 'UTC' },
          end: { dateTime: '2026-03-25T11:00:00Z', timeZone: 'UTC' },
        },
        {
          id: 'mtg',
          summary: 'Design review',
          status: 'confirmed',
          start: { dateTime: '2026-03-25T10:00:00Z', timeZone: 'UTC' },
          end: { dateTime: '2026-03-25T11:00:00Z', timeZone: 'UTC' },
        },
        {
          id: 'declined',
          summary: 'Skipped sync',
          status: 'confirmed',
          myResponseStatus: 'declined',
          start: { dateTime: '2026-03-25T10:00:00Z', timeZone: 'UTC' },
          end: { dateTime: '2026-03-25T11:00:00Z', timeZone: 'UTC' },
        },
      ];

      const loaded = await handleToolCall(session, 'calendar', {
        action: 'load',
        source: 'gcal',
        data: JSON.stringify(gcalEvents),
        id: 'work',
      });
      expect(loaded.isError).toBeUndefined();
      expect(parseJsonContent<{ ranges_loaded: number }>(loaded).ranges_loaded).toBe(3);

      const conflicts = await handleToolCall(session, 'find', {
        action: 'conflicts',
        from: '2026-03-25',
        to: '2026-03-25',
      });
      expect(conflicts.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          conflicts: Array<{
            range_a: { id: string; all_day?: boolean; event_type?: string };
            range_b: { id: string };
          }>;
        }>(conflicts).conflicts,
      ).toEqual([
        expect.objectContaining({
          range_a: expect.objectContaining({ id: 'ooo', all_day: true, event_type: 'outOfOffice' }),
          range_b: expect.objectContaining({ id: 'mtg' }),
        }),
      ]);
    });

    it('loads Microsoft Graph JSON from file path and respects include_tentative', async () => {
      const session = new CalendarSession('UTC');
      const msftEvents: MsftGraphEvent[] = [
        {
          id: 'ms-1',
          subject: 'Sprint Sync',
          isAllDay: false,
          isCancelled: false,
          showAs: 'busy',
          start: { dateTime: '2026-03-25T09:00:00', timeZone: 'UTC' },
          end: { dateTime: '2026-03-25T10:00:00', timeZone: 'UTC' },
        },
        {
          id: 'ms-2',
          subject: 'Tentative Coffee',
          isAllDay: false,
          isCancelled: false,
          showAs: 'tentative',
          start: { dateTime: '2026-03-25T11:00:00', timeZone: 'UTC' },
          end: { dateTime: '2026-03-25T11:30:00', timeZone: 'UTC' },
        },
      ];

      const dir = mkdtempSync(join(tmpdir(), 'daywatch-mcp-msft-'));
      try {
        const filePath = join(dir, 'msft.json');
        writeFileSync(filePath, JSON.stringify({ events: msftEvents }));

        const loaded = await handleToolCall(session, 'calendar', {
          action: 'load',
          source: 'msft',
          path: filePath,
          id: 'outlook',
          include_tentative: false,
        });
        expect(loaded.isError).toBeUndefined();
        expect(
          parseJsonContent<{ ranges_loaded: number; sample_labels: string[] }>(loaded),
        ).toMatchObject({
          ranges_loaded: 1,
          sample_labels: ['Sprint Sync'],
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('loads an .ics file by path without requiring source', async () => {
      const session = new CalendarSession('UTC');
      const dir = mkdtempSync(join(tmpdir(), 'daywatch-mcp-ics-'));
      try {
        const filePath = join(dir, 'simple.ics');
        writeFileSync(
          filePath,
          [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'BEGIN:VEVENT',
            'UID:disk-1',
            'DTSTART:20260325T090000Z',
            'DTEND:20260325T100000Z',
            'SUMMARY:Disk Event',
            'END:VEVENT',
            'END:VCALENDAR',
          ].join('\r\n'),
        );

        const loaded = await handleToolCall(session, 'calendar', {
          action: 'load',
          path: filePath,
          id: 'simple',
          window_from: '2026-03-01',
          window_to: '2026-03-31',
        });
        expect(loaded.isError).toBeUndefined();
        expect(
          parseJsonContent<{ source: string; ranges_loaded: number; sample_labels: string[] }>(
            loaded,
          ),
        ).toMatchObject({
          source: 'ics',
          ranges_loaded: 1,
          sample_labels: ['Disk Event'],
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('removes one calendar, clears all calendars, sets timezone, and exports ICS', async () => {
      const session = createLoadedSession();
      session.loadCalendar(
        'personal',
        [{ id: 'gym', label: 'Gym', dates: ['2026-03-26'], startTime: '07:00', endTime: '08:00' }],
        'ranges',
      );

      const tz = await handleToolCall(session, 'calendar', {
        action: 'set_timezone',
        timezone: 'America/New_York',
      });
      expect(tz.isError).toBeUndefined();
      expect(parseJsonContent<{ timezone: string }>(tz)).toEqual({ timezone: 'America/New_York' });

      const exported = await handleToolCall(session, 'calendar', {
        action: 'export_ics',
        calendars: ['personal'],
        calendar_name: 'Personal',
      });
      expect(exported.isError).toBeUndefined();
      expect(getTextContent(exported)).toContain('BEGIN:VCALENDAR');
      expect(getTextContent(exported)).toContain('X-WR-CALNAME:Personal');
      expect(getTextContent(exported)).toContain('SUMMARY:Gym');

      const removedOne = await handleToolCall(session, 'calendar', {
        action: 'remove',
        id: 'work',
      });
      expect(removedOne.isError).toBeUndefined();
      expect(parseJsonContent<{ removed: string; calendars_loaded: number }>(removedOne)).toEqual({
        removed: 'work',
        calendars_loaded: 1,
      });

      const cleared = await handleToolCall(session, 'calendar', {
        action: 'remove',
        all: true,
      });
      expect(cleared.isError).toBeUndefined();
      expect(
        parseJsonContent<{ removed_count: number; calendars_loaded: number }>(cleared),
      ).toEqual({
        removed_count: 1,
        calendars_loaded: 0,
      });
    });
  });

  describe('inspect', () => {
    it('lists loaded calendars with range counts, source, and session timezone', async () => {
      const session = createLoadedSession();

      const result = await handleToolCall(session, 'inspect', {
        action: 'calendars',
      });
      expect(result.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          timezone: string;
          calendars: Array<{
            id: string;
            source: string;
            range_count: number;
            labels: string[];
          }>;
        }>(result),
      ).toEqual({
        timezone: 'UTC',
        calendars: [
          {
            id: 'work',
            source: 'ranges',
            range_count: 4,
            labels: ['Daily Standup', 'Code Review', 'Holiday', 'Sprint Planning'],
            has_more_labels: false,
            effective_window: null,
          },
        ],
      });
    });

    it('summarizes day intervals and counts anchored occurrences within the inspection window', async () => {
      const session = new CalendarSession('UTC');
      const range = { id: 'third', label: 'Third day', everyDays: 3, dayAnchor: '2026-01-05' };
      session.loadCalendar(
        'work',
        [
          range,
          {
            ...range,
            id: 'combined',
            everyWeeks: 2,
            weekAnchor: '2026-01-05',
            everyWeekday: [1, 4],
          },
          { ...range, id: 'listed', dates: ['2026-01-06'] },
          { ...range, id: 'noop', everyDays: 1, everyWeekday: [5] },
        ],
        'ranges',
      );
      const result = await handleToolCall(session, 'inspect', {
        action: 'ranges',
        count_within: { from: '2026-01-02', to: '2026-01-09' },
      });
      expect(result.isError).toBeUndefined();
      const { ranges } = parseJsonContent<{
        ranges: Array<{ range_id: string; recurrence_summary?: string }>;
      }>(result);
      expect(ranges.find((row) => row.range_id === 'third')).toMatchObject({
        recurrence_summary: 'every 3 days',
        unbounded: true,
        occurrence_count: 3,
      });
      expect(ranges.find((row) => row.range_id === 'combined')).toMatchObject({
        recurrence_summary: 'every 3 days and every 2 weeks on Mon, Thu',
        occurrence_count: 2,
      });
      expect(ranges.find((row) => row.range_id === 'listed')).not.toHaveProperty(
        'recurrence_summary',
      );
      expect(ranges.find((row) => row.range_id === 'noop')?.recurrence_summary).toBe(
        'weekly on Fri',
      );
    });

    it('lists ranges with series grouping, week-interval summaries, transparency, and count_within', async () => {
      const session = new CalendarSession('UTC');
      session.loadCalendar(
        'work',
        [
          {
            id: 'biweekly',
            label: 'Biweekly Retro',
            everyWeekday: [5],
            everyWeeks: 2,
            weekAnchor: '2026-03-02',
            fromDate: '2026-03-01',
            toDate: '2026-03-31',
            startTime: '15:00',
            endTime: '16:00',
          },
          {
            id: 'fyi',
            label: 'On-call FYI',
            dates: ['2026-03-10'],
            transparency: 'transparent',
          },
          {
            id: 's-1',
            label: 'Weekly 1:1',
            fromDate: '2026-03-04',
            toDate: '2026-03-04',
            startTime: '11:00',
            endTime: '11:30',
            metadata: { recurringEventId: 'series-1on1' },
          },
          {
            id: 's-2',
            label: 'Weekly 1:1',
            fromDate: '2026-03-11',
            toDate: '2026-03-11',
            startTime: '11:00',
            endTime: '11:30',
            metadata: { recurringEventId: 'series-1on1' },
          },
        ],
        'gcal',
      );

      const grouped = await handleToolCall(session, 'inspect', {
        action: 'ranges',
        count_within: { from: '2026-03-01', to: '2026-03-31' },
      });
      expect(grouped.isError).toBeUndefined();
      const rows = parseJsonContent<{
        ranges: Array<{
          range_id: string;
          series_id?: string;
          recurrence_summary?: string;
          transparent?: boolean;
          occurrence_count?: number;
        }>;
        total: number;
      }>(grouped);

      expect(rows.total).toBe(3);
      expect(rows.ranges.find((row) => row.range_id === 'biweekly')).toMatchObject({
        recurrence_summary: 'every 2 weeks on Fri',
        occurrence_count: 2,
      });
      expect(rows.ranges.find((row) => row.range_id === 'fyi')?.transparent).toBe(true);
      expect(rows.ranges.find((row) => row.series_id === 'series-1on1')).toMatchObject({
        occurrence_count: 2,
      });

      const ungrouped = await handleToolCall(session, 'inspect', {
        action: 'ranges',
        group_by: 'none',
        label_match: '1:1',
      });
      expect(parseJsonContent<{ total: number }>(ungrouped).total).toBe(2);
    });

    it('returns day detail with overnight/multi-day carry-over, truncation, and DST-gap handling', async () => {
      const session = new CalendarSession('America/New_York');
      session.loadCalendar(
        'ops',
        [
          {
            id: 'late-busy',
            label: 'Late shift',
            dates: ['2026-03-07'],
            startTime: '23:00',
            duration: 120,
          },
          {
            id: 'late-fyi',
            label: 'On-call FYI',
            dates: ['2026-03-07'],
            startTime: '23:30',
            duration: 120,
            transparency: 'transparent',
          },
          {
            id: 'dst-gap',
            label: 'Skipped job',
            dates: ['2026-03-08'],
            startTime: '02:30',
            duration: 60,
            timezone: 'America/New_York',
          },
          {
            id: 'holiday',
            label: 'Company holiday',
            fromDate: '2026-03-07',
            toDate: '2026-03-09',
            displayType: 'span',
          },
        ],
        'ranges',
      );

      const full = await handleToolCall(session, 'inspect', {
        action: 'day',
        date: '2026-03-08',
      });
      expect(full.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          date: string;
          timezone: string;
          time_slots: Array<{ range_id: string; start_time: string; end_time: string }>;
          all_day_ranges: Array<{
            range_id: string;
            is_continuation: boolean;
            display_type?: string;
          }>;
          total: number;
        }>(full),
      ).toEqual({
        date: '2026-03-08',
        timezone: 'America/New_York',
        time_slots: [
          {
            start_time: '00:00',
            end_time: '01:00',
            duration: 60,
            range_id: 'late-busy',
            label: 'Late shift',
          },
          {
            start_time: '00:00',
            end_time: '01:30',
            duration: 90,
            range_id: 'late-fyi',
            label: 'On-call FYI',
          },
        ],
        all_day_ranges: [
          {
            range_id: 'holiday',
            label: 'Company holiday',
            is_start: false,
            is_end: false,
            is_continuation: true,
            display_type: 'span',
          },
        ],
        total: 2,
      });

      const truncated = await handleToolCall(session, 'inspect', {
        action: 'day',
        date: '2026-03-08',
        limit: 1,
      });
      expect(
        parseJsonContent<{ total: number; truncated: boolean; time_slots: unknown[] }>(truncated),
      ).toMatchObject({
        total: 2,
        truncated: true,
        time_slots: [expect.objectContaining({ range_id: 'late-busy' })],
      });
    });

    it('expands a stored range into concrete snake_case occurrences', async () => {
      const session = createLoadedSession();

      const result = await handleToolCall(session, 'inspect', {
        action: 'expand',
        range_id: 'standup',
        from: '2026-03-23',
        to: '2026-03-27',
        limit: 2,
      });
      expect(result.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          occurrences: Array<{ date: string; start_time: string; range_id: string }>;
          total: number;
          truncated: boolean;
        }>(result),
      ).toMatchObject({
        total: 5,
        truncated: true,
        occurrences: [
          { date: '2026-03-23', start_time: '09:00', range_id: 'standup' },
          { date: '2026-03-24', start_time: '09:00', range_id: 'standup' },
        ],
      });
    });
  });

  describe('find', () => {
    it('finds conflicts in snake_case within a date window', async () => {
      const session = createLoadedSession();

      const result = await handleToolCall(session, 'find', {
        action: 'conflicts',
        from: '2026-03-23',
        to: '2026-03-27',
      });
      expect(result.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          conflicts: Array<{
            date: string;
            overlap_start: string;
            overlap_end: string;
            range_a: { id: string };
            range_b: { id: string };
          }>;
          total: number;
        }>(result),
      ).toMatchObject({
        total: 1,
        conflicts: [
          {
            date: '2026-03-25',
            overlap_start: '09:15',
            overlap_end: '09:30',
            range_a: { id: 'standup' },
            range_b: { id: 'review' },
          },
        ],
      });
    });

    it('finds free slots for single-day, multi-day/multi-calendar, and next-slot (limit: 1) queries', async () => {
      const session = new CalendarSession('UTC');
      session.loadCalendar(
        'alice',
        [
          {
            id: 'a-am',
            label: 'Alice AM',
            dates: ['2026-03-25'],
            startTime: '09:00',
            endTime: '12:00',
          },
        ],
        'ranges',
      );
      session.loadCalendar(
        'bob',
        [
          {
            id: 'b-pm',
            label: 'Bob PM',
            dates: ['2026-03-25'],
            startTime: '14:00',
            endTime: '17:00',
          },
        ],
        'ranges',
      );

      // Single-day across both calendars (replaces find_free_slots + find_common_availability).
      const common = await handleToolCall(session, 'find', {
        action: 'free_slots',
        from: '2026-03-25',
        calendars: ['alice', 'bob'],
        min_duration: 60,
      });
      expect(common.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          slots: Array<{
            date: string;
            start_time: string;
            end_time: string;
            duration_minutes: number;
          }>;
          calendars_checked: string[];
          search_window: { from: string; to: string };
        }>(common),
      ).toMatchObject({
        calendars_checked: ['alice', 'bob'],
        search_window: { from: '2026-03-25', to: '2026-03-25' },
        slots: [
          {
            date: '2026-03-25',
            start_time: '12:00',
            end_time: '14:00',
            duration_minutes: 120,
          },
        ],
      });

      // Multi-day next available slot (replaces find_next_free_slot) with working-hour defaults.
      const next = await handleToolCall(session, 'find', {
        action: 'free_slots',
        from: '2026-03-25',
        to: '2026-03-26',
        calendars: ['alice', 'bob'],
        min_duration: 180,
        limit: 1,
      });
      expect(next.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          slots: Array<{ date: string; start_time: string; end_time: string }>;
        }>(next).slots,
      ).toEqual([
        {
          date: '2026-03-26',
          start_time: '09:00',
          end_time: '17:00',
          duration_minutes: 480,
        },
      ]);
    });

    it('finds shared events across calendars by UID and scores a schedule window', async () => {
      const session = new CalendarSession('UTC');
      const shared: DateRange = {
        id: 'sync-uid',
        label: 'Team Sync',
        dates: ['2026-03-25'],
        startTime: '10:00',
        endTime: '11:00',
        metadata: {
          organizer: { email: 'alice@example.com', name: 'Alice' },
          attendees: [{ email: 'bob@example.com', name: 'Bob', status: 'ACCEPTED' }],
        },
      };
      session.loadCalendar('alice', [shared], 'ranges');
      session.loadCalendar('bob', [structuredClone(shared)], 'ranges');

      const sharedRes = await handleToolCall(session, 'find', {
        action: 'shared_events',
        from: '2026-03-25',
        to: '2026-03-25',
      });
      expect(sharedRes.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          shared_events: Array<{
            id: string;
            start_time: string;
            end_time: string;
            found_in_calendars: string[];
          }>;
        }>(sharedRes).shared_events,
      ).toEqual([
        expect.objectContaining({
          id: 'sync-uid',
          start_time: '10:00',
          end_time: '11:00',
          found_in_calendars: ['alice', 'bob'],
        }),
      ]);

      const scoreRes = await handleToolCall(session, 'find', {
        action: 'score',
        from: '2026-03-25',
        to: '2026-03-25',
        calendars: ['alice'],
      });
      expect(scoreRes.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          conflicts: number;
          free_minutes: number;
          focus_blocks: number;
          timezone: string;
        }>(scoreRes),
      ).toMatchObject({
        conflicts: 0,
        free_minutes: 420,
        focus_blocks: 2,
        timezone: 'UTC',
      });
    });
  });

  describe('changes', () => {
    it('supports add, move, and remove through preview and apply', async () => {
      const session = createLoadedSession();

      const preview = await handleToolCall(session, 'changes', {
        action: 'preview',
        changes: [
          {
            action: 'move',
            range_id: 'review',
            updates: { start_time: '11:00', end_time: '11:45' },
            reason: 'Avoid standup conflict',
          },
        ],
      });
      expect(preview.isError).toBeUndefined();
      expect(
        parseJsonContent<{
          before: { conflicts: number };
          after: { conflicts: number };
          changes_applied: number;
        }>(preview),
      ).toMatchObject({
        before: { conflicts: 1 },
        after: { conflicts: 0 },
        changes_applied: 1,
      });
      // Session unchanged after preview.
      expect(session.getAllRanges().find((r) => r.id === 'review')?.startTime).toBe('09:15');

      const applied = await handleToolCall(session, 'changes', {
        action: 'apply',
        changes: [
          {
            action: 'move',
            range_id: 'review',
            updates: { start_time: '11:00', end_time: '11:45' },
            reason: 'Avoid standup conflict',
          },
          {
            action: 'add',
            calendar_id: 'work',
            new_range: {
              id: 'focus',
              label: 'Deep Work',
              dates: ['2026-03-25'],
              startTime: '13:00',
              endTime: '15:00',
            },
            reason: 'Reserve focus time',
          },
          {
            action: 'remove',
            range_id: 'holiday',
            reason: 'Not needed in work calendar',
          },
        ],
      });
      expect(applied.isError).toBeUndefined();
      expect(parseJsonContent<{ changes_applied: number; total_ranges: number }>(applied)).toEqual({
        changes_applied: 3,
        total_ranges: 4,
      });
      expect(session.getAllRanges().find((r) => r.id === 'review')?.startTime).toBe('11:00');
      expect(session.getAllRanges().find((r) => r.id === 'focus')?.label).toBe('Deep Work');
      expect(session.getAllRanges().find((r) => r.id === 'holiday')).toBeUndefined();
    });
  });
});
