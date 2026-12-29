import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DateRange } from '@daywatch/cal';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';

import { PROPOSED_CHANGE_KEY_SUMMARY, PROPOSED_CHANGE_SCHEMA } from '../src/changes.js';
import { parseDateArgument } from '../src/inventory.js';
import { MCP_TOOL_ACTIONS, TOOLS, handleToolCall } from '../src/server.js';
import { CalendarSession } from '../src/state.js';

function getText(result: CallToolResult): string {
  const entry = result.content.find((item) => item.type === 'text');
  if (!entry) {
    throw new Error('Expected text content in tool result.');
  }
  return entry.text;
}

function parseJson<T>(result: CallToolResult): T {
  return JSON.parse(getText(result)) as T;
}

describe('MCP action schemas and Umpire dispatch', () => {
  it('keeps published flat schemas in lockstep with action dispatch and declares annotations', () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual(['calendar', 'inspect', 'find', 'changes']);

    for (const tool of TOOLS) {
      const actions = MCP_TOOL_ACTIONS[tool.name];
      expect(actions).toBeDefined();

      expect(tool.annotations).toBeDefined();
      const schema = tool.inputSchema as {
        additionalProperties?: boolean;
        properties: Record<string, { enum?: string[] }>;
        required?: string[];
      };

      expect(schema.additionalProperties).toBe(false);
      expect(schema.required).toEqual(['action']);
      expect(schema.properties.action?.enum).toEqual(Object.keys(actions!));

      const declaredKeys = new Set(
        Object.keys(schema.properties).filter((key) => key !== 'action'),
      );
      const referencedKeys = new Set<string>();

      for (const { allowedKeys, requiredKeys } of Object.values(actions!)) {
        const allowedSet = new Set(allowedKeys);
        for (const key of requiredKeys) {
          expect(allowedSet.has(key)).toBe(true);
        }
        for (const key of allowedKeys) {
          expect(declaredKeys.has(key)).toBe(true);
          referencedKeys.add(key);
        }
      }

      expect([...referencedKeys].sort()).toEqual([...declaredKeys].sort());
    }

    const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));
    expect(byName.get('inspect')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('find')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('calendar')?.annotations?.openWorldHint).toBe(true);
    expect(byName.get('calendar')?.annotations?.idempotentHint).toBe(false);
    expect(byName.get('changes')?.annotations?.readOnlyHint).toBe(false);

    expect(Object.keys(PROPOSED_CHANGE_SCHEMA.properties).sort()).toEqual(
      [...PROPOSED_CHANGE_KEY_SUMMARY.changeKeys].sort(),
    );
    expect(
      Object.keys(
        (PROPOSED_CHANGE_SCHEMA.properties.updates as { properties: Record<string, unknown> })
          .properties,
      ).sort(),
    ).toEqual([...PROPOSED_CHANGE_KEY_SUMMARY.updateKeys].sort());
  });

  it('rejects explicit null on optional fields and prioritizes field validator errors over cross-field rules', async () => {
    const session = new CalendarSession('UTC');
    session.loadCalendar(
      'work',
      [{ id: 'm1', label: 'Standup', dates: ['2026-03-25'], startTime: '09:00', endTime: '09:30' }],
      'ranges',
    );

    const nullTo = await handleToolCall(session, 'changes', {
      action: 'preview',
      changes: [{ action: 'remove', range_id: 'm1', reason: 'test' }],
      from: '2026-03-25',
      to: null,
    });
    expect(nullTo.isError).toBe(true);
    expect(getText(nullTo)).toContain('"to" must be a valid YYYY-MM-DD date');

    const nullFromDate = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [{ action: 'move', range_id: 'm1', updates: { from_date: null }, reason: 'bad' }],
    });
    expect(nullFromDate.isError).toBe(true);
    expect(getText(nullFromDate)).toContain('"updates.from_date" must be a valid YYYY-MM-DD date');

    const bogusChangeAction = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [{ action: 'bogus', range_id: 'm1', reason: 'bad' }],
    });
    expect(bogusChangeAction.isError).toBe(true);
    expect(getText(bogusChangeAction)).toContain('"action" must be one of: move, add, remove');

    const wrongAllType = await handleToolCall(session, 'calendar', {
      action: 'remove',
      all: 'yes',
    });
    expect(wrongAllType.isError).toBe(true);
    expect(getText(wrongAllType)).toContain('"all" must be a boolean');
  });

  it('handles midnight 24:00, overnight moves, multi-day continuous spans, repeatEvery, one-sided shared_events, and load atomicity', async () => {
    const session = new CalendarSession('UTC');
    session.loadCalendar(
      'ops',
      [
        {
          id: 'shift',
          label: 'Late Shift',
          dates: ['2026-03-25'],
          startTime: '22:00',
          endTime: '23:00',
          duration: 60,
        },
        {
          id: 'on-call',
          label: 'On-call',
          fromDate: '2026-03-20',
          toDate: '2026-03-22',
          startTime: '09:00',
          endTime: '10:00',
          duration: 2940,
        },
        {
          id: 'checks',
          label: 'Hourly Check',
          dates: ['2026-03-25'],
          startTime: '09:00',
          endTime: '17:00',
          repeatEvery: 120,
          duration: 30,
        },
      ],
      'ranges',
    );

    // Move 60m shift to 23:00 -> exact midnight end must be "24:00", not "00:00".
    const midnightMove = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [
        {
          action: 'move',
          range_id: 'shift',
          updates: { start_time: '23:00' },
          reason: 'Push to midnight',
        },
      ],
    });
    expect(midnightMove.isError).toBeUndefined();
    expect(session.getAllRanges(['ops']).find((r) => r.id === 'shift')).toMatchObject({
      startTime: '23:00',
      endTime: '24:00',
      duration: 60,
    });

    // Overnight move (23:00 -> 01:00 = 120m) and moving an existing multi-day continuous span both succeed.
    const overnightAndSpan = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [
        {
          action: 'move',
          range_id: 'shift',
          updates: { end_time: '01:00' },
          reason: 'Extend overnight',
        },
        {
          action: 'move',
          range_id: 'on-call',
          updates: { date: '2026-03-27' },
          reason: 'Push on-call by a week',
        },
        {
          action: 'move',
          range_id: 'checks',
          updates: { start_time: '10:00' },
          reason: 'Start checks an hour later without collapsing endTime',
        },
      ],
    });
    expect(overnightAndSpan.isError).toBeUndefined();
    expect(session.getAllRanges(['ops']).find((r) => r.id === 'shift')).toMatchObject({
      startTime: '23:00',
      duration: 120,
    });
    expect(session.getAllRanges(['ops']).find((r) => r.id === 'on-call')).toMatchObject({
      fromDate: '2026-03-27',
      toDate: '2026-03-29',
      duration: 2940,
    });
    expect(session.getAllRanges(['ops']).find((r) => r.id === 'checks')).toMatchObject({
      startTime: '10:00',
      endTime: '17:00',
      repeatEvery: 120,
      duration: 30,
    });

    // Multi-step preview: add then move in the same batch without explicit from/to.
    const chainedPreview = await handleToolCall(session, 'changes', {
      action: 'preview',
      changes: [
        {
          action: 'add',
          calendar_id: 'ops',
          new_range: {
            id: 'temp-1',
            label: 'Temp',
            dates: ['2026-05-10'],
            startTime: '10:00',
            endTime: '11:00',
          },
          reason: 'Add temp',
        },
        {
          action: 'move',
          range_id: 'temp-1',
          updates: { start_time: '13:00' },
          reason: 'Move newly added range',
        },
      ],
    });
    expect(chainedPreview.isError).toBeUndefined();

    // Failed load must not mutate session timezone or leak a calendar-N id.
    const badLoad = await handleToolCall(session, 'calendar', {
      action: 'load',
      source: 'ranges',
      data: 'not-json',
      timezone: 'America/Los_Angeles',
    });
    expect(badLoad.isError).toBe(true);
    expect(session.timezone).toBe('UTC');
    expect(session.createCalendarId()).toBe('calendar-1');

    // One-sided `from` filter on shared_events includes all dates >= from (not just a single day).
    session.loadCalendar(
      'p1',
      [
        {
          id: 's-future',
          label: 'Future Sync',
          dates: ['2026-06-15'],
          startTime: '10:00',
          endTime: '11:00',
        },
      ],
      'ranges',
    );
    session.loadCalendar(
      'p2',
      [
        {
          id: 's-future',
          label: 'Future Sync',
          dates: ['2026-06-15'],
          startTime: '10:00',
          endTime: '11:00',
        },
      ],
      'ranges',
    );
    const shared = await handleToolCall(session, 'find', {
      action: 'shared_events',
      calendars: ['p1', 'p2'],
      from: '2026-06-01',
    });
    expect(shared.isError).toBeUndefined();
    expect(parseJson<{ total: number }>(shared).total).toBe(1);
  });

  it('rejects missing, invalid, prototype-polluted, and cross-action arguments with repair text', async () => {
    const session = new CalendarSession('UTC');

    const missingAction = await handleToolCall(session, 'find', {});
    expect(missingAction.isError).toBe(true);
    expect(getText(missingAction)).toBe(
      'action must be one of: conflicts, free_slots, shared_events, score.',
    );

    const protoAction = await handleToolCall(session, 'inspect', { action: 'toString' });
    expect(protoAction.isError).toBe(true);
    expect(getText(protoAction)).toBe('action must be one of: calendars, ranges, day, expand.');

    const crossAction = await handleToolCall(session, 'inspect', {
      action: 'calendars',
      date: '2026-03-25',
    });
    expect(crossAction.isError).toBe(true);
    expect(getText(crossAction)).toContain('Unexpected parameter(s) for action "calendars": date');

    const missingRequired = await handleToolCall(session, 'find', {
      action: 'conflicts',
      from: '2026-03-25',
    });
    expect(missingRequired.isError).toBe(true);
    expect(getText(missingRequired)).toBe(
      'Missing required parameter(s) for action "conflicts": to.',
    );

    const reversedDates = await handleToolCall(session, 'find', {
      action: 'conflicts',
      from: '2026-03-30',
      to: '2026-03-25',
    });
    expect(reversedDates.isError).toBe(true);
    expect(getText(reversedDates)).toBe('"to" must be on or after "from".');

    const invalidDate = await handleToolCall(session, 'inspect', {
      action: 'day',
      date: '2026-02-30',
    });
    expect(invalidDate.isError).toBe(true);
    expect(getText(invalidDate)).toContain('valid YYYY-MM-DD date');
  });

  it('enforces Umpire oneOf and cross-field rules on calendar actions', async () => {
    const session = new CalendarSession('UTC');

    const twoSources = await handleToolCall(session, 'calendar', {
      action: 'load',
      source: 'ics',
      data: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
      url: 'https://example.com/feed.ics',
    });
    expect(twoSources.isError).toBe(true);
    expect(getText(twoSources)).toContain('Provide only one of "data", "path", or "url"');

    const urlWithGcal = await handleToolCall(session, 'calendar', {
      action: 'load',
      source: 'gcal',
      url: 'https://example.com/feed.ics',
    });
    expect(urlWithGcal.isError).toBe(true);
    expect(getText(urlWithGcal)).toContain('"url" feeds only support source "ics"');

    const tentativeOnIcs = await handleToolCall(session, 'calendar', {
      action: 'load',
      source: 'ics',
      data: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
      include_tentative: false,
    });
    expect(tentativeOnIcs.isError).toBe(true);
    expect(getText(tentativeOnIcs)).toContain('"include_tentative" is only valid');

    const bothRemoveFlags = await handleToolCall(session, 'calendar', {
      action: 'remove',
      id: 'work',
      all: true,
    });
    expect(bothRemoveFlags.isError).toBe(true);
    expect(getText(bothRemoveFlags)).toContain('Provide either "id" or "all": true, not both');

    const badTimezone = await handleToolCall(session, 'calendar', {
      action: 'set_timezone',
      timezone: 'Mars/Olympus',
    });
    expect(badTimezone.isError).toBe(true);
    expect(getText(badTimezone)).toContain('valid IANA timezone');
  });

  it('validates ranges JSON strictly through @daywatch/cal-rules', async () => {
    const session = new CalendarSession('UTC');

    const wrongShape = await handleToolCall(session, 'calendar', {
      action: 'load',
      source: 'ranges',
      data: JSON.stringify([
        {
          id: 'bad',
          label: 'Bad event',
          start: '2026-03-25T09:00:00Z',
          end: '2026-03-25T10:00:00Z',
        },
      ]),
    });

    expect(wrongShape.isError).toBe(true);
    expect(getText(wrongShape)).toContain('Unknown key "start"');
    expect(session.calendars.size).toBe(0);
  });

  it('fails closed on unknown calendar ids across every calendar-scoped tool', async () => {
    const session = new CalendarSession('UTC');
    session.loadCalendar(
      'work',
      [{ id: 'm1', label: 'Standup', dates: ['2026-03-25'], startTime: '09:00', endTime: '09:30' }],
      'ranges',
    );

    const calls = [
      handleToolCall(session, 'find', {
        action: 'conflicts',
        from: '2026-03-25',
        to: '2026-03-25',
        calendars: ['typo'],
      }),
      handleToolCall(session, 'find', {
        action: 'free_slots',
        from: '2026-03-25',
        calendars: ['typo'],
      }),
      handleToolCall(session, 'find', {
        action: 'score',
        from: '2026-03-25',
        to: '2026-03-25',
        calendars: ['typo'],
      }),
      handleToolCall(session, 'inspect', {
        action: 'day',
        date: '2026-03-25',
        calendars: ['typo'],
      }),
      handleToolCall(session, 'calendar', {
        action: 'export_ics',
        calendars: ['typo'],
      }),
    ];

    for (const result of await Promise.all(calls)) {
      expect(result.isError).toBe(true);
      expect(getText(result)).toContain('Unknown calendar id: typo');
    }
  });

  it('preserves explicit ICS windows instead of auto-overriding small calendars', async () => {
    const session = new CalendarSession('UTC');
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:archive-1',
      'DTSTART;VALUE=DATE:20240901',
      'DTEND;VALUE=DATE:20240902',
      'SUMMARY:Old Term',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const result = await handleToolCall(session, 'calendar', {
      action: 'load',
      source: 'ics',
      data: ics,
      id: 'archive',
      window_from: '2026-03-01',
      window_to: '2026-03-31',
    });

    expect(result.isError).toBeUndefined();
    const body = parseJson<{
      ranges_loaded: number;
      effective_window: { from: string; to: string };
    }>(result);
    expect(body.ranges_loaded).toBe(0);
    expect(body.effective_window).toEqual({ from: '2026-03-01', to: '2026-03-31' });
  });

  it('accepts { events: [...] } for both inline data and local file loads and reports null effective_window', async () => {
    const session = new CalendarSession('UTC');
    const payload = JSON.stringify({
      events: [
        {
          id: 'g1',
          summary: 'Sync',
          status: 'confirmed',
          start: { dateTime: '2026-03-25T10:00:00Z', timeZone: 'UTC' },
          end: { dateTime: '2026-03-25T11:00:00Z', timeZone: 'UTC' },
        },
      ],
    });

    const inline = await handleToolCall(session, 'calendar', {
      action: 'load',
      source: 'gcal',
      data: payload,
      id: 'inline-gcal',
    });
    expect(inline.isError).toBeUndefined();
    expect(parseJson<{ ranges_loaded: number; effective_window: unknown }>(inline)).toMatchObject({
      ranges_loaded: 1,
      effective_window: null,
    });

    const dir = mkdtempSync(join(tmpdir(), 'daywatch-mcp-load-'));
    try {
      const filePath = join(dir, 'ranges.json');
      writeFileSync(
        filePath,
        JSON.stringify([{ id: 'r1', label: 'Local', dates: ['2026-03-25'] }]),
      );

      const fromDisk = await handleToolCall(session, 'calendar', {
        action: 'load',
        source: 'ranges',
        path: filePath,
        id: 'disk-ranges',
      });
      expect(fromDisk.isError).toBeUndefined();
      expect(
        parseJson<{ ranges_loaded: number; effective_window: unknown }>(fromDisk),
      ).toMatchObject({
        ranges_loaded: 1,
        effective_window: null,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps changes preview and apply identical on shared UIDs, reconciles duration, and applies atomically', async () => {
    const session = new CalendarSession('UTC');
    const sharedMeeting: DateRange = {
      id: 'shared-sync',
      label: 'Shared Sync',
      fromDate: '2026-03-25',
      toDate: '2026-03-25',
      startTime: '09:00',
      endTime: '10:00',
      duration: 60,
    };
    const conflictMeeting: DateRange = {
      id: 'alice-busy',
      label: 'Alice 1:1',
      fromDate: '2026-03-25',
      toDate: '2026-03-25',
      startTime: '09:30',
      endTime: '10:30',
      duration: 60,
    };

    session.loadCalendar('alice', [structuredClone(sharedMeeting), conflictMeeting], 'gcal');
    session.loadCalendar('bob', [structuredClone(sharedMeeting)], 'gcal');

    // Move shared meeting to 14:00 without passing end_time — duration (60m) must stay intact and
    // endTime must shift to 15:00 in BOTH alice and bob so no self-conflict remains.
    const moveChange = {
      action: 'move',
      range_id: 'shared-sync',
      updates: { start_time: '14:00' },
      reason: 'Resolve morning overlap',
    };

    const preview = await handleToolCall(session, 'changes', {
      action: 'preview',
      changes: [moveChange],
      from: '2026-03-25',
      to: '2026-03-25',
    });
    expect(preview.isError).toBeUndefined();
    const previewBody = parseJson<{
      before: { conflicts: number };
      after: { conflicts: number };
    }>(preview);
    // Before: alice/shared vs alice-busy, bob/shared vs alice-busy, and alice/shared vs bob/shared (3).
    // After: both shared copies moved to 14:00–15:00, eliminating both overlaps with alice-busy (1).
    expect(previewBody.before.conflicts).toBe(3);
    expect(previewBody.after.conflicts).toBe(1);

    // Atomic check: a second invalid change must leave the session untouched.
    const failedApply = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [
        moveChange,
        { action: 'remove', range_id: 'does-not-exist', reason: 'Should rollback' },
      ],
    });
    expect(failedApply.isError).toBe(true);
    expect(session.getAllRanges(['alice'])[0].startTime).toBe('09:00');

    // Valid apply updates both calendars and shifts endTime to 15:00.
    const applied = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [moveChange],
    });
    expect(applied.isError).toBeUndefined();
    expect(session.getAllRanges(['alice'])[0]).toMatchObject({
      startTime: '14:00',
      endTime: '15:00',
      duration: 60,
    });
    expect(session.getAllRanges(['bob'])[0]).toMatchObject({
      startTime: '14:00',
      endTime: '15:00',
      duration: 60,
    });
  });

  it('preserves multi-day span width when moving by date and supports per-query timezone overrides', async () => {
    const session = new CalendarSession('UTC');
    session.loadCalendar(
      'work',
      [
        {
          id: 'offsite',
          label: 'Offsite',
          fromDate: '2026-04-01',
          toDate: '2026-04-03',
        },
        {
          id: 'call',
          label: 'UTC Call',
          dates: ['2026-04-06'],
          startTime: '15:00',
          endTime: '16:00',
          timezone: 'UTC',
        },
      ],
      'ranges',
    );

    const moved = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [
        {
          action: 'move',
          range_id: 'offsite',
          updates: { date: '2026-04-06' },
          reason: 'Push offsite by 5 days',
        },
      ],
    });
    expect(moved.isError).toBeUndefined();
    expect(session.getAllRanges(['work'])[0]).toMatchObject({
      fromDate: '2026-04-06',
      toDate: '2026-04-08',
    });

    // Per-query timezone override must not mutate session.timezone.
    const dayNy = await handleToolCall(session, 'inspect', {
      action: 'day',
      date: '2026-04-06',
      timezone: 'America/New_York',
    });
    expect(dayNy.isError).toBeUndefined();
    expect(
      parseJson<{ timezone: string; time_slots: Array<{ start_time: string }> }>(dayNy),
    ).toMatchObject({
      timezone: 'America/New_York',
      time_slots: [{ start_time: '11:00' }],
    });
    expect(session.timezone).toBe('UTC');
  });

  it('allows cross-midnight durations consistently across load(ranges) and changes(add) and rejects non-ISO dates', async () => {
    const session = new CalendarSession('UTC');

    const loaded = await handleToolCall(session, 'calendar', {
      action: 'load',
      id: 'ops',
      source: 'ranges',
      data: JSON.stringify([
        {
          id: 'night-1',
          label: 'Night Shift 1',
          dates: ['2026-04-01'],
          startTime: '22:00',
          duration: 240,
        },
      ]),
    });
    expect(loaded.isError).toBeUndefined();

    const added = await handleToolCall(session, 'changes', {
      action: 'apply',
      changes: [
        {
          action: 'add',
          calendar_id: 'ops',
          new_range: {
            id: 'night-2',
            label: 'Night Shift 2',
            dates: ['2026-04-02'],
            startTime: '23:00',
            duration: 180,
          },
          reason: 'Add second overnight shift',
        },
      ],
    });
    expect(added.isError).toBeUndefined();

    const nextDay = await handleToolCall(session, 'inspect', {
      action: 'day',
      date: '2026-04-02',
    });
    expect(nextDay.isError).toBeUndefined();
    const detail = parseJson<{
      time_slots: Array<{ range_id: string; start_time: string; end_time: string | null }>;
    }>(nextDay);
    expect(detail.time_slots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ range_id: 'night-1', start_time: '00:00', end_time: '02:00' }),
        expect.objectContaining({ range_id: 'night-2', start_time: '23:00', end_time: '02:00' }),
      ]),
    );

    expect(() => parseDateArgument('2026-4-1')).toThrow('Invalid ISO date');
  });

  it('rejects every invalid change/move guard combination and leaves session unmutated', async () => {
    const initialRanges: DateRange[] = [
      {
        id: 'single',
        label: 'Standup',
        dates: ['2026-04-01'],
        startTime: '09:00',
        endTime: '09:30',
      },
      {
        id: 'multi',
        label: 'Two-Day Review',
        dates: ['2026-04-01', '2026-04-03'],
        startTime: '10:00',
        endTime: '11:00',
      },
      {
        id: 'weekly',
        label: 'Weekly Sync',
        everyWeekday: [1],
        fromDate: '2026-04-01',
        startTime: '11:00',
        endTime: '11:30',
      },
      {
        id: 'hourly',
        label: 'Hourly Check',
        everyHour: [9, 13, 17],
        duration: 15,
      },
    ];

    const session = new CalendarSession('UTC');
    session.loadCalendar('work', structuredClone(initialRanges), 'ranges');

    const cases: Array<{ name: string; change: Record<string, unknown>; expectedError: string }> = [
      {
        name: 'end_time equal to start_time',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { start_time: '09:00', end_time: '09:00' },
          reason: 'zero length',
        },
        expectedError: '"updates.end_time" must be different from "start_time"',
      },
      {
        name: 'end_time equal to start_time with duration',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { start_time: '09:00', end_time: '09:00', duration: 60 },
          reason: 'zero length with duration',
        },
        expectedError: '"updates.end_time" must be different from "start_time"',
      },
      {
        name: 'end_time and duration disagree',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { start_time: '09:00', end_time: '10:00', duration: 90 },
          reason: 'conflicting duration',
        },
        expectedError: 'conflicts with "updates.duration"',
      },
      {
        name: 'date update on weekly recurring range',
        change: {
          action: 'move',
          range_id: 'weekly',
          updates: { date: '2026-04-06' },
          reason: 'shift recurring',
        },
        expectedError: 'is recurring',
      },
      {
        name: 'date update on everyHour recurring range',
        change: {
          action: 'move',
          range_id: 'hourly',
          updates: { date: '2026-04-06' },
          reason: 'shift hourly',
        },
        expectedError: 'is recurring',
      },
      {
        name: 'date update on multi-date explicit range',
        change: {
          action: 'move',
          range_id: 'multi',
          updates: { date: '2026-04-06' },
          reason: 'shift multi-date',
        },
        expectedError: 'multiple explicit dates',
      },
      {
        name: 'explicit-dates range with only from_date',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { from_date: '2026-04-02' },
          reason: 'one-sided bound',
        },
        expectedError: 'provide both "from_date" and "to_date"',
      },
      {
        name: 'explicit-dates range with only to_date',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { to_date: '2026-04-05' },
          reason: 'one-sided bound',
        },
        expectedError: 'provide both "from_date" and "to_date"',
      },
      {
        name: 'updates.date combined with updates.from_date',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { date: '2026-04-02', from_date: '2026-04-02' },
          reason: 'conflicting date fields',
        },
        expectedError: 'Use either "updates.date" or "updates.from_date"/"updates.to_date"',
      },
      {
        name: 'updates.to_date before updates.from_date',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { from_date: '2026-04-05', to_date: '2026-04-02' },
          reason: 'inverted bounds',
        },
        expectedError: '"updates.to_date" must be on or after "updates.from_date"',
      },
      {
        name: 'add change with range_id (enabledWhen)',
        change: {
          action: 'add',
          range_id: 'single',
          new_range: { id: 'extra', label: 'Extra', dates: ['2026-04-02'] },
          reason: 'invalid range_id on add',
        },
        expectedError: '"range_id" is only valid for "move" and "remove" changes',
      },
      {
        name: 'remove change with updates (enabledWhen)',
        change: {
          action: 'remove',
          range_id: 'single',
          updates: { start_time: '10:00' },
          reason: 'invalid updates on remove',
        },
        expectedError: '"updates" is only valid for "move" changes',
      },
      {
        name: 'move change with new_range (enabledWhen)',
        change: {
          action: 'move',
          range_id: 'single',
          updates: { start_time: '10:00' },
          new_range: { id: 'extra', label: 'Extra', dates: ['2026-04-02'] },
          reason: 'invalid new_range on move',
        },
        expectedError: '"new_range" is only valid for "add" changes',
      },
      {
        name: 'add change missing calendar_id while calendars are loaded',
        change: {
          action: 'add',
          new_range: { id: 'extra', label: 'Extra', dates: ['2026-04-02'] },
          reason: 'missing target calendar',
        },
        expectedError: '"calendar_id" is required for "add" changes when calendars are loaded',
      },
    ];

    for (const testCase of cases) {
      const result = await handleToolCall(session, 'changes', {
        action: 'apply',
        changes: [testCase.change],
      });
      expect(result.isError, testCase.name).toBe(true);
      expect(getText(result), testCase.name).toContain(testCase.expectedError);
      expect(session.getAllRanges(['work']), testCase.name).toEqual(initialRanges);
    }

    // Empty session add without calendar_id routes to the documented "proposals" calendar.
    const emptySession = new CalendarSession('UTC');
    const emptyAdd = await handleToolCall(emptySession, 'changes', {
      action: 'apply',
      changes: [
        {
          action: 'add',
          new_range: {
            id: 'draft',
            label: 'Draft',
            dates: ['2026-04-02'],
            startTime: '10:00',
            endTime: '11:00',
          },
          reason: 'Cold draft',
        },
      ],
    });
    expect(emptyAdd.isError).toBeUndefined();
    const listed = await handleToolCall(emptySession, 'inspect', { action: 'calendars' });
    expect(
      parseJson<{ calendars: Array<{ id: string }> }>(listed).calendars.map((c) => c.id),
    ).toEqual(['proposals']);
  });
});
