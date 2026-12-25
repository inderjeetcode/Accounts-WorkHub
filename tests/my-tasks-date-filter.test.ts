import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterTasksForQuery } from '../server/mis.ts';
import {
  type AppliedDateFilter,
  WORKHUB_TIMEZONE,
  computeTaskSummaryCounts,
  deduplicateTasks,
  filterTasksByDateRange,
  formatAppliedDateLabel,
  getTaskDateForBasis,
  resolveQuickPresetRange,
  validateDateRangeInput,
} from '../src/lib/taskDateFilter.ts';
import type { TaskView } from '../src/types/workhub.ts';

function makeTaskView(overrides: Partial<TaskView>): TaskView {
  return {
    taskId: 'tsk_1',
    title: 'Sample Task',
    description: '',
    assignedTo: 'usr_emp1',
    assignedToName: 'Alice',
    createdBy: 'usr_mgr',
    createdByName: 'Manager',
    categoryId: 'cat_gst',
    categoryName: 'GST',
    categoryColor: '#6652ED',
    departmentId: 'dept_accounts',
    departmentName: 'Accounts',
    priority: 'MEDIUM',
    status: 'TO_DO',
    isRecurring: false,
    frequency: 'ONE_TIME',
    isLocked: false,
    startDate: '2026-12-20',
    dueDate: '2026-12-24',
    originalDueDate: '2026-12-24',
    carriedForwardCount: 0,
    isOverdue: false,
    isCarriedForward: false,
    commentsCount: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('My Tasks Date Range Filter (Asia/Kolkata)', () => {
  it('resolves Today, Yesterday, This Week (Mon–Sun), and This Month presets in Asia/Kolkata', () => {
    // 2026-12-24T19:00:00.000Z is 2026-12-25 00:30 IST (Friday)
    const istDec25 = new Date('2026-12-24T19:00:00.000Z');
    assert.deepEqual(resolveQuickPresetRange('today', WORKHUB_TIMEZONE, istDec25), {
      fromDate: '2026-12-25',
      toDate: '2026-12-25',
    });
    assert.deepEqual(resolveQuickPresetRange('yesterday', WORKHUB_TIMEZONE, istDec25), {
      fromDate: '2026-12-24',
      toDate: '2026-12-24',
    });
    // Mon 2026-12-21 to Sun 2026-12-27
    assert.deepEqual(resolveQuickPresetRange('this_week', WORKHUB_TIMEZONE, istDec25), {
      fromDate: '2026-12-21',
      toDate: '2026-12-27',
    });
    assert.deepEqual(resolveQuickPresetRange('this_month', WORKHUB_TIMEZONE, istDec25), {
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
    });

    // Sunday edge case: 2026-12-27 12:00 IST belongs to week Mon 2026-12-21 .. Sun 2026-12-27
    const istSunday = new Date('2026-12-27T06:30:00.000Z');
    assert.deepEqual(resolveQuickPresetRange('this_week', WORKHUB_TIMEZONE, istSunday), {
      fromDate: '2026-12-21',
      toDate: '2026-12-27',
    });

    // Leap-year February (2024) vs non-leap February (2026)
    assert.deepEqual(resolveQuickPresetRange('this_month', WORKHUB_TIMEZONE, new Date('2024-02-10T06:00:00.000Z')), {
      fromDate: '2024-02-01',
      toDate: '2024-02-29',
    });
    assert.deepEqual(resolveQuickPresetRange('this_month', WORKHUB_TIMEZONE, new Date('2026-02-10T06:00:00.000Z')), {
      fromDate: '2026-02-01',
      toDate: '2026-02-28',
    });
  });

  it('supports single-date and inclusive custom date-range filtering without using createdAt', () => {
    const tasks = [
      makeTaskView({ taskId: 'before', dueDate: '2026-12-19', createdAt: '2026-12-21T06:00:00.000Z' }),
      makeTaskView({ taskId: 'start_edge', dueDate: '2026-12-20', createdAt: '2026-10-01T00:00:00.000Z' }),
      makeTaskView({ taskId: 'mid', dueDate: '2026-12-21', createdAt: '2026-09-01T00:00:00.000Z' }),
      makeTaskView({ taskId: 'end_edge', dueDate: '2026-12-22', createdAt: '2026-08-01T00:00:00.000Z' }),
      makeTaskView({ taskId: 'after', dueDate: '2026-12-23', createdAt: '2026-12-21T06:00:00.000Z' }),
    ];

    // Single-day filter (From === To)
    const singleDay: AppliedDateFilter = {
      fromDate: '2026-12-21',
      toDate: '2026-12-21',
      basis: 'task_date',
      preset: 'custom',
    };
    assert.deepEqual(
      filterTasksByDateRange(tasks, singleDay).map((t) => t.taskId),
      ['mid']
    );
    assert.equal(formatAppliedDateLabel(singleDay), '21 Dec 2026');

    // Inclusive custom range: 2026-12-20 through 2026-12-22 includes both edges
    const range: AppliedDateFilter = {
      fromDate: '2026-12-20',
      toDate: '2026-12-22',
      basis: 'task_date',
      preset: 'custom',
    };
    assert.deepEqual(
      filterTasksByDateRange(tasks, range).map((t) => t.taskId),
      ['start_edge', 'mid', 'end_edge']
    );

    // Clearing filter returns all tasks
    assert.equal(filterTasksByDateRange(tasks, null).length, 5);
  });

  it('keeps Task Date, Start Date, and Deadline strictly separate and respects Asia/Kolkata boundaries', () => {
    const t = makeTaskView({
      taskId: 'multi',
      createdAt: '2026-12-01T00:00:00.000Z',
      startDate: '2026-12-15',
      dueDate: '2026-12-23',
      // 2026-12-23T18:45:00.000Z is 2026-12-24 00:15 IST!
      currentDeadlineAt: '2026-12-23T18:45:00.000Z',
    });

    assert.equal(getTaskDateForBasis(t, 'task_date', WORKHUB_TIMEZONE), '2026-12-23');
    assert.equal(getTaskDateForBasis(t, 'start_date', WORKHUB_TIMEZONE), '2026-12-15');
    assert.equal(getTaskDateForBasis(t, 'deadline', WORKHUB_TIMEZONE), '2026-12-24');

    // 2026-12-23T18:20:00.000Z is 2026-12-23 23:50 IST (still Dec 23 in IST)
    const lateNightIST = makeTaskView({
      taskId: 'ist_prev',
      dueDate: '2026-12-24',
      currentDeadlineAt: '2026-12-23T18:20:00.000Z',
    });
    assert.equal(getTaskDateForBasis(lateNightIST, 'deadline', WORKHUB_TIMEZONE), '2026-12-23');

    // Task with no schedule date never falls back to createdAt
    const undated = makeTaskView({
      taskId: 'undated',
      dueDate: '',
      originalDueDate: '',
      startDate: '',
      createdAt: '2026-12-24T06:00:00.000Z',
    });
    assert.equal(getTaskDateForBasis(undated, 'task_date', WORKHUB_TIMEZONE), null);
    assert.equal(getTaskDateForBasis(undated, 'start_date', WORKHUB_TIMEZONE), null);
    assert.equal(getTaskDateForBasis(undated, 'deadline', WORKHUB_TIMEZONE), null);
  });

  it('validates invalid date ranges and malformed calendar dates', () => {
    assert.ok(validateDateRangeInput('2026-12-25', '2026-12-20'));
    assert.ok(validateDateRangeInput('2026-02-30', '2026-03-01'));
    assert.equal(validateDateRangeInput('2026-12-20', '2026-12-20'), null);
    assert.equal(validateDateRangeInput('2026-12-20', ''), null);
    assert.equal(validateDateRangeInput('', '2026-12-25'), null);

    // Inverted range returns empty list safely
    const out = filterTasksByDateRange([makeTaskView({ dueDate: '2026-12-22' })], {
      fromDate: '2026-12-25',
      toDate: '2026-12-20',
      basis: 'task_date',
      preset: 'custom',
    });
    assert.equal(out.length, 0);
  });

  it('filters recurring (Daily/Weekly/Monthly/Custom) and one-time tasks without duplicate instances', () => {
    const tasks = [
      makeTaskView({ taskId: 'r_daily', instanceId: 'inst_d1', isRecurring: true, frequency: 'DAILY', dueDate: '2026-12-24' }),
      // Duplicate recurring instance row with identical instanceId
      makeTaskView({ taskId: 'r_daily_dup', instanceId: 'inst_d1', isRecurring: true, frequency: 'DAILY', dueDate: '2026-12-24' }),
      makeTaskView({ taskId: 'r_weekly', instanceId: 'inst_w1', isRecurring: true, frequency: 'WEEKLY', dueDate: '2026-12-25' }),
      makeTaskView({ taskId: 'r_monthly', instanceId: 'inst_m1', isRecurring: true, frequency: 'MONTHLY', dueDate: '2026-12-31' }),
      makeTaskView({ taskId: 'r_custom', instanceId: 'inst_c1', isRecurring: true, frequency: 'CUSTOM', dueDate: '2026-12-26' }),
      makeTaskView({ taskId: 'ot_1', isRecurring: false, frequency: 'ONE_TIME', dueDate: '2026-12-24' }),
    ];

    assert.equal(deduplicateTasks(tasks).length, 5);

    const weekFilter: AppliedDateFilter = {
      fromDate: '2026-12-21',
      toDate: '2026-12-27',
      basis: 'task_date',
      preset: 'this_week',
    };
    const matched = filterTasksByDateRange(tasks, weekFilter);
    assert.deepEqual(
      matched.map((t) => t.taskId),
      ['r_daily', 'r_weekly', 'r_custom', 'ot_1']
    );
  });

  it('computes accurate Total, Pending, Completed, and Overdue counts and combines with existing filters', () => {
    const tasks = [
      makeTaskView({ taskId: 't1', status: 'TO_DO', isOverdue: false, priority: 'HIGH', categoryId: 'cat_gst', dueDate: '2026-12-24' }),
      makeTaskView({ taskId: 't2', status: 'IN_PROGRESS', isOverdue: true, priority: 'HIGH', categoryId: 'cat_gst', dueDate: '2026-12-22' }),
      makeTaskView({ taskId: 't3', status: 'TO_DO', isOverdue: true, priority: 'URGENT', categoryId: 'cat_tds', dueDate: '2026-12-21' }),
      // Completed tasks never count as overdue even if flag were stale
      makeTaskView({ taskId: 't4', status: 'COMPLETED', isOverdue: true, priority: 'HIGH', categoryId: 'cat_gst', dueDate: '2026-12-23' }),
      // Outside range
      makeTaskView({ taskId: 't5', status: 'TO_DO', isOverdue: false, priority: 'HIGH', categoryId: 'cat_gst', dueDate: '2026-12-30' }),
    ];

    const range: AppliedDateFilter = {
      fromDate: '2026-12-21',
      toDate: '2026-12-24',
      basis: 'task_date',
      preset: 'custom',
    };

    const counts = computeTaskSummaryCounts(filterTasksByDateRange(tasks, range));
    assert.deepEqual(counts, {
      total: 4,
      pending: 3,
      toDo: 2,
      inProgress: 1,
      completed: 1,
      overdue: 2,
    });

    // Combine with existing priority & category filters
    const queryFiltered = filterTasksForQuery(tasks, {
      priority: 'HIGH',
      categoryId: 'cat_gst',
      tz: WORKHUB_TIMEZONE,
    });
    const combined = filterTasksByDateRange(queryFiltered, range);
    assert.deepEqual(combined.map((t) => t.taskId), ['t1', 't2', 't4']);
    assert.deepEqual(computeTaskSummaryCounts(combined), {
      total: 3,
      pending: 2,
      toDo: 1,
      inProgress: 1,
      completed: 1,
      overdue: 1,
    });
  });

  it('handles empty filter results cleanly', () => {
    const tasks = [makeTaskView({ taskId: 'only', dueDate: '2026-12-24' })];
    const empty = filterTasksByDateRange(tasks, {
      fromDate: '2026-12-01',
      toDate: '2026-12-05',
      basis: 'task_date',
      preset: 'custom',
    });
    assert.equal(empty.length, 0);
    assert.deepEqual(computeTaskSummaryCounts(empty), {
      total: 0,
      pending: 0,
      toDo: 0,
      inProgress: 0,
      completed: 0,
      overdue: 0,
    });
  });
});
