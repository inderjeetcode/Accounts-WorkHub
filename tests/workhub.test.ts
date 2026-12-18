import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../server/app.ts';
import {
  DatabaseConfigurationError,
  DatabaseUnavailableError,
  resetAdminFirestoreForTests,
  resolveFirebaseConfig,
} from '../server/firebaseAdmin.ts';
import { runRecurrenceRollover } from '../server/recurrence.ts';
import {
  ALL_COLLECTIONS,
  createInMemoryFirestoreDriver,
  mutateDb,
  readDb,
  setStoreDriverForTests,
  setWorkspaceIdForTests,
} from '../server/store.ts';

process.env.SESSION_SECRET = 'test-session-secret-for-workhub-persistence-01';

let sharedDriver = createInMemoryFirestoreDriver();
let server: http.Server;
let baseUrl = '';

async function startHttpServer(): Promise<void> {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

async function stopHttpServer(): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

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

describe('Firebase Admin Configuration & Error Safeguards', () => {
  it('resolves projectId from service account JSON, unescapes private_key newlines, and fails on missing JSON', () => {
    const prevEnv = {
      FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
      FIRESTORE_DATABASE_ID: process.env.FIRESTORE_DATABASE_ID,
      FIREBASE_SERVICE_ACCOUNT_JSON: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
    };

    try {
      process.env.FIREBASE_PROJECT_ID = 'sample-workhub-test-project';
      process.env.FIRESTORE_DATABASE_ID = 'sample-custom-db';
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
        type: 'service_account',
        project_id: 'sample-workhub-test-project',
        client_email: 'firebase-adminsdk@sample-workhub-test-project.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\\nABC123\\n-----END PRIVATE KEY-----\\n',
      });

      const cfg = resolveFirebaseConfig();
      assert.equal(cfg.projectId, 'sample-workhub-test-project');
      assert.equal(cfg.databaseId, 'sample-custom-db');
      assert.equal(
        cfg.serviceAccount.private_key,
        '-----BEGIN PRIVATE KEY-----\nABC123\n-----END PRIVATE KEY-----\n'
      );

      // Service account project_id takes precedence if FIREBASE_PROJECT_ID differs
      process.env.FIREBASE_PROJECT_ID = 'sample-other-project';
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
        type: 'service_account',
        project_id: 'sample-alt-project-123',
        client_email: 'firebase-adminsdk@sample-alt-project-123.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\\nXYZ789\\n-----END PRIVATE KEY-----\\n',
      });
      const userProjectCfg = resolveFirebaseConfig();
      assert.equal(userProjectCfg.projectId, 'sample-alt-project-123');

      // Missing service account JSON fails fast with DatabaseConfigurationError
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      assert.throws(() => resolveFirebaseConfig(), DatabaseConfigurationError);
    } finally {
      if (prevEnv.FIREBASE_PROJECT_ID === undefined) delete process.env.FIREBASE_PROJECT_ID;
      else process.env.FIREBASE_PROJECT_ID = prevEnv.FIREBASE_PROJECT_ID;

      if (prevEnv.FIRESTORE_DATABASE_ID === undefined) delete process.env.FIRESTORE_DATABASE_ID;
      else process.env.FIRESTORE_DATABASE_ID = prevEnv.FIRESTORE_DATABASE_ID;

      if (prevEnv.FIREBASE_SERVICE_ACCOUNT_JSON === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevEnv.FIREBASE_SERVICE_ACCOUNT_JSON;

      resetAdminFirestoreForTests();
    }
  });
});

describe('Accounts WorkHub Firestore Persistence & End-to-End Suite (Scenarios A–K)', () => {
  let managerToken = '';
  let empAToken = '';
  let empBToken = '';
  let empCToken = '';
  let empAId = '';
  let empBId = '';
  let empCId = '';
  let lockedTaskId = '';
  let empAPersonalTaskId = '';
  const extraTaskIds: string[] = [];

  before(async () => {
    sharedDriver = createInMemoryFirestoreDriver();
    setStoreDriverForTests(sharedDriver);
    await startHttpServer();
  });

  after(async () => {
    await stopHttpServer();
    setStoreDriverForTests(null);
  });

  it('Test A & B: Manager bootstrap locks public signup and Manager manually creates 3 employee accounts', async () => {
    const boot1 = await apiCall('/api/auth/bootstrap-status');
    assert.equal(boot1.status, 200);
    assert.equal(boot1.json.needsSetup, true);

    const setup = await apiCall('/api/auth/setup-manager', {
      method: 'POST',
      body: {
        fullName: 'Inderjeet Manager',
        username: 'mgr.accounts',
        password: 'StrongPassword123!',
        workspaceName: 'Accounts WorkHub Prod',
      },
    });
    assert.equal(setup.status, 201);
    assert.equal(setup.json.user.role, 'MANAGER');
    managerToken = setup.json.token;

    const boot2 = await apiCall('/api/auth/bootstrap-status');
    assert.equal(boot2.json.needsSetup, false);

    // Public self-registration / second manager setup must be rejected
    const secondSetup = await apiCall('/api/auth/setup-manager', {
      method: 'POST',
      body: {
        fullName: 'Rogue Admin',
        username: 'rogue',
        password: 'Password123!',
      },
    });
    assert.equal(secondSetup.status, 403);

    // Create 3 employees (Employee Alpha, Beta, Gamma)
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

    const createC = await apiCall('/api/employees', {
      method: 'POST',
      token: managerToken,
      body: {
        fullName: 'Employee Gamma',
        username: 'emp.gamma',
        password: 'GammaPass123',
        departmentId: 'dept_audit',
        role: 'TEAM_MEMBER',
        isActive: true,
      },
    });
    assert.equal(createC.status, 201);
    empCId = createC.json.employee.userId;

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

    // All 3 employees log in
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

    const loginC = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'emp.gamma', password: 'GammaPass123' },
    });
    assert.equal(loginC.status, 200);
    empCToken = loginC.json.token;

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

    await apiCall(`/api/employees/${empBId}`, {
      method: 'PATCH',
      token: managerToken,
      body: { isActive: true },
    });
  });

  it('Test C, D & E: Create 5+ tasks, 2+ recurring rules, comments, RBAC, shift carry-forward, and completion', async () => {
    // Task 1: Locked daily recurring task for Employee A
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

    // RBAC checks
    const unauthEmpCreate = await apiCall('/api/employees', {
      method: 'POST',
      token: empAToken,
      body: { fullName: 'Unauthorized', username: 'unauth', password: 'Password123' },
    });
    assert.equal(unauthEmpCreate.status, 403);

    const bView = await apiCall(`/api/tasks/${lockedTaskId}/details`, { token: empBToken });
    assert.equal(bView.status, 403);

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

    // Employee A starts work & adds comment
    const startWork = await apiCall(`/api/tasks/${lockedTaskId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { status: 'IN_PROGRESS' },
    });
    assert.equal(startWork.status, 200);

    const commentRes = await apiCall(`/api/tasks/${lockedTaskId}/comments`, {
      method: 'POST',
      token: empAToken,
      body: { message: 'Checking UTR numbers with HDFC portal.' },
    });
    assert.equal(commentRes.status, 201);

    // Task 2: Employee A personal one-time task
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

    // Task 3 & 4: Additional one-time tasks for Employee C & B (reaches >=5 tasks total)
    const t3 = await apiCall('/api/tasks', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Vendor Ledger Scrub Q3',
        description: 'Audit top 25 vendor balances',
        assignedTo: empCId,
        categoryId: 'cat_vendor_mgmt',
        priority: 'HIGH',
        startDate: '2026-12-16',
        dueDate: '2026-12-17',
        taskType: 'ONE_TIME',
        isLocked: false,
      },
    });
    assert.equal(t3.status, 201);
    extraTaskIds.push(t3.json.task.taskId);

    const t4 = await apiCall('/api/tasks', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Petty Cash Voucher Audit',
        description: 'Verify November vouchers',
        assignedTo: empCId,
        categoryId: 'cat_docs',
        priority: 'LOW',
        startDate: '2026-12-16',
        dueDate: '2026-12-18',
        taskType: 'ONE_TIME',
        isLocked: false,
      },
    });
    assert.equal(t4.status, 201);
    extraTaskIds.push(t4.json.task.taskId);

    // Complete Task 4 by Employee C
    const comp4 = await apiCall(`/api/tasks/${t4.json.task.taskId}`, {
      method: 'PATCH',
      token: empCToken,
      body: { status: 'COMPLETED' },
    });
    assert.equal(comp4.status, 200);

    // Recurring Rule 1: Daily Bank Reconciliation for Employee B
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

    // Recurring Rule 2: Weekly GST 2B Reconciliation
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

    // Recurring Rule 3: Monthly TDS Return Filing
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

    // Force Dec 15 dates explicitly before simulating Dec 16 & Dec 18 rollover
    await mutateDb((db) => {
      const t = db.tasks.find((x) => x.recurringRuleId === reconRuleId && x.status !== 'COMPLETED')!;
      t.startDate = '2026-12-15';
      t.dueDate = '2026-12-15';
      t.originalDueDate = '2026-12-15';
      t.carriedForwardCount = 0;
      t.lastRolledOverDate = undefined;
      const inst = db.taskInstances.find((i) => i.taskId === t.taskId)!;
      inst.scheduledDate = '2026-12-15';
      inst.currentDueDate = '2026-12-15';
      inst.originalDueDate = '2026-12-15';
      inst.carriedForwardCount = 0;
      inst.lastRolledOverDate = undefined;
    });

    const dec15ReconTask = (await readDb()).tasks.find((t) => t.recurringRuleId === reconRuleId)!;
    const compRecon = await apiCall(`/api/tasks/${dec15ReconTask.taskId}`, {
      method: 'PATCH',
      token: empBToken,
      body: { status: 'COMPLETED' },
    });
    assert.equal(compRecon.status, 200);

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

    const rollover1 = await mutateDb((db) => runRecurrenceRollover(db, '2026-12-16'));
    const rollover2 = await mutateDb((db) => runRecurrenceRollover(db, '2026-12-16'));
    assert.equal(rollover1.shiftedCount >= 1, true);
    assert.equal(rollover2.shiftedCount, 0);

    await mutateDb((db) => runRecurrenceRollover(db, '2026-12-18'));
    const paymentAfterMulti = (await readDb()).tasks.filter(
      (t) => t.title === 'Locked Payment Verification'
    );
    assert.equal(paymentAfterMulti.length, 1);
    assert.equal(paymentAfterMulti[0].dueDate, '2026-12-18');
    assert.equal(paymentAfterMulti[0].carriedForwardCount, 3);

    const completePayment = await apiCall(`/api/tasks/${lockedTaskId}`, {
      method: 'PATCH',
      token: empAToken,
      body: { status: 'COMPLETED' },
    });
    assert.equal(completePayment.status, 200);
    assert.ok(completePayment.json.nextRecurringTask);
    assert.notEqual(completePayment.json.nextRecurringTask.taskId, lockedTaskId);
    // Deterministic occurrence ID for next scheduled date
    assert.ok(completePayment.json.nextRecurringTask.taskId.startsWith('tsk_'));
  });

  it('Test F & G: Logout, re-login, and expired session NEVER delete any Firestore collection records', async () => {
    const beforeDb = await readDb();
    assert.ok(beforeDb.users.length >= 4); // Manager + 3 employees
    assert.ok(beforeDb.tasks.length >= 5);
    assert.ok(beforeDb.recurringRules.length >= 3);
    assert.ok(beforeDb.taskComments.length >= 1);
    assert.ok(beforeDb.activityLogs.length >= 5);

    // 1. Explicit logout of Employee A
    const logoutRes = await apiCall('/api/auth/logout', { method: 'POST', token: empAToken });
    assert.equal(logoutRes.status, 200);

    // Revoked token rejected with 401
    const afterLogoutMe = await apiCall('/api/auth/me', { token: empAToken });
    assert.equal(afterLogoutMe.status, 401);

    // Other employee (Beta) & Manager data remain completely intact
    const bTasks = await apiCall('/api/tasks', { token: empBToken });
    assert.equal(bTasks.status, 200);
    assert.ok(bTasks.json.tasks.length >= 1);

    // 2. Simulate an expired persisted Firestore session (expiresAtMs in the past)
    const tempLoginA = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'emp.alpha', password: 'AlphaPass123' },
    });
    assert.equal(tempLoginA.status, 200);
    const tempTokenA: string = tempLoginA.json.token;
    const tempSessionId = tempTokenA.split('.')[0];
    const storedSes = await sharedDriver.getDocument('sessions', tempSessionId);
    assert.ok(storedSes);
    await sharedDriver.setDocument!('sessions', tempSessionId, {
      ...storedSes,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAtMs: Date.now() - 60_000,
    });

    const expiredCall = await apiCall('/api/tasks', { token: tempTokenA });
    assert.equal(expiredCall.status, 401);
    // Wait a tick for async expired-session cleanup and verify session was cleaned up
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await sharedDriver.getDocument('sessions', tempSessionId), null);

    // Invalid/tampered token rejected with 401
    const invalidCall = await apiCall('/api/tasks', { token: `${tempTokenA}tampered` });
    assert.equal(invalidCall.status, 401);

    // bootstrap-status remains needsSetup=false (never resets workspace!)
    const bootAfterExpiry = await apiCall('/api/auth/bootstrap-status');
    assert.equal(bootAfterExpiry.status, 200);
    assert.equal(bootAfterExpiry.json.needsSetup, false);

    // Verify all 11 collections have identical counts after logout + session expiration
    const afterExpiryDb = await readDb();
    for (const col of ALL_COLLECTIONS) {
      if (col === 'settings') {
        assert.deepEqual(afterExpiryDb.settings, beforeDb.settings);
      } else {
        assert.equal(
          afterExpiryDb[col].length,
          beforeDb[col].length,
          `Collection "${col}" count must remain unchanged on logout/session expiry`
        );
      }
    }

    // 3. Re-login restores full access to identical data
    const reloginA = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'emp.alpha', password: 'AlphaPass123' },
    });
    assert.equal(reloginA.status, 200);
    empAToken = reloginA.json.token;

    const restoredDetails = await apiCall(`/api/tasks/${lockedTaskId}/details`, { token: empAToken });
    assert.equal(restoredDetails.status, 200);
    assert.equal(restoredDetails.json.comments.length, 1);
    assert.equal(
      restoredDetails.json.comments[0].message,
      'Checking UTR numbers with HDFC portal.'
    );
  });

  it('Test H, I & L: Backend restart, cross-instance Netlify cookie auth without ephemeral secret, logout, and DB outage isolation', async () => {
    // 1. Restart Express HTTP server completely (simulates backend process restart)
    await stopHttpServer();
    await startHttpServer();

    // Existing manager token remains valid with SESSION_SECRET and sees full persisted workspace
    const mgrTasksAfterRestart = await apiCall('/api/tasks?limit=50&offset=0', {
      token: managerToken,
    });
    assert.equal(mgrTasksAfterRestart.status, 200);
    assert.ok(mgrTasksAfterRestart.json.tasks.length >= 5);
    assert.equal(typeof mgrTasksAfterRestart.json.total, 'number');

    // 2. Multi-browser sync: Browser 1 (Manager) creates a task; Browser 2 (Employee C) immediately sees it
    const syncTask = await apiCall('/api/tasks', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Multi-Browser GST Sync Check',
        description: 'Verify cross-session Firestore consistency',
        assignedTo: empCId,
        categoryId: 'cat_gst_tax',
        priority: 'HIGH',
        startDate: '2026-12-17',
        dueDate: '2026-12-17',
        taskType: 'ONE_TIME',
        isLocked: false,
      },
    });
    assert.equal(syncTask.status, 201);

    const empCTasks = await apiCall('/api/tasks', { token: empCToken });
    assert.equal(empCTasks.status, 200);
    assert.equal(
      empCTasks.json.tasks.some((t: any) => t.title === 'Multi-Browser GST Sync Check'),
      true
    );

    // 3. Netlify Functions serverless handler cookie lifecycle & cross-invocation verification
    const { handler } = await import('../netlify/functions/api.ts');
    const prevNetlifyEnv = process.env.NETLIFY;
    process.env.NETLIFY = 'true';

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
          'x-forwarded-host': 'accountsworkhub.netlify.app',
          'x-forwarded-proto': 'https',
          'x-requested-with': 'WorkHub',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        queryStringParameters: null,
        body: body !== undefined ? JSON.stringify(body) : null,
        isBase64Encoded: false,
      };
      const res = (await handler(event, { callbackWaitsForEmptyEventLoop: false })) as {
        statusCode: number;
        headers?: Record<string, string>;
        multiValueHeaders?: Record<string, string[]>;
        body: string;
      };
      const setCookieRaw =
        res.multiValueHeaders?.['set-cookie']?.[0] ?? res.headers?.['set-cookie'] ?? '';
      return {
        status: res.statusCode,
        setCookie: setCookieRaw,
        json: res.body ? JSON.parse(res.body) : null,
      };
    };

    try {
      const healthRes = await invokeNetlify('/.netlify/functions/api/health', 'GET');
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.json.status, 'ok');

      // Login sets same-origin Netlify cookie (HttpOnly, Secure, SameSite=Lax, Path=/, NO Domain=)
      const netlifyLogin = await invokeNetlify('/api/auth/login', 'POST', {
        username: 'mgr.accounts',
        password: 'StrongPassword123!',
      });
      assert.equal(netlifyLogin.status, 200);
      assert.equal(netlifyLogin.json.user.role, 'MANAGER');
      assert.ok(netlifyLogin.setCookie.includes('workhub_session='));
      assert.ok(netlifyLogin.setCookie.includes('Path=/'));
      assert.ok(netlifyLogin.setCookie.includes('HttpOnly'));
      assert.ok(netlifyLogin.setCookie.includes('Secure'));
      assert.ok(netlifyLogin.setCookie.includes('SameSite=Lax'));
      assert.equal(netlifyLogin.setCookie.includes('SameSite=None'), false);
      assert.equal(netlifyLogin.setCookie.includes('Domain='), false);

      const cookiePair = netlifyLogin.setCookie.split(';')[0];

      // Subsequent cookie-only requests (page refresh / opening another page / CSRF-protected mutation)
      const meByCookie = await invokeNetlify('/.netlify/functions/api/auth/me', 'GET', undefined, {
        cookie: cookiePair,
      });
      assert.equal(meByCookie.status, 200);
      assert.equal(meByCookie.json.user.username, 'mgr.accounts');

      const [metaByCookie, dashByCookie, tasksByCookie] = await Promise.all([
        invokeNetlify('/.netlify/functions/api/meta', 'GET', undefined, { cookie: cookiePair }),
        invokeNetlify('/.netlify/functions/api/dashboard', 'GET', undefined, { cookie: cookiePair }),
        invokeNetlify('/.netlify/functions/api/tasks', 'GET', undefined, { cookie: cookiePair }),
      ]);
      assert.equal(metaByCookie.status, 200);
      assert.equal(dashByCookie.status, 200);
      assert.equal(tasksByCookie.status, 200);
      assert.ok(
        tasksByCookie.json.tasks.some((t: any) => t.title === 'Multi-Browser GST Sync Check')
      );

      // Logout clears cookie and deletes Firestore session so cookie cannot be reused
      const netlifyLogout = await invokeNetlify(
        '/.netlify/functions/api/auth/logout',
        'POST',
        undefined,
        { cookie: cookiePair }
      );
      assert.equal(netlifyLogout.status, 200);
      assert.ok(netlifyLogout.setCookie.includes('Max-Age=0'));

      const reusedCookie = await invokeNetlify('/.netlify/functions/api/auth/me', 'GET', undefined, {
        cookie: cookiePair,
      });
      assert.equal(reusedCookie.status, 401);
    } finally {
      if (prevNetlifyEnv === undefined) delete process.env.NETLIFY;
      else process.env.NETLIFY = prevNetlifyEnv;
    }

    // 4. Cross-container persistence even when SESSION_SECRET is unset (uses Firestore session store)
    const savedSessionSecret = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    try {
      await stopHttpServer();
      await startHttpServer();

      const noSecretLogin = await apiCall('/api/auth/login', {
        method: 'POST',
        body: { username: 'emp.alpha', password: 'AlphaPass123' },
      });
      assert.equal(noSecretLogin.status, 200);
      const noSecretToken: string = noSecretLogin.json.token;

      // Simulate cold start on a completely new server container (also without SESSION_SECRET)
      await stopHttpServer();
      await startHttpServer();

      const crossInstanceMe = await apiCall('/api/auth/me', { token: noSecretToken });
      assert.equal(crossInstanceMe.status, 200);
      assert.equal(crossInstanceMe.json.user.username, 'emp.alpha');

      // Simulate transient Firestore outage during authenticated request -> must return 503, NEVER 401
      const activeSessionId = noSecretToken.split('.')[0];
      setStoreDriverForTests({
        mode: 'test-memory',
        projectId: 'inmemory-test-project',
        databaseId: 'inmemory-default',
        async listCollection() {
          throw new DatabaseUnavailableError('Transient Firestore outage');
        },
        async getDocument() {
          throw new DatabaseUnavailableError('Transient Firestore outage');
        },
        async runTransactionalStateMutation() {
          throw new DatabaseUnavailableError('Transient Firestore outage');
        },
        async ping() {
          throw new DatabaseUnavailableError('Transient Firestore outage');
        },
      });
      const outageMe = await apiCall('/api/auth/me', { token: noSecretToken });
      assert.equal(outageMe.status, 503);

      // Restore store driver and confirm session still works immediately after outage clears
      setStoreDriverForTests(sharedDriver);
      assert.ok(await sharedDriver.getDocument('sessions', activeSessionId));
      const recoveredMe = await apiCall('/api/auth/me', { token: noSecretToken });
      assert.equal(recoveredMe.status, 200);
    } finally {
      setStoreDriverForTests(sharedDriver);
      if (savedSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = savedSessionSecret;
    }
  });

  it('Test K & Security: Manager-only JSON backup export excludes userSecrets, workspace isolation holds, and DB failure returns 503', async () => {
    // Employee is forbidden from backup export
    const empBackup = await apiCall('/api/backup/export', { token: empAToken });
    assert.equal(empBackup.status, 403);

    // Manager exports full workspace JSON backup
    const mgrBackup = await apiCall('/api/backup/export', { token: managerToken });
    assert.equal(mgrBackup.status, 200);
    assert.equal(mgrBackup.json.projectId, 'inmemory-test-project');
    assert.equal(mgrBackup.json.databaseId, 'inmemory-default');
    assert.ok(mgrBackup.json.counts.users >= 4);
    assert.ok(mgrBackup.json.counts.tasks >= 5);
    assert.ok(mgrBackup.json.counts.recurringRules >= 3);
    assert.equal((mgrBackup.json.data as any).userSecrets, undefined);

    // MIS & Excel/CSV reports work
    const misRes = await apiCall('/api/mis', { token: managerToken });
    assert.equal(misRes.status, 200);
    const xlsxRes = await apiCall('/api/reports/export?reportType=recurring&format=xlsx', {
      token: managerToken,
    });
    assert.equal(xlsxRes.status, 200);
    assert.ok(xlsxRes.buffer.length > 500);

    // Workspace isolation: switching workspaceId returns separate isolated workspace data
    setWorkspaceIdForTests('isolated_second_workspace');
    try {
      const isoBoot = await apiCall('/api/auth/bootstrap-status');
      assert.equal(isoBoot.status, 200);
      assert.equal(isoBoot.json.needsSetup, true);
    } finally {
      setWorkspaceIdForTests('workhub_default');
    }

    // DB outage returns HTTP 503 JSON — NEVER silently returns needsSetup:true or empty data
    setStoreDriverForTests({
      mode: 'firebase-admin',
      projectId: 'sample-test-project',
      databaseId: 'inmemory-default',
      async listCollection() {
        throw new DatabaseUnavailableError('Simulated Firestore outage');
      },
      async getDocument() {
        throw new DatabaseUnavailableError('Simulated Firestore outage');
      },
      async runTransactionalStateMutation() {
        throw new DatabaseUnavailableError('Simulated Firestore outage');
      },
      async ping() {
        throw new DatabaseUnavailableError('Simulated Firestore outage');
      },
    });

    try {
      const healthUnconfigured = await apiCall('/api/health');
      assert.equal(healthUnconfigured.status, 503);
      assert.equal(healthUnconfigured.json.code, 'DatabaseConfigurationError');

      const bootDown = await apiCall('/api/auth/bootstrap-status');
      assert.equal(bootDown.status, 503);
      assert.equal(bootDown.json.code, 'DatabaseUnavailableError');
      assert.equal(bootDown.json.needsSetup, undefined);

      setStoreDriverForTests({
        mode: 'test-memory',
        projectId: 'sample-test-project',
        databaseId: 'inmemory-default',
        async listCollection() {
          throw new DatabaseUnavailableError('Simulated Firestore outage');
        },
        async getDocument() {
          throw new DatabaseUnavailableError('Simulated Firestore outage');
        },
        async runTransactionalStateMutation() {
          throw new DatabaseUnavailableError('Simulated Firestore outage');
        },
        async ping() {
          throw new DatabaseUnavailableError('Simulated Firestore outage');
        },
      });
      const healthDown = await apiCall('/api/health');
      assert.equal(healthDown.status, 503);
      assert.equal(healthDown.json.code, 'DatabaseUnavailableError');

      // Quota exceeded (code 8 / RESOURCE_EXHAUSTED) must fail fast (1 call, zero retry amplification)
      let quotaAttemptCount = 0;
      setStoreDriverForTests({
        mode: 'test-memory',
        projectId: 'sample-test-project',
        databaseId: 'inmemory-default',
        async listCollection() {
          quotaAttemptCount += 1;
          throw Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'), { code: 8 });
        },
        async getDocument() {
          quotaAttemptCount += 1;
          throw Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'), { code: 8 });
        },
        async runTransactionalStateMutation() {
          quotaAttemptCount += 1;
          throw Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'), { code: 8 });
        },
        async ping() {
          quotaAttemptCount += 1;
          throw Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'), { code: 8 });
        },
      });
      const quotaRes = await apiCall('/api/auth/bootstrap-status');
      assert.equal(quotaRes.status, 503);
      assert.equal(quotaAttemptCount, 1);
      assert.match(quotaRes.json.error, /quota exceeded/i);
    } finally {
      setStoreDriverForTests(sharedDriver);
    }
  });
});
