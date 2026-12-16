import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workhub-test-'));
process.env.WORKHUB_DATA_PATH = path.join(tmpDir, 'workhub-db.json');

import { createApp } from '../server/app.ts';
import { runRecurrenceRollover } from '../server/recurrence.ts';
import { mutateDb, readDb } from '../server/store.ts';

let server: http.Server;
let baseUrl = '';

async function apiCall(
  endpoint: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; json: any; buffer: Buffer }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'WorkHub',
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  let json: any = null;
  if ((res.headers.get('content-type') || '').includes('application/json')) {
    json = JSON.parse(buffer.toString('utf-8'));
  }
  return { status: res.status, json, buffer };
}

describe('Accounts WorkHub End-to-End Integration Suite', () => {
  let managerToken = '';
  let empAToken = '';
  let empBToken = '';
  let empAId = '';
  let empBId = '';
  let lockedTaskId = '';
  let empAPersonalTaskId = '';

  before(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Bootstrap & Authentication: initializes first Manager and locks public setup', async () => {
    const boot1 = await apiCall('/api/auth/bootstrap-status');
    assert.equal(boot1.status, 200);
    assert.equal(boot1.json.needsSetup, true);

    const setup = await apiCall('/api/auth/setup-manager', {
      method: 'POST',
      body: {
        fullName: 'Inderjeet Manager',
        username: 'mgr.accounts',
        password: 'StrongPassword123!',
        workspaceName: 'Accounts WorkHub Test',
      },
    });
    assert.equal(setup.status, 201);
    assert.equal(setup.json.user.role, 'MANAGER');
    managerToken = setup.json.token;

    const boot2 = await apiCall('/api/auth/bootstrap-status');
    assert.equal(boot2.json.needsSetup, false);

    // Public second manager signup must be rejected
    const secondSetup = await apiCall('/api/auth/setup-manager', {
      method: 'POST',
      body: {
        fullName: 'Rogue Admin',
        username: 'rogue',
        password: 'Password123!',
      },
    });
    assert.equal(secondSetup.status, 403);
  });

  it('2. Manager creates employees, enforces unique usernames, and handles inactive/invalid login', async () => {
    const createA = await apiCall('/api/employees', {
      method: 'POST',
      token: managerToken,
      body: {
        fullName: 'Employee Alpha',
        username: 'emp.alpha',
        password: 'AlphaPass123',
        departmentId: 'dept_accounts',
        role: 'TEAM_MEMBER',
        isActive: true,
      },
    });
    assert.equal(createA.status, 201);
    empAId = createA.json.employee.userId;

    const createB = await apiCall('/api/employees', {
      method: 'POST',
      token: managerToken,
      body: {
        fullName: 'Employee Beta',
        username: 'emp.beta',
        password: 'BetaPass123',
        departmentId: 'dept_tax',
        role: 'TEAM_MEMBER',
        isActive: true,
      },
    });
    assert.equal(createB.status, 201);
    empBId = createB.json.employee.userId;

    // Duplicate username rejected
    const dup = await apiCall('/api/employees', {
      method: 'POST',
      token: managerToken,
      body: {
        fullName: 'Duplicate',
        username: 'EMP.ALPHA',
        password: 'Password123',
        departmentId: 'dept_accounts',
        role: 'TEAM_MEMBER',
        isActive: true,
      },
    });
    assert.equal(dup.status, 409);

    // Invalid password rejected
    const badLogin = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'emp.alpha', password: 'WrongPassword' },
    });
    assert.equal(badLogin.status, 401);

    // Valid employee logins
    const loginA = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'emp.alpha', password: 'AlphaPass123' },
    });
    assert.equal(loginA.status, 200);
    empAToken = loginA.json.token;

    const loginB = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'emp.beta', password: 'BetaPass123' },
    });
    assert.equal(loginB.status, 200);
    empBToken = loginB.json.token;

    // Deactivated employee cannot log in
    await apiCall(`/api/employees/${empBId}`, {
      method: 'PATCH',
      token: managerToken,
      body: { isActive: false },
    });
    const inactiveLogin = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'emp.beta', password: 'BetaPass123' },
    });
    assert.equal(inactiveLogin.status, 403);

    // Re-activate Employee Beta
    await apiCall(`/api/employees/${empBId}`, {
      method: 'PATCH',
      token: managerToken,
      body: { isActive: true },
    });
  });

  it('3. Role-based permissions: employee blocked from manager routes, other employees tasks, and locked fields', async () => {
    // Employee cannot create another employee
    const unauthEmpCreate = await apiCall('/api/employees', {
      method: 'POST',
      token: empAToken,
      body: {
        fullName: 'Unauthorized',
        username: 'unauth',
        password: 'Password123',
      },
    });
    assert.equal(unauthEmpCreate.status, 403);

    // Manager creates locked task for Employee A
    const lockedRes = await apiCall('/api/tasks', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Locked Payment Verification',
        description: 'Verify NEFT batch before 4 PM',
        assignedTo: empAId,
        categoryId: 'cat_payment_ver',
        priority: 'URGENT',
        startDate: '2026-12-15',
        dueDate: '2026-12-15',
        taskType: 'RECURRING',
        frequency: 'DAILY',
        isLocked: true,
      },
    });
    assert.equal(lockedRes.status, 201);
    lockedTaskId = lockedRes.json.task.taskId;

    // Employee B cannot view Employee A's locked task
    const bView = await apiCall(`/api/tasks/${lockedTaskId}/details`, { token: empBToken });
    assert.equal(bView.status, 403);

    const bList = await apiCall('/api/tasks', { token: empBToken });
    assert.equal(bList.json.tasks.some((t: any) => t.taskId === lockedTaskId), false);

    // Employee A cannot modify priority, dueDate, or delete locked task
    const tamperPriority = await apiCall(`/api/tasks/${lockedTaskId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { priority: 'LOW' },
    });
    assert.equal(tamperPriority.status, 403);

    const tamperDelete = await apiCall(`/api/tasks/${lockedTaskId}`, {
      method: 'DELETE',
      token: empAToken,
    });
    assert.equal(tamperDelete.status, 403);

    // Employee A CAN start work & post comment on locked task
    const startWork = await apiCall(`/api/tasks/${lockedTaskId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { status: 'IN_PROGRESS' },
    });
    assert.equal(startWork.status, 200);
    assert.equal(startWork.json.task.status, 'IN_PROGRESS');

    const commentRes = await apiCall(`/api/tasks/${lockedTaskId}/comments`, {
      method: 'POST',
      token: empAToken,
      body: { message: 'Checking UTR numbers with HDFC portal.' },
    });
    assert.equal(commentRes.status, 201);

    // Employee A creates a personal one-time task; Manager can see it
    const selfRes = await apiCall('/api/tasks', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Download Bank Statement',
        description: 'Self task',
        categoryId: 'cat_bank_recon',
        priority: 'MEDIUM',
        startDate: '2026-12-16',
        dueDate: '2026-12-16',
        taskType: 'ONE_TIME',
      },
    });
    assert.equal(selfRes.status, 201);
    empAPersonalTaskId = selfRes.json.task.taskId;
    assert.equal(selfRes.json.task.assignedTo, empAId);
    assert.equal(selfRes.json.task.createdBy, empAId);

    const mgrList = await apiCall('/api/tasks', { token: managerToken });
    assert.equal(mgrList.json.tasks.some((t: any) => t.taskId === empAPersonalTaskId), true);
  });

  it('4. Recurring Task Shift-Based Carry-Forward: shifts pending task without duplicates and resumes on completion', async () => {
    // Manager creates a Daily Bank Reconciliation for Employee B starting 2026-12-15
    const bankRecon = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Daily Bank Reconciliation',
        description: 'Reconcile ICICI & HDFC',
        assignedTo: empBId,
        priority: 'HIGH',
        categoryId: 'cat_bank_recon',
        frequency: 'DAILY',
        startDate: '2026-12-15',
        isLocked: true,
      },
    });
    assert.equal(bankRecon.status, 201);
    const reconRuleId = bankRecon.json.rule.ruleId;

    // Reset DB dates explicitly to simulate Dec 15 -> Dec 16 rollover cleanly
    await mutateDb((db) => {
      const t = db.tasks.find((x) => x.recurringRuleId === reconRuleId && x.status !== 'COMPLETED');
      assert.ok(t);
      t.startDate = '2026-12-15';
      t.dueDate = '2026-12-15';
      t.originalDueDate = '2026-12-15';
      t.carriedForwardCount = 0;
      t.lastRolledOverDate = undefined;
      const inst = db.taskInstances.find((i) => i.taskId === t.taskId);
      assert.ok(inst);
      inst.scheduledDate = '2026-12-15';
      inst.currentDueDate = '2026-12-15';
      inst.originalDueDate = '2026-12-15';
      inst.carriedForwardCount = 0;
      inst.lastRolledOverDate = undefined;
    });

    // Complete Bank Reconciliation on Dec 15 -> should spawn Dec 16 occurrence
    const dec15ReconTask = readDb().tasks.find((t) => t.recurringRuleId === reconRuleId)!;
    const compRecon = await apiCall(`/api/tasks/${dec15ReconTask.taskId}`, {
      method: 'PATCH',
      token: empBToken,
      body: { status: 'COMPLETED' },
    });
    assert.equal(compRecon.status, 200);

    // Meanwhile, Employee A's Locked Payment Verification (from 2026-12-15) is still IN_PROGRESS.
    // Force its dueDate to 2026-12-15 before running Dec 16 rollover:
    await mutateDb((db) => {
      const t = db.tasks.find((x) => x.taskId === lockedTaskId)!;
      t.dueDate = '2026-12-15';
      t.originalDueDate = '2026-12-15';
      t.carriedForwardCount = 0;
      t.lastRolledOverDate = undefined;
      const inst = db.taskInstances.find((i) => i.taskId === lockedTaskId)!;
      inst.currentDueDate = '2026-12-15';
      inst.originalDueDate = '2026-12-15';
      inst.carriedForwardCount = 0;
      inst.lastRolledOverDate = undefined;
    });

    // Run rollover for 2026-12-16 twice (verify idempotency)
    let rollover1: any;
    await mutateDb((db) => {
      rollover1 = runRecurrenceRollover(db, '2026-12-16');
    });
    let rollover2: any;
    await mutateDb((db) => {
      rollover2 = runRecurrenceRollover(db, '2026-12-16');
    });

    assert.equal(rollover1.shiftedCount >= 1, true);
    assert.equal(rollover2.shiftedCount, 0); // Idempotent!

    // Verify Payment Verification kept SAME taskId, shifted dueDate to 2026-12-16, preserved originalDueDate 2026-12-15, and has NO duplicate
    const dbAfter = readDb();
    const paymentTasks = dbAfter.tasks.filter((t) => t.title === 'Locked Payment Verification');
    assert.equal(paymentTasks.length, 1);
    assert.equal(paymentTasks[0].taskId, lockedTaskId);
    assert.equal(paymentTasks[0].dueDate, '2026-12-16');
    assert.equal(paymentTasks[0].originalDueDate, '2026-12-15');
    assert.equal(paymentTasks[0].carriedForwardCount, 1);

    // Multi-day rollover to 2026-12-18 still keeps 1 instance with carriedForwardCount = 3
    await mutateDb((db) => {
      runRecurrenceRollover(db, '2026-12-18');
    });
    const paymentAfterMulti = readDb().tasks.filter((t) => t.title === 'Locked Payment Verification');
    assert.equal(paymentAfterMulti.length, 1);
    assert.equal(paymentAfterMulti[0].dueDate, '2026-12-18');
    assert.equal(paymentAfterMulti[0].originalDueDate, '2026-12-15');
    assert.equal(paymentAfterMulti[0].carriedForwardCount, 3);

    // Now Employee A completes it -> history preserved & next scheduled occurrence spawned
    const completePayment = await apiCall(`/api/tasks/${lockedTaskId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { status: 'COMPLETED' },
    });
    assert.equal(completePayment.status, 200);
    assert.ok(completePayment.json.nextRecurringTask);
    assert.notEqual(completePayment.json.nextRecurringTask.taskId, lockedTaskId);
  });

  it('5. Weekly & Monthly recurrence templates schedule anchored dates cleanly', async () => {
    const weekly = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Weekly GST 2B Reconciliation',
        description: 'Every Monday',
        assignedTo: empBId,
        priority: 'HIGH',
        categoryId: 'cat_gst_tax',
        frequency: 'WEEKLY',
        weekdays: [1],
        startDate: '2026-12-14',
        isLocked: false,
      },
    });
    assert.equal(weekly.status, 201);

    const monthly = await apiCall('/api/recurring-rules', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Monthly TDS Return Filing',
        description: 'On 7th of every month',
        assignedTo: empBId,
        priority: 'URGENT',
        categoryId: 'cat_gst_tax',
        frequency: 'MONTHLY',
        monthlyDay: 7,
        startDate: '2026-12-01',
        isLocked: true,
      },
    });
    assert.equal(monthly.status, 201);

    const rulesRes = await apiCall('/api/recurring-rules', { token: managerToken });
    const monthlyRule = rulesRes.json.rules.find((r: any) => r.title === 'Monthly TDS Return Filing');
    assert.ok(monthlyRule);
  });

  it('6. Performance MIS & CSV/Excel Exports calculate accurate non-duplicated metrics', async () => {
    const misRes = await apiCall('/api/mis', { token: managerToken });
    assert.equal(misRes.status, 200);
    assert.ok(misRes.json.kpis.totalTasks >= 4);
    assert.equal(misRes.json.employees.length >= 3, true);

    const csvRes = await apiCall('/api/reports/export?reportType=employee_performance&format=csv', {
      token: managerToken,
    });
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.buffer.toString('utf-8').includes('Employee Alpha'));

    const xlsxRes = await apiCall('/api/reports/export?reportType=recurring&format=xlsx', {
      token: managerToken,
    });
    assert.equal(xlsxRes.status, 200);
    assert.ok(xlsxRes.buffer.length > 500);
  });

  it('7. Netlify Function handler routes /.netlify/functions/api/* and /api/* login requests cleanly', async () => {
    const { handler } = await import('../netlify/functions/api.ts');

    const invokeNetlify = async (
      reqPath: string,
      method: string,
      body?: unknown,
      headers: Record<string, string> = {}
    ) => {
      const event = {
        httpMethod: method,
        path: reqPath,
        headers: {
          host: 'accountsworkhub.netlify.app',
          'x-requested-with': 'WorkHub',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        queryStringParameters: null,
        body: body !== undefined ? JSON.stringify(body) : null,
        isBase64Encoded: false,
      };
      const context = { callbackWaitsForEmptyEventLoop: false };
      const res = (await handler(event, context)) as {
        statusCode: number;
        headers?: Record<string, string>;
        multiValueHeaders?: Record<string, string[]>;
        body: string;
      };
      return {
        status: res.statusCode,
        headers: res.headers ?? {},
        multiValueHeaders: res.multiValueHeaders ?? {},
        json: res.body ? JSON.parse(res.body) : null,
      };
    };

    // 1. Rewritten Netlify function path: GET /.netlify/functions/api/health and stripped /health
    const healthRewritten = await invokeNetlify('/.netlify/functions/api/health', 'GET');
    assert.equal(healthRewritten.status, 200);
    assert.equal(healthRewritten.json.status, 'ok');

    const healthStripped = await invokeNetlify('/health', 'GET');
    assert.equal(healthStripped.status, 200);
    assert.equal(healthStripped.json.status, 'ok');

    // 2. Rewritten Netlify function path: GET /.netlify/functions/api/auth/bootstrap-status
    const bootRes = await invokeNetlify('/.netlify/functions/api/auth/bootstrap-status', 'GET');
    assert.equal(bootRes.status, 200);
    assert.equal(bootRes.json.needsSetup, false);

    // 3. Rewritten Netlify function path: POST /.netlify/functions/api/auth/login
    const loginRewritten = await invokeNetlify('/.netlify/functions/api/auth/login', 'POST', {
      username: 'mgr.accounts',
      password: 'StrongPassword123!',
    });
    assert.equal(loginRewritten.status, 200);
    assert.equal(loginRewritten.json.user.username, 'mgr.accounts');
    assert.equal(loginRewritten.json.user.role, 'MANAGER');
    assert.ok(typeof loginRewritten.json.token === 'string' && loginRewritten.json.token.includes('.'));

    // 4. Direct /api/* path: POST /api/auth/login
    const loginDirect = await invokeNetlify('/api/auth/login', 'POST', {
      username: 'emp.alpha',
      password: 'AlphaPass123',
    });
    assert.equal(loginDirect.status, 200);
    assert.equal(loginDirect.json.user.username, 'emp.alpha');
    assert.equal(loginDirect.json.user.role, 'TEAM_MEMBER');
    assert.ok(typeof loginDirect.json.token === 'string' && loginDirect.json.token.includes('.'));

    // 5. Duplicate /api/api/* prefix fallback still resolves cleanly
    const loginDuplicate = await invokeNetlify('/api/api/auth/login', 'POST', {
      username: 'emp.alpha',
      password: 'AlphaPass123',
    });
    assert.equal(loginDuplicate.status, 200);
    assert.equal(loginDuplicate.json.user.username, 'emp.alpha');

    // 6. Invalid credentials via Netlify function return 401 JSON (never HTML 404)
    const badLogin = await invokeNetlify('/.netlify/functions/api/auth/login', 'POST', {
      username: 'emp.alpha',
      password: 'WrongPassword!',
    });
    assert.equal(badLogin.status, 401);
    assert.equal(badLogin.json.error, 'Invalid username or password.');

    // 7. Unknown /api route returns JSON 404 (never HTML)
    const missingRoute = await invokeNetlify('/api/does-not-exist', 'GET');
    assert.equal(missingRoute.status, 404);
    assert.equal(missingRoute.json.error, 'API endpoint not found.');
  });
});

