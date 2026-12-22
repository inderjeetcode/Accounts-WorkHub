import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/app.ts';
import {
  createInMemoryFirestoreDriver,
  mutateDb,
  setStoreDriverForTests,
} from '../server/store.ts';
import {
  buildTaskDeadlineReminders,
  computeDeadlineFromDuration,
  computeTaskDeadlineMetrics,
  localDateTimeToISO,
} from '../server/taskTimeline.ts';
import type { TaskItem } from '../src/types/workhub.ts';

function makeTask(overrides: Partial<TaskItem>): TaskItem {
  return {
    taskId: 'tsk_tl_1',
    title: 'Reconcile Vendors',
    description: '',
    assignedTo: 'usr_a',
    createdBy: 'usr_mgr',
    priority: 'HIGH',
    status: 'TO_DO',
    categoryId: 'cat_general',
    startDate: '2025-05-08',
    dueDate: '2025-05-10',
    originalDueDate: '2025-05-10',
    isRecurring: false,
    frequency: 'ONE_TIME',
    isLocked: false,
    carriedForwardCount: 0,
    createdAt: '2025-05-08T04:30:00.000Z',
    updatedAt: '2025-05-08T04:30:00.000Z',
    ...overrides,
  };
}

describe('Task Timeline & Deadline Math (Asia/Kolkata)', () => {
  it('converts local IST date+time accurately to UTC ISO', () => {
    const iso = localDateTimeToISO('2025-05-10', '18:00', 'Asia/Kolkata');
    assert.equal(iso, '2025-05-10T12:30:00.000Z');
  });

  it('computes deadlines from duration units accurately', () => {
    const d3 = computeDeadlineFromDuration({
      startDate: '2025-05-10',
      startTime: '10:00',
      durationValue: 3,
      durationUnit: 'DAYS',
      tz: 'Asia/Kolkata',
    });
    assert.equal(d3, '2025-05-13T04:30:00.000Z');
    const h4 = computeDeadlineFromDuration({
      startDate: '2025-05-10',
      startTime: '10:00',
      durationValue: 4,
      durationUnit: 'HOURS',
      tz: 'Asia/Kolkata',
    });
    assert.equal(h4, '2025-05-10T08:30:00.000Z');
  });

  it('classifies DUE_TODAY, DUE_SOON, OVERDUE, COMPLETED_ON_TIME, COMPLETED_LATE, and legacy no-deadline tasks', () => {
    const tz = 'Asia/Kolkata';

    const dueToday = computeTaskDeadlineMetrics(
      makeTask({ currentDeadlineAt: localDateTimeToISO('2025-05-10', '18:00', tz) }),
      { now: new Date('2025-05-10T08:00:00.000Z'), tz }
    );
    assert.equal(dueToday.deadlineStatus, 'DUE_TODAY');
    assert.ok((dueToday.remainingMs ?? 0) > 0);

    const dueSoon = computeTaskDeadlineMetrics(
      makeTask({ dueDate: '2025-05-11', currentDeadlineAt: localDateTimeToISO('2025-05-11', '18:00', tz) }),
      { now: new Date('2025-05-10T08:00:00.000Z'), tz }
    );
    assert.equal(dueSoon.deadlineStatus, 'DUE_SOON');

    const overdue = computeTaskDeadlineMetrics(
      makeTask({ dueDate: '2025-05-09', currentDeadlineAt: localDateTimeToISO('2025-05-09', '18:00', tz) }),
      { now: new Date('2025-05-10T08:00:00.000Z'), tz }
    );
    assert.equal(overdue.deadlineStatus, 'OVERDUE');
    assert.ok((overdue.delayMs ?? 0) > 0);

    const onTime = computeTaskDeadlineMetrics(
      makeTask({
        status: 'COMPLETED',
        currentDeadlineAt: '2025-05-10T12:30:00.000Z',
        completedAt: '2025-05-10T10:00:00.000Z',
      }),
      { now: new Date('2025-05-11T00:00:00.000Z'), tz }
    );
    assert.equal(onTime.deadlineStatus, 'COMPLETED_ON_TIME');

    const late = computeTaskDeadlineMetrics(
      makeTask({
        status: 'COMPLETED',
        currentDeadlineAt: '2025-05-10T12:30:00.000Z',
        completedAt: '2025-05-10T14:30:00.000Z',
      }),
      { now: new Date('2025-05-11T00:00:00.000Z'), tz }
    );
    assert.equal(late.deadlineStatus, 'COMPLETED_LATE');
    assert.equal(late.delayMs, 2 * 60 * 60 * 1000);

    const noDeadline = computeTaskDeadlineMetrics(
      makeTask({ dueDate: '', originalDueDate: '', currentDeadlineAt: undefined, originalDeadlineAt: undefined }),
      { now: new Date('2025-05-10T08:00:00.000Z'), tz }
    );
    assert.equal(noDeadline.deadlineStatus, 'NOT_STARTED');
    assert.equal(noDeadline.currentDeadlineAt, null);
  });

  it('deduplicates task deadline reminders on repeated invocations', () => {
    const tz = 'Asia/Kolkata';
    const tasks = [
      makeTask({
        taskId: 'tsk_due',
        dueDate: '2025-05-10',
        currentDeadlineAt: localDateTimeToISO('2025-05-10', '18:00', tz),
      }),
    ];
    let seq = 0;
    const now = new Date('2025-05-10T08:00:00.000Z');
    const first = buildTaskDeadlineReminders({
      tasks,
      existingNotifications: [],
      tz,
      now,
      createId: () => `n_${++seq}`,
    });
    // Expect TASK_DUE_TODAY + TASK_UNSTARTED_WARNING (since TO_DO, not started, within 24h)
    assert.deepEqual(
      first.map((n) => n.type).sort(),
      ['TASK_DUE_TODAY', 'TASK_UNSTARTED_WARNING']
    );
    const second = buildTaskDeadlineReminders({
      tasks,
      existingNotifications: first,
      tz,
      now,
      createId: () => `n_${++seq}`,
    });
    assert.equal(second.length, 0);
  });
});

describe('Task Timeline & Deadline Extensions API', () => {
  let server: http.Server;
  let baseUrl = '';
  let mgrToken = '';
  let empAToken = '';
  let empAId = '';
  let empBToken = '';

  async function apiCall(route: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
    const res = await fetch(`${baseUrl}${route}`, {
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

    const mgrSetup = await apiCall('/api/auth/setup-manager', {
      method: 'POST',
      body: { fullName: 'Manager One', username: 'manager', password: 'Password123!' },
    });
    mgrToken = String(mgrSetup.json?.token);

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
    empAId = String((empACreate.json?.employee as Record<string, unknown>)?.userId);

    await apiCall('/api/employees', {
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

    const loginA = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'empa', password: 'Password123!' },
    });
    empAToken = String(loginA.json?.token);

    const loginB = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'empb', password: 'Password123!' },
    });
    empBToken = String(loginB.json?.token);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('preserves direct deadline & estimated duration, enforces idempotent Start Work, and blocks employee tampering', async () => {
    const createRes = await apiCall('/api/tasks', {
      method: 'POST',
      token: mgrToken,
      body: {
        title: 'Audit Bank Ledger',
        description: 'Check entries',
        assignedTo: empAId,
        priority: 'HIGH',
        categoryId: 'cat_general',
        dueDate: '2025-06-10',
        deadlineTime: '17:30',
        estimatedDurationValue: 3,
        estimatedDurationUnit: 'DAYS',
      },
    });
    assert.equal(createRes.status, 201);
    const task = createRes.json?.task as Record<string, unknown>;
    const taskId = String(task.taskId);
    assert.equal((task.timeline as Record<string, unknown>)?.estimatedDurationLabel, '3 days');
    assert.equal(task.originalDeadlineAt, '2025-06-10T12:00:00.000Z');
    assert.equal(task.currentDeadlineAt, '2025-06-10T12:00:00.000Z');

    // Idempotent Start Work
    const start1 = await apiCall(`/api/tasks/${taskId}/start-work`, { method: 'POST', token: empAToken });
    assert.equal(start1.status, 200);
    assert.equal(start1.json?.alreadyStarted, false);
    const firstStartAt = String((start1.json?.task as Record<string, unknown>).actualStartAt);
    assert.ok(firstStartAt);

    const start2 = await apiCall(`/api/tasks/${taskId}/start-work`, { method: 'POST', token: empAToken });
    assert.equal(start2.status, 200);
    assert.equal(start2.json?.alreadyStarted, true);
    assert.equal((start2.json?.task as Record<string, unknown>).actualStartAt, firstStartAt);

    // Employee tampering with protected timeline fields is blocked
    const tamper = await apiCall(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { originalDeadlineAt: '2029-01-01T00:00:00.000Z' },
    });
    assert.equal(tamper.status, 403);
  });

  it('handles extension request duplicate block (409), approval preserving original deadline, and manager direct extension', async () => {
    const createRes = await apiCall('/api/tasks', {
      method: 'POST',
      token: mgrToken,
      body: {
        title: 'Quarterly Balance Sheet',
        description: 'Finalize BS',
        assignedTo: empAId,
        priority: 'URGENT',
        categoryId: 'cat_general',
        dueDate: '2025-06-15',
        deadlineTime: '18:00',
      },
    });
    assert.equal(createRes.status, 201);
    const taskId = String((createRes.json?.task as Record<string, unknown>).taskId);
    const originalDeadlineAt = String((createRes.json?.task as Record<string, unknown>).originalDeadlineAt);

    // Employee B cannot request extension on Employee A's task
    const otherReq = await apiCall(`/api/tasks/${taskId}/extension-requests`, {
      method: 'POST',
      token: empBToken,
      body: {
        requestedDeadlineDate: '2025-06-18',
        requestedDeadlineTime: '18:00',
        reason: 'Unauthorized attempt',
      },
    });
    assert.equal(otherReq.status, 403);

    // Employee A requests extension
    const req1 = await apiCall(`/api/tasks/${taskId}/extension-requests`, {
      method: 'POST',
      token: empAToken,
      body: {
        requestedDeadlineDate: '2025-06-18',
        requestedDeadlineTime: '18:00',
        reason: 'Waiting for bank confirmation letter',
      },
    });
    assert.equal(req1.status, 201);
    const extReqId = String((req1.json?.extensionRequest as Record<string, unknown>).requestId);

    // Duplicate pending request blocked with 409
    const dupReq = await apiCall(`/api/tasks/${taskId}/extension-requests`, {
      method: 'POST',
      token: empAToken,
      body: {
        requestedDeadlineDate: '2025-06-20',
        requestedDeadlineTime: '18:00',
        reason: 'Duplicate pending request',
      },
    });
    assert.equal(dupReq.status, 409);

    // Employee cannot approve their own request
    const empApprove = await apiCall(`/api/deadline-extensions/${extReqId}/review`, {
      method: 'POST',
      token: empAToken,
      body: { decision: 'APPROVE' },
    });
    assert.equal(empApprove.status, 403);

    // Manager approves -> updates currentDeadlineAt while keeping originalDeadlineAt permanent
    const mgrApprove = await apiCall(`/api/deadline-extensions/${extReqId}/review`, {
      method: 'POST',
      token: mgrToken,
      body: { decision: 'APPROVE', comment: 'Approved pending letter' },
    });
    assert.equal(mgrApprove.status, 200);

    // Manager direct extension requires reason
    const badDirect = await apiCall(`/api/tasks/${taskId}/extend-deadline`, {
      method: 'POST',
      token: mgrToken,
      body: { newDeadlineDate: '2025-06-21', newDeadlineTime: '18:00', reason: '' },
    });
    assert.equal(badDirect.status, 400);

    const direct = await apiCall(`/api/tasks/${taskId}/extend-deadline`, {
      method: 'POST',
      token: mgrToken,
      body: {
        newDeadlineDate: '2025-06-21',
        newDeadlineTime: '18:00',
        reason: 'Auditor requested extra schedules',
      },
    });
    assert.equal(direct.status, 200);

    const details = await apiCall(`/api/tasks/${taskId}/details`, { token: mgrToken });
    assert.equal(details.status, 200);
    const detailTask = details.json?.task as Record<string, unknown>;
    assert.equal(detailTask.originalDeadlineAt, originalDeadlineAt); // PERMANENT!
    assert.equal(detailTask.currentDeadlineAt, '2025-06-21T12:30:00.000Z');
    const history = details.json?.extensionRequests as unknown[];
    assert.equal(history.length, 2);
  });

  it('keeps legacy tasks created without timeline columns readable and functional', async () => {
    await mutateDb((db) => {
      db.tasks.push(
        makeTask({
          taskId: 'tsk_legacy_01',
          title: 'Legacy Pre-Upgrade Task',
          assignedTo: empAId,
          dueDate: '2025-05-01',
          originalDueDate: '2025-05-01',
          originalDeadlineAt: undefined,
          currentDeadlineAt: undefined,
          actualStartAt: undefined,
        })
      );
    });
    const res = await apiCall('/api/tasks/tsk_legacy_01/details', { token: empAToken });
    assert.equal(res.status, 200);
    const t = res.json?.task as Record<string, unknown>;
    assert.equal(t.taskId, 'tsk_legacy_01');
    assert.ok(t.deadlineStatus);
  });
});
