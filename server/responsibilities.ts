import crypto from 'node:crypto';
import type {
  AppNotification,
  ComplianceReportResponse,
  ComplianceSummary,
  Department,
  DepartmentComplianceRow,
  EmployeeComplianceRow,
  ResponsibilityAssignment,
  ResponsibilityCycle,
  ResponsibilityItem,
  UserProfile,
  WorkHubExtendedData,
} from '../src/types/workhub.ts';
import {
  DEFAULT_TIMEZONE,
  addDays,
  clampMonthlyDay,
  daysBetween,
  getDateFromISOInTimezone,
  getEndOfMonth,
  getStartOfMonth,
  getStartOfWeekMonday,
  getTodayInTimezone,
  getWeekday,
} from './dateUtils.ts';
import { localDateTimeToISO } from './taskTimeline.ts';

export interface CyclePeriodWindow {
  periodKey: string;
  periodLabel: string;
  cycleStartDate: string;
  cycleEndDate: string;
  dueDate: string;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatMonthYear(year: number, monthIndex0: number): string {
  return `${MONTH_NAMES[monthIndex0]} ${year}`;
}

function getDueDateForMonth(
  year: number,
  monthIndex0: number,
  resp: ResponsibilityItem
): string {
  if (resp.monthlyMode === 'LAST_DAY') {
    return clampMonthlyDay(year, monthIndex0, 31);
  }
  const targetDay = resp.monthlyDay && resp.monthlyDay >= 1 && resp.monthlyDay <= 31 ? resp.monthlyDay : 5;
  return clampMonthlyDay(year, monthIndex0, targetDay);
}

/**
 * Generates all idempotent period windows for a responsibility up to `asOfDate` (inclusive).
 * Safely handles Feb 28/29 leap years, 30-day months, and effectiveFrom/effectiveUntil bounds.
 */
export function computePeriodsForResponsibility(
  resp: ResponsibilityItem,
  asOfDate: string,
  maxPeriods = 240
): CyclePeriodWindow[] {
  const effectiveStart = resp.effectiveFrom;
  const effectiveEnd = resp.effectiveUntil && resp.effectiveUntil < asOfDate ? resp.effectiveUntil : asOfDate;
  if (effectiveStart > effectiveEnd) return [];

  const windows: CyclePeriodWindow[] = [];

  switch (resp.frequency) {
    case 'DAILY': {
      let cursor = effectiveStart;
      // Avoid generating thousands of backfilled daily rows; cap from recent 90 days if effectiveStart is ancient
      const floor = addDays(effectiveEnd, -90);
      if (cursor < floor) cursor = floor;
      while (cursor <= effectiveEnd && windows.length < maxPeriods) {
        windows.push({
          periodKey: `D-${cursor}`,
          periodLabel: cursor,
          cycleStartDate: cursor,
          cycleEndDate: cursor,
          dueDate: cursor,
        });
        cursor = addDays(cursor, 1);
      }
      return windows;
    }

    case 'WEEKLY': {
      const targetDays =
        Array.isArray(resp.weekdays) && resp.weekdays.length > 0
          ? [...new Set(resp.weekdays.map((d) => Number(d)).filter((d) => d >= 0 && d <= 6))].sort()
          : [getWeekday(effectiveStart)];
      const floor = addDays(effectiveEnd, -180);
      let cursor = effectiveStart < floor ? floor : effectiveStart;
      while (cursor <= effectiveEnd && windows.length < maxPeriods) {
        if (targetDays.includes(getWeekday(cursor))) {
          const weekStart = getStartOfWeekMonday(cursor);
          const weekEnd = addDays(weekStart, 6);
          windows.push({
            periodKey: `W-${cursor}`,
            periodLabel: `Week of ${weekStart} (${cursor})`,
            cycleStartDate: weekStart < effectiveStart ? effectiveStart : weekStart,
            cycleEndDate: weekEnd,
            dueDate: cursor,
          });
        }
        cursor = addDays(cursor, 1);
      }
      return windows;
    }

    case 'MONTHLY': {
      const [sy, sm] = effectiveStart.split('-').map(Number);
      const [ey, em] = effectiveEnd.split('-').map(Number);
      let y = sy;
      let m0 = sm - 1;
      const endKey = ey * 12 + (em - 1);

      while (y * 12 + m0 <= endKey && windows.length < maxPeriods) {
        const monthStart = `${y}-${String(m0 + 1).padStart(2, '0')}-01`;
        const monthEnd = clampMonthlyDay(y, m0, 31);
        const dueDate = getDueDateForMonth(y, m0, resp);
        if (dueDate >= effectiveStart && (!resp.effectiveUntil || dueDate <= resp.effectiveUntil)) {
          windows.push({
            periodKey: `M-${y}-${String(m0 + 1).padStart(2, '0')}`,
            periodLabel: formatMonthYear(y, m0),
            cycleStartDate: monthStart,
            cycleEndDate: monthEnd,
            dueDate,
          });
        }
        m0 += 1;
        if (m0 > 11) {
          m0 = 0;
          y += 1;
        }
      }
      return windows;
    }

    case 'QUARTERLY': {
      const [sy, sm] = effectiveStart.split('-').map(Number);
      const [ey, em] = effectiveEnd.split('-').map(Number);
      let y = sy;
      let q = Math.floor((sm - 1) / 3); // 0..3
      const endQKey = ey * 4 + Math.floor((em - 1) / 3);

      while (y * 4 + q <= endQKey && windows.length < maxPeriods) {
        const startM0 = q * 3;
        const endM0 = startM0 + 2;
        const cycleStartDate = `${y}-${String(startM0 + 1).padStart(2, '0')}-01`;
        const cycleEndDate = clampMonthlyDay(y, endM0, 31);
        const dueDate = getDueDateForMonth(y, endM0, resp);
        if (cycleEndDate >= effectiveStart && dueDate >= effectiveStart && (!resp.effectiveUntil || dueDate <= resp.effectiveUntil)) {
          windows.push({
            periodKey: `Q-${y}-Q${q + 1}`,
            periodLabel: `Q${q + 1} ${y}`,
            cycleStartDate,
            cycleEndDate,
            dueDate,
          });
        }
        q += 1;
        if (q > 3) {
          q = 0;
          y += 1;
        }
      }
      return windows;
    }

    case 'HALF_YEARLY': {
      const [sy, sm] = effectiveStart.split('-').map(Number);
      const [ey, em] = effectiveEnd.split('-').map(Number);
      let y = sy;
      let h = sm <= 6 ? 0 : 1;
      const endHKey = ey * 2 + (em <= 6 ? 0 : 1);

      while (y * 2 + h <= endHKey && windows.length < maxPeriods) {
        const startM0 = h * 6;
        const endM0 = startM0 + 5;
        const cycleStartDate = `${y}-${String(startM0 + 1).padStart(2, '0')}-01`;
        const cycleEndDate = clampMonthlyDay(y, endM0, 31);
        const dueDate = getDueDateForMonth(y, endM0, resp);
        if (cycleEndDate >= effectiveStart && dueDate >= effectiveStart && (!resp.effectiveUntil || dueDate <= resp.effectiveUntil)) {
          windows.push({
            periodKey: `H-${y}-H${h + 1}`,
            periodLabel: `H${h + 1} ${y}`,
            cycleStartDate,
            cycleEndDate,
            dueDate,
          });
        }
        h += 1;
        if (h > 1) {
          h = 0;
          y += 1;
        }
      }
      return windows;
    }

    case 'YEARLY': {
      const sy = Number(effectiveStart.slice(0, 4));
      const ey = Number(effectiveEnd.slice(0, 4));
      for (let y = sy; y <= ey && windows.length < maxPeriods; y += 1) {
        const cycleStartDate = `${y}-01-01`;
        const cycleEndDate = `${y}-12-31`;
        const dueDate = getDueDateForMonth(y, 11, resp);
        if (dueDate >= effectiveStart && (!resp.effectiveUntil || dueDate <= resp.effectiveUntil)) {
          windows.push({
            periodKey: `Y-${y}`,
            periodLabel: `FY ${y}`,
            cycleStartDate,
            cycleEndDate,
            dueDate,
          });
        }
      }
      return windows;
    }

    case 'CUSTOM': {
      const interval = Math.max(1, Math.min(365, Math.floor(resp.customIntervalDays || 30)));
      let cursor = effectiveStart;
      let idx = 0;
      while (cursor <= effectiveEnd && windows.length < maxPeriods) {
        const cycleEndDate = addDays(cursor, interval - 1);
        windows.push({
          periodKey: `C-${cursor}`,
          periodLabel: `${cursor} (${interval}d cycle #${idx + 1})`,
          cycleStartDate: cursor,
          cycleEndDate,
          dueDate: cursor,
        });
        cursor = addDays(cursor, interval);
        idx += 1;
      }
      return windows;
    }
  }
}

export interface CycleGenerationResult {
  createdCycles: ResponsibilityCycle[];
  markedOverdueCount: number;
  generatedNotifications: AppNotification[];
}

/**
 * Idempotently generates missing responsibility cycles up to `asOfDate` (Asia/Kolkata),
 * marks missed past-due cycles as `OVERDUE` (never overwriting/auto-completing them),
 * and produces deduplicated notification records.
 */
export function generateDueCyclesAndMarkOverdue(params: {
  ext: WorkHubExtendedData;
  users: UserProfile[];
  existingNotifications: AppNotification[];
  now?: Date;
  tz?: string;
}): CycleGenerationResult {
  const now = params.now ?? new Date();
  const tz = params.tz || DEFAULT_TIMEZONE;
  const nowISO = now.toISOString();
  const todayStr = getTodayInTimezone(tz, now);

  const userMap = new Map(params.users.map((u) => [u.userId, u]));
  const managerUsers = params.users.filter((u) => u.role === 'MANAGER' && u.isActive);

  // Deduplication set for existing cycle records
  const existingKeys = new Set(
    params.ext.cycles.map((c) => `${c.responsibilityId}:${c.employeeId}:${c.periodKey}`)
  );

  // Deduplication set for notifications (per user + title/type + day + message tag)
  const notifDedup = new Set<string>();
  for (const n of params.existingNotifications) {
    const day = getDateFromISOInTimezone(n.createdAt, tz);
    notifDedup.add(`${n.userId}:${n.type}:${day}:${n.message}`);
  }

  const generatedNotifications: AppNotification[] = [];
  const pushNotif = (userId: string, type: AppNotification['type'], title: string, message: string) => {
    const key = `${userId}:${type}:${todayStr}:${message}`;
    if (notifDedup.has(key)) return;
    notifDedup.add(key);
    generatedNotifications.push({
      notificationId: `notif_${crypto.randomUUID().slice(0, 12)}`,
      userId,
      title,
      message,
      type,
      isRead: false,
      createdAt: nowISO,
    });
  };

  const respMap = new Map(params.ext.responsibilities.map((r) => [r.responsibilityId, r]));
  const createdCycles: ResponsibilityCycle[] = [];

  for (const assignment of params.ext.assignments) {
    if (!assignment.isActive) continue;
    const resp = respMap.get(assignment.responsibilityId);
    if (!resp || !resp.isActive || resp.approvalStatus !== 'APPROVED') continue;
    const employee = userMap.get(assignment.employeeId);
    if (!employee || !employee.isActive) continue;

    // Generate through the end of the current month so upcoming cycles in this month are visible immediately
    const horizonDate = getEndOfMonth(todayStr);
    const periods = computePeriodsForResponsibility(resp, horizonDate);

    for (const p of periods) {
      const dedupKey = `${resp.responsibilityId}:${assignment.employeeId}:${p.periodKey}`;
      if (existingKeys.has(dedupKey)) continue;
      existingKeys.add(dedupKey);

      const dueAt = localDateTimeToISO(p.dueDate, resp.deadlineTime || '18:00', tz);
      const isAlreadyPastDue = Date.parse(dueAt) < now.getTime();
      const newCycle: ResponsibilityCycle = {
        cycleId: `rcyc_${crypto.randomUUID().slice(0, 12)}`,
        responsibilityId: resp.responsibilityId,
        assignmentId: assignment.assignmentId,
        employeeId: assignment.employeeId,
        departmentId: resp.departmentId || employee.departmentId,
        periodKey: p.periodKey,
        periodLabel: p.periodLabel,
        cycleStartDate: p.cycleStartDate,
        cycleEndDate: p.cycleEndDate,
        dueDate: p.dueDate,
        dueAt,
        isMandatory: resp.isMandatory,
        proofRequired: resp.proofRequired,
        status: isAlreadyPastDue ? 'OVERDUE' : 'PENDING',
        submissionCount: 0,
        wasOverdueBeforeDone: isAlreadyPastDue,
        createdAt: nowISO,
        updatedAt: nowISO,
      };
      params.ext.cycles.push(newCycle);
      createdCycles.push(newCycle);

      if (p.dueDate >= todayStr) {
        pushNotif(
          assignment.employeeId,
          'RESP_CYCLE_CREATED',
          'New Responsibility Cycle',
          `"${resp.title}" (${p.periodLabel}) is due on ${p.dueDate}.`
        );
      }
    }
  }

  let markedOverdueCount = 0;
  for (const cycle of params.ext.cycles) {
    const resp = respMap.get(cycle.responsibilityId);
    const title = resp?.title ?? 'Responsibility';
    const dueMs = Date.parse(cycle.dueAt);

    // Missed cycle rule: preserve PENDING / REJECTED missed cycles as OVERDUE (never overwrite/auto-approve)
    if (cycle.status === 'PENDING' && dueMs < now.getTime()) {
      cycle.status = 'OVERDUE';
      cycle.wasOverdueBeforeDone = true;
      cycle.updatedAt = nowISO;
      markedOverdueCount += 1;

      pushNotif(
        cycle.employeeId,
        'RESP_OVERDUE',
        'Responsibility Overdue',
        `"${title}" (${cycle.periodLabel}) missed its deadline (${cycle.dueDate}).`
      );
      const empName = userMap.get(cycle.employeeId)?.fullName ?? 'Employee';
      for (const mgr of managerUsers) {
        pushNotif(
          mgr.userId,
          'RESP_OVERDUE',
          'Employee Responsibility Overdue',
          `${empName} has an overdue responsibility: "${title}" (${cycle.periodLabel}).`
        );
      }
    } else if (cycle.status === 'PENDING' && cycle.dueDate >= todayStr) {
      const daysUntilDue = daysBetween(todayStr, cycle.dueDate);
      if (daysUntilDue === 0) {
        pushNotif(
          cycle.employeeId,
          'RESP_DUE_TODAY',
          'Responsibility Due Today',
          `"${title}" (${cycle.periodLabel}) is due today.`
        );
      } else if (daysUntilDue > 0 && daysUntilDue <= 3) {
        pushNotif(
          cycle.employeeId,
          'RESP_DUE_SOON',
          'Responsibility Deadline Approaching',
          `"${title}" (${cycle.periodLabel}) is due in ${daysUntilDue} day(s) on ${cycle.dueDate}.`
        );
      }
    }
  }

  return { createdCycles, markedOverdueCount, generatedNotifications };
}

function emptyCompliance(): ComplianceSummary {
  return {
    totalDueMandatory: 0,
    approvedMandatory: 0,
    rejectedMandatory: 0,
    submittedMandatory: 0,
    pendingMandatory: 0,
    overdueMandatory: 0,
    totalOptionalDue: 0,
    approvedOptional: 0,
    excludedFutureCycles: 0,
    compliancePercent: 100,
  };
}

function accumulateCompliance(target: ComplianceSummary, cycle: ResponsibilityCycle, asOfDate: string): void {
  const isFuture = cycle.dueDate > asOfDate;
  if (isFuture) {
    if (cycle.isMandatory) target.excludedFutureCycles += 1;
    return;
  }

  if (cycle.isMandatory) {
    target.totalDueMandatory += 1;
    if (cycle.status === 'APPROVED') target.approvedMandatory += 1;
    else if (cycle.status === 'REJECTED') target.rejectedMandatory += 1;
    else if (cycle.status === 'SUBMITTED_FOR_APPROVAL') target.submittedMandatory += 1;
    else if (cycle.status === 'OVERDUE') target.overdueMandatory += 1;
    else target.pendingMandatory += 1;
  } else {
    target.totalOptionalDue += 1;
    if (cycle.status === 'APPROVED') target.approvedOptional += 1;
  }
}

function finalizeCompliance(c: ComplianceSummary): ComplianceSummary {
  c.compliancePercent =
    c.totalDueMandatory > 0
      ? Math.round((c.approvedMandatory / c.totalDueMandatory) * 1000) / 10
      : 100;
  return c;
}

/**
 * Authoritative compliance formula:
 *   Approved mandatory cycles / Total due mandatory cycles * 100
 * Future cycles (dueDate > asOfDate in Asia/Kolkata) are strictly excluded from the denominator.
 * Only APPROVED counts in the numerator (SUBMITTED_FOR_APPROVAL, REJECTED, PENDING, OVERDUE do NOT).
 */
export function computeMonthlyComplianceReport(params: {
  ext: WorkHubExtendedData;
  users: UserProfile[];
  departments: Department[];
  month: number;
  year: number;
  employeeId?: string;
  departmentId?: string;
  responsibilityId?: string;
  now?: Date;
  tz?: string;
}): ComplianceReportResponse {
  const tz = params.tz || DEFAULT_TIMEZONE;
  const asOfDate = getTodayInTimezone(tz, params.now ?? new Date());
  const safeMonth = Math.min(12, Math.max(1, Math.floor(params.month)));
  const safeYear = Math.min(2100, Math.max(2020, Math.floor(params.year)));
  const ym = `${safeYear}-${String(safeMonth).padStart(2, '0')}`;
  const periodStart = getStartOfMonth(`${ym}-01`);
  const periodEnd = getEndOfMonth(`${ym}-01`);

  const userMap = new Map(params.users.map((u) => [u.userId, u]));
  const deptMap = new Map(params.departments.map((d) => [d.departmentId, d]));

  const filteredCycles = params.ext.cycles.filter((c) => {
    if (c.dueDate < periodStart || c.dueDate > periodEnd) return false;
    if (params.employeeId && c.employeeId !== params.employeeId) return false;
    if (params.departmentId && c.departmentId !== params.departmentId) return false;
    if (params.responsibilityId && c.responsibilityId !== params.responsibilityId) return false;
    return true;
  });

  const overall = emptyCompliance();
  const byEmployeeMap = new Map<string, EmployeeComplianceRow>();
  const byDeptMap = new Map<string, DepartmentComplianceRow & { _empIds: Set<string> }>();

  for (const cycle of filteredCycles) {
    accumulateCompliance(overall, cycle, asOfDate);

    const emp = userMap.get(cycle.employeeId);
    const dept = deptMap.get(cycle.departmentId);
    let empRow = byEmployeeMap.get(cycle.employeeId);
    if (!empRow) {
      empRow = {
        ...emptyCompliance(),
        employeeId: cycle.employeeId,
        employeeName: emp?.fullName ?? 'Unknown Employee',
        departmentId: cycle.departmentId,
        departmentName: dept?.name ?? 'Accounts',
      };
      byEmployeeMap.set(cycle.employeeId, empRow);
    }
    accumulateCompliance(empRow, cycle, asOfDate);

    let deptRow = byDeptMap.get(cycle.departmentId);
    if (!deptRow) {
      deptRow = {
        ...emptyCompliance(),
        departmentId: cycle.departmentId,
        departmentName: dept?.name ?? 'Accounts',
        employeeCount: 0,
        _empIds: new Set<string>(),
      };
      byDeptMap.set(cycle.departmentId, deptRow);
    }
    deptRow._empIds.add(cycle.employeeId);
    accumulateCompliance(deptRow, cycle, asOfDate);
  }

  finalizeCompliance(overall);
  const byEmployee = Array.from(byEmployeeMap.values())
    .map((r) => finalizeCompliance(r) as EmployeeComplianceRow)
    .sort((a, b) => b.compliancePercent - a.compliancePercent || a.employeeName.localeCompare(b.employeeName));

  const byDepartment = Array.from(byDeptMap.values())
    .map(({ _empIds, ...row }) => ({
      ...(finalizeCompliance(row) as Omit<DepartmentComplianceRow, 'employeeCount'>),
      employeeCount: _empIds.size,
    }))
    .sort((a, b) => b.compliancePercent - a.compliancePercent || a.departmentName.localeCompare(b.departmentName));

  return {
    month: safeMonth,
    year: safeYear,
    periodStart,
    periodEnd,
    timezone: tz,
    overall,
    byEmployee,
    byDepartment,
  };
}

export function createEmptyExtendedData(): WorkHubExtendedData {
  return {
    responsibilities: [],
    assignments: [],
    cycles: [],
    submissions: [],
    attachments: [],
    auditLogs: [],
    taskExtensions: [],
  };
}

export function appendResponsibilityAudit(
  ext: WorkHubExtendedData,
  entry: {
    responsibilityId?: string;
    cycleId?: string;
    actorUserId: string;
    actorName: string;
    actorRole: UserProfile['role'];
    action: string;
    details: string;
    occurredAt?: string;
  }
): void {
  ext.auditLogs.push({
    auditId: `raud_${crypto.randomUUID().slice(0, 12)}`,
    responsibilityId: entry.responsibilityId,
    cycleId: entry.cycleId,
    actorUserId: entry.actorUserId,
    actorName: entry.actorName,
    actorRole: entry.actorRole,
    action: entry.action,
    details: entry.details,
    occurredAt: entry.occurredAt ?? new Date().toISOString(),
  });
}

export function ensureAssignmentsForApprovedResponsibility(
  ext: WorkHubExtendedData,
  resp: ResponsibilityItem,
  employeeIds: string[],
  assignedBy: string,
  nowISO: string
): ResponsibilityAssignment[] {
  const createdOrUpdated: ResponsibilityAssignment[] = [];
  const wanted = new Set(employeeIds.filter(Boolean));
  for (const existing of ext.assignments) {
    if (existing.responsibilityId !== resp.responsibilityId) continue;
    if (wanted.has(existing.employeeId)) {
      existing.isActive = true;
      existing.updatedAt = nowISO;
      createdOrUpdated.push(existing);
      wanted.delete(existing.employeeId);
    } else if (existing.isActive) {
      // Soft deactivate removed assignments — historical cycles preserved!
      existing.isActive = false;
      existing.updatedAt = nowISO;
    }
  }
  for (const empId of wanted) {
    const row: ResponsibilityAssignment = {
      assignmentId: `rass_${crypto.randomUUID().slice(0, 12)}`,
      responsibilityId: resp.responsibilityId,
      employeeId: empId,
      assignedBy,
      isActive: true,
      createdAt: nowISO,
      updatedAt: nowISO,
    };
    ext.assignments.push(row);
    createdOrUpdated.push(row);
  }
  return createdOrUpdated;
}
