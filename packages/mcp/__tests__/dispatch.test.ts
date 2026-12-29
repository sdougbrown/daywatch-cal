import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DateRange } from '@daywatch/cal';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';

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
    expect(byName.get('changes')?.annotations?.readOnlyHint).toBe(false);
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
});
