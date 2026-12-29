import {
  addMinutes,
  scoreSchedule,
  timeToMinutes,
  type DateRange,
  type RangeEvaluator,
  type Transparency,
} from '@daywatch/cal';
import { validateRangeCreate } from '@daywatch/cal-rules';

import {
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
import type { LoadedCalendar } from './state.js';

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

const UPDATE_ALLOWED_KEYS = new Set([
  'start_time',
  'end_time',
  'duration',
  'date',
  'from_date',
  'to_date',
  'timezone',
  'transparency',
]);

const updateSpec = defineAction({
  fields: {
    start_time: clockTimeField('updates.start_time'),
    end_time: clockTimeField('updates.end_time', { allow24: true }),
    duration: intField('updates.duration', { min: 1 }),
    date: isoDateField('updates.date'),
    from_date: isoDateField('updates.from_date'),
    to_date: isoDateField('updates.to_date'),
    timezone: ianaTimezoneField('updates.timezone'),
    transparency: enumField('updates.transparency', ['opaque', 'transparent']),
  },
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

const CHANGE_ALLOWED_KEYS = new Set([
  'action',
  'range_id',
  'calendar_id',
  'updates',
  'new_range',
  'reason',
]);

const changeSpec = defineAction({
  fields: {
    action: enumField('action', ['move', 'add', 'remove'], { required: true }),
    reason: nonEmptyStringField('reason', { required: true }),
    range_id: nonEmptyStringField('range_id', { required: true }),
    calendar_id: nonEmptyStringField('calendar_id'),
    updates: { required: true },
    new_range: { required: true },
  },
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
  const result = validateRangeCreate(raw, { mode: 'strict' });
  if (!result.ok) {
    const details = result.issues
      .map((issue) => `${issue.field === '$' ? '' : `${issue.field}: `}${issue.message}`)
      .join('; ');
    throw new Error(`${prefix}.new_range is invalid: ${details}.`);
  }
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

function applyDateShift(range: DateRange, date: string): DateRange {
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

function applyMoveToRange(range: DateRange, updates: ProposedChangeUpdates): DateRange {
  let next: DateRange = structuredClone(range);

  if (updates.date !== undefined) {
    next = applyDateShift(next, updates.date);
  }
  if (updates.from_date !== undefined) {
    next.fromDate = updates.from_date;
    next.dates = undefined;
  }
  if (updates.to_date !== undefined) {
    next.toDate = updates.to_date;
    next.dates = undefined;
  }
  if (updates.timezone !== undefined) {
    next.timezone = updates.timezone;
  }
  if (updates.transparency !== undefined) {
    next.transparency = updates.transparency;
  }

  const prevDuration = effectiveDurationMinutes(range);
  const hadEndTime = range.endTime !== undefined;
  const anchorDate = getRangeDateWindow(next)?.from ?? '2026-01-01';

  if (updates.start_time !== undefined) {
    next.startTime = updates.start_time;
  }

  if (updates.duration !== undefined && updates.end_time === undefined) {
    // Explicit duration wins — clear stale endTime unless recomputed from startTime.
    next.duration = updates.duration;
    if (next.startTime) {
      const shifted = addMinutes(anchorDate, next.startTime, updates.duration);
      next.endTime = shifted.time;
    } else {
      next.endTime = undefined;
    }
  } else if (updates.end_time !== undefined && updates.duration === undefined) {
    next.endTime = updates.end_time;
    if (next.startTime) {
      const startMin = timeToMinutes(next.startTime);
      const endMin = timeToMinutes(updates.end_time);
      next.duration = endMin > startMin ? endMin - startMin : 1440 - startMin + endMin;
    }
  } else if (updates.end_time !== undefined && updates.duration !== undefined) {
    next.endTime = updates.end_time;
    next.duration = updates.duration;
  } else if (updates.start_time !== undefined && prevDuration !== undefined) {
    // Shifted start_time only — preserve duration and shift endTime to stay in sync.
    next.duration = prevDuration;
    if (hadEndTime) {
      const shifted = addMinutes(anchorDate, updates.start_time, prevDuration);
      next.endTime = shifted.time;
    }
  }

  // Strip undefined keys before strict validation.
  const cleaned = Object.fromEntries(
    Object.entries(next).filter(([, value]) => value !== undefined),
  ) as DateRange;

  const validated = validateRangeCreate(cleaned, { mode: 'strict' });
  if (!validated.ok) {
    const details = validated.issues
      .map((issue) => `${issue.field === '$' ? '' : `${issue.field}: `}${issue.message}`)
      .join('; ');
    throw new Error(`Moving range "${range.id}" produced an invalid range: ${details}.`);
  }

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
): { calendars: Map<string, LoadedCalendar>; changesApplied: number } {
  const calendars = new Map<string, LoadedCalendar>();
  for (const [id, calendar] of sourceCalendars.entries()) {
    calendars.set(id, {
      source: calendar.source,
      effectiveWindow: calendar.effectiveWindow ? { ...calendar.effectiveWindow } : null,
      ranges: calendar.ranges.map((range) => structuredClone(range)),
    });
  }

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
          calendar.ranges = calendar.ranges.map((range) =>
            range.id === change.range_id ? applyMoveToRange(range, change.updates!) : range,
          );
        }
        changesApplied += 1;
        break;
      }

      case 'add': {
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
          calendar.ranges = calendar.ranges.filter((range) => range.id !== change.range_id);
        }
        changesApplied += 1;
        break;
      }
    }
  }

  return { calendars, changesApplied };
}

export function getDefaultSuggestionWindow(
  calendars: Map<string, LoadedCalendar>,
  changes: ProposedChange[],
): { from: string; to: string } {
  const windows: Array<{ from: string; to: string }> = [];

  for (const change of changes) {
    if (change.action === 'add') {
      const window = getRangeDateWindow(change.new_range!);
      if (window) {
        windows.push(window);
      }
      continue;
    }

    const targetCalendars = findMatchingCalendarIds(
      calendars,
      change.range_id!,
      change.calendar_id,
    );
    for (const calendarId of targetCalendars) {
      const range = calendars
        .get(calendarId)!
        .ranges.find((candidate) => candidate.id === change.range_id);
      if (!range) continue;

      const originalWindow = getRangeDateWindow(range);
      if (originalWindow) {
        windows.push(originalWindow);
      }

      if (change.action === 'move') {
        const movedWindow = getRangeDateWindow(applyMoveToRange(range, change.updates!));
        if (movedWindow) {
          windows.push(movedWindow);
        }
      }
    }
  }

  if (windows.length === 0) {
    throw new Error(
      'Could not infer a scoring window from the proposed changes. Provide "from" and "to".',
    );
  }

  const earliest = windows.map((window) => window.from).sort()[0];
  const latest = windows.map((window) => window.to).sort()[windows.length - 1];

  return {
    from: shiftDay(earliest, -7),
    to: shiftDay(latest, 7),
  };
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
