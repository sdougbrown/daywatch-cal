import {
  createRules,
  umpire,
  type FieldDef,
  type NormalizeFields,
  type Rule,
  type ValidationEntry,
  type ValidationMap,
  type ValidationOutcome,
} from '@umpire/core';
import { checkCreate, type WriteIssueKind } from '@umpire/write';
import { formatDate, parseDate } from '@daywatch/cal';
import type { RangeValidationIssue } from '@daywatch/cal-rules';

export interface ActionFieldDef extends FieldDef {
  readonly validator?: ValidationEntry;
}

export type McpActionRuleFactories<F extends Record<string, ActionFieldDef>> = ReturnType<
  typeof createRules<NormalizeFields<F>>
>;

export type McpActionIssueKind = WriteIssueKind | 'invalid';

export interface McpActionIssue {
  readonly field: string;
  readonly kind: McpActionIssueKind;
  readonly message: string;
}

export interface McpActionSpec<THandler> {
  readonly allowedKeys: readonly string[];
  readonly check: (args: Record<string, unknown>) => {
    readonly issues: readonly McpActionIssue[];
    readonly ok: boolean;
  };
  readonly handler: THandler;
  readonly requiredKeys: readonly string[];
}

export interface McpActionKeySummary {
  readonly allowedKeys: readonly string[];
  readonly requiredKeys: readonly string[];
}

/**
 * Defines a single MCP tool action backed by an Umpire policy. Allowed and
 * required parameter lists are derived directly from `fields`, while per-field
 * validators are registered with Umpire's `validators` map so availability,
 * fairness, and value validation run through one policy.
 */
export function defineAction<F extends Record<string, ActionFieldDef>, THandler>(config: {
  readonly fields: F;
  readonly handler: THandler;
  readonly rules?: (factories: McpActionRuleFactories<F>) => Rule<NormalizeFields<F>>[];
}): McpActionSpec<THandler> {
  const allowedKeys = Object.keys(config.fields);
  const requiredKeys = Object.entries(config.fields)
    .filter(([, def]) => def.required === true)
    .map(([key]) => key);

  const fields = {} as Record<string, FieldDef>;
  const validators: Record<string, ValidationEntry> = {};

  for (const [key, def] of Object.entries(config.fields)) {
    const { validator, ...fieldDef } = def;
    // Treat explicit null as present so validators and cross-field rules reject it
    // instead of silently treating null as omitted.
    fields[key] = {
      isEmpty: (value) => value === undefined,
      ...fieldDef,
    };
    if (validator !== undefined) {
      validators[key] = validator;
    }
  }

  const policy = umpire({
    fields: fields as F,
    rules: config.rules === undefined ? [] : config.rules(createRules<NormalizeFields<F>>()),
    validators: validators as ValidationMap<NormalizeFields<F>>,
  });

  return {
    allowedKeys,
    check(args) {
      const checked = checkCreate<NormalizeFields<F>>(policy, args);
      const requiredIssues: McpActionIssue[] = [];
      const invalidIssues: McpActionIssue[] = [];
      const policyIssues: McpActionIssue[] = [];

      for (const issue of checked.issues) {
        const entry: McpActionIssue = {
          field: issue.field,
          kind: issue.kind,
          message: issue.message,
        };
        if (issue.kind === 'required') {
          requiredIssues.push(entry);
        } else {
          policyIssues.push(entry);
        }
      }

      // Surface FieldDef validator failures before cross-field disabled/foul rules so
      // invalid discriminators or wrong types report the concrete field error first.
      for (const key of allowedKeys) {
        const status = checked.availability[key as keyof typeof checked.availability];
        if (status.satisfied && status.enabled && status.valid === false) {
          invalidIssues.push({
            field: key,
            kind: 'invalid',
            message: status.error ?? `"${key}" is invalid.`,
          });
        }
      }

      const issues = [...requiredIssues, ...invalidIssues, ...policyIssues];
      return {
        issues,
        ok: issues.length === 0,
      };
    },
    handler: config.handler,
    requiredKeys,
  };
}

export function exportActionKeys<THandler>(
  actions: Record<string, McpActionSpec<THandler>>,
): Record<string, McpActionKeySummary> {
  return Object.fromEntries(
    Object.entries(actions).map(([name, spec]) => [
      name,
      { allowedKeys: spec.allowedKeys, requiredKeys: spec.requiredKeys },
    ]),
  );
}

/**
 * Builds an MCP tool handler that selects an action by its `action` enum,
 * rejects unknown or cross-action parameters, and evaluates the action's
 * Umpire policy before running the handler.
 */
export function createActionDispatcher<TSession, TResult>(
  actions: Record<
    string,
    McpActionSpec<(session: TSession, args: Record<string, unknown>) => Promise<TResult> | TResult>
  >,
  onError: (message: string) => TResult,
): (session: TSession, args: Record<string, unknown>) => Promise<TResult> {
  const names = Object.keys(actions);
  const allowedByAction = new Map(
    Object.entries(actions).map(([name, spec]) => [name, new Set(['action', ...spec.allowedKeys])]),
  );

  return async (session, args) => {
    const action = Object.hasOwn(args, 'action') ? args.action : undefined;
    if (typeof action !== 'string' || !Object.hasOwn(actions, action)) {
      return onError(`action must be one of: ${names.join(', ')}.`);
    }

    const spec = actions[action]!;
    const allowed = allowedByAction.get(action)!;
    const unexpected = Object.keys(args).filter(
      (key) => args[key] !== undefined && !allowed.has(key),
    );
    if (unexpected.length > 0) {
      const permittedHint =
        spec.allowedKeys.length > 0
          ? ` Allowed parameters: ${spec.allowedKeys.join(', ')}.`
          : ' This action takes no additional parameters.';
      return onError(
        `Unexpected parameter(s) for action "${action}": ${unexpected.join(', ')}.${permittedHint}`,
      );
    }

    const checked = spec.check(args);
    if (!checked.ok) {
      const missing = checked.issues
        .filter((issue) => issue.kind === 'required')
        .map((issue) => issue.field);
      if (missing.length > 0) {
        return onError(
          `Missing required parameter(s) for action "${action}": ${missing.join(', ')}.`,
        );
      }

      return onError(checked.issues[0]?.message ?? `Invalid parameters for action "${action}".`);
    }

    return spec.handler(session, args);
  };
}

// === Shared field validators and date/time predicates ===

/**
 * Core and MCP support overnight and multi-day durations; `@daywatch/cal-rules`
 * flags `startTime + duration > 24:00` as a `duration` foul specifically so
 * consumers that support cross-midnight spans can opt in.
 */
export function filterBlockingRangeIssues(
  issues: readonly RangeValidationIssue[],
): RangeValidationIssue[] {
  return issues.filter((issue) => !(issue.field === 'duration' && issue.code === 'foul'));
}

export const ISO_DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';
export const CLOCK_TIME_PATTERN = '^([01]\\d|2[0-3]):[0-5]\\d$';
export const CLOCK_TIME_24_PATTERN = '^(?:([01]\\d|2[0-3]):[0-5]\\d|24:00)$';

const ISO_DATE_RE = new RegExp(ISO_DATE_PATTERN);
const CLOCK_TIME_RE = new RegExp(CLOCK_TIME_PATTERN);
const CLOCK_TIME_24_RE = new RegExp(CLOCK_TIME_24_PATTERN);

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) {
    return false;
  }

  const { year, month, day } = parseDate(value);
  const date = new Date(year, month, day);
  return formatDate(date) === value;
}

export function isValidClockTime(value: unknown, allow24 = false): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  return allow24 ? CLOCK_TIME_24_RE.test(value) : CLOCK_TIME_RE.test(value);
}

export function isValidIanaTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '') {
    return false;
  }

  try {
    new Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function isOrderedDatePair(from: unknown, to: unknown): boolean {
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
    return true;
  }
  return to >= from;
}

export function isOrderedTimePair(start: unknown, end: unknown, allowEnd24 = true): boolean {
  if (!isValidClockTime(start) || !isValidClockTime(end, allowEnd24)) {
    return true;
  }
  return clockToMinutes(end) > clockToMinutes(start);
}

function clockToMinutes(value: string): number {
  if (value === '24:00') {
    return 1440;
  }
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

export function customField(
  check: (value: unknown) => string | undefined,
  options: { required?: true } = {},
): ActionFieldDef {
  return {
    ...(options.required ? { required: true } : {}),
    validator: (value: unknown): ValidationOutcome => {
      const error = check(value);
      return error === undefined ? { valid: true } : { valid: false, error };
    },
  };
}

export function nonEmptyStringField(
  name: string,
  options: { required?: true; maxLength?: number } = {},
): ActionFieldDef {
  return customField((value) => {
    if (typeof value !== 'string' || value.trim() === '') {
      return `"${name}" must be a non-empty string.`;
    }
    if (options.maxLength !== undefined && value.length > options.maxLength) {
      return `"${name}" must be at most ${options.maxLength} characters.`;
    }
    return undefined;
  }, options);
}

export function isoDateField(name: string, options: { required?: true } = {}): ActionFieldDef {
  return customField(
    (value) => (isValidIsoDate(value) ? undefined : `"${name}" must be a valid YYYY-MM-DD date.`),
    options,
  );
}

export function clockTimeField(
  name: string,
  options: { required?: true; allow24?: boolean } = {},
): ActionFieldDef {
  return customField((value) => {
    if (!isValidClockTime(value, options.allow24)) {
      const format = options.allow24 ? 'HH:mm (00:00–24:00)' : 'HH:mm (00:00–23:59)';
      return `"${name}" must be a valid ${format} time.`;
    }
    return undefined;
  }, options);
}

export function ianaTimezoneField(
  name = 'timezone',
  options: { required?: true } = {},
): ActionFieldDef {
  return customField(
    (value) =>
      isValidIanaTimezone(value)
        ? undefined
        : `"${name}" must be a valid IANA timezone (e.g. "America/New_York" or "UTC").`,
    options,
  );
}

export function booleanField(name: string, options: { required?: true } = {}): ActionFieldDef {
  return customField(
    (value) => (typeof value === 'boolean' ? undefined : `"${name}" must be a boolean.`),
    options,
  );
}

export function intField(
  name: string,
  options: { required?: true; min?: number; max?: number } = {},
): ActionFieldDef {
  return customField((value) => {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      return `"${name}" must be an integer.`;
    }
    if (options.min !== undefined && value < options.min) {
      return `"${name}" must be at least ${options.min}.`;
    }
    if (options.max !== undefined && value > options.max) {
      return `"${name}" must be at most ${options.max}.`;
    }
    return undefined;
  }, options);
}

export function enumField(
  name: string,
  values: readonly string[],
  options: { required?: true } = {},
): ActionFieldDef {
  return customField(
    (value) =>
      typeof value === 'string' && values.includes(value)
        ? undefined
        : `"${name}" must be one of: ${values.join(', ')}.`,
    options,
  );
}

export function stringArrayField(
  name: string,
  options: { required?: true; minItems?: number } = {},
): ActionFieldDef {
  return customField((value) => {
    if (
      !Array.isArray(value) ||
      value.some((item) => typeof item !== 'string' || item.trim() === '')
    ) {
      return `"${name}" must be an array of non-empty strings.`;
    }
    if (options.minItems !== undefined && value.length < options.minItems) {
      return `"${name}" must include at least ${options.minItems} item(s).`;
    }
    return undefined;
  }, options);
}
