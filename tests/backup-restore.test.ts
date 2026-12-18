import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../server/app.ts';
import {
  createInMemoryFirestoreDriver,
  readDb,
  setStoreDriverForTests,
  setWorkspaceIdForTests,
} from '../server/store.ts';
import { buildBackupDocument } from '../server/backup.ts';
import { handler as netlifyHandler, resetNetlifyInitForTests } from '../netlify/functions/api.ts';

process.env.SESSION_SECRET = 'test-session-secret-for-workhub-backup-restore-03';

let driver = createInMemoryFirestoreDriver();
let server: http.Server;
let baseUrl = '';

async function startServer(): Promise<void> {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

async function stopServer(): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function apiCall(
  endpoint: string,
  opts: { method?: string; token?: string; body?: unknown; rawBody?: string } = {}
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { 'X-Requested-With': 'WorkHub' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined || opts.rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.rawBody !== undefined ? opts.rawBody : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  if ((res.headers.get('content-type') || '').includes('application/json')) {
    json = JSON.parse(text);
  }
  return { status: res.status, json, text };
}

describe('Accounts WorkHub Complete Backup & Restore Suite', () => {
  let managerToken = '';
  let managerId = '';
  let employeeToken = '';
  let employeeId = '';
  let exportedV1: any = null;
  let extraTaskId = '';

  before(async () => {
    driver = createInMemoryFirestoreDriver();
    setStoreDriverForTests(driver);
    setWorkspaceIdForTests('workhub_default');
    await startServer();
  });

  after(async () => {
    await stopServer();
    setStoreDriverForTests(null);
    setWorkspaceIdForTests('workhub_default');
  });

  it('sets up workspace users, tasks, recurring rule, comments, and exports backward-compatible v1.0 backup', async () => {
    const setupMgr = await apiCall('/api/auth/setup-manager', {
      method: 'POST',
      body: {
        fullName: 'Priya Sharma',
        username: 'priya.mgr',
        password: 'ManagerPassword!1',
        workspaceName: 'Primary Accounts Hub',
      },
    });
    assert.equal(setupMgr.status, 201);
    managerToken = setupMgr.json.token;
    managerId = setupMgr.json.user.userId;

    const createEmp = await apiCall('/api/employees', {
      method: 'POST',
      token: managerToken,
      body: {
        fullName: 'Rohan Mehta',
        username: 'rohan.acct',
        password: 'EmployeePassword!1',
        role: 'TEAM_MEMBER',
        departmentId: 'dept_accounts',
      },
    });
    assert.equal(createEmp.status, 201);
    employeeId = createEmp.json.employee.userId;

    const empLogin = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'rohan.acct', password: 'EmployeePassword!1' },
    });
    assert.equal(empLogin.status, 200);
    employeeToken = empLogin.json.token;

    const taskRes = await apiCall('/api/tasks', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Monthly GST Return Filing',
        description: 'GSTR-3B reconciliation and challan payment',
        assignedTo: employeeId,
        priority: 'HIGH',
        categoryId: 'cat_gst_tax',
        startDate: '2026-06-01',
        dueDate: '2026-06-15',
      },
    });
    assert.equal(taskRes.status, 201);
    const taskId = taskRes.json.task.taskId;

    const commentRes = await apiCall(`/api/tasks/${taskId}/comments`, {
      method: 'POST',
      token: employeeToken,
      body: { message: 'Started invoice matching.' },
    });
    assert.equal(commentRes.status, 201);

    // Export backup
    const exportRes = await apiCall('/api/backup/export', { token: managerToken });
    assert.equal(exportRes.status, 200);
    exportedV1 = exportRes.json;

    assert.equal(exportedV1.backupVersion, '1.0');
    assert.equal(exportedV1.schemaVersion, 1);
    assert.equal(exportedV1.workspaceId, 'workhub_default');
    assert.equal(exportedV1.data.tasks.length, 1);
    assert.equal(exportedV1.data.taskComments.length, 1);
    assert.equal((exportedV1.data as Record<string, unknown>).userSecrets, undefined);

    const hist = await apiCall('/api/backup/history', { token: managerToken });
    assert.equal(hist.status, 200);
    assert.ok(hist.json.lastBackupDate, 'Expected lastBackupDate after export');
    assert.equal(hist.json.history[0].operationType, 'EXPORT');
    assert.equal(hist.json.history[0].status, 'SUCCESS');
  });

  it('enforces manager-only RBAC on all backup & restore endpoints', async () => {
    const endpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/backup/export' },
      { method: 'GET', path: '/api/backup/history' },
      { method: 'GET', path: '/api/backup/safety/sbk_missing' },
      { method: 'POST', path: '/api/backup/preview', body: { filename: 'b.json', backup: exportedV1 } },
      {
        method: 'POST',
        path: '/api/backup/restore',
        body: { filename: 'b.json', backup: exportedV1, mode: 'MERGE', confirm: true },
      },
    ];

    for (const ep of endpoints) {
      const unauth = await apiCall(ep.path, { method: ep.method, body: ep.body });
      assert.equal(unauth.status, 401, `Expected 401 unauthenticated for ${ep.method} ${ep.path}`);

      const empRes = await apiCall(ep.path, { method: ep.method, token: employeeToken, body: ep.body });
      assert.equal(empRes.status, 403, `Expected 403 employee forbidden for ${ep.method} ${ep.path}`);
    }
  });

  it('supports read-only preview for v1.0 and legacy pre-versioned backups without modifying DB', async () => {
    // Strip backupVersion & schemaVersion to simulate legacy export from earlier WorkHub release
    const legacyBackup = JSON.parse(JSON.stringify(exportedV1));
    delete legacyBackup.backupVersion;
    delete legacyBackup.schemaVersion;

    const beforeDb = await readDb();
    const legacyPreview = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'legacy-backup.json', backup: legacyBackup, byteSize: 4096 },
    });
    assert.equal(legacyPreview.status, 200);
    assert.equal(legacyPreview.json.valid, true);
    assert.equal(legacyPreview.json.backupVersion, 'legacy');
    assert.equal(legacyPreview.json.counts.tasks, 1);
    assert.equal(legacyPreview.json.counts.users, 2);
    assert.ok(
      typeof legacyPreview.json.totalRecords === 'number' && legacyPreview.json.totalRecords >= 4,
      'Expected totalRecords sum in preview response'
    );
    assert.equal(legacyPreview.json.mergeEstimate.totalToImport, 0);

    const v1Preview = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'v1-backup.json', backup: exportedV1, byteSize: 4096 },
    });
    assert.equal(v1Preview.status, 200);
    assert.equal(v1Preview.json.backupVersion, '1.0');
    assert.equal(v1Preview.json.totalRecords, legacyPreview.json.totalRecords);

    const afterDb = await readDb();
    assert.deepEqual(afterDb.tasks, beforeDb.tasks);
    assert.deepEqual(afterDb.users, beforeDb.users);
  });

  it('rejects corrupted JSON, wrong extension, oversized backups, incompatible versions, duplicate IDs, and broken FKs', async () => {
    // Malformed JSON
    const malformed = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      rawBody: '{"filename":"bad.json","backup":{broken',
    });
    assert.equal(malformed.status, 400);

    // Wrong file extension
    const wrongExt = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'backup.sql', backup: exportedV1, byteSize: 1000 },
    });
    assert.equal(wrongExt.status, 400);

    // Oversized (> 10MB)
    const oversized = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'huge.json', backup: exportedV1, byteSize: 12 * 1024 * 1024 },
    });
    assert.equal(oversized.status, 413);

    // Incompatible schema version
    const badVer = JSON.parse(JSON.stringify(exportedV1));
    badVer.backupVersion = '99.0';
    const verRes = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'future.json', backup: badVer, byteSize: 1000 },
    });
    assert.equal(verRes.status, 400);

    // Missing required table
    const missingTable = JSON.parse(JSON.stringify(exportedV1));
    delete missingTable.data.tasks;
    const missingRes = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'missing.json', backup: missingTable, byteSize: 1000 },
    });
    assert.equal(missingRes.status, 400);

    // Duplicate primary ID
    const dupId = JSON.parse(JSON.stringify(exportedV1));
    dupId.data.tasks.push({ ...dupId.data.tasks[0] });
    const dupRes = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'dup.json', backup: dupId, byteSize: 1000 },
    });
    assert.equal(dupRes.status, 400);

    // Broken foreign key reference
    const badFk = JSON.parse(JSON.stringify(exportedV1));
    badFk.data.tasks[0].assignedTo = 'usr_non_existent';
    const fkRes = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'badfk.json', backup: badFk, byteSize: 1000 },
    });
    assert.equal(fkRes.status, 400);

    // Unsafe prototype-pollution payload key
    const unsafeRes = await apiCall('/api/backup/preview', {
      method: 'POST',
      token: managerToken,
      rawBody: JSON.stringify({
        filename: 'evil.json',
        backup: JSON.parse(`{"exportedAt":"2026-06-01T00:00:00Z","data":{"__proto__":{}}}`),
      }),
    });
    assert.equal(unsafeRes.status, 400);
  });

  it('executes Merge Restore: skips duplicates, imports missing records & remapped username FKs, creates safety backup', async () => {
    // Add an extra task to current workspace that does NOT exist in exportedV1
    const t2 = await apiCall('/api/tasks', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Current Workspace Extra Task',
        description: 'Must survive merge restore intact',
        assignedTo: employeeId,
        priority: 'MEDIUM',
        categoryId: 'cat_bank_recon',
        startDate: '2026-06-02',
        dueDate: '2026-06-20',
      },
    });
    assert.equal(t2.status, 201);
    extraTaskId = t2.json.task.taskId;

    // Create an external backup to merge:
    // - Keeps existing task_0 (duplicate ID -> skipped)
    // - Keeps existing department/category/users (duplicate ID -> skipped)
    // - Includes 1 NEW department, 1 NEW category, 1 NEW user + 1 duplicate-username user with different ID, and 2 NEW tasks!
    const mergePayload = JSON.parse(JSON.stringify(exportedV1));
    mergePayload.data.departments.push({
      departmentId: 'dept_treasury',
      name: 'Treasury Operations',
      isActive: true,
      createdAt: '2026-06-01T00:00:00.000Z',
    });
    mergePayload.data.categories.push({
      categoryId: 'cat_tds_filing',
      name: 'TDS Compliance',
      color: '#0EA5E9',
      isActive: true,
      createdAt: '2026-06-01T00:00:00.000Z',
    });
    // External backup represents Rohan under a different ID ('usr_rohan_alias') with the same username 'rohan.acct'
    mergePayload.data.users = mergePayload.data.users.map((u: any) =>
      u.userId === employeeId ? { ...u, userId: 'usr_rohan_alias', fullName: 'Rohan External Alias' } : u
    );
    mergePayload.data.tasks = mergePayload.data.tasks.map((t: any) => ({
      ...t,
      assignedTo: t.assignedTo === employeeId ? 'usr_rohan_alias' : t.assignedTo,
      createdBy: t.createdBy === employeeId ? 'usr_rohan_alias' : t.createdBy,
    }));
    mergePayload.data.taskComments = mergePayload.data.taskComments.map((c: any) => ({
      ...c,
      userId: c.userId === employeeId ? 'usr_rohan_alias' : c.userId,
    }));
    mergePayload.data.activityLogs = mergePayload.data.activityLogs.map((l: any) => ({
      ...l,
      userId: l.userId === employeeId ? 'usr_rohan_alias' : l.userId,
    }));
    mergePayload.data.notifications = mergePayload.data.notifications.map((n: any) => ({
      ...n,
      userId: n.userId === employeeId ? 'usr_rohan_alias' : n.userId,
    }));
    mergePayload.data.users.push({
      userId: 'usr_merged_new',
      fullName: 'Ananya Roy',
      username: 'ananya.roy',
      role: 'TEAM_MEMBER',
      departmentId: 'dept_treasury',
      isActive: true,
      themePreference: 'light',
      notificationsEnabled: true,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });
    mergePayload.data.tasks.push(
      {
        taskId: 'tsk_merged_01',
        title: 'Quarterly TDS 26Q Return',
        description: 'Restored via merge',
        assignedTo: 'usr_merged_new',
        createdBy: managerId,
        categoryId: 'cat_tds_filing',
        priority: 'URGENT',
        status: 'TO_DO',
        isRecurring: false,
        frequency: 'ONE_TIME',
        isLocked: false,
        startDate: '2026-06-03',
        dueDate: '2026-06-18',
        originalDueDate: '2026-06-18',
        carriedForwardCount: 0,
        createdAt: '2026-06-03T00:00:00.000Z',
        updatedAt: '2026-06-03T00:00:00.000Z',
      },
      {
        taskId: 'tsk_merged_02',
        title: 'Vendor Ledger Scrubbing',
        description: 'Assigned to duplicate username ID that remaps cleanly',
        assignedTo: 'usr_rohan_alias',
        createdBy: managerId,
        categoryId: 'cat_tds_filing',
        priority: 'LOW',
        status: 'IN_PROGRESS',
        isRecurring: false,
        frequency: 'ONE_TIME',
        isLocked: false,
        startDate: '2026-06-04',
        dueDate: '2026-06-22',
        originalDueDate: '2026-06-22',
        carriedForwardCount: 0,
        createdAt: '2026-06-04T00:00:00.000Z',
        updatedAt: '2026-06-04T00:00:00.000Z',
      }
    );

    // Must require confirmation
    const unconfirmed = await apiCall('/api/backup/restore', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'merge.json', backup: mergePayload, mode: 'MERGE', confirm: false },
    });
    assert.equal(unconfirmed.status, 400);

    const mergeRes = await apiCall('/api/backup/restore', {
      method: 'POST',
      token: managerToken,
      body: { filename: 'merge.json', backup: mergePayload, mode: 'MERGE', confirm: true },
    });
    assert.equal(mergeRes.status, 200);
    assert.equal(mergeRes.json.success, true);
    assert.equal(mergeRes.json.mode, 'MERGE');
    assert.equal(mergeRes.json.importedByTable.departments, 1);
    assert.equal(mergeRes.json.importedByTable.categories, 1);
    assert.equal(mergeRes.json.importedByTable.users, 1);
    assert.equal(mergeRes.json.skippedByTable.users, 2); // manager by ID + rohan alias by username
    assert.equal(mergeRes.json.importedByTable.tasks, 2);
    assert.equal(mergeRes.json.skippedByTable.tasks, 1);
    assert.ok(mergeRes.json.safetyBackup.safetyBackupId.startsWith('sbk_'));

    // Verify safety backup can be downloaded by Manager
    const sbDownload = await apiCall(`/api/backup/safety/${mergeRes.json.safetyBackup.safetyBackupId}`, {
      token: managerToken,
    });
    assert.equal(sbDownload.status, 200);
    assert.equal(sbDownload.json.data.tasks.length, 2); // pre-merge had 2 tasks

    // Verify tasks after merge: 1 original + 1 extra + 2 merged = 4 tasks
    const tasksAfter = await apiCall('/api/tasks', { token: managerToken });
    assert.equal(tasksAfter.status, 200);
    assert.equal(tasksAfter.json.tasks.length, 4);
    assert.ok(tasksAfter.json.tasks.some((t: any) => t.taskId === extraTaskId));
    const remappedTask = tasksAfter.json.tasks.find((t: any) => t.taskId === 'tsk_merged_02');
    assert.equal(remappedTask.assignedTo, employeeId);
  });

  it('executes Replace Workspace Data: requires destructive confirmation, isolates workspace, preserves login & sessions safely', async () => {
    // Seed a foreign workspace record directly in driver store to prove Replace NEVER touches other workspaces
    const collections = driver._dumpCollections();
    collections.tasks.set('tsk_foreign_ws', {
      workspaceId: 'other_tenant_ws',
      taskId: 'tsk_foreign_ws',
      title: 'Untouchable Foreign Workspace Task',
    });

    // Reject Replace if confirmReplace is false
    const noReplaceConfirm = await apiCall('/api/backup/restore', {
      method: 'POST',
      token: managerToken,
      body: {
        filename: 'snapshot-v1.json',
        backup: exportedV1,
        mode: 'REPLACE',
        confirm: true,
        confirmReplace: false,
      },
    });
    assert.equal(noReplaceConfirm.status, 400);

    // Execute Replace back to exportedV1 (which had 1 task, 2 users, 1 comment)
    const replaceRes = await apiCall('/api/backup/restore', {
      method: 'POST',
      token: managerToken,
      body: {
        filename: 'snapshot-v1.json',
        backup: exportedV1,
        mode: 'REPLACE',
        confirm: true,
        confirmReplace: true,
      },
    });
    assert.equal(replaceRes.status, 200);
    assert.equal(replaceRes.json.mode, 'REPLACE');
    assert.equal(replaceRes.json.importedByTable.tasks, 1);

    // Verify foreign workspace untouched!
    assert.ok(collections.tasks.has('tsk_foreign_ws'));

    // Verify extra tasks & merged tasks from current workspace were replaced cleanly back to 1 task
    const tasksAfter = await apiCall('/api/tasks', { token: managerToken });
    assert.equal(tasksAfter.status, 200);
    assert.equal(tasksAfter.json.tasks.length, 1);
    assert.equal(tasksAfter.json.tasks[0].title, 'Monthly GST Return Filing');

    // Old employee token was invalidated on Replace, while Manager's active session continues working!
    const staleEmpMe = await apiCall('/api/auth/me', { token: employeeToken });
    assert.equal(staleEmpMe.status, 401);

    // Both Manager & Employee can log in freshly after Replace restore!
    const freshMgrLogin = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'priya.mgr', password: 'ManagerPassword!1' },
    });
    assert.equal(freshMgrLogin.status, 200);

    const freshEmpLogin = await apiCall('/api/auth/login', {
      method: 'POST',
      body: { username: 'rohan.acct', password: 'EmployeePassword!1' },
    });
    assert.equal(freshEmpLogin.status, 200);
    employeeToken = freshEmpLogin.json.token;

    // Creating a new task after restore persists cleanly
    const postRestoreTask = await apiCall('/api/tasks', {
      method: 'POST',
      token: managerToken,
      body: {
        title: 'Post-Restore Audit Check',
        description: 'Verify persistence after restore',
        assignedTo: employeeId,
        priority: 'LOW',
        categoryId: 'cat_general',
        startDate: '2026-06-05',
        dueDate: '2026-06-25',
      },
    });
    assert.equal(postRestoreTask.status, 201);

    const hist = await apiCall('/api/backup/history', { token: managerToken });
    assert.equal(hist.status, 200);
    assert.ok(hist.json.lastRestoreDate);
    assert.ok(hist.json.history.some((h: any) => h.operationType === 'RESTORE_REPLACE' && h.status === 'SUCCESS'));
    assert.ok(hist.json.history.some((h: any) => h.operationType === 'SAFETY_BACKUP' && h.status === 'SUCCESS'));
  });

  it('aborts restore if safety backup fails and rolls back transaction completely on DB error', async () => {
    const beforeDb = await readDb();
    const baseDriver = driver;

    try {
      // 1. Simulate Safety Backup failure
      setStoreDriverForTests({
        ...baseDriver,
        async saveSafetyBackup() {
          throw new Error('Simulated safety snapshot storage outage');
        },
      });

      const safetyFailRes = await apiCall('/api/backup/restore', {
        method: 'POST',
        token: managerToken,
        body: {
          filename: 'snapshot-v1.json',
          backup: exportedV1,
          mode: 'REPLACE',
          confirm: true,
          confirmReplace: true,
        },
      });
      assert.equal(safetyFailRes.status, 503);

      // 2. Simulate Transaction Failure after Safety Backup succeeds
      setStoreDriverForTests({
        ...baseDriver,
        async runTransactionalStateMutation() {
          throw new Error('Simulated PostgreSQL constraint rollback');
        },
      });

      const txFailRes = await apiCall('/api/backup/restore', {
        method: 'POST',
        token: managerToken,
        body: {
          filename: 'snapshot-v1.json',
          backup: exportedV1,
          mode: 'REPLACE',
          confirm: true,
          confirmReplace: true,
        },
      });
      assert.equal(txFailRes.status, 503);
    } finally {
      setStoreDriverForTests(baseDriver);
    }

    const afterDb = await readDb();
    assert.equal(afterDb.tasks.length, beforeDb.tasks.length);
    assert.deepEqual(
      afterDb.tasks.map((t) => t.taskId),
      beforeDb.tasks.map((t) => t.taskId)
    );

    const hist = await apiCall('/api/backup/history', { token: managerToken });
    assert.ok(hist.json.history.some((h: any) => h.status === 'ABORTED'));
    assert.ok(hist.json.history.some((h: any) => h.status === 'FAILED'));
  });

  it('enforces bounded safety backup retention (max 3 per workspace) and verifies helper buildBackupDocument', async () => {
    const db = await readDb();
    const doc = buildBackupDocument(db, {
      projectId: 'neon-postgresql',
      databaseId: 'workhub',
      workspaceId: 'workhub_default',
    });
    assert.equal(doc.backupVersion, '1.0');
    assert.equal(doc.counts?.tasks, db.tasks.length);

    // Perform two more merges so safety backup count exceeds 3 and verify retention stays bounded at 3
    for (let i = 0; i < 3; i += 1) {
      const payload = JSON.parse(JSON.stringify(doc));
      const r = await apiCall('/api/backup/restore', {
        method: 'POST',
        token: managerToken,
        body: { filename: `loop-${i}.json`, backup: payload, mode: 'MERGE', confirm: true },
      });
      assert.equal(r.status, 200);
    }

    const hist = await apiCall('/api/backup/history', { token: managerToken });
    assert.equal(hist.status, 200);
    assert.ok(hist.json.safetyBackups.length <= 3, 'Expected bounded safety backups <= 3');
  });

  it('routes POST /api/backup/preview across all Netlify Function event shapes without mutating DB and returns informative 404s', async () => {
    resetNetlifyInitForTests();
    const invokeNetlify = async (ev: unknown) =>
      (await netlifyHandler(ev, {})) as { statusCode: number; headers?: Record<string, string>; body: string };

    const warmup = await invokeNetlify({ httpMethod: 'GET', path: '/.netlify/functions/api/health', headers: {} });
    assert.equal(warmup.statusCode, 200);

    const beforeDb = await readDb();
    const previewBody = JSON.stringify({
      filename: 'netlify-check.json',
      backup: exportedV1,
      byteSize: 4096,
    });
    const baseHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${managerToken}`,
      'x-requested-with': 'WorkHub',
    };

    const events = [
      {
        httpMethod: 'POST',
        path: '/.netlify/functions/api/backup/preview',
        headers: baseHeaders,
        body: previewBody,
      },
      {
        httpMethod: 'POST',
        path: '/.netlify/functions/api',
        rawUrl: 'https://accountsworkhub.netlify.app/api/backup/preview',
        headers: baseHeaders,
        body: previewBody,
      },
      {
        httpMethod: 'POST',
        path: '/.netlify/functions/api/backup/preview',
        requestPath: '/backup/preview',
        headers: baseHeaders,
        body: previewBody,
      },
      {
        version: '2.0',
        rawPath: '/backup/preview',
        requestContext: { http: { method: 'POST', sourceIp: '127.0.0.1' } },
        headers: baseHeaders,
        body: previewBody,
      },
    ];

    for (const ev of events) {
      const res = await invokeNetlify(ev);
      assert.equal(res.statusCode, 200, `Expected 200 for Netlify event ${JSON.stringify(ev.path ?? ev.rawPath)}`);
      const parsed = JSON.parse(res.body);
      assert.equal(parsed.valid, true);
      assert.equal(parsed.backupVersion, '1.0');
      assert.ok(typeof parsed.totalRecords === 'number' && parsed.totalRecords >= 4);
      assert.equal(parsed.counts.tasks, 1);
    }

    // Malformed JSON sent to Netlify /api/backup/preview returns 400 JSON, never 404
    const malformedNetlifyRes = await invokeNetlify({
      httpMethod: 'POST',
      path: '/.netlify/functions/api/backup/preview',
      headers: baseHeaders,
      body: '{invalid-json',
    });
    assert.equal(malformedNetlifyRes.statusCode, 400);
    assert.equal(JSON.parse(malformedNetlifyRes.body).code, 'MalformedJsonError');

    const afterDb = await readDb();
    assert.deepEqual(afterDb.tasks, beforeDb.tasks);
    assert.deepEqual(afterDb.users, beforeDb.users);

    const missingRes = await apiCall('/api/backup/nonexistent-route', {
      method: 'POST',
      token: managerToken,
      body: {},
    });
    assert.equal(missingRes.status, 404);
    assert.equal(missingRes.json.code, 'ApiRouteNotFound');
    assert.match(missingRes.json.error, /POST \/api\/backup\/nonexistent-route/);
  });
});
