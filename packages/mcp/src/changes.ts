import {
  getActiveWeekInterval,
  minutesToTime,
  scoreSchedule,
  timeToMinutes,
  type DateRange,
  type RangeEvaluator,
  type Transparency,
} from '@daywatch/cal';
import { validateRangeCreate } from '@daywatch/cal-rules';

import {
  CLOCK_TIME_24_PATTERN,
  CLOCK_TIME_PATTERN,
  ISO_DATE_PATTERN,
  clockTimeField,
  defineAction,
  enumField,
  ianaTimezoneField,
  intField,
  isOrderedDatePair,
  isoDateField,
  nonEmptyStringField,
} from './dispatch.js';
import { dayDiff, getRangeDateWindow, parseDateArgument, shiftDay } from './inventory.js';
import { cloneCalendarsMap, type LoadedCalendar } from './state.js';

export interface ProposedChangeUpdates {
  start_time?: string;
  end_time?: string;
  duration?: number;
  date?: string;
  from_date?: string;
  to_date?: string;
  timezone?: string;
  transparency?: Transparency;
}

export interface ProposedChange {
  action: 'move' | 'add' | 'remove';
  range_id?: string;
  calendar_id?: string;
  updates?: ProposedChangeUpdates;
  new_range?: DateRange;
  reason: string;
}

const updateFields = {
  start_time: clockTimeField('updates.start_time'),
  end_time: clockTimeField('updates.end_time', { allow24: true }),
  duration: intField('updates.duration', { min: 1 }),
  date: isoDateField('updates.date'),
  from_date: isoDateField('updates.from_date'),
  to_date: isoDateField('updates.to_date'),
  timezone: ianaTimezoneField('updates.timezone'),
  transparency: enumField('updates.transparency', ['opaque', 'transparent']),
};

const updateSpec = defineAction({
  fields: updateFields,
  rules: ({ fairWhen, disables }) => [
    fairWhen('to_date', (toDate, values) => isOrderedDatePair(values.from_date, toDate), {
      reason: '"updates.to_date" must be on or after "updates.from_date".',
    }),
    disables('date', ['from_date', 'to_date'], {
      reason: 'Use either "updates.date" or "updates.from_date"/"updates.to_date", not both.',
    }),
  ],
  handler: () => undefined,
});

const UPDATE_ALLOWED_KEYS = new Set(updateSpec.allowedKeys);

const changeFields = {
  action: enumField('action', ['move', 'add', 'remove'], { required: true }),
  reason: nonEmptyStringField('reason', { required: true }),
  range_id: nonEmptyStringField('range_id', { required: true }),
  calendar_id: nonEmptyStringField('calendar_id'),
  updates: { required: true },
  new_range: { required: true },
};

const changeSpec = defineAction({
  fields: changeFields,
  rules: ({ enabledWhen }) => [
    enabledWhen('range_id', (values) => values.action === 'move' || values.action === 'remove', {
      reason: '"range_id" is only valid for "move" and "remove" changes.',
    }),
    enabledWhen('updates', (values) => values.action === 'move', {
      reason: '"updates" is only valid for "move" changes.',
    }),
    enabledWhen('new_range', (values) => values.action === 'add', {
      reason: '"new_range" is only valid for "add" changes.',
    }),
  ],
  handler: () => undefined,
});

const CHANGE_ALLOWED_KEYS = new Set(changeSpec.allowedKeys);

const UPDATE_SCHEMA_PROPERTIES: Record<keyof typeof updateFields, Record<string, unknown>> = {
  start_time: {
    type: 'string',
    pattern: CLOCK_TIME_PATTERN,
    description: 'New start time (HH:mm).',
  },
  end_time: {
    type: 'string',
    pattern: CLOCK_TIME_24_PATTERN,
    description: 'New end time (HH:mm).',
  },
  duration: { type: 'integer', minimum: 1, description: 'New duration in minutes.' },
  date: {
    type: 'string',
    pattern: ISO_DATE_PATTERN,
    description: 'Shift a single-date or multi-day span to start on this date.',
  },
  from_date: {
    type: 'string',
    pattern: ISO_DATE_PATTERN,
    description: 'New start date bound (YYYY-MM-DD).',
  },
  to_date: {
    type: 'string',
    pattern: ISO_DATE_PATTERN,
    description: 'New end date bound (YYYY-MM-DD).',
  },
  timezone: { type: 'string', description: 'New IANA timezone.' },
  transparency: {
    type: 'string',
    enum: ['opaque', 'transparent'],
    description: 'New free/busy transparency.',
  },
};

const CHANGE_SCHEMA_PROPERTIES: Record<keyof typeof changeFields, Record<string, unknown>> = {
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
    properties: UPDATE_SCHEMA_PROPERTIES,
    additionalProperties: false,
    description: '(move, required) Fields to update on the target range.',
  },
  new_range: {
    type: 'object',
    description: '(add, required) New DateRange object validated strictly by @daywatch/cal-rules.',
  },
  reason: {
    type: 'string',
    description: '(required) Short rationale for the change.',
  },
};

export const PROPOSED_CHANGE_SCHEMA = {
  type: 'object',
  properties: CHANGE_SCHEMA_PROPERTIES,
  required: ['action', 'reason'],
  additionalProperties: false,
} as const;

export const PROPOSED_CHANGE_KEY_SUMMARY = {
  changeKeys: changeSpec.allowedKeys,
  updateKeys: updateSpec.allowedKeys,
} as const;

function validateStrictRange(raw: unknown, errorPrefix: string): void {
  const result = validateRangeCreate(raw, { mode: 'strict' });
  // Core and MCP support overnight and multi-day durations; cal-rules flags
  // startTime + duration > 24:00 as a foul specifically for consumers to opt in.
  const blockingIssues = result.issues.filter(
    (issue) => !(issue.field === 'duration' && issue.code === 'foul'),
  );
  if (blockingIssues.length > 0) {
    const details = blockingIssues
      .map((issue) => `${issue.field === '$' ? '' : `${issue.field}: `}${issue.message}`)
      .join('; ');
    throw new Error(`${errorPrefix}: ${details}.`);
  }
}

function validateUpdatesObject(raw: unknown, prefix: string): ProposedChangeUpdates {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${prefix}.updates must be an object.`);
  }
  const record = raw as Record<string, unknown>;
  const unexpected = Object.keys(record).filter(
    (key) => record[key] !== undefined && !UPDATE_ALLOWED_KEYS.has(key),
  );
  if (unexpected.length > 0) {
    throw new Error(
      `${prefix}.updates has unexpected key(s): ${unexpected.join(', ')}. Allowed keys: ${[...UPDATE_ALLOWED_KEYS].join(', ')}.`,
    );
  }
  if (Object.values(record).every((value) => value === undefined)) {
    throw new Error(`${prefix}.updates must specify at least one field to change.`);
  }

  const checked = updateSpec.check(record);
  if (!checked.ok) {
    throw new Error(`${prefix}: ${checked.issues[0].message}`);
  }

  return record as ProposedChangeUpdates;
}

function validateNewRangeObject(raw: unknown, prefix: string): DateRange {
  validateStrictRange(raw, `${prefix}.new_range is invalid`);
  return structuredClone(raw as DateRange);
}

export function parseProposedChanges(raw: unknown): ProposedChange[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('"changes" must be a non-empty array.');
  }

  return raw.map((item, index) => {
    const prefix = `changes[${index}]`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`${prefix} must be an object.`);
    }

    const record = item as Record<string, unknown>;
    const unexpected = Object.keys(record).filter(
      (key) => record[key] !== undefined && !CHANGE_ALLOWED_KEYS.has(key),
    );
    if (unexpected.length > 0) {
      throw new Error(
        `${prefix} has unexpected key(s): ${unexpected.join(', ')}. Allowed keys: ${[...CHANGE_ALLOWED_KEYS].join(', ')}.`,
      );
    }

    const checked = changeSpec.check(record);
    if (!checked.ok) {
      const missing = checked.issues
        .filter((issue) => issue.kind === 'required')
        .map((issue) => issue.field);
      if (missing.length > 0) {
        throw new Error(`${prefix} is missing required field(s): ${missing.join(', ')}.`);
      }
      throw new Error(`${prefix}: ${checked.issues[0].message}`);
    }

    const action = record.action as 'move' | 'add' | 'remove';
    return {
      action,
      reason: record.reason as string,
      ...(record.range_id !== undefined ? { range_id: record.range_id as string } : {}),
      ...(record.calendar_id !== undefined ? { calendar_id: record.calendar_id as string } : {}),
      ...(action === 'move' ? { updates: validateUpdatesObject(record.updates, prefix) } : {}),
      ...(action === 'add' ? { new_range: validateNewRangeObject(record.new_range, prefix) } : {}),
    };
  });
}

function hasDayRecurrence(range: DateRange): boolean {
  return Boolean(
    range.everyWeekday?.length ||
    range.everyDate?.length ||
    range.everyMonth?.length ||
    getActiveWeekInterval(range) !== undefined,
  );
}

function applyDateShift(range: DateRange, date: string): DateRange {
  if (hasDayRecurrence(range)) {
    throw new Error(
      `Range "${range.id}" is recurring; update "from_date"/"to_date" instead of "date".`,
    );
  }

  if (range.dates?.length) {
    if (range.dates.length !== 1) {
      throw new Error(
        `Range "${range.id}" cannot apply a single "date" update because it has multiple explicit dates.`,
      );
    }

    return {
      ...range,
      dates: [date],
      fromDate: undefined,
      toDate: undefined,
    };
  }

  if (range.fromDate !== undefined && range.toDate !== undefined) {
    const delta = dayDiff(range.fromDate, date);
    return {
      ...range,
      dates: undefined,
      fromDate: date,
      toDate: shiftDay(range.toDate, delta),
    };
  }

  if (range.fromDate !== undefined || range.toDate !== undefined) {
    return {
      ...range,
      dates: undefined,
      fromDate: range.fromDate !== undefined ? date : undefined,
      toDate: range.toDate !== undefined ? date : undefined,
    };
  }

  return {
    ...range,
    dates: [date],
    fromDate: undefined,
    toDate: undefined,
  };
}

function effectiveDurationMinutes(range: DateRange): number | undefined {
  if (range.duration !== undefined && range.duration > 0) {
    return range.duration;
  }
  if (range.startTime && range.endTime) {
    const diff = timeToMinutes(range.endTime) - timeToMinutes(range.startTime);
    return diff > 0 ? diff : undefined;
  }
  return undefined;
}

function computeEndTimeFromMinutes(startTime: string, duration: number): string | undefined {
  const endMinutes = timeToMinutes(startTime) + duration;
  if (endMinutes <= 1440) {
    return minutesToTime(endMinutes);
  }
  // Cross-midnight duration: leave endTime unset so RangeEvaluator derives both endTime and endDate.
  return undefined;
}

function applyMoveToRange(range: DateRange, updates: ProposedChangeUpdates): DateRange {
  let next: DateRange = structuredClone(range);

  if (updates.date !== undefined) {
    next = applyDateShift(next, updates.date);
  }
  if (updates.from_date !== undefined || updates.to_date !== undefined) {
    if (range.dates?.length && (updates.from_date === undefined || updates.to_date === undefined)) {
      throw new Error(
        `Range "${range.id}" uses explicit dates; provide both "from_date" and "to_date" (or use "date").`,
      );
    }
    if (updates.from_date !== undefined) {
      next.fromDate = updates.from_date;
      next.dates = undefined;
    }
    if (updates.to_date !== undefined) {
      next.toDate = updates.to_date;
      next.dates = undefined;
    }
  }
  if (updates.timezone !== undefined) {
    next.timezone = updates.timezone;
  }
  if (updates.transparency !== undefined) {
    next.transparency = updates.transparency;
  }

  const prevDuration = effectiveDurationMinutes(range);
  const hadEndTime = range.endTime !== undefined;
  const isRepeatEvery = range.repeatEvery !== undefined;

  if (updates.start_time !== undefined) {
    next.startTime = updates.start_time;
  }

  if (isRepeatEvery) {
    // For repeatEvery ranges, endTime is the repeat window boundary and duration is per occurrence.
    if (updates.end_time !== undefined) {
      next.endTime = updates.end_time;
    }
    if (updates.duration !== undefined) {
      next.duration = updates.duration;
    }
  } else if (updates.duration !== undefined && updates.end_time === undefined) {
    next.duration = updates.duration;
    next.endTime = next.startTime
      ? computeEndTimeFromMinutes(next.startTime, updates.duration)
      : undefined;
  } else if (updates.end_time !== undefined && updates.duration === undefined) {
    if (next.startTime) {
      const startMin = timeToMinutes(next.startTime);
      const endMin = timeToMinutes(updates.end_time);
      if (endMin === startMin) {
        throw new Error('"updates.end_time" must be different from "start_time".');
      }
      const duration = endMin > startMin ? endMin - startMin : 1440 - startMin + endMin;
      next.duration = duration;
      next.endTime = endMin > startMin ? updates.end_time : undefined;
    } else {
      next.endTime = updates.end_time;
    }
  } else if (updates.end_time !== undefined && updates.duration !== undefined) {
    if (next.startTime) {
      const startMin = timeToMinutes(next.startTime);
      const endMin = timeToMinutes(updates.end_time);
      if (endMin === startMin) {
        throw new Error('"updates.end_time" must be different from "start_time".');
      }
      const implied = endMin > startMin ? endMin - startMin : 1440 - startMin + endMin;
      if (implied !== updates.duration && (startMin + updates.duration) % 1440 !== endMin % 1440) {
        throw new Error(
          `"updates.end_time" (${updates.end_time}) conflicts with "updates.duration" (${updates.duration}m) from ${next.startTime}.`,
        );
      }
    }
    next.endTime = updates.end_time;
    next.duration = updates.duration;
  } else if (updates.start_time !== undefined && prevDuration !== undefined) {
    next.duration = prevDuration;
    if (hadEndTime) {
      next.endTime = computeEndTimeFromMinutes(updates.start_time, prevDuration);
    }
  }

  const cleaned = Object.fromEntries(
    Object.entries(next).filter(([, value]) => value !== undefined),
  ) as DateRange;

  validateStrictRange(cleaned, `Moving range "${range.id}" produced an invalid range`);

  return cleaned;
}

function findMatchingCalendarIds(
  calendars: Map<string, LoadedCalendar>,
  rangeId: string,
  calendarId?: string,
): string[] {
  if (calendarId !== undefined) {
    const calendar = calendars.get(calendarId);
    if (!calendar) {
      throw new Error(`Unknown calendar id: ${calendarId}`);
    }
    if (!calendar.ranges.some((range) => range.id === rangeId)) {
      throw new Error(`Range "${rangeId}" was not found in calendar "${calendarId}".`);
    }
    return [calendarId];
  }

  const matched: string[] = [];
  for (const [id, calendar] of calendars.entries()) {
    if (calendar.ranges.some((range) => range.id === rangeId)) {
      matched.push(id);
    }
  }
  if (matched.length === 0) {
    throw new Error(`Range "${rangeId}" was not found in the current session.`);
  }
  return matched;
}

export function applyChangesToCalendars(
  sourceCalendars: Map<string, LoadedCalendar>,
  changes: ProposedChange[],
): {
  calendars: Map<string, LoadedCalendar>;
  changesApplied: number;
  affectedWindow: { from: string; to: string } | null;
} {
  const calendars = cloneCalendarsMap(sourceCalendars);
  const windows: Array<{ from: string; to: string }> = [];
  let changesApplied = 0;

  for (const change of changes) {
    switch (change.action) {
      case 'move': {
        const targetCalendars = findMatchingCalendarIds(
          calendars,
          change.range_id!,
          change.calendar_id,
        );
        for (const calendarId of targetCalendars) {
          const calendar = calendars.get(calendarId)!;
          calendar.ranges = calendar.ranges.map((range) => {
            if (range.id !== change.range_id) {
              return range;
            }
            const beforeWindow = getRangeDateWindow(range);
            if (beforeWindow) windows.push(beforeWindow);
            const moved = applyMoveToRange(range, change.updates!);
            const afterWindow = getRangeDateWindow(moved);
            if (afterWindow) windows.push(afterWindow);
            return moved;
          });
        }
        changesApplied += 1;
        break;
      }

      case 'add': {
        const addedWindow = getRangeDateWindow(change.new_range!);
        if (addedWindow) windows.push(addedWindow);

        const targetId =
          change.calendar_id ??
          (calendars.keys().next().value as string | undefined) ??
          'proposals';
        const existing = calendars.get(targetId);
        if (existing) {
          existing.ranges.push(structuredClone(change.new_range!));
        } else {
          calendars.set(targetId, {
            source: 'ranges',
            effectiveWindow: null,
            ranges: [structuredClone(change.new_range!)],
          });
        }
        changesApplied += 1;
        break;
      }

      case 'remove': {
        const targetCalendars = findMatchingCalendarIds(
          calendars,
          change.range_id!,
          change.calendar_id,
        );
        for (const calendarId of targetCalendars) {
          const calendar = calendars.get(calendarId)!;
          for (const range of calendar.ranges) {
            if (range.id === change.range_id) {
              const removedWindow = getRangeDateWindow(range);
              if (removedWindow) windows.push(removedWindow);
            }
          }
          calendar.ranges = calendar.ranges.filter((range) => range.id !== change.range_id);
        }
        changesApplied += 1;
        break;
      }
    }
  }

  let affectedWindow: { from: string; to: string } | null = null;
  if (windows.length > 0) {
    const earliest = windows.map((window) => window.from).sort()[0];
    const latest = windows.map((window) => window.to).sort()[windows.length - 1];
    affectedWindow = {
      from: shiftDay(earliest, -7),
      to: shiftDay(latest, 7),
    };
  }

  return { calendars, changesApplied, affectedWindow };
}

export function summarizeCalendars(
  evaluator: RangeEvaluator,
  calendars: Map<string, LoadedCalendar>,
  from: string,
  to: string,
): {
  score: {
    conflicts: number;
    free_minutes: number;
    focus_blocks: number;
    avg_context_switches: number;
    conflict_days: number;
  };
  conflicts: number;
} {
  const ranges = [...calendars.values()].flatMap((calendar) => calendar.ranges);
  const fromDate = parseDateArgument(from);
  const toDate = parseDateArgument(to);
  const raw = scoreSchedule(evaluator, ranges, fromDate, toDate);

  return {
    score: {
      conflicts: raw.conflicts,
      free_minutes: raw.freeMinutes,
      focus_blocks: raw.focusBlocks,
      avg_context_switches: raw.avgContextSwitches,
      conflict_days: raw.conflictDays,
    },
    conflicts: evaluator.findConflictsInWindow(ranges, fromDate, toDate).length,
  };
}
