import type { TaskView } from '../types/workhub';

export const WORKHUB_TIMEZONE = 'Asia/Kolkata';

export type TaskDateBasis = 'task_date' | 'start_date' | 'deadline';
export type DateQuickPreset = 'today' | 'yesterday' | 'this_week' | 'this_month';

export interface AppliedDateFilter {
  fromDate: string; // YYYY-MM-DD or ''
  toDate: string; // YYYY-MM-DD or ''
  basis: TaskDateBasis;
  preset: DateQuickPreset | 'custom' | null;
}

export interface TaskSummaryCounts {
  total: number;
  pending: number;
  toDo: number;
  inProgress: number;
  completed: number;
  overdue: number;
}

export const DATE_BASIS_OPTIONS: Array<{ value: TaskDateBasis; label: string; hint: string }> = [
  { value: 'task_date', label: 'Task Date', hint: 'Scheduled task / instance due date' },
  { value: 'start_date', label: 'Start Date', hint: 'Task start date' },
  { value: 'deadline', label: 'Deadline', hint: 'Current approved deadline (IST)' },
];

export const QUICK_DATE_PRESETS: Array<{ id: DateQuickPreset; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'this_week', label: 'This Week' },
  { id: 'this_month', label: 'This Month' },
];

function parseDateUTC(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatDateUTC(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidDateString(val: unknown): val is string {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const dt = parseDateUTC(val);
  return !Number.isNaN(dt.getTime()) && formatDateUTC(dt) === val;
}

export function getTodayInTimezone(tz = WORKHUB_TIMEZONE, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: WORKHUB_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  }
}

export function getDateFromISOInTimezone(iso: string, tz = WORKHUB_TIMEZONE): string | null {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  return getTodayInTimezone(tz, dt);
}

export function addDaysStr(dateStr: string, days: number): string {
  const dt = parseDateUTC(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatDateUTC(dt);
}

export function getStartOfWeekMonday(dateStr: string): string {
  const wd = parseDateUTC(dateStr).getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = wd === 0 ? -6 : 1 - wd;
  return addDaysStr(dateStr, diffToMonday);
}

export function getStartOfMonth(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

export function getEndOfMonth(dateStr: string): string {
  const [y, m] = dateStr.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

export function resolveQuickPresetRange(
  preset: DateQuickPreset,
  tz = WORKHUB_TIMEZONE,
  now = new Date()
): { fromDate: string; toDate: string } {
  const today = getTodayInTimezone(tz, now);
  switch (preset) {
    case 'today':
      return { fromDate: today, toDate: today };
    case 'yesterday': {
      const y = addDaysStr(today, -1);
      return { fromDate: y, toDate: y };
    }
    case 'this_week': {
      const monday = getStartOfWeekMonday(today);
      return { fromDate: monday, toDate: addDaysStr(monday, 6) };
    }
    case 'this_month':
      return { fromDate: getStartOfMonth(today), toDate: getEndOfMonth(today) };
  }
}

export function validateDateRangeInput(fromDate: string, toDate: string): string | null {
  if (fromDate && !isValidDateString(fromDate)) {
    return 'From Date must be a valid calendar date (YYYY-MM-DD).';
  }
  if (toDate && !isValidDateString(toDate)) {
    return 'To Date must be a valid calendar date (YYYY-MM-DD).';
  }
  if (fromDate && toDate && fromDate > toDate) {
    return 'From Date cannot be later than To Date.';
  }
  return null;
}

export function hasActiveDateFilter(filter: AppliedDateFilter | null): boolean {
  return Boolean(filter && (filter.fromDate || filter.toDate));
}

/**
 * Resolves a task's YYYY-MM-DD date in Asia/Kolkata strictly for the selected date basis.
 * Never falls back to `createdAt` so creation timestamps are never confused with task/schedule dates.
 */
export function getTaskDateForBasis(
  task: Pick<TaskView, 'dueDate' | 'originalDueDate' | 'startDate' | 'currentDeadlineAt' | 'timeline'>,
  basis: TaskDateBasis,
  tz = WORKHUB_TIMEZONE
): string | null {
  if (basis === 'start_date') {
    return isValidDateString(task.startDate) ? task.startDate : null;
  }

  if (basis === 'deadline') {
    const deadlineISO = task.currentDeadlineAt || task.timeline?.currentDeadlineAt || null;
    if (deadlineISO) {
      const converted = getDateFromISOInTimezone(deadlineISO, tz);
      if (converted && isValidDateString(converted)) return converted;
    }
    return isValidDateString(task.dueDate) ? task.dueDate : null;
  }

  // 'task_date': actual task/instance scheduled date
  if (isValidDateString(task.dueDate)) return task.dueDate;
  if (isValidDateString(task.originalDueDate)) return task.originalDueDate;
  return null;
}

/**
 * Deduplicates recurring or standard tasks by instanceId (when present) or taskId.
 */
export function deduplicateTasks<T extends Pick<TaskView, 'taskId' | 'instanceId'>>(tasks: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const t of tasks) {
    const key = t.instanceId ? `inst:${t.instanceId}` : `task:${t.taskId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function filterTasksByDateRange<
  T extends Pick<
    TaskView,
    'taskId' | 'instanceId' | 'dueDate' | 'originalDueDate' | 'startDate' | 'currentDeadlineAt' | 'timeline'
  >
>(tasks: T[], filter: AppliedDateFilter | null, tz = WORKHUB_TIMEZONE): T[] {
  const unique = deduplicateTasks(tasks);
  if (!filter || (!filter.fromDate && !filter.toDate)) {
    return unique;
  }
  const { fromDate, toDate, basis } = filter;
  if (fromDate && toDate && fromDate > toDate) {
    return [];
  }
  return unique.filter((t) => {
    const d = getTaskDateForBasis(t, basis, tz);
    if (!d) return false;
    if (fromDate && d < fromDate) return false;
    if (toDate && d > toDate) return false;
    return true;
  });
}

export function computeTaskSummaryCounts(
  tasks: Array<Pick<TaskView, 'status' | 'isOverdue'>>
): TaskSummaryCounts {
  let toDo = 0;
  let inProgress = 0;
  let completed = 0;
  let overdue = 0;
  for (const t of tasks) {
    if (t.status === 'COMPLETED') {
      completed += 1;
    } else {
      if (t.status === 'IN_PROGRESS') inProgress += 1;
      else toDo += 1;
      if (t.isOverdue) overdue += 1;
    }
  }
  return {
    total: tasks.length,
    pending: toDo + inProgress,
    toDo,
    inProgress,
    completed,
    overdue,
  };
}

export function formatDateShort(dateStr: string): string {
  if (!isValidDateString(dateStr)) return dateStr;
  const dt = parseDateUTC(dateStr);
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatAppliedDateLabel(filter: AppliedDateFilter | null): string {
  if (!filter || (!filter.fromDate && !filter.toDate)) return '';
  if (filter.fromDate && filter.toDate) {
    if (filter.fromDate === filter.toDate) {
      return formatDateShort(filter.fromDate);
    }
    return `${formatDateShort(filter.fromDate)} – ${formatDateShort(filter.toDate)}`;
  }
  if (filter.fromDate) return `From ${formatDateShort(filter.fromDate)}`;
  return `Up to ${formatDateShort(filter.toDate)}`;
}
