// Types
export type {
  DateRange,
  Occurrence,
  TimeSlot,
  TimedEntry,
  DayRangeInfo,
  SpanInfo,
  Day,
  Week,
  Month,
  CalendarEvent,
  PositionedEvent,
  ComputeEventPositionsOptions,
  TimelineSlot,
  CalendarGridConfig,
  TimelineGridConfig,
  CacheAdapter,
  ViewFidelity,
  DisplayType,
  Transparency,
  YearGridConfig,
  YearMonth,
  YearDay,
  MonthTimelineConfig,
  TimelineMonth,
  MonthSpanInfo,
  Conflict,
  ConflictRangeRef,
  FreeSlot,
  ScheduleScore,
} from './types.js';

// Core classes
export {
  RangeEvaluator,
  getActiveDayInterval,
  getActiveWeekInterval,
  isFreeRange,
} from './evaluator.js';
export { CalendarGrid } from './grid.js';
export { TimelineGrid, computeEventPositions } from './timeline.js';
export { YearGrid } from './yearGrid.js';
export { MonthTimeline } from './monthTimeline.js';

// Schedule scoring
export { scoreSchedule } from './scoring.js';

// Display type resolution
export { resolveDisplayType } from './displayType.js';

// Event normalization
export { fromDateRange, expandToEvents } from './events.js';

// Time utilities (exposed for consumers that need them)
export {
  parseTime,
  formatTime,
  timeToMinutes,
  minutesToTime,
  parseDate,
  formatDate,
  getDayOfWeek,
  dayIndex,
  weekIndex,
  daysInMonth,
  dateRange,
  getToday,
  convertTime,
  buildDate,
  addMinutes,
  formatDateInTimezone,
  getTimeInTimezone,
  getDayMinutes,
} from './time.js';
export type { AddMinutesResult, DayMinutes } from './time.js';
