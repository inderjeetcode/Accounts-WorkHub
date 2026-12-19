import crypto from 'node:crypto';
import type { DatabaseState } from './store.ts';
import type {
  ActivityAction,
  RecurringRule,
  TaskInstance,
  TaskItem,
} from '../src/types/workhub.ts';
import {
  DEFAULT_TIMEZONE,
  addDays,
  clampMonthlyDay,
  daysBetween,
  getDateFromISOInTimezone,
  getNthWeekdayOfMonth,
  getStartOfWeekMonday,
  getTodayInTimezone,
  getWeekday,
} from './dateUtils.ts';

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function isRuleSchedulable(rule: RecurringRule): boolean {
  if (!rule.isActive) return false;
  if (rule.status === 'PAUSED' || rule.status === 'CANCELLED') return false;
  return true;
}

export function normalizeWeekdays(raw: unknown, fallbackDate?: string): number[] {
  const unique = Array.isArray(raw)
    ? Array.from(new Set(raw.map(Number).filter((w) => Number.isInteger(w) && w >= 0 && w <= 6))).sort((a, b) => a - b)
    : [];
  if (unique.length > 0) return unique;
  if (fallbackDate) return [getWeekday(fallbackDate)];
  return [];
}

function getMonthlyCandidateForMonth(
  rule: RecurringRule,
  year: number,
  month0: number
): string | null {
  const mode = rule.monthlyMode ?? 'DAY_OF_MONTH';
  if (mode === 'WEEKDAY_PATTERN') {
    const ordinal = rule.monthlyWeekOrdinal ?? 1;
    const weekday = rule.monthlyWeekday ?? getWeekday(rule.startDate);
    return getNthWeekdayOfMonth(year, month0, weekday, ordinal);
  }
  const targetDay = rule.monthlyDay ?? Number(rule.startDate.slice(8, 10));
  return clampMonthlyDay(year, month0, targetDay);
}

export function appendActivityLog(
  db: DatabaseState,
  params: {
    taskId: string;
    taskTitle?: string;
    instanceId?: string;
    userId: string;
    userName: string;
    action: ActivityAction;
    changes: string;
    timestamp?: string;
  }
): void {
  db.activityLogs.push({
    logId: makeId('log'),
    taskId: params.taskId,
    taskTitle: params.taskTitle,
    instanceId: params.instanceId,
    userId: params.userId,
    userName: params.userName,
    action: params.action,
    changes: params.changes,
    timestamp: params.timestamp ?? new Date().toISOString(),
  });
}

export function appendNotification(
  db: DatabaseState,
  params: {
    userId: string;
    title: string;
    message: string;
    type:
      | 'TASK_ASSIGNED'
      | 'PRIORITY_CHANGED'
      | 'DUE_DATE_CHANGED'
      | 'TASK_OVERDUE'
      | 'TASK_CARRIED_FORWARD'
      | 'COMMENT_ADDED'
      | 'TASK_COMPLETED'
      | 'TASK_REASSIGNED';
    taskId?: string;
    createdAt?: string;
  }
): void {
  db.notifications.push({
    notificationId: makeId('notif'),
    userId: params.userId,
    title: params.title,
    message: params.message,
    type: params.type,
    taskId: params.taskId,
    isRead: false,
    createdAt: params.createdAt ?? new Date().toISOString(),
  });
}

/**
 * Computes the next valid scheduled date strictly AFTER `afterDateExclusive`
 * anchored strictly to the rule's original schedule.
 */
export function getNextScheduledDate(rule: RecurringRule, afterDateExclusive: string): string | null {
  const minAnchor = addDays(rule.startDate, -1);
  const anchor = afterDateExclusive < minAnchor ? minAnchor : afterDateExclusive;

  let candidate: string | null = null;

  if (rule.frequency === 'DAILY') {
    candidate = addDays(anchor, 1);
  } else if (rule.frequency === 'WEEKLY') {
    const allowedWeekdays = normalizeWeekdays(rule.weekdays, rule.startDate);
    for (let offset = 1; offset <= 14; offset += 1) {
      const test = addDays(anchor, offset);
      if (allowedWeekdays.includes(getWeekday(test))) {
        candidate = test;
        break;
      }
    }
  } else if (rule.frequency === 'MONTHLY') {
    const [yStr, mStr] = anchor.split('-');
    let year = Number(yStr);
    let month0 = Number(mStr) - 1;
    for (let step = 0; step < 36; step += 1) {
      const test = getMonthlyCandidateForMonth(rule, year, month0);
      if (test && test > anchor && test >= rule.startDate) {
        candidate = test;
        break;
      }
      month0 += 1;
      if (month0 > 11) {
        month0 = 0;
        year += 1;
      }
    }
  } else if (rule.frequency === 'CUSTOM') {
    const unit = rule.customUnit ?? 'DAYS';
    const interval = Math.max(1, Math.min(365, Math.floor(rule.customInterval ?? rule.customIntervalDays ?? 1)));

    if (unit === 'DAYS') {
      if (anchor < rule.startDate) {
        candidate = rule.startDate;
      } else {
        const diff = daysBetween(rule.startDate, anchor);
        const nextStep = Math.floor(diff / interval) + 1;
        candidate = addDays(rule.startDate, nextStep * interval);
      }
    } else if (unit === 'WEEKS') {
      const allowedWeekdays = normalizeWeekdays(rule.weekdays, rule.startDate);
      const startWeekMonday = getStartOfWeekMonday(rule.startDate);
      const anchorWeekMonday = getStartOfWeekMonday(anchor < rule.startDate ? rule.startDate : anchor);
      const weeksDiff = Math.max(0, Math.floor(daysBetween(startWeekMonday, anchorWeekMonday) / 7));
      let cycleIndex = Math.floor(weeksDiff / interval);

      for (let cycleStep = 0; cycleStep < 52; cycleStep += 1) {
        const weekMonday = addDays(startWeekMonday, (cycleIndex + cycleStep) * interval * 7);
        const matchingDates: string[] = [];
        for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
          const d = addDays(weekMonday, dayOffset);
          if (allowedWeekdays.includes(getWeekday(d)) && d > anchor && d >= rule.startDate) {
            matchingDates.push(d);
          }
        }
        if (matchingDates.length > 0) {
          matchingDates.sort();
          candidate = matchingDates[0];
          break;
        }
      }
    } else if (unit === 'MONTHS') {
      const startYear = Number(rule.startDate.slice(0, 4));
      const startMonth0 = Number(rule.startDate.slice(5, 7)) - 1;
      const anchorYear = Number(anchor.slice(0, 4));
      const anchorMonth0 = Number(anchor.slice(5, 7)) - 1;
      const monthDiff = Math.max(0, (anchorYear - startYear) * 12 + (anchorMonth0 - startMonth0));
      const startCycle = Math.floor(monthDiff / interval);

      for (let cycleStep = 0; cycleStep < 48; cycleStep += 1) {
        const totalMonths = startYear * 12 + startMonth0 + (startCycle + cycleStep) * interval;
        const year = Math.floor(totalMonths / 12);
        const month0 = totalMonths % 12;
        const test = getMonthlyCandidateForMonth(rule, year, month0);
        if (test && test > anchor && test >= rule.startDate) {
          candidate = test;
          break;
        }
      }
    }
  }

  if (!candidate) return null;
  if (candidate < rule.startDate) return null;
  if (rule.endDate && candidate > rule.endDate) return null;
  return candidate;
}

export function getFirstScheduledDate(rule: RecurringRule): string | null {
  return getNextScheduledDate(rule, addDays(rule.startDate, -1));
}

/**
 * Spawns ONE task + taskInstance for a specific (rule, scheduledDate),
 * guaranteed idempotent against duplicates.
 */
export function spawnOccurrenceForRule(
  db: DatabaseState,
  rule: RecurringRule,
  scheduledDate: string,
  nowISO = new Date().toISOString()
): { task: TaskItem; instance: TaskInstance } | null {
  if (!isRuleSchedulable(rule)) return null;
  if (rule.endDate && scheduledDate > rule.endDate) return null;

  // Idempotency guard 1: never duplicate same (ruleId, scheduledDate)
  const existingForDate = db.taskInstances.find(
    (inst) => inst.recurringRuleId === rule.ruleId && inst.scheduledDate === scheduledDate
  );
  if (existingForDate) return null;

  // Idempotency guard 2: never spawn a new open instance while an open instance already exists for this rule
  const existingOpen = db.taskInstances.find(
    (inst) => inst.recurringRuleId === rule.ruleId && inst.status !== 'COMPLETED'
  );
  if (existingOpen) return null;

  const dateKey = scheduledDate.replace(/-/g, '');
  const taskId = `tsk_${rule.ruleId}_${dateKey}`;
  const instanceId = `inst_${rule.ruleId}_${dateKey}`;

  // Extra guard on exact deterministic IDs
  if (db.tasks.some((t) => t.taskId === taskId) || db.taskInstances.some((i) => i.instanceId === instanceId)) {
    return null;
  }

  const task: TaskItem = {
    taskId,
    title: rule.title,
    description: rule.description,
    assignedTo: rule.assignedTo,
    createdBy: rule.createdBy,
    categoryId: rule.categoryId,
    priority: rule.priority,
    status: 'TO_DO',
    isRecurring: true,
    recurringRuleId: rule.ruleId,
    instanceId,
    frequency: rule.frequency,
    isLocked: rule.isLocked,
    startDate: scheduledDate,
    dueDate: scheduledDate,
    originalDueDate: scheduledDate,
    carriedForwardCount: 0,
    createdAt: nowISO,
    updatedAt: nowISO,
  };

  const instance: TaskInstance = {
    instanceId,
    recurringRuleId: rule.ruleId,
    taskId,
    scheduledDate,
    currentDueDate: scheduledDate,
    originalDueDate: scheduledDate,
    assignedTo: rule.assignedTo,
    status: 'TO_DO',
    carriedForwardCount: 0,
    createdAt: nowISO,
  };

  db.tasks.push(task);
  db.taskInstances.push(instance);

  const creator = db.users.find((u) => u.userId === rule.createdBy);
  appendActivityLog(db, {
    taskId,
    taskTitle: task.title,
    instanceId,
    userId: rule.createdBy,
    userName: creator?.fullName ?? 'System Scheduler',
    action: 'TASK_CREATED',
    changes: `Scheduled recurring occurrence for ${scheduledDate} (${rule.frequency})`,
    timestamp: nowISO,
  });

  appendNotification(db, {
    userId: rule.assignedTo,
    title: 'Scheduled Recurring Task',
    message: `"${rule.title}" is scheduled for ${scheduledDate}.`,
    type: 'TASK_ASSIGNED',
    taskId,
    createdAt: nowISO,
  });

  return { task, instance };
}

/**
 * Called immediately when a recurring task is completed.
 * Preserves completion history and schedules the next valid occurrence
 * anchored to the rule without skipping or duplicating occurrences.
 */
export function scheduleNextAfterCompletion(
  db: DatabaseState,
  completedTask: TaskItem,
  todayOverride?: string
): TaskItem | null {
  if (!completedTask.isRecurring || !completedTask.recurringRuleId) return null;
  const rule = db.recurringRules.find((r) => r.ruleId === completedTask.recurringRuleId);
  if (!rule || !isRuleSchedulable(rule)) return null;

  const tz = db.settings.timezone || DEFAULT_TIMEZONE;
  const today = todayOverride ?? getTodayInTimezone(tz);
  const completedDate = completedTask.completedAt
    ? getDateFromISOInTimezone(completedTask.completedAt, tz)
    : today;

  // Find the original scheduled date of the completed instance
  const completedInst = db.taskInstances.find((i) => i.taskId === completedTask.taskId);
  const anchorScheduled = completedInst?.scheduledDate ?? completedTask.originalDueDate;

  // Next occurrence strictly after the completed occurrence's scheduledDate
  let nextDate = getNextScheduledDate(rule, anchorScheduled);
  if (!nextDate) return null;

  // If the completed task was carried forward over multiple days, advance without creating missed backfill duplicates:
  // For DAILY: if completed on Dec 18 and anchorScheduled was Dec 15, jump to Dec 18 (if Dec 18 isn't already completed) or Dec 19.
  // For WEEKLY/MONTHLY/CUSTOM: advance past dates strictly < completedDate so we resume the next valid scheduled anchor >= completedDate.
  while (nextDate && nextDate < completedDate) {
    const candidate = getNextScheduledDate(rule, nextDate);
    if (!candidate) {
      nextDate = null;
      break;
    }
    nextDate = candidate;
  }

  if (!nextDate) return null;

  // If today's occurrence already exists (or was just completed), move to the next one
  const alreadyExists = db.taskInstances.some(
    (i) => i.recurringRuleId === rule.ruleId && i.scheduledDate === nextDate
  );
  if (alreadyExists) {
    nextDate = getNextScheduledDate(rule, nextDate);
  }
  if (!nextDate) return null;

  const spawned = spawnOccurrenceForRule(db, rule, nextDate);
  return spawned?.task ?? null;
}

/**
 * Shift-Based Rollover Engine (Idempotent, Asia/Kolkata).
 * - Shifts pending recurring tasks to `today` without creating duplicate copies.
 * - Preserves `originalDueDate` and `scheduledDate`.
 * - Records every carry-forward event in `activityLogs` & `notifications`.
 * - Marks overdue one-time tasks with an overdue notification once per day.
 * - Spawns initial/next occurrence for active rules that have no open instance.
 */
export function runRecurrenceRollover(
  db: DatabaseState,
  todayOverride?: string
): { shiftedCount: number; spawnedCount: number; overdueNotifiedCount: number } {
  const tz = db.settings.timezone || DEFAULT_TIMEZONE;
  const today = todayOverride ?? getTodayInTimezone(tz);
  const nowISO = new Date().toISOString();

  let shiftedCount = 0;
  let spawnedCount = 0;
  let overdueNotifiedCount = 0;

  // 1. Shift all pending recurring tasks whose dueDate < today
  for (const task of db.tasks) {
    if (task.status === 'COMPLETED') continue;

    if (task.isRecurring) {
      if (task.dueDate < today && task.lastRolledOverDate !== today) {
        const previousDue = task.dueDate;
        const deltaDays = Math.max(1, daysBetween(previousDue, today));

        task.dueDate = today;
        task.carriedForwardCount = (task.carriedForwardCount || 0) + deltaDays;
        task.lastRolledOverDate = today;
        task.updatedAt = nowISO;

        const inst = db.taskInstances.find((i) => i.taskId === task.taskId);
        if (inst) {
          inst.currentDueDate = today;
          inst.carriedForwardCount = task.carriedForwardCount;
          inst.lastRolledOverDate = today;
        }

        appendActivityLog(db, {
          taskId: task.taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: task.assignedTo,
          userName: 'WorkHub Scheduler',
          action: 'TASK_CARRIED_FORWARD',
          changes: `Carried forward from ${previousDue} to ${today} (Original scheduled: ${task.originalDueDate})`,
          timestamp: nowISO,
        });

        appendNotification(db, {
          userId: task.assignedTo,
          title: 'Task Carried Forward',
          message: `"${task.title}" was pending from ${previousDue} and shifted to ${today}.`,
          type: 'TASK_CARRIED_FORWARD',
          taskId: task.taskId,
          createdAt: nowISO,
        });

        shiftedCount += 1;
      }
    } else {
      // One-time task: keep original dueDate, trigger overdue notification once per day
      if (task.dueDate < today && task.lastRolledOverDate !== today) {
        task.lastRolledOverDate = today;
        appendNotification(db, {
          userId: task.assignedTo,
          title: 'Overdue Task Alert',
          message: `"${task.title}" was due on ${task.dueDate} and is now overdue.`,
          type: 'TASK_OVERDUE',
          taskId: task.taskId,
          createdAt: nowISO,
        });
        overdueNotifiedCount += 1;
      }
    }
  }

  // 2. Ensure every active recurring rule with no open instance has its next scheduled occurrence
  for (const rule of db.recurringRules) {
    if (!isRuleSchedulable(rule)) continue;
    const hasOpen = db.taskInstances.some(
      (i) => i.recurringRuleId === rule.ruleId && i.status !== 'COMPLETED'
    );
    if (hasOpen) continue;

    const ruleInstances = db.taskInstances
      .filter((i) => i.recurringRuleId === rule.ruleId)
      .sort((a, b) => (a.scheduledDate > b.scheduledDate ? -1 : 1));

    if (ruleInstances.length === 0) {
      const firstDate = getFirstScheduledDate(rule);
      if (firstDate) {
        const res = spawnOccurrenceForRule(db, rule, firstDate, nowISO);
        if (res) spawnedCount += 1;
      }
    } else {
      const latest = ruleInstances[0];
      let nextDate = getNextScheduledDate(rule, latest.scheduledDate);
      while (nextDate && nextDate < today) {
        const nxt = getNextScheduledDate(rule, nextDate);
        if (!nxt) {
          nextDate = null;
          break;
        }
        nextDate = nxt;
      }
      if (nextDate) {
        const res = spawnOccurrenceForRule(db, rule, nextDate, nowISO);
        if (res) spawnedCount += 1;
      }
    }
  }

  return { shiftedCount, spawnedCount, overdueNotifiedCount };
}
