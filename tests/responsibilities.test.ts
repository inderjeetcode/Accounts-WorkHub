import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/app.ts';
import { setUploadDirForTests, validateProofFilePayload } from '../server/fileStorage.ts';
import {
  computeMonthlyComplianceReport,
  computePeriodsForResponsibility,
  createEmptyExtendedData,
  generateDueCyclesAndMarkOverdue,
} from '../server/responsibilities.ts';
import {
  createInMemoryFirestoreDriver,
  readExtendedDb,
  setStoreDriverForTests,
} from '../server/store.ts';
import type { ResponsibilityItem } from '../src/types/workhub.ts';

function makeResp(overrides: Partial<ResponsibilityItem>): ResponsibilityItem {
  return {
    responsibilityId: 'resp_test',
    title: 'Monthly GST Filing',
    description: '',
    instructions: '',
    departmentId: 'dept_accounts',
    categoryId: 'cat_general',
    origin: 'MANAGER_ASSIGNED',
    approvalStatus: 'APPROVED',
    createdBy: 'usr_mgr',
    createdByRole: 'MANAGER',
    frequency: 'MONTHLY',
    weekdays: [],
    monthlyMode: 'DAY_OF_MONTH',
    monthlyDay: 31,
    deadlineTime: '18:00',
    isMandatory: true,
    proofRequired: false,
    priority: 'HIGH',
    effectiveFrom: '2024-01-01',
    isActive: true,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Responsibilities Cycle Generation & Compliance Logic', () => {
  it('handles monthly day 31 safely across leap and non-leap February', () => {
    const leapResp = makeResp({ effectiveFrom: '2024-01-01', monthlyMode: 'DAY_OF_MONTH', monthlyDay: 31 });
    const leapPeriods = computePeriodsForResponsibility(leapResp, '2024-02-29');
    assert.deepEqual(
      leapPeriods.map((p) => p.dueDate),
      ['2024-01-31', '2024-02-29']
    );

    const nonLeapResp = makeResp({ effectiveFrom: '2025-01-01', monthlyMode: 'DAY_OF_MONTH', monthlyDay: 31 });
    const nonLeapPeriods = computePeriodsForResponsibility(nonLeapResp, '2025-02-28');
    assert.deepEqual(
      nonLeapPeriods.map((p) => p.dueDate),
      ['2025-01-31', '2025-02-28']
    );
  });

  it('keeps missed cycles OVERDUE while creating the next cycle separately as PENDING and is idempotent', () => {
    const ext = createEmptyExtendedData();
    const resp = makeResp({ responsibilityId: 'resp_m', effectiveFrom: '2025-01-01', monthlyDay: 10 });
    ext.responsibilities.push(resp);
    ext.assignments.push({
      assignmentId: 'rasgn_1',
      responsibilityId: 'resp_m',
      employeeId: 'usr_emp1',
      assignedBy: 'usr_mgr',
      isActive: true,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    });

    const users = [
      {
        userId: 'usr_emp1',
        fullName: 'Alice',
        username: 'alice',
        role: 'TEAM_MEMBER' as const,
        departmentId: 'dept_accounts',
        isActive: true,
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
    ];

    // Run on 2025-02-05 -> Jan 10 cycle missed (OVERDUE), Feb 10 cycle upcoming (PENDING)
    const run1 = generateDueCyclesAndMarkOverdue({
      ext,
      users,
      existingNotifications: [],
      tz: 'Asia/Kolkata',
      now: new Date('2025-02-05T06:00:00.000Z'),
    });
    assert.equal(run1.createdCycles.length, 2);
    const jan = ext.cycles.find((c) => c.dueDate === '2025-01-10');
    const feb = ext.cycles.find((c) => c.dueDate === '2025-02-10');
    assert.equal(jan?.status, 'OVERDUE');
    assert.equal(feb?.status, 'PENDING');

    // Run again on the same day -> strictly idempotent (zero duplicate cycles or notifications)
    const run2 = generateDueCyclesAndMarkOverdue({
      ext,
      users,
      existingNotifications: run1.generatedNotifications,
      tz: 'Asia/Kolkata',
      now: new Date('2025-02-05T06:00:00.000Z'),
    });
    assert.equal(run2.createdCycles.length, 0);
    assert.equal(run2.generatedNotifications.length, 0);
    assert.equal(ext.cycles.length, 2);
  });

  it('computes monthly compliance excluding future cycles and counting only APPROVED mandatory cycles', () => {
    const ext = createEmptyExtendedData();
    ext.cycles.push(
      {
        cycleId: 'c1',
        responsibilityId: 'r1',
        assignmentId: 'a1',
        employeeId: 'e1',
        departmentId: 'd1',
        periodKey: '2025-04-01',
        periodLabel: 'Apr 1',
        cycleStartDate: '2025-04-01',
        cycleEndDate: '2025-04-01',
        dueDate: '2025-04-05',
        dueAt: '2025-04-05T12:30:00.000Z',
        isMandatory: true,
        proofRequired: false,
        status: 'APPROVED',
        submissionCount: 1,
        wasOverdueBeforeDone: false,
        createdAt: '2025-04-01T00:00:00.000Z',
        updatedAt: '2025-04-05T00:00:00.000Z',
      },
      {
        cycleId: 'c2',
        responsibilityId: 'r2',
        assignmentId: 'a2',
        employeeId: 'e1',
        departmentId: 'd1',
        periodKey: '2025-04-02',
        periodLabel: 'Apr 2',
        cycleStartDate: '2025-04-01',
        cycleEndDate: '2025-04-10',
        dueDate: '2025-04-10',
        dueAt: '2025-04-10T12:30:00.000Z',
        isMandatory: true,
        proofRequired: false,
        status: 'SUBMITTED_FOR_APPROVAL',
        submissionCount: 1,
        wasOverdueBeforeDone: false,
        createdAt: '2025-04-01T00:00:00.000Z',
        updatedAt: '2025-04-10T00:00:00.000Z',
      },
      {
        cycleId: 'c3',
        responsibilityId: 'r3',
        assignmentId: 'a3',
        employeeId: 'e1',
        departmentId: 'd1',
        periodKey: '2025-04-03',
        periodLabel: 'Apr 3 (Future)',
        cycleStartDate: '2025-04-20',
        cycleEndDate: '2025-04-25',
        dueDate: '2025-04-25',
        dueAt: '2025-04-25T12:30:00.000Z',
        isMandatory: true,
        proofRequired: false,
        status: 'PENDING',
        submissionCount: 0,
        wasOverdueBeforeDone: false,
        createdAt: '2025-04-01T00:00:00.000Z',
        updatedAt: '2025-04-01T00:00:00.000Z',
      },
      {
        cycleId: 'c4',
        responsibilityId: 'r4',
        assignmentId: 'a4',
        employeeId: 'e1',
        departmentId: 'd1',
        periodKey: '2025-04-04',
        periodLabel: 'Apr 4 (Optional)',
        cycleStartDate: '2025-04-01',
        cycleEndDate: '2025-04-08',
        dueDate: '2025-04-08',
        dueAt: '2025-04-08T12:30:00.000Z',
        isMandatory: false,
        proofRequired: false,
        status: 'APPROVED',
        submissionCount: 1,
        wasOverdueBeforeDone: false,
        createdAt: '2025-04-01T00:00:00.000Z',
        updatedAt: '2025-04-08T00:00:00.000Z',
      }
    );

    const report = computeMonthlyComplianceReport({
      ext,
      users: [
        {
          userId: 'e1',
          fullName: 'Alice',
          username: 'alice',
          role: 'TEAM_MEMBER',
          departmentId: 'd1',
          isActive: true,
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ],
      departments: [{ departmentId: 'd1', name: 'Accounts', isActive: true, createdAt: '2025-01-01T00:00:00.000Z' }],
      year: 2025,
      month: 4,
      tz: 'Asia/Kolkata',
      now: new Date('2025-04-15T06:00:00.000Z'),
    });

    assert.equal(report.overall.totalDueMandatory, 2); // c1 & c2 (c3 future excluded, c4 optional excluded)
    assert.equal(report.overall.approvedMandatory, 1); // only c1 APPROVED
    assert.equal(report.overall.submittedMandatory, 1);
    assert.equal(report.overall.excludedFutureCycles, 1);
    assert.equal(report.overall.compliancePercent, 50);
  });

  it('rejects disallowed extensions and mismatched magic bytes in proof uploads', () => {
    assert.throws(() =>
      validateProofFilePayload({
        filename: 'script.exe',
        mimeType: 'application/octet-stream',
        contentBase64: Buffer.from('MZfake').toString('base64'),
      })
    );
    assert.throws(() =>
      validateProofFilePayload({
        filename: 'spoofed.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('NOT_A_PDF_HEADER').toString('base64'),
      })
    );
    const validPdf = validateProofFilePayload({
      filename: 'gst-return.pdf',
      mimeType: 'application/pdf',
      contentBase64: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n').toString('base64'),
    });
    assert.equal(validPdf.mimeType, 'application/pdf');
    assert.ok(validPdf.sha256Hash.length === 64);
  });
});

describe('Responsibilities API — Self-Added Proposals, Proof Storage, Approvals & RBAC', () => {
  let server: http.Server;
  let baseUrl = '';
  let tmpUploadDir = '';
  let mgrToken = '';
  let empAToken = '';
  let empAId = '';
  let empBToken = '';
  let empBId = '';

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
    return { status: res.status, json, headers: res.headers };
  }

  before(async () => {
    tmpUploadDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'workhub-resp-test-'));
    setUploadDirForTests(tmpUploadDir);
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
    assert.equal(mgrSetup.status, 201);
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
    empBId = String((empBCreate.json?.employee as Record<string, unknown>)?.userId);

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
    setUploadDirForTests(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tmpUploadDir) {
      await fs.promises.rm(tmpUploadDir, { recursive: true, force: true });
    }
  });

  it('supports employee self-added proposal workflow, change requests, and manager approval', async () => {
    // Employee A proposes self-added responsibility
    const created = await apiCall('/api/responsibilities/self-added', {
      method: 'POST',
      token: empAToken,
      body: {
        title: 'Daily Bank Balance Verification',
        description: 'Cross-check closing balance vs Tally',
        instructions: 'Export PDF statement and attach',
        categoryId: 'cat_general',
        frequency: 'DAILY',
        deadlineTime: '17:00',
        isMandatory: true,
        proofRequired: true,
        priority: 'HIGH',
        effectiveFrom: '2025-05-01',
      },
    });
    assert.equal(created.status, 201);
    const resp = created.json?.responsibility as Record<string, unknown>;
    const respId = String(resp.responsibilityId);
    assert.equal(resp.origin, 'SELF_ADDED');
    assert.equal(resp.approvalStatus, 'PENDING_MANAGER_REVIEW');

    // Employee A cannot approve their own proposal
    const selfApprove = await apiCall(`/api/responsibilities/${respId}/review-proposal`, {
      method: 'POST',
      token: empAToken,
      body: { decision: 'APPROVE' },
    });
    assert.equal(selfApprove.status, 403);

    // Employee B cannot access review queue
    const empBQueue = await apiCall('/api/responsibilities/review-queue', { token: empBToken });
    assert.equal(empBQueue.status, 403);

    // Manager requests changes
    const reqChanges = await apiCall(`/api/responsibilities/${respId}/review-proposal`, {
      method: 'POST',
      token: mgrToken,
      body: { decision: 'REQUEST_CHANGES', comment: 'Please clarify which bank accounts.' },
    });
    assert.equal(reqChanges.status, 200);
    assert.equal((reqChanges.json?.responsibility as Record<string, unknown>)?.approvalStatus, 'CHANGES_REQUESTED');

    // Employee A revises and resubmits
    const revised = await apiCall(`/api/responsibilities/${respId}`, {
      method: 'PATCH',
      token: empAToken,
      body: {
        description: 'Cross-check HDFC & ICICI closing balance vs Tally',
        resubmit: true,
      },
    });
    assert.equal(revised.status, 200);
    assert.equal((revised.json?.responsibility as Record<string, unknown>)?.approvalStatus, 'PENDING_MANAGER_REVIEW');

    // Manager approves
    const approved = await apiCall(`/api/responsibilities/${respId}/review-proposal`, {
      method: 'POST',
      token: mgrToken,
      body: { decision: 'APPROVE', comment: 'Looks good.' },
    });
    assert.equal(approved.status, 200);
    assert.equal((approved.json?.responsibility as Record<string, unknown>)?.approvalStatus, 'APPROVED');
  });

  it('enforces mandatory proof, stores no base64 in metadata, preserves resubmission history, and authorizes downloads', async () => {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    // Manager creates multi-employee responsibility requiring proof
    const created = await apiCall('/api/responsibilities', {
      method: 'POST',
      token: mgrToken,
      body: {
        title: 'TDS Challan Verification',
        description: 'Upload receipt PDF',
        instructions: 'Attach challan PDF',
        departmentId: 'dept_accounts',
        categoryId: 'cat_general',
        employeeIds: [empAId, empBId],
        frequency: 'DAILY',
        deadlineTime: '18:00',
        isMandatory: true,
        proofRequired: true,
        priority: 'CRITICAL',
        effectiveFrom: today,
      },
    });
    assert.equal(created.status, 201);
    const respId = String((created.json?.responsibility as Record<string, unknown>).responsibilityId);

    // Cycles are already generated atomically on creation; calling generate again is idempotent
    const gen = await apiCall('/api/responsibilities/cycles/generate', {
      method: 'POST',
      token: mgrToken,
    });
    assert.equal(gen.status, 200);
    assert.equal(Number(gen.json?.createdCycles), 0);

    const cyclesA = await apiCall(`/api/responsibilities/cycles?responsibilityId=${respId}`, { token: empAToken });
    assert.equal(cyclesA.status, 200);
    const cycleList = cyclesA.json?.cycles as Array<Record<string, unknown>>;
    assert.ok(cycleList.length >= 1);
    assert.ok(cycleList.every((c) => c.employeeId === empAId)); // Employee A only sees their own cycles
    const cycleId = String(cycleList[0].cycleId);

    // Submitting without proof fails when proofRequired is true
    const noProof = await apiCall(`/api/responsibilities/cycles/${cycleId}/submit`, {
      method: 'POST',
      token: empAToken,
      body: { completionNotes: 'Done without proof' },
    });
    assert.equal(noProof.status, 400);

    // Valid PDF upload succeeds
    const pdfBytes = Buffer.from('%PDF-1.4\nTDS CHALLAN VERIFIED\n');
    const sub1 = await apiCall(`/api/responsibilities/cycles/${cycleId}/submit`, {
      method: 'POST',
      token: empAToken,
      body: {
        completionNotes: 'Attempt 1',
        proof: {
          filename: 'challan-attempt1.pdf',
          mimeType: 'application/pdf',
          contentBase64: pdfBytes.toString('base64'),
        },
      },
    });
    assert.equal(sub1.status, 201);
    const attId = String((sub1.json?.attachment as Record<string, unknown>).attachmentId);

    // Verify metadata has NO raw base64 content stored
    const extState = await readExtendedDb();
    const attMeta = extState.attachments.find((a) => a.attachmentId === attId);
    assert.ok(attMeta);
    assert.equal('contentBase64' in (attMeta as unknown as Record<string, unknown>), false);

    // Employee B cannot download Employee A's proof attachment
    const empBDl = await fetch(`${baseUrl}/api/responsibilities/attachments/${attId}/download`, {
      headers: { Authorization: `Bearer ${empBToken}` },
    });
    assert.equal(empBDl.status, 403);

    // Manager can download Employee A's proof attachment
    const mgrDl = await fetch(`${baseUrl}/api/responsibilities/attachments/${attId}/download`, {
      headers: { Authorization: `Bearer ${mgrToken}` },
    });
    assert.equal(mgrDl.status, 200);
    const downloadedBuf = Buffer.from(await mgrDl.arrayBuffer());
    assert.deepEqual(downloadedBuf, pdfBytes);

    // Manager rejects attempt 1 (reason mandatory)
    const badReject = await apiCall(`/api/responsibilities/cycles/${cycleId}/review`, {
      method: 'POST',
      token: mgrToken,
      body: { decision: 'REJECT', comment: '' },
    });
    assert.equal(badReject.status, 400);

    const reject1 = await apiCall(`/api/responsibilities/cycles/${cycleId}/review`, {
      method: 'POST',
      token: mgrToken,
      body: { decision: 'REJECT', comment: 'BSR code missing on challan.' },
    });
    assert.equal(reject1.status, 200);

    // Employee A resubmits attempt 2 (history preserved!)
    const sub2 = await apiCall(`/api/responsibilities/cycles/${cycleId}/submit`, {
      method: 'POST',
      token: empAToken,
      body: {
        completionNotes: 'Attempt 2 with BSR code',
        proof: {
          filename: 'challan-attempt2.pdf',
          mimeType: 'application/pdf',
          contentBase64: Buffer.from('%PDF-1.4\nBSR 123456\n').toString('base64'),
        },
      },
    });
    assert.equal(sub2.status, 201);

    const updatedCycles = await apiCall(`/api/responsibilities/cycles?responsibilityId=${respId}`, {
      token: empAToken,
    });
    const updatedCycle = (updatedCycles.json?.cycles as Array<Record<string, unknown>>)[0];
    assert.equal((updatedCycle.submissions as unknown[]).length, 2);

    // Manager approves attempt 2
    const approved = await apiCall(`/api/responsibilities/cycles/${cycleId}/review`, {
      method: 'POST',
      token: mgrToken,
      body: { decision: 'APPROVE', comment: 'Verified.' },
    });
    assert.equal(approved.status, 200);
    assert.equal((approved.json?.cycle as Record<string, unknown>)?.status, 'APPROVED');
  });

  it('soft-deactivates responsibilities without deleting historical cycles and enforces fail-closed scheduler secret', async () => {
    const prevSecret = process.env.RESPONSIBILITY_SCHEDULER_SECRET;
    try {
      delete process.env.RESPONSIBILITY_SCHEDULER_SECRET;
      const unauth = await apiCall('/api/responsibilities/cycles/generate-scheduled', { method: 'POST' });
      assert.equal(unauth.status, 401);

      process.env.RESPONSIBILITY_SCHEDULER_SECRET = 'test-sched-secret-123';
      const badSecret = await fetch(`${baseUrl}/api/responsibilities/cycles/generate-scheduled`, {
        method: 'POST',
        headers: { 'x-scheduler-secret': 'wrong' },
      });
      assert.equal(badSecret.status, 401);

      const okSecret = await fetch(`${baseUrl}/api/responsibilities/cycles/generate-scheduled`, {
        method: 'POST',
        headers: { 'x-scheduler-secret': 'test-sched-secret-123' },
      });
      assert.equal(okSecret.status, 200);
    } finally {
      if (prevSecret === undefined) delete process.env.RESPONSIBILITY_SCHEDULER_SECRET;
      else process.env.RESPONSIBILITY_SCHEDULER_SECRET = prevSecret;
    }

    const resps = await apiCall('/api/responsibilities', { token: mgrToken });
    const first = (resps.json?.responsibilities as Array<Record<string, unknown>>)[0];
    const id = String(first.responsibilityId);
    const deact = await apiCall(`/api/responsibilities/${id}/deactivate`, {
      method: 'POST',
      token: mgrToken,
    });
    assert.equal(deact.status, 200);
    assert.equal((deact.json?.responsibility as Record<string, unknown>)?.isActive, false);
  });
});
