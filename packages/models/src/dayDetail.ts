import { RangeEvaluator } from '@daywatch/cal';
import type { DateRange, TimeSlot, DayRangeInfo } from '@daywatch/cal';

export interface DayDetailModel {
  /** Sub-day time slots for the given day */
  timeSlots: TimeSlot[];
  /** All-day range memberships */
  allDayRanges: DayRangeInfo[];
}

export function buildDayDetailModel(
  date: string,
  ranges: DateRange[],
  userTimezoneOrEvaluator?: string | RangeEvaluator,
): DayDetailModel {
  const evaluator =
    userTimezoneOrEvaluator instanceof RangeEvaluator
      ? userTimezoneOrEvaluator
      : new RangeEvaluator(userTimezoneOrEvaluator);

  const timeSlots: TimeSlot[] = [];
  const allDayRanges: DayRangeInfo[] = [];
  const prevDate = shiftDay(date, -1);
  const nextDate = shiftDay(date, 1);

  for (const entry of evaluator.getTimedEntriesForDay(ranges, date, { includeFree: true })) {
    if (entry.allDay) {
      const range = ranges[entry.rangeIndex];
      const prevInRange = evaluator.isDateInRange(prevDate, range);
      const nextInRange = evaluator.isDateInRange(nextDate, range);

      allDayRanges.push({
        rangeId: range.id,
        label: range.label,
        isStart: !prevInRange,
        isEnd: !nextInRange,
        isContinuation: prevInRange && nextInRange,
        ...(range.displayType !== undefined ? { displayType: range.displayType } : {}),
      });
    } else {
      timeSlots.push(entry.slot);
    }
  }

  return { timeSlots, allDayRanges };
}

function shiftDay(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d + delta);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
