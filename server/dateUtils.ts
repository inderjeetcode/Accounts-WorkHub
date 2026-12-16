export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export function getTodayInTimezone(tz = DEFAULT_TIMEZONE, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  }
}

export function getDateFromISOInTimezone(iso: string, tz = DEFAULT_TIMEZONE): string {
  return getTodayInTimezone(tz, new Date(iso));
}

export function parseDateUTC(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatDateUTC(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateStr: string, days: number): string {
  const dt = parseDateUTC(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatDateUTC(dt);
}

export function getWeekday(dateStr: string): number {
  return parseDateUTC(dateStr).getUTCDay();
}

export function daysBetween(startDate: string, endDate: string): number {
  const msPerDay = 86_400_000;
  return Math.round((parseDateUTC(endDate).getTime() - parseDateUTC(startDate).getTime()) / msPerDay);
}

export function clampMonthlyDay(year: number, monthIndex0: number, targetDay: number): string {
  const lastDayOfMonth = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
  const day = Math.min(Math.max(1, targetDay), lastDayOfMonth);
  return `${year}-${String(monthIndex0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getStartOfWeekMonday(dateStr: string): string {
  const wd = getWeekday(dateStr); // 0=Sun..6=Sat
  const diffToMonday = wd === 0 ? -6 : 1 - wd;
  return addDays(dateStr, diffToMonday);
}

export function getStartOfMonth(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

export function getEndOfMonth(dateStr: string): string {
  const [y, m] = dateStr.split('-').map(Number);
  return clampMonthlyDay(y, m - 1, 31);
}

export function isValidDateString(val: unknown): val is string {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const parsed = parseDateUTC(val);
  return !Number.isNaN(parsed.getTime()) && formatDateUTC(parsed) === val;
}
