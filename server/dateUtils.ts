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

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getLastDayOfMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

export function clampMonthlyDay(year: number, monthIndex0: number, targetDay: number): string {
  const lastDayOfMonth = getLastDayOfMonth(year, monthIndex0);
  const day = Math.min(Math.max(1, Math.floor(targetDay)), lastDayOfMonth);
  return `${year}-${String(monthIndex0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Returns the YYYY-MM-DD for the nth (1..4) or last (-1) occurrence of `weekday` (0=Sun..6=Sat)
 * in the given calendar month. Returns null if the requested occurrence does not exist in that month.
 */
export function getNthWeekdayOfMonth(
  year: number,
  monthIndex0: number,
  weekday: number,
  ordinal: number
): string | null {
  const safeWeekday = ((Math.floor(weekday) % 7) + 7) % 7;
  const lastDay = getLastDayOfMonth(year, monthIndex0);
  if (ordinal === -1) {
    const lastDow = new Date(Date.UTC(year, monthIndex0, lastDay)).getUTCDay();
    const diff = (lastDow - safeWeekday + 7) % 7;
    const day = lastDay - diff;
    return `${year}-${String(monthIndex0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  if (ordinal < 1 || ordinal > 4) return null;
  const firstDow = new Date(Date.UTC(year, monthIndex0, 1)).getUTCDay();
  const firstMatch = 1 + ((safeWeekday - firstDow + 7) % 7);
  const day = firstMatch + (ordinal - 1) * 7;
  if (day > lastDay) return null;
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
