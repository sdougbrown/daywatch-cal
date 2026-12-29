import {
  dateRange,
  scoreSchedule,
  type Conflict,
  type ConflictRangeRef,
  type DateRange,
  type Occurrence,
} from '@daywatch/cal';
import { generateICS } from '@daywatch/ical';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

import { applyChangesToCalendars, parseProposedChanges, summarizeCalendars } from './changes.js';
import {
  booleanField,
  clockTimeField,
  createActionDispatcher,
  customField,
  defineAction,
  enumField,
  exportActionKeys,
  ianaTimezoneField,
  intField,
  isOrderedDatePair,
  isOrderedTimePair,
  isValidIsoDate,
  isoDateField,
  nonEmptyStringField,
  stringArrayField,
  type McpActionKeySummary,
  type McpActionSpec,
} from './dispatch.js';
import {
  annotateOccurrences,
  buildDayDetail,
  buildListRangeEntries,
  buildSharedEvents,
  dayDiff,
  MAX_COUNT_WINDOW_DAYS,
  MAX_LABEL_MATCH_LENGTH,
  parseDateArgument,
  type OccurrenceUnit,
} from './inventory.js';
import { loadCalendarIntoSession } from './load.js';
import type { CalendarSession, CalendarSource } from './state.js';

type ToolActionHandler = (
  session: CalendarSession,
  args: Record<string, unknown>,
) => Promise<CallToolResult> | CallToolResult;

type ActionSpec = McpActionSpec<ToolActionHandler>;

export interface McpToolEntry {
  readonly definition: Tool;
  readonly handler: (
    session: CalendarSession,
    args: Record<string, unknown>,
  ) => Promise<CallToolResult>;
}

const ISO_DATE_SCHEMA = {
  type: 'string',
  pattern: '^\\d{4}-\\d{2}-\\d{2}$',
} as const;

const CLOCK_TIME_SCHEMA = {
  type: 'string',
  pattern: '^([01]\\d|2[0-3]):[0-5]\\d$',
} as const;

const CLOCK_TIME_24_SCHEMA = {
  type: 'string',
  pattern: '^(?:([01]\\d|2[0-3]):[0-5]\\d|24:00)$',
} as const;

const PROPOSED_CHANGE_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['move', 'add', 'remove'],
      description: 'Whether to move, add, or remove a range.',
    },
    range_id: {
      type: 'string',
      description: '(move / remove, required) Range id to modify.',
    },
    calendar_id: {
      type: 'string',
      description:
        '(move / remove) Optional calendar id to narrow a shared UID; when omitted, applies to all matching calendars. (add) Target calendar id.',
    },
    updates: {
      type: 'object',
      properties: {
        start_time: { ...CLOCK_TIME_SCHEMA, description: 'New start time (HH:mm).' },
        end_time: { ...CLOCK_TIME_24_SCHEMA, description: 'New end time (HH:mm).' },
        duration: { type: 'integer', minimum: 1, description: 'New duration in minutes.' },
        date: {
          ...ISO_DATE_SCHEMA,
          description: 'Shift a single-date or multi-day span to start on this date.',
        },
        from_date: { ...ISO_DATE_SCHEMA, description: 'New start date bound (YYYY-MM-DD).' },
        to_date: { ...ISO_DATE_SCHEMA, description: 'New end date bound (YYYY-MM-DD).' },
        timezone: { type: 'string', description: 'New IANA timezone.' },
        transparency: {
          type: 'string',
          enum: ['opaque', 'transparent'],
          description: 'New free/busy transparency.',
        },
      },
      additionalProperties: false,
      description: '(move, required) Fields to update on the target range.',
    },
    new_range: {
      type: 'object',
      description:
        '(add, required) New DateRange object validated strictly by @daywatch/cal-rules.',
    },
    reason: {
      type: 'string',
      description: '(required) Short rationale for the change.',
    },
  },
  required: ['action', 'reason'],
  additionalProperties: false,
} as const;

export function jsonResult(value: unknown): CallToolResult {
  const compact = JSON.stringify(value);
  const text = compact.length > 4000 ? compact : JSON.stringify(value, null, 2);
  return {
    content: [{ type: 'text', text }],
  };
}

export function textResult(text: string): CallToolResult {
  return {
    content: [{ type: 'text', text }],
  };
}

export function errorResult(message: string): CallToolResult {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

function truncateArray<T>(
  items: T[],
  key: string,
  limit: number,
  hint = 'Use a narrower window or increase limit.',
): Record<string, unknown> {
  const truncated = items.length > limit;
  return {
    [key]: items.slice(0, limit),
    total: items.length,
    ...(truncated
      ? {
          truncated: true,
          message: `Showing ${limit} of ${items.length}. ${hint}`,
        }
      : {}),
  };
}

function formatConflictRef(ref: ConflictRangeRef): Record<string, unknown> {
  return {
    id: ref.id,
    label: ref.label,
    ...(ref.allDay ? { all_day: true } : {}),
    ...(ref.eventType !== undefined ? { event_type: ref.eventType } : {}),
  };
}

function formatConflict(conflict: Conflict): Record<string, unknown> {
  return {
    range_a: formatConflictRef(conflict.rangeA),
    range_b: formatConflictRef(conflict.rangeB),
    date: conflict.date,
    overlap_start: conflict.overlapStart,
    overlap_end: conflict.overlapEnd,
  };
}

function formatOccurrence(occurrence: Occurrence): Record<string, unknown> {
  return {
    date: occurrence.date,
    start_time: occurrence.startTime,
    end_time: occurrence.endTime,
    ...(occurrence.endDate !== undefined ? { end_date: occurrence.endDate } : {}),
    range_id: occurrence.rangeId,
    label: occurrence.label,
    all_day: occurrence.allDay,
    ...(occurrence.displayType !== undefined ? { display_type: occurrence.displayType } : {}),
    ...(occurrence.transparency !== undefined ? { transparency: occurrence.transparency } : {}),
  };
}

const countWithinField = customField((value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return '"count_within" must be an object with "from" and "to" YYYY-MM-DD dates.';
  }
  const record = value as Record<string, unknown>;
  const unexpected = Object.keys(record).filter(
    (key) => record[key] !== undefined && key !== 'from' && key !== 'to',
  );
  if (unexpected.length > 0) {
    return `"count_within" has unexpected key(s): ${unexpected.join(', ')}. Allowed keys: from, to.`;
  }
  if (!isValidIsoDate(record.from) || !isValidIsoDate(record.to)) {
    return '"count_within" requires valid YYYY-MM-DD "from" and "to" dates.';
  }
  if (record.to < record.from) {
    return '"count_within.to" must not be before "count_within.from".';
  }
  if (dayDiff(record.from, record.to) > MAX_COUNT_WINDOW_DAYS) {
    return `"count_within" must span at most ${MAX_COUNT_WINDOW_DAYS} days. Use a narrower window.`;
  }
  return undefined;
});

// === 1. calendar ===

const CALENDAR_ACTIONS: Record<string, ActionSpec> = {
  load: defineAction({
    fields: {
      source: enumField('source', ['ics', 'ranges', 'gcal', 'msft']),
      data: nonEmptyStringField('data'),
      path: nonEmptyStringField('path'),
      url: nonEmptyStringField('url'),
      id: nonEmptyStringField('id'),
      timezone: ianaTimezoneField('timezone'),
      window_from: isoDateField('window_from'),
      window_to: isoDateField('window_to'),
      include_tentative: booleanField('include_tentative'),
    },
    rules: ({ disables, fairWhen }) => [
      disables('data', ['path', 'url'], {
        reason: 'Provide only one of "data", "path", or "url".',
      }),
      disables('path', ['url'], {
        reason: 'Provide only one of "data", "path", or "url".',
      }),
      fairWhen('window_from', (_from, values) => values.window_to !== undefined, {
        reason: '"window_from" and "window_to" must be provided together.',
      }),
      fairWhen('window_to', (_to, values) => values.window_from !== undefined, {
        reason: '"window_from" and "window_to" must be provided together.',
      }),
      fairWhen('window_to', (to, values) => isOrderedDatePair(values.window_from, to), {
        reason: '"window_to" must be on or after "window_from".',
      }),
      fairWhen(
        'window_from',
        (_from, values) => values.source === undefined || values.source === 'ics',
        { reason: '"window_from" and "window_to" are only valid for "ics" sources.' },
      ),
      fairWhen(
        'window_to',
        (_to, values) => values.source === undefined || values.source === 'ics',
        { reason: '"window_from" and "window_to" are only valid for "ics" sources.' },
      ),
      fairWhen('source', (source, values) => values.url === undefined || source === 'ics', {
        reason: '"url" feeds only support source "ics".',
      }),
      fairWhen(
        'include_tentative',
        (_value, values) => values.source === 'gcal' || values.source === 'msft',
        { reason: '"include_tentative" is only valid when source is "gcal" or "msft".' },
      ),
    ],
    async handler(session, args) {
      if (args.data === undefined && args.path === undefined && args.url === undefined) {
        return errorResult('Action "load" requires one of "data", "path", or "url".');
      }
      if (args.data !== undefined && args.source === undefined) {
        return errorResult(
          'Action "load" with "data" requires "source" (ics, ranges, gcal, msft).',
        );
      }

      const result = await loadCalendarIntoSession(session, {
        source: args.source as CalendarSource | undefined,
        data: args.data as string | undefined,
        path: args.path as string | undefined,
        url: args.url as string | undefined,
        id: args.id as string | undefined,
        timezone: args.timezone as string | undefined,
        window_from: args.window_from as string | undefined,
        window_to: args.window_to as string | undefined,
        include_tentative: args.include_tentative as boolean | undefined,
      });

      return jsonResult(result);
    },
  }),

  remove: defineAction({
    fields: {
      id: nonEmptyStringField('id'),
      all: booleanField('all'),
    },
    rules: ({ disables, fairWhen }) => [
      disables('all', ['id'], { reason: 'Provide either "id" or "all": true, not both.' }),
      fairWhen('all', (all) => all === true, {
        reason: '"all" must be true to clear all calendars; pass "id" to remove one calendar.',
      }),
    ],
    handler(session, args) {
      if (args.all === true) {
        const removedCount = session.clear();
        return jsonResult({ removed_count: removedCount, calendars_loaded: 0 });
      }

      if (typeof args.id !== 'string') {
        return errorResult(
          'Action "remove" requires "id" (to remove one calendar) or "all": true.',
        );
      }

      if (!session.removeCalendar(args.id)) {
        return errorResult(`Unknown calendar id: ${args.id}`);
      }

      return jsonResult({
        removed: args.id,
        calendars_loaded: session.calendars.size,
      });
    },
  }),

  set_timezone: defineAction({
    fields: {
      timezone: ianaTimezoneField('timezone', { required: true }),
    },
    handler(session, args) {
      const timezone = args.timezone as string;
      session.setTimezone(timezone);
      return jsonResult({ timezone: session.timezone });
    },
  }),

  export_ics: defineAction({
    fields: {
      calendars: stringArrayField('calendars', { minItems: 1 }),
      calendar_name: nonEmptyStringField('calendar_name'),
    },
    handler(session, args) {
      const calendarIds = session.requireCalendars(args.calendars as string[] | undefined);
      const ranges = session.getAllRanges(calendarIds);
      const calendarName = args.calendar_name as string | undefined;
      return textResult(generateICS(ranges, { calendarName }));
    },
  }),
};

// === 2. inspect ===

const INSPECT_ACTIONS: Record<string, ActionSpec> = {
  calendars: defineAction({
    fields: {},
    handler(session) {
      return jsonResult({
        timezone: session.timezone,
        calendars: session.getCalendarSummary(),
      });
    },
  }),

  ranges: defineAction({
    fields: {
      calendars: stringArrayField('calendars', { minItems: 1 }),
      label_match: nonEmptyStringField('label_match', { maxLength: MAX_LABEL_MATCH_LENGTH }),
      group_by: enumField('group_by', ['series', 'none']),
      occurrence_unit: enumField('occurrence_unit', ['events', 'days']),
      count_within: countWithinField,
      limit: intField('limit', { min: 0 }),
    },
    handler(session, args) {
      const calendarIds = session.requireCalendars(args.calendars as string[] | undefined);
      const labelMatch = args.label_match as string | undefined;
      const groupBy = (args.group_by as 'series' | 'none' | undefined) ?? 'series';
      const unit = (args.occurrence_unit as OccurrenceUnit | undefined) ?? 'events';
      const countWithin = args.count_within as { from: string; to: string } | undefined;
      const limit = (args.limit as number | undefined) ?? 50;

      let labelRegex: RegExp | undefined;
      if (labelMatch !== undefined) {
        try {
          labelRegex = new RegExp(labelMatch, 'i');
        } catch {
          return errorResult(`"label_match" is not a valid regular expression: ${labelMatch}`);
        }
      }

      const entries = buildListRangeEntries(session, calendarIds, {
        labelRegex,
        groupBy,
        unit,
      });

      entries.sort(
        (left, right) =>
          (left.row.from_date ?? '9999-12-31').localeCompare(right.row.from_date ?? '9999-12-31') ||
          left.row.label.localeCompare(right.row.label) ||
          left.row.range_id.localeCompare(right.row.range_id),
      );

      // Annotate only the returned page — sort order doesn't depend on it.
      const rows = entries
        .slice(0, limit)
        .map((entry) =>
          countWithin
            ? annotateOccurrences(session.evaluator, entry, countWithin.from, countWithin.to, unit)
            : entry.row,
        );

      return jsonResult({
        ranges: rows,
        total: entries.length,
        ...(entries.length > limit
          ? {
              truncated: true,
              message: `Showing ${limit} of ${entries.length}. Use label_match, calendars, or a higher limit.`,
            }
          : {}),
        timezone: session.timezone,
        calendars: calendarIds.map((calendarId) => ({
          id: calendarId,
          effective_window: session.calendars.get(calendarId)?.effectiveWindow ?? null,
        })),
        ...(countWithin ? { count_within: countWithin } : {}),
      });
    },
  }),

  day: defineAction({
    fields: {
      date: isoDateField('date', { required: true }),
      calendars: stringArrayField('calendars', { minItems: 1 }),
      timezone: ianaTimezoneField('timezone'),
      limit: intField('limit', { min: 0 }),
    },
    handler(session, args) {
      const date = args.date as string;
      const calendarIds = session.requireCalendars(args.calendars as string[] | undefined);
      const { evaluator, timezone } = session.getEvaluator(args.timezone as string | undefined);
      const limit = (args.limit as number | undefined) ?? 50;

      const ranges = session.getAllRanges(calendarIds);
      const detail = buildDayDetail(evaluator, ranges, date);

      return jsonResult({
        date,
        timezone,
        ...truncateArray(detail.time_slots, 'time_slots', limit),
        all_day_ranges: detail.all_day_ranges,
      });
    },
  }),

  expand: defineAction({
    fields: {
      range_id: nonEmptyStringField('range_id', { required: true }),
      from: isoDateField('from', { required: true }),
      to: isoDateField('to', { required: true }),
      calendar_id: nonEmptyStringField('calendar_id'),
      timezone: ianaTimezoneField('timezone'),
      limit: intField('limit', { min: 0 }),
    },
    rules: ({ fairWhen }) => [
      fairWhen('to', (to, values) => isOrderedDatePair(values.from, to), {
        reason: '"to" must be on or after "from".',
      }),
    ],
    handler(session, args) {
      const rangeId = args.range_id as string;
      const from = args.from as string;
      const to = args.to as string;
      const calendarId = args.calendar_id as string | undefined;
      const limit = (args.limit as number | undefined) ?? 50;
      const { evaluator, timezone } = session.getEvaluator(args.timezone as string | undefined);

      let range: DateRange | undefined;
      if (calendarId !== undefined) {
        session.requireCalendars([calendarId]);
        range = session.getAllRanges([calendarId]).find((candidate) => candidate.id === rangeId);
        if (!range) {
          return errorResult(`Range "${rangeId}" was not found in calendar "${calendarId}".`);
        }
      } else {
        range = session.getAllRanges().find((candidate) => candidate.id === rangeId);
        if (!range) {
          return errorResult(`Range "${rangeId}" was not found in the current session.`);
        }
      }

      const occurrences = evaluator
        .expand(range, parseDateArgument(from), parseDateArgument(to))
        .map(formatOccurrence);

      return jsonResult({
        ...truncateArray(occurrences, 'occurrences', limit),
        timezone,
      });
    },
  }),
};

// === 3. find ===

const FIND_ACTIONS: Record<string, ActionSpec> = {
  conflicts: defineAction({
    fields: {
      from: isoDateField('from', { required: true }),
      to: isoDateField('to', { required: true }),
      calendars: stringArrayField('calendars', { minItems: 1 }),
      timezone: ianaTimezoneField('timezone'),
      limit: intField('limit', { min: 0 }),
    },
    rules: ({ fairWhen }) => [
      fairWhen('to', (to, values) => isOrderedDatePair(values.from, to), {
        reason: '"to" must be on or after "from".',
      }),
    ],
    handler(session, args) {
      const from = args.from as string;
      const to = args.to as string;
      const calendarIds = session.requireCalendars(args.calendars as string[] | undefined);
      const { evaluator, timezone } = session.getEvaluator(args.timezone as string | undefined);
      const limit = (args.limit as number | undefined) ?? 50;

      const ranges = session.getAllRanges(calendarIds);
      const conflicts = evaluator
        .findConflictsInWindow(ranges, parseDateArgument(from), parseDateArgument(to))
        .map(formatConflict);

      return jsonResult({
        ...truncateArray(conflicts, 'conflicts', limit),
        timezone,
      });
    },
  }),

  free_slots: defineAction({
    fields: {
      from: isoDateField('from', { required: true }),
      to: isoDateField('to'),
      calendars: stringArrayField('calendars', { minItems: 1 }),
      min_duration: intField('min_duration', { min: 1 }),
      day_start: clockTimeField('day_start'),
      day_end: clockTimeField('day_end', { allow24: true }),
      timezone: ianaTimezoneField('timezone'),
      limit: intField('limit', { min: 0 }),
    },
    rules: ({ fairWhen }) => [
      fairWhen('to', (to, values) => isOrderedDatePair(values.from, to), {
        reason: '"to" must be on or after "from".',
      }),
      fairWhen(
        'day_end',
        (dayEnd, values) => isOrderedTimePair(values.day_start ?? '09:00', dayEnd),
        { reason: '"day_end" must be after "day_start".' },
      ),
      fairWhen(
        'day_start',
        (dayStart, values) => isOrderedTimePair(dayStart, values.day_end ?? '17:00'),
        { reason: '"day_start" must be before "day_end".' },
      ),
    ],
    handler(session, args) {
      const from = args.from as string;
      const to = (args.to as string | undefined) ?? from;
      const calendarIds = session.requireCalendars(args.calendars as string[] | undefined);
      const { evaluator, timezone } = session.getEvaluator(args.timezone as string | undefined);
      const minDuration = (args.min_duration as number | undefined) ?? 30;
      const dayStart = (args.day_start as string | undefined) ?? '09:00';
      const dayEnd = (args.day_end as string | undefined) ?? '17:00';
      const limit = (args.limit as number | undefined) ?? 50;

      const ranges = session.getAllRanges(calendarIds);
      const slots = dateRange(from, to).flatMap((date) =>
        evaluator
          .findFreeSlots(ranges, date, {
            minDuration,
            dayStart,
            dayEnd,
          })
          .map((slot) => ({
            date: slot.date,
            start_time: slot.startTime,
            end_time: slot.endTime,
            duration_minutes: slot.duration,
          })),
      );

      return jsonResult({
        ...truncateArray(slots, 'slots', limit),
        calendars_checked: calendarIds,
        search_window: { from, to },
        timezone,
      });
    },
  }),

  shared_events: defineAction({
    fields: {
      calendars: stringArrayField('calendars', { minItems: 1 }),
      from: isoDateField('from'),
      to: isoDateField('to'),
      limit: intField('limit', { min: 0 }),
    },
    rules: ({ fairWhen }) => [
      fairWhen('to', (to, values) => isOrderedDatePair(values.from, to), {
        reason: '"to" must be on or after "from".',
      }),
    ],
    handler(session, args) {
      const calendarIds = session.requireCalendars(args.calendars as string[] | undefined);
      const from = args.from as string | undefined;
      const to = args.to as string | undefined;
      const limit = (args.limit as number | undefined) ?? 50;

      const sharedEvents = buildSharedEvents(session, calendarIds, from, to);

      return jsonResult({
        ...truncateArray(sharedEvents, 'shared_events', limit),
        calendars_compared: calendarIds,
      });
    },
  }),

  score: defineAction({
    fields: {
      from: isoDateField('from', { required: true }),
      to: isoDateField('to', { required: true }),
      calendars: stringArrayField('calendars', { minItems: 1 }),
      focus_block_minutes: intField('focus_block_minutes', { min: 1 }),
      day_start: clockTimeField('day_start'),
      day_end: clockTimeField('day_end', { allow24: true }),
      timezone: ianaTimezoneField('timezone'),
    },
    rules: ({ fairWhen }) => [
      fairWhen('to', (to, values) => isOrderedDatePair(values.from, to), {
        reason: '"to" must be on or after "from".',
      }),
      fairWhen(
        'day_end',
        (dayEnd, values) => isOrderedTimePair(values.day_start ?? '09:00', dayEnd),
        { reason: '"day_end" must be after "day_start".' },
      ),
      fairWhen(
        'day_start',
        (dayStart, values) => isOrderedTimePair(dayStart, values.day_end ?? '17:00'),
        { reason: '"day_start" must be before "day_end".' },
      ),
    ],
    handler(session, args) {
      const from = args.from as string;
      const to = args.to as string;
      const calendarIds = session.requireCalendars(args.calendars as string[] | undefined);
      const { evaluator, timezone } = session.getEvaluator(args.timezone as string | undefined);
      const ranges = session.getAllRanges(calendarIds);

      const raw = scoreSchedule(evaluator, ranges, parseDateArgument(from), parseDateArgument(to), {
        focusBlockMinutes: (args.focus_block_minutes as number | undefined) ?? 60,
        dayStart: (args.day_start as string | undefined) ?? '09:00',
        dayEnd: (args.day_end as string | undefined) ?? '17:00',
      });

      return jsonResult({
        conflicts: raw.conflicts,
        free_minutes: raw.freeMinutes,
        focus_blocks: raw.focusBlocks,
        avg_context_switches: raw.avgContextSwitches,
        conflict_days: raw.conflictDays,
        timezone,
      });
    },
  }),
};

// === 4. changes ===

const CHANGES_ACTIONS: Record<string, ActionSpec> = {
  preview: defineAction({
    fields: {
      changes: { required: true },
      from: isoDateField('from'),
      to: isoDateField('to'),
      timezone: ianaTimezoneField('timezone'),
    },
    rules: ({ fairWhen }) => [
      fairWhen('from', (_from, values) => values.to !== undefined, {
        reason: '"from" and "to" must be provided together.',
      }),
      fairWhen('to', (_to, values) => values.from !== undefined, {
        reason: '"from" and "to" must be provided together.',
      }),
      fairWhen('to', (to, values) => isOrderedDatePair(values.from, to), {
        reason: '"to" must be on or after "from".',
      }),
    ],
    handler(session, args) {
      const proposed = parseProposedChanges(args.changes);
      const preview = applyChangesToCalendars(session.calendars, proposed);
      const window =
        args.from !== undefined && args.to !== undefined
          ? { from: args.from as string, to: args.to as string }
          : preview.affectedWindow;
      if (!window) {
        return errorResult(
          'Could not infer a scoring window from the proposed changes. Provide "from" and "to".',
        );
      }
      const { evaluator, timezone } = session.getEvaluator(args.timezone as string | undefined);

      return jsonResult({
        before: summarizeCalendars(evaluator, session.calendars, window.from, window.to),
        after: summarizeCalendars(evaluator, preview.calendars, window.from, window.to),
        changes_applied: preview.changesApplied,
        search_window: window,
        timezone,
      });
    },
  }),

  apply: defineAction({
    fields: {
      changes: { required: true },
    },
    handler(session, args) {
      const proposed = parseProposedChanges(args.changes);
      const next = applyChangesToCalendars(session.calendars, proposed);
      session.replaceCalendars(next.calendars);

      return jsonResult({
        changes_applied: next.changesApplied,
        total_ranges: session.getAllRanges().length,
      });
    },
  }),
};

export const MCP_TOOL_ACTIONS: Record<string, Record<string, McpActionKeySummary>> = {
  calendar: exportActionKeys(CALENDAR_ACTIONS),
  inspect: exportActionKeys(INSPECT_ACTIONS),
  find: exportActionKeys(FIND_ACTIONS),
  changes: exportActionKeys(CHANGES_ACTIONS),
};

export const TOOL_ENTRIES: readonly McpToolEntry[] = [
  {
    definition: {
      name: 'calendar',
      description:
        'Manage calendars in the current session. Actions: "load" (ingest .ics, gcal, msft, or DateRange[] from data, disk path, or https/webcal URL), "remove" (unload one calendar or clear all), "set_timezone" (set default session IANA timezone), or "export_ics" (export loaded calendars as .ics text).',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: Object.keys(CALENDAR_ACTIONS),
            description:
              'Action to perform: load — ingest a calendar; remove — unload one or all calendars; set_timezone — set session timezone; export_ics — export loaded calendars as .ics text.',
          },
          source: {
            type: 'string',
            enum: ['ics', 'ranges', 'gcal', 'msft'],
            description:
              '(load) Format: "ics" (default for path/url), "ranges" (DateRange[] validated by @daywatch/cal-rules), "gcal" (Google Calendar JSON array or {events}), or "msft" (Microsoft Graph JSON array or {events}). Always pass gcal/msft through their native source rather than hand-converting to "ranges".',
          },
          data: {
            type: 'string',
            description:
              '(load, mutually exclusive with path/url) Inline calendar text or JSON. For large files already on disk, prefer "path" instead.',
          },
          path: {
            type: 'string',
            description:
              '(load, mutually exclusive with data/url) Absolute path to a local .ics, gcal, msft, or ranges file (20 MB limit).',
          },
          url: {
            type: 'string',
            description:
              '(load, mutually exclusive with data/path) https or webcal .ics feed URL (plain http allowed for localhost only; tokens redacted).',
          },
          id: {
            type: 'string',
            description:
              '(load) Optional calendar id (defaults to calendar-N). (remove) Calendar id to unload.',
          },
          timezone: {
            type: 'string',
            description:
              '(set_timezone required, load optional) IANA timezone identifier for the session evaluator.',
          },
          window_from: {
            ...ISO_DATE_SCHEMA,
            description:
              '(load, .ics) Explicit parse window start (YYYY-MM-DD); pair with window_to.',
          },
          window_to: {
            ...ISO_DATE_SCHEMA,
            description:
              '(load, .ics) Explicit parse window end (YYYY-MM-DD); pair with window_from.',
          },
          include_tentative: {
            type: 'boolean',
            description:
              '(load, gcal/msft) Whether tentative events count as blocking (default true).',
          },
          all: {
            type: 'boolean',
            description: '(remove) Set true to clear all loaded calendars.',
          },
          calendars: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description: '(export_ics) Optional calendar ids to export; defaults to all loaded.',
          },
          calendar_name: {
            type: 'string',
            description: '(export_ics) Optional X-WR-CALNAME header value.',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    handler: createActionDispatcher(CALENDAR_ACTIONS, errorResult),
  },
  {
    definition: {
      name: 'inspect',
      description:
        'Read loaded session data without mutating state. Actions: "calendars" (list loaded calendars and windows), "ranges" (filter/group stored DateRanges), "day" (single-day timed slots including overnight continuations + all-day ranges), or "expand" (concrete occurrences of one range).',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: Object.keys(INSPECT_ACTIONS),
            description:
              'Action to perform: calendars — list loaded calendars; ranges — inventory stored ranges; day — single-day breakdown; expand — concrete occurrences of one range.',
          },
          calendars: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description: '(ranges / day) Optional calendar ids to include; defaults to all loaded.',
          },
          calendar_id: {
            type: 'string',
            description: '(expand) Optional calendar id to disambiguate a shared range_id.',
          },
          label_match: {
            type: 'string',
            maxLength: MAX_LABEL_MATCH_LENGTH,
            description: '(ranges) Case-insensitive regex to filter rows by label (max 256 chars).',
          },
          group_by: {
            type: 'string',
            enum: ['series', 'none'],
            description:
              '(ranges) "series" (default) groups recurring gcal/msft instances into one row; "none" lists every range.',
          },
          occurrence_unit: {
            type: 'string',
            enum: ['events', 'days'],
            description:
              '(ranges) Unit for occurrence_count: "events" (default) or distinct "days".',
          },
          count_within: {
            type: 'object',
            properties: {
              from: { ...ISO_DATE_SCHEMA, description: 'Window start (YYYY-MM-DD).' },
              to: { ...ISO_DATE_SCHEMA, description: 'Window end (YYYY-MM-DD).' },
            },
            required: ['from', 'to'],
            additionalProperties: false,
            description:
              '(ranges) Optional bounded window (max 731 days) to compute occurrence_count/first/last.',
          },
          date: {
            ...ISO_DATE_SCHEMA,
            description: '(day, required) Date to inspect (YYYY-MM-DD).',
          },
          range_id: {
            type: 'string',
            description: '(expand, required) Stored DateRange id to expand.',
          },
          from: {
            ...ISO_DATE_SCHEMA,
            description: '(expand, required) Window start (YYYY-MM-DD).',
          },
          to: {
            ...ISO_DATE_SCHEMA,
            description: '(expand, required) Window end (YYYY-MM-DD).',
          },
          timezone: {
            type: 'string',
            description: '(day / expand) Optional IANA timezone override for this query.',
          },
          limit: {
            type: 'integer',
            minimum: 0,
            description: '(ranges / day / expand) Maximum items to return (default 50).',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    handler: createActionDispatcher(INSPECT_ACTIONS, errorResult),
  },
  {
    definition: {
      name: 'find',
      description:
        'Analyze schedules across loaded calendars (read-only). Actions: "conflicts" (overlapping busy events), "free_slots" (open slots across 1+ days and 1+ calendars; set limit: 1 for next free slot), "shared_events" (events sharing a UID across 2+ calendars), or "score" (conflicts, free minutes, focus blocks, context switches).',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: Object.keys(FIND_ACTIONS),
            description:
              'Action to perform: conflicts — find overlaps; free_slots — find open time across days/calendars; shared_events — find UID-matched meetings across calendars; score — compute schedule metrics.',
          },
          from: {
            ...ISO_DATE_SCHEMA,
            description:
              '(conflicts / free_slots / score required, shared_events optional) Search window start (YYYY-MM-DD).',
          },
          to: {
            ...ISO_DATE_SCHEMA,
            description:
              '(conflicts / score required, free_slots optional defaults to from, shared_events optional) Search window end (YYYY-MM-DD).',
          },
          calendars: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description:
              '(conflicts / free_slots / shared_events / score) Optional calendar ids; defaults to all loaded.',
          },
          min_duration: {
            type: 'integer',
            minimum: 1,
            description: '(free_slots) Minimum slot duration in minutes (default 30).',
          },
          focus_block_minutes: {
            type: 'integer',
            minimum: 1,
            description:
              '(score) Minimum uninterrupted free block counted as focus time in minutes (default 60).',
          },
          day_start: {
            ...CLOCK_TIME_SCHEMA,
            description: '(free_slots / score) Working day start (HH:mm, default 09:00).',
          },
          day_end: {
            ...CLOCK_TIME_24_SCHEMA,
            description: '(free_slots / score) Working day end (HH:mm, default 17:00).',
          },
          timezone: {
            type: 'string',
            description: '(conflicts / free_slots / score) Optional IANA timezone override.',
          },
          limit: {
            type: 'integer',
            minimum: 0,
            description:
              '(conflicts / free_slots / shared_events) Maximum items to return (default 50; use 1 on free_slots for next available slot).',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    handler: createActionDispatcher(FIND_ACTIONS, errorResult),
  },
  {
    definition: {
      name: 'changes',
      description:
        'Simulate or commit schedule edits against in-memory session state (never touches external calendars). Actions: "preview" (before/after score and conflict diff without mutating) or "apply" (atomically commit changes to session).',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: Object.keys(CHANGES_ACTIONS),
            description:
              'Action to perform: preview — score before/after without mutating; apply — atomically apply changes to session state.',
          },
          changes: {
            type: 'array',
            items: PROPOSED_CHANGE_SCHEMA,
            minItems: 1,
            description: '(preview / apply, required) Non-empty list of move/add/remove edits.',
          },
          from: {
            ...ISO_DATE_SCHEMA,
            description:
              '(preview) Optional scoring window start (YYYY-MM-DD); pair with "to". Defaults to earliest affected date minus 7 days.',
          },
          to: {
            ...ISO_DATE_SCHEMA,
            description:
              '(preview) Optional scoring window end (YYYY-MM-DD); pair with "from". Defaults to latest affected date plus 7 days.',
          },
          timezone: {
            type: 'string',
            description: '(preview) Optional IANA timezone override for before/after scoring.',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    handler: createActionDispatcher(CHANGES_ACTIONS, errorResult),
  },
];

export const TOOLS: Tool[] = TOOL_ENTRIES.map((entry) => entry.definition);

const TOOL_BY_NAME = new Map<string, McpToolEntry>(
  TOOL_ENTRIES.map((entry) => [entry.definition.name, entry]),
);

export function findToolEntry(name: string): McpToolEntry | undefined {
  return TOOL_BY_NAME.get(name);
}
