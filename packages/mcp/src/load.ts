import { readFileSync, statSync } from 'node:fs';
import type { DateRange } from '@daywatch/cal';
import { validateRanges } from '@daywatch/cal-rules';
import { detectDataWindow, parseICS } from '@daywatch/ical';

import { gcalEventsToDateRanges } from './adapters/gcal.js';
import { msftEventsToDateRanges } from './adapters/msft.js';
import type { GCalEvent, MsftGraphEvent } from './adapters/types.js';
import { ensureIcsBody, fetchFeedText, MAX_FEED_BYTES, parseFeedUrl } from './feed.js';
import { collectUniqueLabels, formatDateValue, parseDateArgument } from './inventory.js';
import type { CalendarSession, CalendarSource } from './state.js';

export interface LoadCalendarInput {
  source?: CalendarSource;
  data?: string;
  path?: string;
  url?: string;
  id?: string;
  timezone?: string;
  window_from?: string;
  window_to?: string;
  include_tentative?: boolean;
}

export interface LoadCalendarResult {
  calendars_loaded: number;
  ranges_loaded: number;
  calendar_id: string;
  source: CalendarSource;
  timezone: string;
  effective_window: { from: string; to: string } | null;
  detected_data_window: { from: string; to: string } | null;
  sample_labels: string[];
  has_more_labels: boolean;
}

function getDefaultParseWindow(): { from: Date; to: Date } {
  const from = new Date();
  from.setMonth(from.getMonth() - 1);

  const to = new Date();
  to.setMonth(to.getMonth() + 6);

  return { from, to };
}

function formatWindow(window: { from: Date; to: Date }): { from: string; to: string } {
  return {
    from: formatDateValue(window.from),
    to: formatDateValue(window.to),
  };
}

interface IcsLoadResult {
  ranges: DateRange[];
  effectiveWindow: { from: Date; to: Date };
  detectedWindow: { from: Date; to: Date } | null;
}

function loadIcsData(
  icsText: string,
  requestedWindow: { from: Date; to: Date },
  explicitWindow: boolean,
): IcsLoadResult {
  const detectedWindow = detectDataWindow(icsText);
  let ranges = parseICS(icsText, requestedWindow);
  let effectiveWindow = requestedWindow;

  // Auto-detect only when the caller did not pin an explicit window.
  if (!explicitWindow && detectedWindow && ranges.length < 10) {
    const detectedRanges = parseICS(icsText, detectedWindow);
    if (detectedRanges.length > ranges.length) {
      ranges = detectedRanges;
      effectiveWindow = detectedWindow;
    }
  }

  return { ranges, effectiveWindow, detectedWindow };
}

// Accept either a bare event array or a provider result object that wraps one
// (e.g. a saved gcal/msft list_events response: `{ events: [...] }`).
export function extractEventsArray(data: string, label: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch (error) {
    throw new Error(
      `${label} JSON could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (
    parsed !== null &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { events?: unknown }).events)
  ) {
    return (parsed as { events: unknown[] }).events;
  }
  throw new Error(`${label} JSON must be an array of events, or an object with an "events" array.`);
}

function parseValidatedRanges(data: string): DateRange[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch (error) {
    throw new Error(
      `Range JSON could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (!Array.isArray(parsed)) {
    throw new Error('Range JSON must decode to an array of DateRange objects.');
  }

  const results = validateRanges(parsed, { mode: 'strict' });
  // Core and MCP support overnight and multi-day durations; cal-rules flags
  // startTime + duration > 24:00 as a foul specifically for consumers to opt in.
  const failures = results
    .map((result) => ({
      index: result.index,
      issues: result.issues.filter(
        (issue) => !(issue.field === 'duration' && issue.code === 'foul'),
      ),
    }))
    .filter((entry) => entry.issues.length > 0);
  if (failures.length > 0) {
    const details = failures
      .slice(0, 5)
      .map((failure) => {
        const issueList = failure.issues
          .map((issue) => `${issue.field === '$' ? '' : `${issue.field}: `}${issue.message}`)
          .join('; ');
        return `ranges[${failure.index}]: ${issueList}`;
      })
      .join(' | ');
    const more = failures.length > 5 ? ` (and ${failures.length - 5} more)` : '';
    throw new Error(
      `Invalid DateRange input: ${details}${more}. Use DateRange fields (id, label, dates/fromDate/toDate, startTime/endTime/duration).`,
    );
  }

  return parsed as DateRange[];
}

function readLocalCalendarFile(filePath: string): string {
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new Error(`"${filePath}" is not a regular file.`);
  }
  if (stats.size > MAX_FEED_BYTES) {
    throw new Error(
      `File "${filePath}" exceeded the ${MAX_FEED_BYTES / 1024 / 1024} MB size limit.`,
    );
  }
  return readFileSync(filePath, 'utf8');
}

export async function loadCalendarIntoSession(
  session: CalendarSession,
  input: LoadCalendarInput,
): Promise<LoadCalendarResult> {
  const source: CalendarSource = input.source ?? 'ics';
  const explicitWindow = Boolean(input.window_from && input.window_to);
  const requestedWindow =
    input.window_from && input.window_to
      ? {
          from: parseDateArgument(input.window_from),
          to: parseDateArgument(input.window_to),
        }
      : getDefaultParseWindow();

  let rawText: string;
  if (input.url !== undefined) {
    const url = parseFeedUrl(input.url);
    const fetched = await fetchFeedText(url);
    rawText = ensureIcsBody(fetched.text, fetched.contentType, fetched.redactedUrl);
  } else if (input.path !== undefined) {
    rawText = readLocalCalendarFile(input.path);
  } else if (input.data !== undefined) {
    rawText = input.data;
  } else {
    throw new Error('Provide exactly one of "data", "path", or "url".');
  }

  const adapterOptions =
    input.include_tentative !== undefined
      ? { includeTentative: input.include_tentative }
      : undefined;

  let ranges: DateRange[];
  let effectiveWindow: { from: string; to: string } | null = null;
  let detectedWindow: { from: string; to: string } | null = null;

  if (source === 'ics') {
    const result = loadIcsData(rawText, requestedWindow, explicitWindow);
    ranges = result.ranges;
    effectiveWindow = formatWindow(result.effectiveWindow);
    detectedWindow = result.detectedWindow ? formatWindow(result.detectedWindow) : null;
  } else if (source === 'gcal') {
    const events = extractEventsArray(rawText, 'Google Calendar');
    ranges = gcalEventsToDateRanges(events as GCalEvent[], adapterOptions);
  } else if (source === 'msft') {
    const events = extractEventsArray(rawText, 'Microsoft Graph');
    ranges = msftEventsToDateRanges(events as MsftGraphEvent[], adapterOptions);
  } else {
    ranges = parseValidatedRanges(rawText);
  }

  // Commit session mutations only after fetching, parsing, and validation succeed.
  if (input.timezone) {
    session.setTimezone(input.timezone);
  }
  const calendarId = session.createCalendarId(input.id);
  session.loadCalendar(calendarId, ranges, source, effectiveWindow);
  const labelSummary = collectUniqueLabels(ranges, 20);

  return {
    calendars_loaded: session.calendars.size,
    ranges_loaded: ranges.length,
    calendar_id: calendarId,
    source,
    timezone: session.timezone,
    effective_window: effectiveWindow,
    detected_data_window: detectedWindow,
    sample_labels: labelSummary.labels,
    has_more_labels: labelSummary.hasMore,
  };
}
