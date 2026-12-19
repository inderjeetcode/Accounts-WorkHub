import type { RecurringRule } from '../types/workhub';

export const WEEKDAY_OPTIONS = [
  { val: 1, short: 'Mon', long: 'Monday' },
  { val: 2, short: 'Tue', long: 'Tuesday' },
  { val: 3, short: 'Wed', long: 'Wednesday' },
  { val: 4, short: 'Thu', long: 'Thursday' },
  { val: 5, short: 'Fri', long: 'Friday' },
  { val: 6, short: 'Sat', long: 'Saturday' },
  { val: 0, short: 'Sun', long: 'Sunday' },
] as const;

export const WEEK_ORDINAL_OPTIONS = [
  { val: 1, label: 'First' },
  { val: 2, label: 'Second' },
  { val: 3, label: 'Third' },
  { val: 4, label: 'Fourth' },
  { val: -1, label: 'Last' },
] as const;

const WEEKDAY_SHORT_MAP: Record<number, string> = {
  0: 'Sun',
  1: 'Mon',
  2: 'Tue',
  3: 'Wed',
  4: 'Thu',
  5: 'Fri',
  6: 'Sat',
};

const WEEKDAY_LONG_MAP: Record<number, string> = {
  0: 'Sunday',
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
};

const ORDINAL_LABEL_MAP: Record<number, string> = {
  1: '1st',
  2: '2nd',
  3: '3rd',
  4: '4th',
  [-1]: 'Last',
};

export function formatDayOrdinal(day: number): string {
  const n = Math.min(31, Math.max(1, Math.floor(day)));
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function formatWeekdayList(weekdays: number[] | undefined): string {
  if (!weekdays || weekdays.length === 0) return '';
  const order = [1, 2, 3, 4, 5, 6, 0];
  const unique = Array.from(new Set(weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)));
  unique.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return unique.map((d) => WEEKDAY_SHORT_MAP[d]).join(', ');
}

export function describeRecurrenceRule(rule: RecurringRule): string {
  if (rule.frequency === 'DAILY') {
    return 'Daily · Every day';
  }
  if (rule.frequency === 'WEEKLY') {
    const days = formatWeekdayList(rule.weekdays);
    return days ? `Weekly · ${days}` : 'Weekly';
  }
  if (rule.frequency === 'MONTHLY') {
    if (
      rule.monthlyMode === 'WEEKDAY_PATTERN' &&
      rule.monthlyWeekOrdinal !== undefined &&
      rule.monthlyWeekday !== undefined
    ) {
      const ord = ORDINAL_LABEL_MAP[rule.monthlyWeekOrdinal] ?? `${rule.monthlyWeekOrdinal}th`;
      const wd = WEEKDAY_LONG_MAP[rule.monthlyWeekday] ?? 'Day';
      return `Monthly · ${ord} ${wd}`;
    }
    const day = rule.monthlyDay ?? (Number(rule.startDate.slice(8, 10)) || 1);
    return `Monthly · ${formatDayOrdinal(day)} of month`;
  }

  // CUSTOM
  const unit = rule.customUnit ?? 'DAYS';
  const interval = Math.max(1, rule.customInterval ?? rule.customIntervalDays ?? 1);
  if (unit === 'WEEKS') {
    const days = formatWeekdayList(rule.weekdays);
    const base = `Every ${interval} week${interval === 1 ? '' : 's'}`;
    return days ? `Custom · ${base} (${days})` : `Custom · ${base}`;
  }
  if (unit === 'MONTHS') {
    const base = `Every ${interval} month${interval === 1 ? '' : 's'}`;
    if (
      rule.monthlyMode === 'WEEKDAY_PATTERN' &&
      rule.monthlyWeekOrdinal !== undefined &&
      rule.monthlyWeekday !== undefined
    ) {
      const ord = ORDINAL_LABEL_MAP[rule.monthlyWeekOrdinal] ?? `${rule.monthlyWeekOrdinal}th`;
      const wd = WEEKDAY_LONG_MAP[rule.monthlyWeekday] ?? 'Day';
      return `Custom · ${base} (${ord} ${wd})`;
    }
    const day = rule.monthlyDay ?? (Number(rule.startDate.slice(8, 10)) || 1);
    return `Custom · ${base} (${formatDayOrdinal(day)})`;
  }
  return `Custom · Every ${interval} day${interval === 1 ? '' : 's'}`;
}

export function getEffectiveRuleStatus(rule: RecurringRule): 'ACTIVE' | 'PAUSED' | 'CANCELLED' {
  if (rule.status === 'CANCELLED') return 'CANCELLED';
  if (rule.status === 'PAUSED' || !rule.isActive) return 'PAUSED';
  return 'ACTIVE';
}
