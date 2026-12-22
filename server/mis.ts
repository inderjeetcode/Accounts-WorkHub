import * as XLSX from 'xlsx';
import type { DatabaseState } from './store.ts';
import type {
  DashboardKPIs,
  EmployeeStats,
  HeatmapDay,
  PerformanceChartPoint,
  TaskItem,
  TaskPriority,
  TaskView,
} from '../src/types/workhub.ts';
import {
  DEFAULT_TIMEZONE,
  addDays,
  getDateFromISOInTimezone,
  getEndOfMonth,
  getStartOfMonth,
  getStartOfWeekMonday,
  getTodayInTimezone,
} from './dateUtils.ts';
import type { TaskDeadlineExtensionRequest } from '../src/types/workhub.ts';
import { computeTaskDeadlineMetrics } from './taskTimeline.ts';

const PRIORITY_RANK: Record<TaskPriority, number> = {
  URGENT: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

export function resolveDatePreset(
  preset: string | undefined,
  customStart?: string,
  customEnd?: string,
  tz = DEFAULT_TIMEZONE
): { start?: string; end?: string } {
  const today = getTodayInTimezone(tz);
  switch (preset) {
    case 'today':
      return { start: today, end: today };
    case 'yesterday': {
      const y = addDays(today, -1);
      return { start: y, end: y };
    }
    case 'this_week': {
      const mon = getStartOfWeekMonday(today);
      return { start: mon, end: addDays(mon, 6) };
    }
    case 'last_week': {
      const thisMon = getStartOfWeekMonday(today);
      const lastMon = addDays(thisMon, -7);
      return { start: lastMon, end: addDays(lastMon, 6) };
    }
    case 'this_month':
      return { start: getStartOfMonth(today), end: getEndOfMonth(today) };
    case 'last_month': {
      const firstThis = getStartOfMonth(today);
      const lastPrev = addDays(firstThis, -1);
      return { start: getStartOfMonth(lastPrev), end: lastPrev };
    }
    case 'custom':
      return { start: customStart || undefined, end: customEnd || undefined };
    default:
      return {};
  }
}

export function enrichTasks(
  db: DatabaseState,
  tasks: TaskItem[],
  tz = DEFAULT_TIMEZONE,
  options?: { extensions?: TaskDeadlineExtensionRequest[]; now?: Date }
): TaskView[] {
  const userMap = new Map(db.users.map((u) => [u.userId, u]));
  const catMap = new Map(db.categories.map((c) => [c.categoryId, c]));
  const deptMap = new Map(db.departments.map((d) => [d.departmentId, d]));
  const commentCounts = new Map<string, number>();
  for (const c of db.taskComments) {
    commentCounts.set(c.taskId, (commentCounts.get(c.taskId) ?? 0) + 1);
  }
  const extsByTask = new Map<string, TaskDeadlineExtensionRequest[]>();
  for (const ext of options?.extensions ?? []) {
    const arr = extsByTask.get(ext.taskId) ?? [];
    arr.push(ext);
    extsByTask.set(ext.taskId, arr);
  }

  return tasks
    .map((t): TaskView => {
      const assignee = userMap.get(t.assignedTo);
      const creator = userMap.get(t.createdBy);
      const category = catMap.get(t.categoryId);
      const dept = assignee ? deptMap.get(assignee.departmentId) : undefined;
      const timeline = computeTaskDeadlineMetrics(t, {
        tz,
        now: options?.now,
        extensions: extsByTask.get(t.taskId) ?? [],
      });
      return {
        ...t,
        assignedToName: assignee?.fullName ?? 'Unknown Employee',
        createdByName: creator?.fullName ?? 'Unknown User',
        categoryName: category?.name ?? 'General Accounts',
        categoryColor: category?.color ?? '#6652ED',
        departmentId: assignee?.departmentId ?? '',
        departmentName: dept?.name ?? 'Accounts',
        isOverdue: timeline.isOverdue,
        isCarriedForward: t.carriedForwardCount > 0,
        commentsCount: commentCounts.get(t.taskId) ?? 0,
        deadlineStatus: timeline.deadlineStatus,
        timeline,
      };
    })
    .sort((a, b) => {
      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (pDiff !== 0) return pDiff;
      if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
      return a.createdAt > b.createdAt ? -1 : 1;
    });
}

export function filterTasksForQuery(
  tasks: TaskView[],
  params: {
    search?: string;
    assignedTo?: string;
    departmentId?: string;
    priority?: string;
    status?: string;
    categoryId?: string;
    frequency?: string;
    taskType?: string;
    overdueOnly?: boolean;
    carriedForwardOnly?: boolean;
    startDate?: string;
    endDate?: string;
    tab?: string;
    viewerUserId?: string;
    tz?: string;
  }
): TaskView[] {
  const tz = params.tz || DEFAULT_TIMEZONE;
  const today = getTodayInTimezone(tz);
  const searchLower = params.search?.trim().toLowerCase() ?? '';

  return tasks.filter((t) => {
    if (searchLower) {
      const matches =
        t.taskId.toLowerCase().includes(searchLower) ||
        t.title.toLowerCase().includes(searchLower) ||
        t.description.toLowerCase().includes(searchLower) ||
        t.assignedToName.toLowerCase().includes(searchLower) ||
        t.categoryName.toLowerCase().includes(searchLower);
      if (!matches) return false;
    }

    if (params.assignedTo && t.assignedTo !== params.assignedTo) return false;
    if (params.departmentId && t.departmentId !== params.departmentId) return false;
    if (params.priority && t.priority !== params.priority) return false;
    if (params.status && t.status !== params.status) return false;
    if (params.categoryId && t.categoryId !== params.categoryId) return false;
    if (params.frequency && t.frequency !== params.frequency) return false;
    if (params.taskType === 'RECURRING' && !t.isRecurring) return false;
    if (params.taskType === 'ONE_TIME' && t.isRecurring) return false;
    if (params.overdueOnly && !t.isOverdue) return false;
    if (params.carriedForwardOnly && !t.isCarriedForward) return false;

    if (params.startDate && t.dueDate < params.startDate) return false;
    if (params.endDate && t.dueDate > params.endDate) return false;

    switch (params.tab) {
      case 'today':
        return t.dueDate === today;
      case 'due_today':
        return Boolean(t.timeline?.isDueToday ?? (t.dueDate === today && t.status !== 'COMPLETED'));
      case 'due_soon':
        return Boolean(t.timeline?.isDueSoon);
      case 'not_started':
        return t.status === 'TO_DO' && !t.actualStartAt;
      case 'upcoming':
        return t.dueDate > today && t.status !== 'COMPLETED';
      case 'pending':
        return t.status === 'TO_DO';
      case 'in_progress':
        return t.status === 'IN_PROGRESS';
      case 'overdue':
        return t.isOverdue;
      case 'completed':
        return t.status === 'COMPLETED';
      case 'completed_on_time':
        return t.status === 'COMPLETED' && Boolean(t.timeline?.isCompletedOnTime);
      case 'completed_late':
        return t.status === 'COMPLETED' && Boolean(t.timeline?.isCompletedLate);
      case 'recurring':
        return t.isRecurring;
      case 'one_time':
        return !t.isRecurring;
      case 'created_by_me':
        return params.viewerUserId ? t.createdBy === params.viewerUserId : true;
      case 'carried_forward':
        return t.isCarriedForward;
      default:
        return true;
    }
  });
}

export function computeDashboardKPIs(
  db: DatabaseState,
  tasks: TaskView[],
  tz = DEFAULT_TIMEZONE
): DashboardKPIs {
  const today = getTodayInTimezone(tz);
  const totalTasks = tasks.length;
  const completed = tasks.filter((t) => t.status === 'COMPLETED');
  const completedTasks = completed.length;
  const overdueTasks = tasks.filter((t) => t.isOverdue).length;
  const upcomingTasks = tasks.filter((t) => t.status !== 'COMPLETED' && t.dueDate > today).length;
  const inProgressTasks = tasks.filter((t) => t.status === 'IN_PROGRESS').length;
  const pendingTasks = tasks.filter((t) => t.status === 'TO_DO').length;
  const todaysTasks = tasks.filter((t) => t.dueDate === today).length;
  const todaysCompleted = completed.filter(
    (t) => t.completedAt && getDateFromISOInTimezone(t.completedAt, tz) === today
  ).length;
  const carriedForwardTasks = tasks.filter((t) => t.isCarriedForward && t.status !== 'COMPLETED').length;
  const activeEmployees = db.users.filter((u) => u.role === 'TEAM_MEMBER' && u.isActive).length;

  const onTimeCount = completed.filter(
    (t) => t.completedAt && getDateFromISOInTimezone(t.completedAt, tz) <= t.originalDueDate
  ).length;

  const notStartedTasks = tasks.filter((t) => t.status === 'TO_DO' && !t.actualStartAt).length;
  const dueTodayTasks = tasks.filter((t) => t.timeline?.isDueToday ?? (t.status !== 'COMPLETED' && t.dueDate === today)).length;
  const dueSoonTasks = tasks.filter((t) => Boolean(t.timeline?.isDueSoon)).length;
  const completedOnTimeTasks = completed.filter((t) => Boolean(t.timeline?.isCompletedOnTime)).length;
  const completedLateTasks = completed.filter((t) => Boolean(t.timeline?.isCompletedLate)).length;
  const pendingExtensionRequests = tasks.filter((t) => Boolean(t.timeline?.hasPendingExtension)).length;

  return {
    totalTasks,
    completedTasks,
    overdueTasks,
    upcomingTasks,
    inProgressTasks,
    pendingTasks,
    todaysTasks,
    todaysCompleted,
    carriedForwardTasks,
    activeEmployees,
    completionRate: totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
    onTimeRate: completedTasks > 0 ? Math.round((onTimeCount / completedTasks) * 100) : 0,
    notStartedTasks,
    dueTodayTasks,
    dueSoonTasks,
    completedOnTimeTasks,
    completedLateTasks,
    pendingExtensionRequests,
  };
}

export function computeEmployeePerformance(
  db: DatabaseState,
  scopedTasks: TaskView[],
  tz = DEFAULT_TIMEZONE
): EmployeeStats[] {
  const deptMap = new Map(db.departments.map((d) => [d.departmentId, d.name]));

  return db.users
    .map((u): EmployeeStats => {
      const userTasks = scopedTasks.filter((t) => t.assignedTo === u.userId);
      const completed = userTasks.filter((t) => t.status === 'COMPLETED');
      const onTimeCompleted = completed.filter(
        (t) => t.completedAt && getDateFromISOInTimezone(t.completedAt, tz) <= t.originalDueDate
      ).length;

      let totalDurationHours = 0;
      let durationSamples = 0;
      for (const t of completed) {
        if (t.completedAt) {
          const diffH = (new Date(t.completedAt).getTime() - new Date(t.createdAt).getTime()) / 3_600_000;
          if (diffH >= 0 && Number.isFinite(diffH)) {
            totalDurationHours += diffH;
            durationSamples += 1;
          }
        }
      }

      const totalTasks = userTasks.length;
      const completedTasks = completed.length;

      return {
        ...u,
        departmentName: deptMap.get(u.departmentId) ?? 'Accounts',
        totalTasks,
        completedTasks,
        pendingTasks: userTasks.filter((t) => t.status === 'TO_DO').length,
        inProgressTasks: userTasks.filter((t) => t.status === 'IN_PROGRESS').length,
        overdueTasks: userTasks.filter((t) => t.isOverdue).length,
        onTimeCompleted,
        carriedForwardTasks: userTasks.filter((t) => t.isCarriedForward).length,
        completionRate: totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
        onTimeRate: completedTasks > 0 ? Math.round((onTimeCompleted / completedTasks) * 100) : 0,
        avgCompletionHours: durationSamples > 0 ? Math.round((totalDurationHours / durationSamples) * 10) / 10 : 0,
      };
    })
    .sort((a, b) => b.completionRate - a.completionRate || b.totalTasks - a.totalTasks);
}

export function computePerformanceChart(
  tasks: TaskView[],
  granularity: 'daily' | 'weekly' | 'monthly',
  tz = DEFAULT_TIMEZONE
): PerformanceChartPoint[] {
  const today = getTodayInTimezone(tz);
  const points: PerformanceChartPoint[] = [];

  if (granularity === 'daily') {
    for (let i = 13; i >= 0; i -= 1) {
      const dateKey = addDays(today, -i);
      const assigned = tasks.filter((t) => t.originalDueDate === dateKey || t.dueDate === dateKey).length;
      const completed = tasks.filter(
        (t) => t.status === 'COMPLETED' && t.completedAt && getDateFromISOInTimezone(t.completedAt, tz) === dateKey
      ).length;
      const pending = tasks.filter((t) => t.status !== 'COMPLETED' && t.dueDate === dateKey).length;
      const dt = new Date(`${dateKey}T00:00:00Z`);
      const label = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      points.push({ label, dateKey, assigned, completed, pending });
    }
  } else if (granularity === 'weekly') {
    const thisMon = getStartOfWeekMonday(today);
    for (let w = 7; w >= 0; w -= 1) {
      const start = addDays(thisMon, -w * 7);
      const end = addDays(start, 6);
      const assigned = tasks.filter((t) => t.dueDate >= start && t.dueDate <= end).length;
      const completed = tasks.filter((t) => {
        if (t.status !== 'COMPLETED' || !t.completedAt) return false;
        const cDate = getDateFromISOInTimezone(t.completedAt, tz);
        return cDate >= start && cDate <= end;
      }).length;
      const pending = tasks.filter((t) => t.status !== 'COMPLETED' && t.dueDate >= start && t.dueDate <= end).length;
      const dt = new Date(`${start}T00:00:00Z`);
      const label = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      points.push({ label, dateKey: start, assigned, completed, pending });
    }
  } else {
    const [curY, curM] = today.split('-').map(Number);
    for (let m = 5; m >= 0; m -= 1) {
      const d = new Date(Date.UTC(curY, curM - 1 - m, 1));
      const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const assigned = tasks.filter((t) => t.dueDate.startsWith(ym)).length;
      const completed = tasks.filter(
        (t) => t.status === 'COMPLETED' && t.completedAt && getDateFromISOInTimezone(t.completedAt, tz).startsWith(ym)
      ).length;
      const pending = tasks.filter((t) => t.status !== 'COMPLETED' && t.dueDate.startsWith(ym)).length;
      const label = d.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
      points.push({ label, dateKey: ym, assigned, completed, pending });
    }
  }

  return points;
}

export function computeProductivityHeatmap(
  tasks: TaskView[],
  monthParam?: string,
  tz = DEFAULT_TIMEZONE
): HeatmapDay[] {
  const today = getTodayInTimezone(tz);
  const ym = monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : today.slice(0, 7);
  const start = `${ym}-01`;
  const end = getEndOfMonth(`${ym}-01`);

  const days: HeatmapDay[] = [];
  let cursor = start;
  while (cursor <= end) {
    const completedCount = tasks.filter(
      (t) => t.status === 'COMPLETED' && t.completedAt && getDateFromISOInTimezone(t.completedAt, tz) === cursor
    ).length;
    const totalCount = tasks.filter((t) => t.dueDate === cursor || t.originalDueDate === cursor).length;

    let intensity: 0 | 1 | 2 | 3 | 4 = 0;
    if (completedCount >= 7) intensity = 4;
    else if (completedCount >= 4) intensity = 3;
    else if (completedCount >= 2) intensity = 2;
    else if (completedCount >= 1) intensity = 1;

    days.push({ date: cursor, completedCount, totalCount, intensity });
    cursor = addDays(cursor, 1);
  }
  return days;
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function generateReportBuffer(params: {
  reportType: string;
  format: 'csv' | 'xlsx';
  tasks: TaskView[];
  employees: EmployeeStats[];
}): { buffer: Buffer; contentType: string; filename: string } {
  const { reportType, format, tasks, employees } = params;

  let rows: Array<Record<string, string | number>> = [];
  let sheetName = 'Report';

  if (reportType === 'employee_performance') {
    sheetName = 'Employee Performance MIS';
    rows = employees.map((e) => ({
      'Employee Name': e.fullName,
      Username: e.username,
      Department: e.departmentName,
      Role: e.role,
      Status: e.isActive ? 'Active' : 'Inactive',
      'Total Assigned': e.totalTasks,
      Completed: e.completedTasks,
      'In Progress': e.inProgressTasks,
      Pending: e.pendingTasks,
      Overdue: e.overdueTasks,
      'On-Time Completed': e.onTimeCompleted,
      'Carried Forward': e.carriedForwardTasks,
      'Completion Rate (%)': e.completionRate,
      'On-Time Rate (%)': e.onTimeRate,
      'Avg Completion (hrs)': e.avgCompletionHours,
    }));
  } else {
    sheetName = 'Accounts Tasks Report';
    rows = tasks.map((t) => ({
      'Task ID': t.taskId,
      Title: t.title,
      'Assigned To': t.assignedToName,
      Department: t.departmentName,
      Category: t.categoryName,
      Priority: t.priority,
      Status: t.status,
      Overdue: t.isOverdue ? 'Yes' : 'No',
      Frequency: t.frequency,
      'Task Type': t.isRecurring ? 'Recurring' : 'One-Time',
      Locked: t.isLocked ? 'Locked' : 'Unlocked',
      'Start Date': t.startDate,
      'Original Due Date': t.originalDueDate,
      'Current Due Date': t.dueDate,
      'Carried Forward Days': t.carriedForwardCount,
      'Completed At': t.completedAt ?? '',
    }));
  }

  if (format === 'csv') {
    if (rows.length === 0) {
      const emptyMsg = reportType === 'employee_performance'
        ? 'Employee Name,Username,Department,Total Assigned,Completed,Pending,Overdue,Completion Rate (%)\n'
        : 'Task ID,Title,Assigned To,Category,Priority,Status,Due Date\n';
      return {
        buffer: Buffer.from(emptyMsg, 'utf-8'),
        contentType: 'text/csv; charset=utf-8',
        filename: `workhub-${reportType}.csv`,
      };
    }
    const headers = Object.keys(rows[0]);
    const csvLines = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) => headers.map((h) => escapeCsvCell(r[h])).join(',')),
    ];
    return {
      buffer: Buffer.from(csvLines.join('\n'), 'utf-8'),
      contentType: 'text/csv; charset=utf-8',
      filename: `workhub-${reportType}.csv`,
    };
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Message: 'No records match selected filters' }]);
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return {
    buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `workhub-${reportType}.xlsx`,
  };
}
