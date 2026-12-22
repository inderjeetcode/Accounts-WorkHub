import type {
  AppNotification,
  DeadlineStatus,
  EstimatedDurationUnit,
  TaskDeadlineExtensionRequest,
  TaskItem,
  TaskTimelineMetrics,
} from '../src/types/workhub.ts';
import {
  DEFAULT_TIMEZONE,
  getDateFromISOInTimezone,
  getTodayInTimezone,
  isValidDateString,
} from './dateUtils.ts';

const IST_OFFSET_MINUTES = 330; // Asia/Kolkata is fixed UTC+05:30 (no DST)

export const DUE_SOON_WINDOW_MS = 48 * 60 * 60 * 1000; // 48 hours before deadline
export const UNSTARTED_WARNING_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours before deadline

export function isValidTimeHHMM(val: unknown): val is string {
  return typeof val === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(val.trim());
}

/**
 * Converts a YYYY-MM-DD date + HH:mm time in Asia/Kolkata (or UTC offset) into an exact UTC ISO string.
 */
export function localDateTimeToISO(
  dateStr: string,
  timeStr = '18:00',
  tz = DEFAULT_TIMEZONE
): string {
  const safeDate = isValidDateString(dateStr) ? dateStr : getTodayInTimezone(tz);
  const safeTime = isValidTimeHHMM(timeStr) ? timeStr.trim() : '18:00';
  const [y, m, d] = safeDate.split('-').map(Number);
  const [hh, mm] = safeTime.split(':').map(Number);

  if (tz === 'Asia/Kolkata' || tz === 'IST') {
    const utcMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0) - IST_OFFSET_MINUTES * 60_000;
    return new Date(utcMs).toISOString();
  }

  // Generic timezone fallback using Intl offset calculation
  const naiveUtc = new Date(Date.UTC(y, m - 1, d, hh, mm, 0, 0));
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(naiveUtc);
  const map = new Map(parts.map((p) => [p.type, Number(p.value)]));
  const tzYear = map.get('year') ?? y;
  const tzMonth = map.get('month') ?? m;
  const tzDay = map.get('day') ?? d;
  const tzHour = (map.get('hour') ?? hh) % 24;
  const tzMinute = map.get('minute') ?? mm;
  const tzAsUtc = Date.UTC(tzYear, tzMonth - 1, tzDay, tzHour, tzMinute, 0, 0);
  const offsetMs = tzAsUtc - naiveUtc.getTime();
  return new Date(naiveUtc.getTime() - offsetMs).toISOString();
}

export function formatEstimatedDurationLabel(
  value?: number | null,
  unit?: EstimatedDurationUnit | null
): string | null {
  if (!value || !Number.isFinite(value) || value <= 0 || !unit) return null;
  const rounded = Math.round(value);
  switch (unit) {
    case 'MINUTES':
      return rounded === 1 ? '1 minute' : `${rounded} minutes`;
    case 'HOURS':
      return rounded === 1 ? '1 hour' : `${rounded} hours`;
    case 'DAYS':
      return rounded === 1 ? '1 day' : `${rounded} days`;
  }
}

export function computeDeadlineFromDuration(params: {
  startDate: string;
  startTime?: string;
  durationValue: number;
  durationUnit: EstimatedDurationUnit;
  tz?: string;
}): string {
  const tz = params.tz || DEFAULT_TIMEZONE;
  const baseISO = localDateTimeToISO(params.startDate, params.startTime || '09:00', tz);
  const baseMs = Date.parse(baseISO);
  const val = Math.max(1, Math.floor(params.durationValue));
  let addMs = 0;
  if (params.durationUnit === 'MINUTES') addMs = val * 60_000;
  else if (params.durationUnit === 'HOURS') addMs = val * 3_600_000;
  else addMs = val * 86_400_000;
  return new Date(baseMs + addMs).toISOString();
}

export function resolveTaskEffectiveDeadlineISO(task: TaskItem, tz = DEFAULT_TIMEZONE): string | null {
  if (task.currentDeadlineAt) {
    const ms = Date.parse(task.currentDeadlineAt);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  if (task.originalDeadlineAt) {
    const ms = Date.parse(task.originalDeadlineAt);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  if (task.dueDate && isValidDateString(task.dueDate)) {
    // Legacy tasks use end-of-day (23:59 IST) for date-level deadline compatibility
    return localDateTimeToISO(task.dueDate, '23:59', tz);
  }
  return null;
}

export function computeTaskDeadlineMetrics(
  task: TaskItem,
  options?: {
    now?: Date;
    tz?: string;
    extensions?: TaskDeadlineExtensionRequest[];
  }
): TaskTimelineMetrics {
  const tz = options?.tz || DEFAULT_TIMEZONE;
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const todayStr = getTodayInTimezone(tz, now);

  const taskExts = options?.extensions ?? [];
  const extensionCount = taskExts.filter(
    (e) => e.status === 'APPROVED' || e.status === 'MANAGER_DIRECT'
  ).length;
  const hasPendingExtension = taskExts.some((e) => e.status === 'PENDING');

  const currentDeadlineAt = resolveTaskEffectiveDeadlineISO(task, tz);
  const originalDeadlineAt =
    task.originalDeadlineAt && !Number.isNaN(Date.parse(task.originalDeadlineAt))
      ? new Date(Date.parse(task.originalDeadlineAt)).toISOString()
      : task.originalDueDate && isValidDateString(task.originalDueDate)
        ? localDateTimeToISO(task.originalDueDate, '23:59', tz)
        : currentDeadlineAt;

  const actualStartAt =
    task.actualStartAt && !Number.isNaN(Date.parse(task.actualStartAt))
      ? new Date(Date.parse(task.actualStartAt)).toISOString()
      : null;

  const completedAt =
    task.completedAt && !Number.isNaN(Date.parse(task.completedAt))
      ? new Date(Date.parse(task.completedAt)).toISOString()
      : null;

  const estimatedDurationLabel = formatEstimatedDurationLabel(
    task.estimatedDurationValue,
    task.estimatedDurationUnit
  );

  const elapsedStartMs = actualStartAt ? Date.parse(actualStartAt) : null;
  const elapsedMs =
    elapsedStartMs !== null
      ? Math.max(0, (completedAt ? Date.parse(completedAt) : nowMs) - elapsedStartMs)
      : null;
  const actualWorkDurationMs =
    elapsedStartMs !== null && completedAt
      ? Math.max(0, Date.parse(completedAt) - elapsedStartMs)
      : null;

  if (!currentDeadlineAt) {
    const fallbackStatus: DeadlineStatus =
      task.status === 'COMPLETED'
        ? 'COMPLETED_ON_TIME'
        : task.status === 'IN_PROGRESS'
          ? 'IN_PROGRESS'
          : 'NOT_STARTED';
    return {
      hasDeadline: false,
      deadlineStatus: fallbackStatus,
      originalDeadlineAt: null,
      currentDeadlineAt: null,
      actualStartAt,
      completedAt,
      remainingMs: null,
      elapsedMs,
      delayMs: null,
      actualWorkDurationMs,
      estimatedDurationLabel,
      isDueToday: false,
      isDueSoon: false,
      isOverdue: false,
      isCompletedOnTime: task.status === 'COMPLETED',
      isCompletedLate: false,
      extensionCount,
      hasPendingExtension,
    };
  }

  const deadlineMs = Date.parse(currentDeadlineAt);
  const deadlineDateStr = getDateFromISOInTimezone(currentDeadlineAt, tz);

  if (task.status === 'COMPLETED') {
    const doneMs = completedAt ? Date.parse(completedAt) : nowMs;
    const isCompletedLate = doneMs > deadlineMs;
    const delayMs = isCompletedLate ? doneMs - deadlineMs : 0;
    return {
      hasDeadline: true,
      deadlineStatus: isCompletedLate ? 'COMPLETED_LATE' : 'COMPLETED_ON_TIME',
      originalDeadlineAt,
      currentDeadlineAt,
      actualStartAt,
      completedAt,
      remainingMs: 0,
      elapsedMs,
      delayMs,
      actualWorkDurationMs,
      estimatedDurationLabel,
      isDueToday: false,
      isDueSoon: false,
      isOverdue: false,
      isCompletedOnTime: !isCompletedLate,
      isCompletedLate,
      extensionCount,
      hasPendingExtension,
    };
  }

  const remainingMs = deadlineMs - nowMs;
  const isOverdue = remainingMs < 0;
  const delayMs = isOverdue ? Math.abs(remainingMs) : 0;
  const isDueToday = !isOverdue && deadlineDateStr === todayStr;
  const isDueSoon = !isOverdue && !isDueToday && remainingMs <= DUE_SOON_WINDOW_MS;

  let deadlineStatus: DeadlineStatus;
  if (isOverdue) {
    deadlineStatus = 'OVERDUE';
  } else if (isDueToday) {
    deadlineStatus = 'DUE_TODAY';
  } else if (isDueSoon) {
    deadlineStatus = 'DUE_SOON';
  } else if (task.status === 'IN_PROGRESS' || Boolean(actualStartAt)) {
    deadlineStatus = 'IN_PROGRESS';
  } else {
    deadlineStatus = 'NOT_STARTED';
  }

  return {
    hasDeadline: true,
    deadlineStatus,
    originalDeadlineAt,
    currentDeadlineAt,
    actualStartAt,
    completedAt,
    remainingMs,
    elapsedMs,
    delayMs,
    actualWorkDurationMs,
    estimatedDurationLabel,
    isDueToday,
    isDueSoon,
    isOverdue,
    isCompletedOnTime: false,
    isCompletedLate: false,
    extensionCount,
    hasPendingExtension,
  };
}

/**
 * Generates deduplicated task deadline reminder notifications (approaching, 1 day before, due today, overdue, unstarted near deadline).
 */
export function buildTaskDeadlineReminders(params: {
  tasks: TaskItem[];
  existingNotifications: AppNotification[];
  now?: Date;
  tz?: string;
  createId: () => string;
}): AppNotification[] {
  const now = params.now ?? new Date();
  const tz = params.tz || DEFAULT_TIMEZONE;
  const today = getTodayInTimezone(tz, now);
  const dedupKeys = new Set<string>();
  for (const n of params.existingNotifications) {
    const nDate = getDateFromISOInTimezone(n.createdAt, tz);
    dedupKeys.add(`${n.userId}:${n.taskId || ''}:${n.type}:${nDate}`);
  }

  const created: AppNotification[] = [];
  const pushIfNew = (
    userId: string,
    taskId: string,
    type: AppNotification['type'],
    title: string,
    message: string
  ) => {
    const key = `${userId}:${taskId}:${type}:${today}`;
    if (dedupKeys.has(key)) return;
    dedupKeys.add(key);
    created.push({
      notificationId: params.createId(),
      userId,
      taskId,
      type,
      title,
      message,
      isRead: false,
      createdAt: now.toISOString(),
    });
  };

  for (const task of params.tasks) {
    if (task.status === 'COMPLETED') continue;
    const metrics = computeTaskDeadlineMetrics(task, { now, tz });
    if (!metrics.hasDeadline || metrics.remainingMs === null) continue;

    if (metrics.isOverdue) {
      pushIfNew(
        task.assignedTo,
        task.taskId,
        'TASK_OVERDUE',
        'Task Overdue',
        `"${task.title}" has passed its deadline.`
      );
      continue;
    }

    if (metrics.isDueToday) {
      pushIfNew(
        task.assignedTo,
        task.taskId,
        'TASK_DUE_TODAY',
        'Task Due Today',
        `"${task.title}" is due today.`
      );
    } else if (metrics.remainingMs <= 24 * 3_600_000) {
      pushIfNew(
        task.assignedTo,
        task.taskId,
        'TASK_DUE_TOMORROW',
        'Task Due Tomorrow',
        `"${task.title}" is due within 24 hours.`
      );
    } else if (metrics.isDueSoon) {
      pushIfNew(
        task.assignedTo,
        task.taskId,
        'TASK_DUE_SOON',
        'Task Deadline Approaching',
        `"${task.title}" is due soon.`
      );
    }

    if (
      task.status === 'TO_DO' &&
      !task.actualStartAt &&
      metrics.remainingMs <= UNSTARTED_WARNING_WINDOW_MS
    ) {
      pushIfNew(
        task.assignedTo,
        task.taskId,
        'TASK_UNSTARTED_WARNING',
        'Unstarted Task Near Deadline',
        `"${task.title}" has not been started yet and is approaching its deadline.`
      );
    }
  }

  return created;
}
