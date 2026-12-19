import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/app.ts';
import {
  getLastDayOfMonth,
  getNthWeekdayOfMonth,
  isLeapYear,
} from '../server/dateUtils.ts';
import { DatabaseConfigurationError } from '../server/errors.ts';
import {
  type PgPoolClient,
  type PgPoolLike,
  type PgQueryResult,
  upsertDocumentWithClient,
} from '../server/postgres.ts';
import {
  getFirstScheduledDate,
  getNextScheduledDate,
  runRecurrenceRollover,
} from '../server/recurrence.ts';
import {
  createInMemoryFirestoreDriver,
  mutateDb,
  readDb,
  setStoreDriverForTests,
} from '../server/store.ts';
import type { RecurringRule } from '../src/types/workhub.ts';

function makeRule(overrides: Partial<RecurringRule>): RecurringRule {
  return {
    ruleId: 'rul_test',
    title: 'Test Rule',
    description: '',
    assignedTo: 'usr_a',
    createdBy: 'usr_a',
    frequency: 'DAILY',
    weekdays: [],
    startDate: '2024-01-01',
    priority: 'MEDIUM',
    categoryId: 'cat_general',
    isLocked: false,
    isActive: true,
    status: 'ACTIVE',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Recurrence Date Math & Schedule Calculations', () => {
  it('handles leap years and month lengths accurately', () => {
    assert.equal(isLeapYear(2024), true);
    assert.equal(isLeapYear(2028), true);
    assert.equal(isLeapYear(2025), false);
    assert.equal(isLeapYear(1900), false);
    assert.equal(isLeapYear(2000), true);

    assert.equal(getLastDayOfMonth(2024, 1), 29);
    assert.equal(getLastDayOfMonth(2025, 1), 28);
    assert.equal(getLastDayOfMonth(2026, 3), 30);
    assert.equal(getLastDayOfMonth(2026, 0), 31);
  });

  it('computes nth and last weekday of month correctly across boundaries', () => {
    // Jan 2026: 1st Monday = Jan 5, 2nd Tuesday = Jan 13, Last Friday = Jan 30
    assert.equal(getNthWeekdayOfMonth(2026, 0, 1, 1), '2026-01-05');
    assert.equal(getNthWeekdayOfMonth(2026, 0, 2, 2), '2026-01-13');
    assert.equal(getNthWeekdayOfMonth(2026, 0, 5, -1), '2026-01-30');
    // Feb 2024 leap year: Last Thursday = Feb 29
    assert.equal(getNthWeekdayOfMonth(2024, 1, 4, -1), '2024-02-29');
    // Dec 2026: Last Friday = Dec 25
    assert.equal(getNthWeekdayOfMonth(2026, 11, 5, -1), '2026-12-25');
  });

  it('schedules Daily with startDate and optional endDate', () => {
    const rule = makeRule({ frequency: 'DAILY', startDate: '2026-12-10', endDate: '2026-12-12' });
    assert.equal(getFirstScheduledDate(rule), '2026-12-10');
    assert.equal(getNextScheduledDate(rule, '2026-12-10'), '2026-12-11');
    assert.equal(getNextScheduledDate(rule, '2026-12-11'), '2026-12-12');
    assert.equal(getNextScheduledDate(rule, '2026-12-12'), null);
  });

  it('schedules Weekly across multiple selected weekdays and wraps weeks cleanly', () => {
    // Mon (1), Wed (3), Fri (5) starting Tuesday 2026-12-01
    const rule = makeRule({
      frequency: 'WEEKLY',
      weekdays: [5, 1, 3], // unsorted intentionally
      startDate: '2026-12-01',
    });
    assert.equal(getFirstScheduledDate(rule), '2026-12-02'); // Wed Dec 2
    assert.equal(getNextScheduledDate(rule, '2026-12-02'), '2026-12-04'); // Fri Dec 4
    assert.equal(getNextScheduledDate(rule, '2026-12-04'), '2026-12-07'); // Mon Dec 7
    assert.equal(getNextScheduledDate(rule, '2026-12-07'), '2026-12-09'); // Wed Dec 9
  });

  it('schedules Monthly specific dates safely across 30-day months, non-leap Feb, and leap Feb', () => {
    const rule31 = makeRule({
      frequency: 'MONTHLY',
      monthlyMode: 'DAY_OF_MONTH',
      monthlyDay: 31,
      startDate: '2024-01-31',
    });
    assert.equal(getFirstScheduledDate(rule31), '2024-01-31');
    assert.equal(getNextScheduledDate(rule31, '2024-01-31'), '2024-02-29'); // leap year
    assert.equal(getNextScheduledDate(rule31, '2024-02-29'), '2024-03-31');
    assert.equal(getNextScheduledDate(rule31, '2024-03-31'), '2024-04-30'); // 30-day month
    assert.equal(getNextScheduledDate(rule31, '2025-01-31'), '2025-02-28'); // non-leap year

    const rule5 = makeRule({
      frequency: 'MONTHLY',
      monthlyMode: 'DAY_OF_MONTH',
      monthlyDay: 5,
      startDate: '2026-12-10',
    });
    assert.equal(getFirstScheduledDate(rule5), '2027-01-05');
  });

  it('schedules Monthly weekday patterns (First Monday, Last Friday)', () => {
    const firstMon = makeRule({
      frequency: 'MONTHLY',
      monthlyMode: 'WEEKDAY_PATTERN',
      monthlyWeekOrdinal: 1,
      monthlyWeekday: 1,
      startDate: '2026-12-01',
    });
    assert.equal(getFirstScheduledDate(firstMon), '2026-12-07'); // 1st Mon of Dec 2026
    assert.equal(getNextScheduledDate(firstMon, '2026-12-07'), '2027-01-04'); // 1st Mon of Jan 2027

    const lastFri = makeRule({
      frequency: 'MONTHLY',
      monthlyMode: 'WEEKDAY_PATTERN',
      monthlyWeekOrdinal: -1,
      monthlyWeekday: 5,
      startDate: '2026-12-01',
      endDate: '2027-02-28',
    });
    assert.equal(getFirstScheduledDate(lastFri), '2026-12-25');
    assert.equal(getNextScheduledDate(lastFri, '2026-12-25'), '2027-01-29');
    assert.equal(getNextScheduledDate(lastFri, '2027-01-29'), '2027-02-26');
    assert.equal(getNextScheduledDate(lastFri, '2027-02-26'), null); // respects endDate
  });

  it('schedules Custom every X days, every X weeks (with multiple weekdays), and every X months', () => {
    // Every 4 days
    const daysRule = makeRule({
      frequency: 'CUSTOM',
      customUnit: 'DAYS',
      customInterval: 4,
      customIntervalDays: 4,
      startDate: '2026-12-01',
    });
    assert.equal(getFirstScheduledDate(daysRule), '2026-12-01');
    assert.equal(getNextScheduledDate(daysRule, '2026-12-01'), '2026-12-05');
    assert.equal(getNextScheduledDate(daysRule, '2026-12-05'), '2026-12-09');

    // Every 2 weeks on Mon (1), Wed (3), Fri (5) starting Tuesday 2026-12-01 (week anchor Mon 2026-11-30)
    const weeksMultiRule = makeRule({
      frequency: 'CUSTOM',
      customUnit: 'WEEKS',
      customInterval: 2,
      customIntervalDays: 14,
      weekdays: [1, 3, 5],
      startDate: '2026-12-01',
    });
    assert.equal(getFirstScheduledDate(weeksMultiRule), '2026-12-02'); // Wed Dec 2 (week 0)
    assert.equal(getNextScheduledDate(weeksMultiRule, '2026-12-02'), '2026-12-04'); // Fri Dec 4 (week 0)
    // Skips week of Dec 7, jumps to week of Dec 14 (week 2)
    assert.equal(getNextScheduledDate(weeksMultiRule, '2026-12-04'), '2026-12-14'); // Mon Dec 14
    assert.equal(getNextScheduledDate(weeksMultiRule, '2026-12-14'), '2026-12-16'); // Wed Dec 16

    // Every 3 months on day 31 (clamped on Feb)
    const monthsDayRule = makeRule({
      frequency: 'CUSTOM',
      customUnit: 'MONTHS',
      customInterval: 3,
      monthlyMode: 'DAY_OF_MONTH',
      monthlyDay: 31,
      startDate: '2023-11-30',
    });
    assert.equal(getFirstScheduledDate(monthsDayRule), '2023-11-30');
    assert.equal(getNextScheduledDate(monthsDayRule, '2023-11-30'), '2024-02-29'); // leap Feb
    assert.equal(getNextScheduledDate(monthsDayRule, '2024-02-29'), '2024-05-31');

    // Every 3 months on Last Friday
    const monthsWeekdayRule = makeRule({
      frequency: 'CUSTOM',
      customUnit: 'MONTHS',
      customInterval: 3,
      monthlyMode: 'WEEKDAY_PATTERN',
      monthlyWeekOrdinal: -1,
      monthlyWeekday: 5,
      startDate: '2026-12-01',
    });
    assert.equal(getFirstScheduledDate(monthsWeekdayRule), '2026-12-25');
    assert.equal(getNextScheduledDate(monthsWeekdayRule, '2026-12-25'), '2027-03-26');
  });
});

describe('Recurring Tasks API — Permissions, Ownership, Lifecycle & Backup Compatibility', () => {
  let server: http.Server;
  let baseUrl = '';
  let mgrToken = '';
  let mgrId = '';
  let empAToken = '';
  let empAId = '';
  let empBToken = '';
  let empBId = '';

  async function apiCall(
    path: string,
    opts: { method?: string; token?: string; body?: unknown } = {}
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'WorkHub',
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, json };
  }

  before(async () => {
    setStoreDriverForTests(createInMemoryFirestoreDriver());
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to start test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Bootstrap Manager + 2 Employees
    const mgrSetup = await apiCall('/api/auth/setup-manager', {
      method: 'POST',
      body: { fullName: 'Manager User', username: 'manager', password: 'Password123!' },
    });
    assert.equal(mgrSetup.status, 201);
    mgrToken = String(mgrSetup.json?.token);
    mgrId = String((mgrSetup.json?.user as Record<string, unknown>)?.userId);

    const empACreate = await apiCall('/api/employees', {
      method: 'POST',
      token: mgrToken,
      body: {
        fullName: 'Employee A',
        username: 'empa',
        password: 'Password123!',
        departmentId: 'dept_accounts',
        role: 'TEAM_MEMBER',
        isActive: true,
      },
    });
    assert.equal(empACreate.status, 201);
    empAId = String((empACreate.json?.employee as Record<string, unknown>)?.userId);

    const empBCreate = await apiCall('/api/employees', {
      method: 'POST',
      token: mgrToken,
      body: {
        fullName: 'Employee B',
        username: 'empb',
        password: 'Password123!',
        departmentId: 'dept_accounts',
        role: 'TEAM_MEMBER',
        isActive: true,
      },
    });
    assert.equal(empBCreate.status, 201);
    empBId = String((empBCreate.json?.employee as Record<string, unknown>)?.userId);

    const empALogin = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'empa', password: 'Password123!' },
    });
    empAToken = String(empALogin.json?.token);

    const empBLogin = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'empb', password: 'Password123!' },
    });
    empBToken = String(empBLogin.json?.token);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setStoreDriverForTests(null);
  });

  it('allows Employees to create Daily, Weekly, Monthly (both modes), and Custom (days/weeks/months) while enforcing createdBy and preventing locking/reassignment', async () => {
    // 1. Employee A creates Daily (attempts to spoof createdBy = mgrId)
    const dailyRes = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Emp A Daily Check',
        description: 'Check ledger',
        assignedTo: empAId,
        createdBy: mgrId, // spoof attempt — MUST be ignored
        priority: 'MEDIUM',
        categoryId: 'cat_general',
        frequency: 'DAILY',
        startDate: '2026-12-10',
        endDate: '2026-12-20',
      },
    });
    assert.equal(dailyRes.status, 201);
    const dailyRule = dailyRes.json?.rule as RecurringRule;
    assert.equal(dailyRule.createdBy, empAId);
    assert.equal(dailyRule.assignedTo, empAId);
    assert.equal(dailyRule.isLocked, false);
    assert.equal(dailyRule.status, 'ACTIVE');

    // Verify generated instance preserves recurringRuleId & createdBy
    const dbAfterDaily = await readDb();
    const dailyTask = dbAfterDaily.tasks.find((t) => t.recurringRuleId === dailyRule.ruleId);
    assert.ok(dailyTask);
    assert.equal(dailyTask.createdBy, empAId);
    assert.equal(dailyTask.recurringRuleId, dailyRule.ruleId);

    // 2. Employee A forbidden from creating locked rule or assigning to Employee B
    const lockedAttempt = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Locked attempt',
        priority: 'HIGH',
        categoryId: 'cat_general',
        frequency: 'DAILY',
        startDate: '2026-12-10',
        isLocked: true,
      },
    });
    assert.equal(lockedAttempt.status, 403);

    const assignOtherAttempt = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Other employee attempt',
        assignedTo: empBId,
        priority: 'HIGH',
        categoryId: 'cat_general',
        frequency: 'DAILY',
        startDate: '2026-12-10',
      },
    });
    assert.equal(assignOtherAttempt.status, 403);

    // 3. Employee A creates Weekly (multiple weekdays) via /api/tasks
    const weeklyTaskRes = await apiCall('/api/tasks', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Emp A Weekly Recon',
        description: 'Mon/Wed/Fri',
        assignedTo: empBId, // forced back to self on /api/tasks
        categoryId: 'cat_general',
        priority: 'HIGH',
        startDate: '2026-12-10',
        dueDate: '2026-12-10',
        taskType: 'RECURRING',
        frequency: 'WEEKLY',
        weekdays: [1, 3, 5],
      },
    });
    assert.equal(weeklyTaskRes.status, 201);
    const weeklyRule = weeklyTaskRes.json?.rule as RecurringRule;
    assert.equal(weeklyRule.createdBy, empAId);
    assert.equal(weeklyRule.assignedTo, empAId);
    assert.deepEqual(weeklyRule.weekdays, [1, 3, 5]);

    // 4. Employee A creates Monthly weekday pattern (Last Friday)
    const monthlyPatternRes = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Emp A Last Friday Audit',
        priority: 'HIGH',
        categoryId: 'cat_general',
        frequency: 'MONTHLY',
        monthlyMode: 'WEEKDAY_PATTERN',
        monthlyWeekOrdinal: -1,
        monthlyWeekday: 5,
        startDate: '2026-12-01',
      },
    });
    assert.equal(monthlyPatternRes.status, 201);
    const monthlyRule = monthlyPatternRes.json?.rule as RecurringRule;
    assert.equal(monthlyRule.monthlyMode, 'WEEKDAY_PATTERN');
    assert.equal(monthlyRule.monthlyWeekOrdinal, -1);
    assert.equal(monthlyRule.monthlyWeekday, 5);

    // 5. Employee A creates Custom every 2 weeks (Tue & Thu)
    const customWeeksRes = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Emp A Biweekly GST',
        priority: 'MEDIUM',
        categoryId: 'cat_general',
        frequency: 'CUSTOM',
        customUnit: 'WEEKS',
        customInterval: 2,
        weekdays: [2, 4],
        startDate: '2026-12-01',
      },
    });
    assert.equal(customWeeksRes.status, 201);
    const customWeeksRule = customWeeksRes.json?.rule as RecurringRule;
    assert.equal(customWeeksRule.customUnit, 'WEEKS');
    assert.equal(customWeeksRule.customInterval, 2);
    assert.deepEqual(customWeeksRule.weekdays, [2, 4]);

    // 6. Employee A creates Custom every 3 months (weekday pattern)
    const customMonthsRes = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Emp A Quarterly Review',
        priority: 'LOW',
        categoryId: 'cat_general',
        frequency: 'CUSTOM',
        customUnit: 'MONTHS',
        customInterval: 3,
        monthlyMode: 'WEEKDAY_PATTERN',
        monthlyWeekOrdinal: 1,
        monthlyWeekday: 1,
        startDate: '2026-12-01',
      },
    });
    assert.equal(customMonthsRes.status, 201);
    const customMonthsRule = customMonthsRes.json?.rule as RecurringRule;
    assert.equal(customMonthsRule.customUnit, 'MONTHS');
    assert.equal(customMonthsRule.customInterval, 3);

    // 7. Invalid endDate < startDate rejected
    const invalidEnd = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Bad end date',
        priority: 'LOW',
        categoryId: 'cat_general',
        frequency: 'DAILY',
        startDate: '2026-12-15',
        endDate: '2026-12-10',
      },
    });
    assert.equal(invalidEnd.status, 400);
  });

  it('enforces ownership permissions for edit, pause, resume, and cancel across Employee A, Employee B, and Manager', async () => {
    // Manager creates a rule assigned to Employee A
    const mgrRuleRes = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: mgrToken,
      body: {
        title: 'Manager Owned Rule',
        assignedTo: empAId,
        priority: 'URGENT',
        categoryId: 'cat_general',
        frequency: 'DAILY',
        startDate: '2026-12-15',
        isLocked: true,
      },
    });
    assert.equal(mgrRuleRes.status, 201);
    const mgrRule = mgrRuleRes.json?.rule as RecurringRule;
    assert.equal(mgrRule.createdBy, mgrId);

    // Employee A creates their own rule
    const empARuleRes = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Emp A Own Rule',
        priority: 'MEDIUM',
        categoryId: 'cat_general',
        frequency: 'DAILY',
        startDate: '2026-12-15',
      },
    });
    assert.equal(empARuleRes.status, 201);
    const empARule = empARuleRes.json?.rule as RecurringRule;

    // Employee A can view both (assigned & own) with accurate canEdit flags
    const empAList = await apiCall('/api/recurring-rules', { token: empAToken });
    assert.equal(empAList.status, 200);
    const empARules = empAList.json?.rules as Array<RecurringRule & { canEdit: boolean }>;
    const mgrRow = empARules.find((r) => r.ruleId === mgrRule.ruleId);
    const ownRow = empARules.find((r) => r.ruleId === empARule.ruleId);
    assert.equal(mgrRow?.canEdit, false);
    assert.equal(ownRow?.canEdit, true);

    // Employee A CANNOT edit, pause, or cancel Manager's rule
    assert.equal(
      (await apiCall(`/api/recurring-rules/${mgrRule.ruleId}`, {
        method: 'PATCH',
        token: empAToken,
        body: { title: 'Tampered' },
      })).status,
      403
    );
    assert.equal(
      (await apiCall(`/api/recurring-rules/${mgrRule.ruleId}`, {
        method: 'DELETE',
        token: empAToken,
      })).status,
      403
    );

    // Employee B CANNOT edit, pause, or cancel Employee A's rule
    assert.equal(
      (await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
        method: 'PATCH',
        token: empBToken,
        body: { isActive: false },
      })).status,
      403
    );
    assert.equal(
      (await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
        method: 'DELETE',
        token: empBToken,
      })).status,
      403
    );

    // Employee A CANNOT reassign or lock their own rule
    assert.equal(
      (await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
        method: 'PATCH',
        token: empAToken,
        body: { assignedTo: empBId },
      })).status,
      403
    );
    assert.equal(
      (await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
        method: 'PATCH',
        token: empAToken,
        body: { isLocked: true },
      })).status,
      403
    );

    // Employee A CAN edit, pause, and resume their own rule without duplicating instances
    const beforeCount = (await readDb()).taskInstances.filter(
      (i) => i.recurringRuleId === empARule.ruleId
    ).length;

    const editOwn = await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { title: 'Emp A Own Rule (Edited)', priority: 'HIGH', createdBy: empBId },
    });
    assert.equal(editOwn.status, 200);
    assert.equal((editOwn.json?.rule as RecurringRule).createdBy, empAId);

    const afterEditCount = (await readDb()).taskInstances.filter(
      (i) => i.recurringRuleId === empARule.ruleId
    ).length;
    assert.equal(afterEditCount, beforeCount);

    const pauseOwn = await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { status: 'PAUSED', isActive: false },
    });
    assert.equal(pauseOwn.status, 200);
    assert.equal((pauseOwn.json?.rule as RecurringRule).status, 'PAUSED');
    assert.equal((pauseOwn.json?.rule as RecurringRule).isActive, false);

    // Completing task while paused does NOT spawn next occurrence
    const openEmpATask = (await readDb()).tasks.find(
      (t) => t.recurringRuleId === empARule.ruleId && t.status !== 'COMPLETED'
    )!;
    const completePaused = await apiCall(`/api/tasks/${openEmpATask.taskId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { status: 'COMPLETED' },
    });
    assert.equal(completePaused.status, 200);
    assert.equal(completePaused.json?.nextRecurringTask, null);

    // Rollover while paused spawns 0 instances for this rule
    await mutateDb((db) => runRecurrenceRollover(db, '2026-12-20'));
    assert.equal(
      (await readDb()).taskInstances.filter(
        (i) => i.recurringRuleId === empARule.ruleId && i.status !== 'COMPLETED'
      ).length,
      0
    );

    // Manager CAN edit, resume, and cancel Employee A's rule while preserving createdBy = empAId
    const mgrEdit = await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
      method: 'PATCH',
      token: mgrToken,
      body: { title: 'Manager Adjusted Emp A Rule', status: 'ACTIVE', isActive: true },
    });
    assert.equal(mgrEdit.status, 200);
    assert.equal((mgrEdit.json?.rule as RecurringRule).createdBy, empAId);
    assert.equal((mgrEdit.json?.rule as RecurringRule).status, 'ACTIVE');

    // Repeated rollover generates at most 1 open instance (duplicate prevention)
    await mutateDb((db) => runRecurrenceRollover(db, '2026-12-20'));
    await mutateDb((db) => runRecurrenceRollover(db, '2026-12-20'));
    assert.equal(
      (await readDb()).taskInstances.filter(
        (i) => i.recurringRuleId === empARule.ruleId && i.status !== 'COMPLETED'
      ).length,
      1
    );

    // Employee A cancels their own rule -> status = CANCELLED, isActive = false
    const cancelRes = await apiCall(`/api/recurring-rules/${empARule.ruleId}`, {
      method: 'DELETE',
      token: empAToken,
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((cancelRes.json?.rule as RecurringRule).status, 'CANCELLED');
    assert.equal((cancelRes.json?.rule as RecurringRule).isActive, false);
  });

  it('preserves both legacy and extended recurring rules in backup export and preview', async () => {
    const exportRes = await apiCall('/api/backup/export', { token: mgrToken });
    assert.equal(exportRes.status, 200);
    const exportedRules = (
      (exportRes.json?.data as Record<string, unknown>)?.recurringRules as RecurringRule[]
    );
    assert.ok(exportedRules.some((r) => r.monthlyMode === 'WEEKDAY_PATTERN'));
    assert.ok(exportedRules.some((r) => r.customUnit === 'WEEKS' && r.customInterval === 2));
    assert.ok(exportedRules.some((r) => r.status === 'CANCELLED'));

    const previewRes = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: mgrToken,
      body: {
        filename: 'extended-recurring-backup.json',
        backup: exportRes.json,
        byteSize: JSON.stringify(exportRes.json).length,
      },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.json?.valid, true);
  });

  it('refuses to silently drop extended recurrence fields on an un-migrated 18-column PostgreSQL table', async () => {
    const legacyClient: PgPoolLike = {
      async connect(): Promise<PgPoolClient> {
        return {
          query: this.query,
          release() {},
        };
      },
      async end() {},
      async query<R = Record<string, unknown>>(text: string): Promise<PgQueryResult<R>> {
        if (text.toUpperCase().includes('INFORMATION_SCHEMA.COLUMNS')) {
          return {
            rows: [
              'rule_id',
              'workspace_id',
              'title',
              'description',
              'assigned_to',
              'created_by',
              'frequency',
              'weekdays',
              'monthly_day',
              'custom_interval_days',
              'start_date',
              'end_date',
              'priority',
              'category_id',
              'is_locked',
              'is_active',
              'created_at',
              'updated_at',
            ].map((column_name) => ({ column_name } as unknown as R)),
            rowCount: 18,
          };
        }
        return { rows: [], rowCount: 1 };
      },
    };

    // Standard Daily rule succeeds on legacy 18-column table
    await upsertDocumentWithClient(legacyClient, 'recurringRules', 'rul_legacy_ok', {
      workspaceId: 'workhub_default',
      title: 'Legacy Daily',
      description: '',
      assignedTo: 'usr_a',
      createdBy: 'usr_a',
      frequency: 'DAILY',
      weekdays: [],
      startDate: '2026-12-10',
      priority: 'MEDIUM',
      categoryId: 'cat_general',
      isLocked: false,
      isActive: true,
    });

    // Monthly weekday pattern MUST throw DatabaseConfigurationError on un-migrated table
    await assert.rejects(
      () =>
        upsertDocumentWithClient(legacyClient, 'recurringRules', 'rul_ext_needed', {
          workspaceId: 'workhub_default',
          title: 'Extended Monthly Pattern',
          description: '',
          assignedTo: 'usr_a',
          createdBy: 'usr_a',
          frequency: 'MONTHLY',
          monthlyMode: 'WEEKDAY_PATTERN',
          monthlyWeekOrdinal: -1,
          monthlyWeekday: 5,
          weekdays: [],
          startDate: '2026-12-10',
          priority: 'HIGH',
          categoryId: 'cat_general',
          isLocked: false,
          isActive: true,
        }),
      (err) =>
        err instanceof DatabaseConfigurationError &&
        err.message.includes('002_extended_recurrence.sql')
    );
  });
});
