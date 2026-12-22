import crypto from 'node:crypto';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import type {
  AppNotification,
  ResponsibilityAttachment,
  ResponsibilityCycle,
  ResponsibilityCycleView,
  ResponsibilityDashboardSummary,
  ResponsibilityFrequency,
  ResponsibilityItem,
  ResponsibilityMonthlyMode,
  ResponsibilityPriority,
  ResponsibilitySubmission,
  ResponsibilityView,
  TaskDeadlineExtensionRequest,
  UserProfile,
} from '../src/types/workhub.ts';
import {
  DEFAULT_TIMEZONE,
  daysBetween,
  getEndOfMonth,
  getStartOfMonth,
  getTodayInTimezone,
  isValidDateString,
} from './dateUtils.ts';
import {
  formatSafeContentDisposition,
  readProofFile,
  storeProofFile,
  validateProofFilePayload,
} from './fileStorage.ts';
import { enrichTasks } from './mis.ts';
import {
  appendResponsibilityAudit,
  computeMonthlyComplianceReport,
  ensureAssignmentsForApprovedResponsibility,
  generateDueCyclesAndMarkOverdue,
} from './responsibilities.ts';
import {
  getActiveStoreInfo,
  mutateDb,
  mutateExtendedDb,
  readDb,
  readExtendedDb,
} from './store.ts';
import {
  buildTaskDeadlineReminders,
  isValidTimeHHMM,
  localDateTimeToISO,
  resolveTaskEffectiveDeadlineISO,
} from './taskTimeline.ts';

interface AuthReq extends Request {
  user?: UserProfile;
}

const VALID_RESP_FREQUENCIES: ResponsibilityFrequency[] = [
  'DAILY',
  'WEEKLY',
  'MONTHLY',
  'QUARTERLY',
  'HALF_YEARLY',
  'YEARLY',
  'CUSTOM',
];
const VALID_RESP_PRIORITIES: ResponsibilityPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const VALID_MONTHLY_MODES: ResponsibilityMonthlyMode[] = ['DAY_OF_MONTH', 'LAST_DAY'];

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
}

function asyncHandler(fn: (req: AuthReq, res: Response, next: NextFunction) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as AuthReq, res, next)).catch(next);
  };
}

function parseDeadlineInput(body: Record<string, unknown>, tz: string): string | null {
  if (typeof body.requestedDeadlineAt === 'string' && !Number.isNaN(Date.parse(body.requestedDeadlineAt))) {
    return new Date(Date.parse(body.requestedDeadlineAt)).toISOString();
  }
  if (typeof body.newDeadlineAt === 'string' && !Number.isNaN(Date.parse(body.newDeadlineAt))) {
    return new Date(Date.parse(body.newDeadlineAt)).toISOString();
  }
  const datePart = body.requestedDeadlineDate ?? body.newDeadlineDate ?? body.deadlineDate;
  const timePart = body.requestedDeadlineTime ?? body.newDeadlineTime ?? body.deadlineTime ?? '18:00';
  if (isValidDateString(datePart)) {
    return localDateTimeToISO(datePart, isValidTimeHHMM(timePart) ? timePart : '18:00', tz);
  }
  return null;
}

function safeCompareSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildResponsibilityViews(params: {
  ext: Awaited<ReturnType<typeof readExtendedDb>>;
  db: Awaited<ReturnType<typeof readDb>>;
}): ResponsibilityView[] {
  const { ext, db } = params;
  const deptMap = new Map(db.departments.map((d) => [d.departmentId, d]));
  const catMap = new Map(db.categories.map((c) => [c.categoryId, c]));
  const userMap = new Map(db.users.map((u) => [u.userId, u]));

  return ext.responsibilities.map((r) => {
    const dept = deptMap.get(r.departmentId);
    const cat = catMap.get(r.categoryId);
    const creator = userMap.get(r.createdBy);
    const reviewer = r.reviewedBy ? userMap.get(r.reviewedBy) : undefined;
    const assignedIds = ext.assignments
      .filter((a) => a.responsibilityId === r.responsibilityId && a.isActive)
      .map((a) => a.employeeId);
    const assignedEmployees = assignedIds
      .map((id) => userMap.get(id))
      .filter((u): u is UserProfile => Boolean(u))
      .map((u) => ({
        userId: u.userId,
        fullName: u.fullName,
        departmentId: u.departmentId,
        isActive: u.isActive,
      }));
    const cycles = ext.cycles.filter((c) => c.responsibilityId === r.responsibilityId);
    return {
      ...r,
      departmentName: dept?.name ?? 'Accounts',
      categoryName: cat?.name ?? 'General Accounts',
      categoryColor: cat?.color ?? '#6652ED',
      createdByName: creator?.fullName ?? 'Unknown User',
      reviewedByName: reviewer?.fullName,
      assignedEmployees,
      pendingCyclesCount: cycles.filter((c) => c.status === 'PENDING' || c.status === 'REJECTED').length,
      overdueCyclesCount: cycles.filter((c) => c.status === 'OVERDUE').length,
      approvedCyclesCount: cycles.filter((c) => c.status === 'APPROVED').length,
    };
  });
}

function buildCycleViews(params: {
  ext: Awaited<ReturnType<typeof readExtendedDb>>;
  db: Awaited<ReturnType<typeof readDb>>;
  cycles: ResponsibilityCycle[];
  today: string;
}): ResponsibilityCycleView[] {
  const { ext, db, cycles, today } = params;
  const respMap = new Map(ext.responsibilities.map((r) => [r.responsibilityId, r]));
  const deptMap = new Map(db.departments.map((d) => [d.departmentId, d]));
  const catMap = new Map(db.categories.map((c) => [c.categoryId, c]));
  const userMap = new Map(db.users.map((u) => [u.userId, u]));
  const attMap = new Map(ext.attachments.map((a) => [a.attachmentId, a]));

  const subsByCycle = new Map<string, ResponsibilitySubmission[]>();
  for (const s of ext.submissions) {
    const arr = subsByCycle.get(s.cycleId) ?? [];
    arr.push(s);
    subsByCycle.set(s.cycleId, arr);
  }

  return cycles
    .map((c): ResponsibilityCycleView => {
      const resp = respMap.get(c.responsibilityId);
      const dept = deptMap.get(c.departmentId);
      const cat = resp ? catMap.get(resp.categoryId) : undefined;
      const emp = userMap.get(c.employeeId);
      const approver = c.approvedBy ? userMap.get(c.approvedBy) : undefined;
      const rejector = c.rejectedBy ? userMap.get(c.rejectedBy) : undefined;
      const isOverdue = c.status === 'OVERDUE' || (c.status === 'PENDING' && c.dueDate < today);
      const diff = daysBetween(today, c.dueDate);
      const isDueToday = !isOverdue && c.status !== 'APPROVED' && diff === 0;
      const isDueSoon = !isOverdue && c.status !== 'APPROVED' && diff > 0 && diff <= 3;

      const subs = (subsByCycle.get(c.cycleId) ?? [])
        .sort((a, b) => b.attemptNumber - a.attemptNumber)
        .map((s) => {
          const att = s.attachmentId ? attMap.get(s.attachmentId) : undefined;
          return {
            ...s,
            attachment: att
              ? {
                  attachmentId: att.attachmentId,
                  originalFilename: att.originalFilename,
                  mimeType: att.mimeType,
                  byteSize: att.byteSize,
                  uploadedAt: att.uploadedAt,
                }
              : null,
          };
        });

      return {
        ...c,
        responsibilityTitle: resp?.title ?? 'Responsibility',
        responsibilityDescription: resp?.description ?? '',
        instructions: resp?.instructions ?? '',
        origin: resp?.origin ?? 'MANAGER_ASSIGNED',
        frequency: resp?.frequency ?? 'MONTHLY',
        priority: resp?.priority ?? 'MEDIUM',
        categoryName: cat?.name ?? 'General Accounts',
        categoryColor: cat?.color ?? '#6652ED',
        departmentName: dept?.name ?? 'Accounts',
        employeeName: emp?.fullName ?? 'Unknown Employee',
        approvedByName: approver?.fullName,
        rejectedByName: rejector?.fullName,
        isDueToday,
        isDueSoon,
        isOverdue,
        submissions: subs,
      };
    })
    .sort((a, b) => (a.dueDate === b.dueDate ? (a.createdAt > b.createdAt ? -1 : 1) : a.dueDate > b.dueDate ? -1 : 1));
}

function validateSchedulePayload(body: Record<string, unknown>, fallbackStart: string):
  | {
      ok: true;
      frequency: ResponsibilityFrequency;
      weekdays: number[];
      monthlyMode: ResponsibilityMonthlyMode;
      monthlyDay?: number;
      customIntervalDays?: number;
      deadlineTime: string;
      effectiveFrom: string;
      effectiveUntil?: string;
    }
  | { ok: false; error: string } {
  const rawFreq = String(body.frequency || 'MONTHLY').toUpperCase();
  if (!VALID_RESP_FREQUENCIES.includes(rawFreq as ResponsibilityFrequency)) {
    return { ok: false, error: `Invalid frequency "${rawFreq}".` };
  }
  const frequency = rawFreq as ResponsibilityFrequency;
  const effectiveFrom = isValidDateString(body.effectiveFrom) ? body.effectiveFrom : fallbackStart;
  const effectiveUntil =
    body.effectiveUntil === undefined || body.effectiveUntil === null || body.effectiveUntil === ''
      ? undefined
      : isValidDateString(body.effectiveUntil)
        ? body.effectiveUntil
        : null;
  if (effectiveUntil === null) {
    return { ok: false, error: 'Effective Until date must use YYYY-MM-DD format.' };
  }
  if (effectiveUntil && effectiveUntil < effectiveFrom) {
    return { ok: false, error: 'Effective Until date cannot be before Effective From date.' };
  }

  const deadlineTime = isValidTimeHHMM(body.deadlineTime) ? String(body.deadlineTime).trim() : '18:00';

  let weekdays: number[] = [];
  if (frequency === 'WEEKLY') {
    const raw = Array.isArray(body.weekdays) ? body.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
    weekdays = raw.length > 0 ? [...new Set(raw)].sort() : [1];
  }

  const monthlyModeRaw = String(body.monthlyMode || 'DAY_OF_MONTH').toUpperCase();
  const monthlyMode: ResponsibilityMonthlyMode = VALID_MONTHLY_MODES.includes(monthlyModeRaw as ResponsibilityMonthlyMode)
    ? (monthlyModeRaw as ResponsibilityMonthlyMode)
    : 'DAY_OF_MONTH';

  let monthlyDay: number | undefined;
  if (frequency === 'MONTHLY' || frequency === 'QUARTERLY' || frequency === 'HALF_YEARLY' || frequency === 'YEARLY') {
    if (monthlyMode === 'DAY_OF_MONTH') {
      const parsed = Number(body.monthlyDay ?? 5);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 31) {
        return { ok: false, error: 'Monthly deadline day must be an integer between 1 and 31.' };
      }
      monthlyDay = parsed;
    }
  }

  let customIntervalDays: number | undefined;
  if (frequency === 'CUSTOM') {
    const parsed = Number(body.customIntervalDays ?? 30);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
      return { ok: false, error: 'Custom interval must be between 1 and 365 days.' };
    }
    customIntervalDays = parsed;
  }

  return {
    ok: true,
    frequency,
    weekdays,
    monthlyMode,
    monthlyDay,
    customIntervalDays,
    deadlineTime,
    effectiveFrom,
    effectiveUntil,
  };
}

export function registerExtendedRoutes(
  app: Express,
  deps: { requireAuth: RequestHandler; requireManager: RequestHandler }
): void {
  const { requireAuth, requireManager } = deps;

  // ===========================================================================
  // TASK TIMELINE & DEADLINE EXTENSION ROUTES
  // ===========================================================================

  // Idempotent Start Work endpoint: records actualStartAt ONLY once on first start.
  app.post('/api/tasks/:taskId/start-work', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const taskId = req.params.taskId;
    const isMgr = req.user!.role === 'MANAGER';
    const result = await mutateDb((db) => {
      const task = db.tasks.find((t) => t.taskId === taskId);
      if (!task) return { error: 'Task not found.', status: 404 as const };
      if (!isMgr && task.assignedTo !== req.user!.userId && task.createdBy !== req.user!.userId) {
        return { error: 'You do not have permission to start this task.', status: 403 as const };
      }
      if (task.status === 'COMPLETED') {
        return { error: 'Completed tasks cannot be restarted via Start Work.', status: 400 as const };
      }

      const now = new Date().toISOString();
      let alreadyStarted = false;
      if (!task.actualStartAt) {
        task.actualStartAt = now;
        const inst = db.taskInstances.find((i) => i.taskId === task.taskId);
        if (task.status === 'TO_DO') {
          task.status = 'IN_PROGRESS';
          if (inst) inst.status = 'IN_PROGRESS';
        }
        task.updatedAt = now;
        db.activityLogs.push({
          logId: makeId('log'),
          taskId: task.taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: req.user!.userId,
          userName: req.user!.fullName,
          action: 'TASK_STARTED',
          changes: `Started work at ${now}`,
          timestamp: now,
        });
      } else {
        alreadyStarted = true;
      }

      const view = enrichTasks(db, [task], db.settings.timezone)[0];
      return { task: view, alreadyStarted, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ task: result.task, alreadyStarted: result.alreadyStarted });
  }));

  app.get('/api/tasks/:taskId/extension-requests', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const task = db.tasks.find((t) => t.taskId === req.params.taskId);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (req.user!.role !== 'MANAGER' && task.assignedTo !== req.user!.userId && task.createdBy !== req.user!.userId) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const items = ext.taskExtensions
      .filter((e) => e.taskId === task.taskId)
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
    res.json({
      originalDeadlineAt:
        task.originalDeadlineAt ?? resolveTaskEffectiveDeadlineISO(task, db.settings.timezone),
      currentDeadlineAt: resolveTaskEffectiveDeadlineISO(task, db.settings.timezone),
      extensions: items,
    });
  }));

  app.post('/api/tasks/:taskId/extension-requests', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const taskId = req.params.taskId;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1500) : '';
    if (reason.length < 3) {
      res.status(400).json({ error: 'Please provide a clear reason for the deadline extension.' });
      return;
    }

    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const task = db.tasks.find((t) => t.taskId === taskId);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (req.user!.role !== 'MANAGER' && task.assignedTo !== req.user!.userId && task.createdBy !== req.user!.userId) {
      res.status(403).json({ error: 'You do not have permission to request an extension for this task.' });
      return;
    }
    if (task.status === 'COMPLETED') {
      res.status(400).json({ error: 'Cannot request a deadline extension for a completed task.' });
      return;
    }

    const requestedDeadlineAt = parseDeadlineInput(body, tz);
    if (!requestedDeadlineAt) {
      res.status(400).json({ error: 'A valid requested new deadline date/time is required.' });
      return;
    }

    const previousDeadlineAt = resolveTaskEffectiveDeadlineISO(task, tz) ?? new Date().toISOString();
    if (Date.parse(requestedDeadlineAt) <= Date.parse(previousDeadlineAt)) {
      res.status(400).json({ error: 'Requested deadline must be later than the current deadline.' });
      return;
    }

    let attachmentMeta: ResponsibilityAttachment | null = null;
    const rawAttachment = body.attachment as { filename?: string; mimeType?: string; contentBase64?: string } | undefined;
    const requestId = makeId('text');
    const now = new Date().toISOString();

    if (rawAttachment && rawAttachment.contentBase64) {
      let validated;
      try {
        validated = validateProofFilePayload({
          filename: String(rawAttachment.filename || 'supporting_proof'),
          mimeType: rawAttachment.mimeType,
          contentBase64: rawAttachment.contentBase64,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid attachment.' });
        return;
      }
      const stored = await storeProofFile(getActiveStoreInfo().workspaceId, validated);
      attachmentMeta = {
        attachmentId: makeId('att'),
        entityType: 'TASK_EXTENSION_REQUEST',
        entityId: requestId,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        originalFilename: stored.originalFilename,
        mimeType: stored.mimeType,
        byteSize: stored.byteSize,
        sha256Hash: stored.sha256Hash,
        uploadedBy: req.user!.userId,
        uploadedAt: now,
      };
    }

    const created = await mutateExtendedDb((ext) => {
      const hasPending = ext.taskExtensions.some((e) => e.taskId === taskId && e.status === 'PENDING');
      if (hasPending) {
        return { error: 'A pending deadline extension request already exists for this task.', status: 409 as const };
      }
      const entry: TaskDeadlineExtensionRequest = {
        requestId,
        taskId,
        requestedBy: req.user!.userId,
        requestedByName: req.user!.fullName,
        entryType: 'EMPLOYEE_REQUEST',
        previousDeadlineAt,
        requestedDeadlineAt,
        reason,
        status: 'PENDING',
        attachmentId: attachmentMeta?.attachmentId,
        attachmentFilename: attachmentMeta?.originalFilename,
        createdAt: now,
      };
      ext.taskExtensions.push(entry);
      if (attachmentMeta) ext.attachments.push(attachmentMeta);
      return { entry, status: 201 as const };
    });

    if ('error' in created) {
      res.status(created.status).json({ error: created.error });
      return;
    }

    await mutateDb((mDb) => {
      mDb.activityLogs.push({
        logId: makeId('log'),
        taskId,
        taskTitle: task.title,
        instanceId: task.instanceId,
        userId: req.user!.userId,
        userName: req.user!.fullName,
        action: 'DEADLINE_EXTENSION_REQUESTED',
        changes: `Requested deadline extension to ${requestedDeadlineAt} (Reason: ${reason})`,
        timestamp: now,
      });
      for (const mgr of mDb.users.filter((u) => u.role === 'MANAGER' && u.isActive)) {
        mDb.notifications.push({
          notificationId: makeId('notif'),
          userId: mgr.userId,
          title: 'Deadline Extension Requested',
          message: `${req.user!.fullName} requested a deadline extension for "${task.title}".`,
          type: 'EXTENSION_REQUESTED',
          taskId,
          isRead: false,
          createdAt: now,
        });
      }
    });

    res.status(201).json({ extensionRequest: created.entry });
  }));

  app.get('/api/deadline-extensions', requireAuth, requireManager, asyncHandler(async (req: AuthReq, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
    const taskMap = new Map(db.tasks.map((t) => [t.taskId, t]));
    const items = ext.taskExtensions
      .filter((e) => !statusFilter || statusFilter === 'ALL' || e.status === statusFilter)
      .map((e) => ({ ...e, taskTitle: taskMap.get(e.taskId)?.title ?? 'Task' }))
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
    res.json({ requests: items });
  }));

  app.post('/api/deadline-extensions/:requestId/review', requireAuth, requireManager, asyncHandler(async (req: AuthReq, res) => {
    const requestId = req.params.requestId;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const decision = String(body.decision || '').toUpperCase();
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 1500) : '';

    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ error: 'Decision must be APPROVE or REJECT.' });
      return;
    }
    if (decision === 'REJECT' && comment.length < 3) {
      res.status(400).json({ error: 'A rejection reason is required.' });
      return;
    }

    const now = new Date().toISOString();
    const reviewRes = await mutateExtendedDb((ext) => {
      const item = ext.taskExtensions.find((e) => e.requestId === requestId);
      if (!item) return { error: 'Extension request not found.', status: 404 as const };
      if (item.status !== 'PENDING') {
        return { error: 'This extension request has already been reviewed.', status: 409 as const };
      }
      if (item.requestedBy === req.user!.userId) {
        return { error: 'You cannot approve or reject your own extension request.', status: 403 as const };
      }
      item.status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      item.reviewedBy = req.user!.userId;
      item.reviewedByName = req.user!.fullName;
      item.reviewComment = comment || undefined;
      item.reviewedAt = now;
      if (decision === 'APPROVE') {
        item.approvedDeadlineAt = item.requestedDeadlineAt;
      }
      return { item, status: 200 as const };
    });

    if ('error' in reviewRes) {
      res.status(reviewRes.status).json({ error: reviewRes.error });
      return;
    }

    const extItem = reviewRes.item;
    await mutateDb((db) => {
      const task = db.tasks.find((t) => t.taskId === extItem.taskId);
      if (!task) return;
      const tz = db.settings.timezone || DEFAULT_TIMEZONE;
      if (decision === 'APPROVE') {
        // Preserve originalDeadlineAt permanently!
        if (!task.originalDeadlineAt) {
          task.originalDeadlineAt = resolveTaskEffectiveDeadlineISO(task, tz) ?? extItem.previousDeadlineAt;
        }
        task.currentDeadlineAt = extItem.requestedDeadlineAt;
        const newDueDate = new Intl.DateTimeFormat('en-CA', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(extItem.requestedDeadlineAt));
        task.dueDate = newDueDate;
        const inst = db.taskInstances.find((i) => i.taskId === task.taskId);
        if (inst) inst.currentDueDate = newDueDate;
        task.updatedAt = now;
      }
      db.activityLogs.push({
        logId: makeId('log'),
        taskId: task.taskId,
        taskTitle: task.title,
        instanceId: task.instanceId,
        userId: req.user!.userId,
        userName: req.user!.fullName,
        action: decision === 'APPROVE' ? 'DEADLINE_EXTENSION_APPROVED' : 'DEADLINE_EXTENSION_REJECTED',
        changes:
          decision === 'APPROVE'
            ? `Approved deadline extension from ${extItem.previousDeadlineAt} to ${extItem.requestedDeadlineAt}${comment ? ` (${comment})` : ''}`
            : `Rejected deadline extension request (${comment})`,
        timestamp: now,
      });
      db.notifications.push({
        notificationId: makeId('notif'),
        userId: extItem.requestedBy,
        title: decision === 'APPROVE' ? 'Deadline Extension Approved' : 'Deadline Extension Rejected',
        message:
          decision === 'APPROVE'
            ? `Your extension request for "${task.title}" was approved.`
            : `Your extension request for "${task.title}" was rejected: ${comment}`,
        type: decision === 'APPROVE' ? 'EXTENSION_APPROVED' : 'EXTENSION_REJECTED',
        taskId: task.taskId,
        isRead: false,
        createdAt: now,
      });
    });

    res.json({ extensionRequest: extItem });
  }));

  app.post('/api/tasks/:taskId/extend-deadline', requireAuth, requireManager, asyncHandler(async (req: AuthReq, res) => {
    const taskId = req.params.taskId;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1500) : '';
    if (reason.length < 3) {
      res.status(400).json({ error: 'A mandatory reason is required for direct deadline extensions.' });
      return;
    }

    const dbRead = await readDb();
    const tz = dbRead.settings.timezone || DEFAULT_TIMEZONE;
    const newDeadlineAt = parseDeadlineInput(body, tz);
    if (!newDeadlineAt) {
      res.status(400).json({ error: 'A valid new deadline date/time is required.' });
      return;
    }

    const now = new Date().toISOString();
    const updateRes = await mutateDb((db) => {
      const task = db.tasks.find((t) => t.taskId === taskId);
      if (!task) return { error: 'Task not found.', status: 404 as const };
      const previousDeadlineAt = resolveTaskEffectiveDeadlineISO(task, tz) ?? now;
      if (!task.originalDeadlineAt) {
        task.originalDeadlineAt = previousDeadlineAt;
      }
      task.currentDeadlineAt = newDeadlineAt;
      const newDueDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(newDeadlineAt));
      task.dueDate = newDueDate;
      const inst = db.taskInstances.find((i) => i.taskId === task.taskId);
      if (inst) inst.currentDueDate = newDueDate;
      task.updatedAt = now;

      db.activityLogs.push({
        logId: makeId('log'),
        taskId: task.taskId,
        taskTitle: task.title,
        instanceId: task.instanceId,
        userId: req.user!.userId,
        userName: req.user!.fullName,
        action: 'DEADLINE_EXTENDED_BY_MANAGER',
        changes: `Manager directly extended deadline from ${previousDeadlineAt} to ${newDeadlineAt} (Reason: ${reason})`,
        timestamp: now,
      });
      if (task.assignedTo !== req.user!.userId) {
        db.notifications.push({
          notificationId: makeId('notif'),
          userId: task.assignedTo,
          title: 'Task Deadline Extended',
          message: `${req.user!.fullName} extended the deadline for "${task.title}" (${reason}).`,
          type: 'DEADLINE_EXTENDED',
          taskId: task.taskId,
          isRead: false,
          createdAt: now,
        });
      }
      return { task, previousDeadlineAt, status: 200 as const };
    });

    if ('error' in updateRes) {
      res.status(updateRes.status).json({ error: updateRes.error });
      return;
    }

    const historyEntry = await mutateExtendedDb((ext) => {
      const entry: TaskDeadlineExtensionRequest = {
        requestId: makeId('text'),
        taskId,
        requestedBy: req.user!.userId,
        requestedByName: req.user!.fullName,
        entryType: 'MANAGER_DIRECT',
        previousDeadlineAt: updateRes.previousDeadlineAt,
        requestedDeadlineAt: newDeadlineAt,
        approvedDeadlineAt: newDeadlineAt,
        reason,
        status: 'MANAGER_DIRECT',
        reviewedBy: req.user!.userId,
        reviewedByName: req.user!.fullName,
        reviewComment: reason,
        createdAt: now,
        reviewedAt: now,
      };
      ext.taskExtensions.push(entry);
      return entry;
    });

    const enriched = enrichTasks(await readDb(), [updateRes.task], tz, { extensions: [historyEntry] })[0];
    res.json({ task: enriched, extensionEntry: historyEntry });
  }));

  app.post('/api/tasks/reminders/generate', requireAuth, requireManager, asyncHandler(async (_req, res) => {
    const createdCount = await mutateDb((db) => {
      const tz = db.settings.timezone || DEFAULT_TIMEZONE;
      const reminders = buildTaskDeadlineReminders({
        tasks: db.tasks,
        existingNotifications: db.notifications,
        tz,
        createId: () => makeId('notif'),
      });
      db.notifications.push(...reminders);
      return reminders.length;
    });
    res.json({ notificationsCreated: createdCount });
  }));

  // ===========================================================================
  // EMPLOYEE RESPONSIBILITIES MANAGEMENT ROUTES
  // ===========================================================================

  app.get('/api/responsibilities/dashboard', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const today = getTodayInTimezone(tz);
    const isMgr = req.user!.role === 'MANAGER';
    const uid = req.user!.userId;

    const myAssignedRespIds = new Set(
      ext.assignments.filter((a) => a.employeeId === uid && a.isActive).map((a) => a.responsibilityId)
    );
    const scopedResps = isMgr
      ? ext.responsibilities
      : ext.responsibilities.filter((r) => myAssignedRespIds.has(r.responsibilityId) || r.createdBy === uid);
    const scopedCycles = isMgr
      ? ext.cycles
      : ext.cycles.filter((c) => c.employeeId === uid);

    const [yStr, mStr] = today.split('-');
    const compliance = computeMonthlyComplianceReport({
      ext,
      users: db.users,
      departments: db.departments,
      year: Number(yStr),
      month: Number(mStr),
      employeeId: isMgr ? undefined : uid,
      tz,
    });

    const summary: ResponsibilityDashboardSummary = {
      myResponsibilities: scopedResps.filter((r) => r.isActive).length,
      managerAssigned: scopedResps.filter((r) => r.origin === 'MANAGER_ASSIGNED').length,
      selfAdded: scopedResps.filter((r) => r.origin === 'SELF_ADDED').length,
      pendingManagerReview: scopedResps.filter((r) => r.approvalStatus === 'PENDING_MANAGER_REVIEW').length,
      active: scopedResps.filter((r) => r.isActive && r.approvalStatus === 'APPROVED').length,
      mandatory: scopedResps.filter((r) => r.isMandatory && r.isActive).length,
      optional: scopedResps.filter((r) => !r.isMandatory && r.isActive).length,
      dueToday: scopedCycles.filter((c) => c.status === 'PENDING' && c.dueDate === today).length,
      dueSoon: scopedCycles.filter((c) => {
        const diff = daysBetween(today, c.dueDate);
        return c.status === 'PENDING' && diff > 0 && diff <= 3;
      }).length,
      pending: scopedCycles.filter((c) => c.status === 'PENDING').length,
      submittedForApproval: scopedCycles.filter((c) => c.status === 'SUBMITTED_FOR_APPROVAL').length,
      approved: scopedCycles.filter((c) => c.status === 'APPROVED').length,
      rejected: scopedCycles.filter((c) => c.status === 'REJECTED').length,
      overdue: scopedCycles.filter((c) => c.status === 'OVERDUE' || (c.status === 'PENDING' && c.dueDate < today)).length,
      compliancePercent: compliance.overall.compliancePercent,
      selfAddedReviewQueueCount: isMgr
        ? ext.responsibilities.filter((r) => r.approvalStatus === 'PENDING_MANAGER_REVIEW').length
        : 0,
      completionApprovalQueueCount: isMgr
        ? ext.cycles.filter((c) => c.status === 'SUBMITTED_FOR_APPROVAL').length
        : 0,
    };

    res.json({ summary, todayDate: today });
  }));

  app.get('/api/responsibilities', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const isMgr = req.user!.role === 'MANAGER';
    const uid = req.user!.userId;
    const allViews = buildResponsibilityViews({ ext, db });

    const assignedSet = new Set(
      ext.assignments.filter((a) => a.employeeId === uid && a.isActive).map((a) => a.responsibilityId)
    );
    const originFilter = typeof req.query.origin === 'string' ? req.query.origin.toUpperCase() : '';
    const statusFilter = typeof req.query.approvalStatus === 'string' ? req.query.approvalStatus.toUpperCase() : '';
    const deptFilter = typeof req.query.departmentId === 'string' ? req.query.departmentId : '';
    const activeOnly = req.query.activeOnly === 'true';

    const items = allViews.filter((r) => {
      if (!isMgr && !assignedSet.has(r.responsibilityId) && r.createdBy !== uid) return false;
      if (originFilter && r.origin !== originFilter) return false;
      if (statusFilter && r.approvalStatus !== statusFilter) return false;
      if (deptFilter && r.departmentId !== deptFilter) return false;
      if (activeOnly && !r.isActive) return false;
      return true;
    });

    res.json({ responsibilities: items });
  }));

  app.get('/api/responsibilities/review-queue', requireAuth, requireManager, asyncHandler(async (_req, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const allViews = buildResponsibilityViews({ ext, db });
    const items = allViews.filter((r) => r.approvalStatus === 'PENDING_MANAGER_REVIEW');
    res.json({ proposals: items });
  }));

  // Manager creates official responsibility and assigns single or multiple employees
  app.post('/api/responsibilities', requireAuth, requireManager, asyncHandler(async (req: AuthReq, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
    if (title.length < 2) {
      res.status(400).json({ error: 'Responsibility title is required.' });
      return;
    }

    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const today = getTodayInTimezone(tz);
    const schedule = validateSchedulePayload(body, today);
    if (!schedule.ok) {
      res.status(400).json({ error: schedule.error });
      return;
    }

    const priorityRaw = String(body.priority || 'MEDIUM').toUpperCase();
    const priority: ResponsibilityPriority = VALID_RESP_PRIORITIES.includes(priorityRaw as ResponsibilityPriority)
      ? (priorityRaw as ResponsibilityPriority)
      : 'MEDIUM';

    const rawEmpIds = Array.isArray(body.employeeIds)
      ? body.employeeIds.map(String)
      : typeof body.employeeId === 'string' && body.employeeId
        ? [body.employeeId]
        : [];
    const validEmpIds = [...new Set(rawEmpIds)].filter((id) => db.users.some((u) => u.userId === id && u.isActive));
    if (validEmpIds.length === 0) {
      res.status(400).json({ error: 'Select at least one active employee to assign.' });
      return;
    }

    const validDeptId =
      typeof body.departmentId === 'string' && db.departments.some((d) => d.departmentId === body.departmentId)
        ? body.departmentId
        : (db.users.find((u) => u.userId === validEmpIds[0])?.departmentId ?? db.departments[0]?.departmentId ?? 'dept_accounts');
    const validCatId =
      typeof body.categoryId === 'string' && db.categories.some((c) => c.categoryId === body.categoryId)
        ? body.categoryId
        : (db.categories[0]?.categoryId ?? 'cat_general');

    const now = new Date().toISOString();
    const createdNotifs: AppNotification[] = [];

    const createdResp = await mutateExtendedDb((ext) => {
      const resp: ResponsibilityItem = {
        responsibilityId: makeId('resp'),
        title,
        description: typeof body.description === 'string' ? body.description.trim().slice(0, 2000) : '',
        instructions: typeof body.instructions === 'string' ? body.instructions.trim().slice(0, 3000) : '',
        departmentId: validDeptId,
        categoryId: validCatId,
        origin: 'MANAGER_ASSIGNED',
        approvalStatus: 'APPROVED',
        createdBy: req.user!.userId,
        createdByRole: 'MANAGER',
        reviewedBy: req.user!.userId,
        reviewedAt: now,
        frequency: schedule.frequency,
        weekdays: schedule.weekdays,
        monthlyMode: schedule.monthlyMode,
        monthlyDay: schedule.monthlyDay,
        customIntervalDays: schedule.customIntervalDays,
        deadlineTime: schedule.deadlineTime,
        isMandatory: body.isMandatory !== false,
        proofRequired: Boolean(body.proofRequired),
        priority,
        effectiveFrom: schedule.effectiveFrom,
        effectiveUntil: schedule.effectiveUntil,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      ext.responsibilities.push(resp);
      ensureAssignmentsForApprovedResponsibility(ext, resp, validEmpIds, req.user!.userId, now);
      appendResponsibilityAudit(ext, {
        responsibilityId: resp.responsibilityId,
        actorUserId: req.user!.userId,
        actorName: req.user!.fullName,
        actorRole: 'MANAGER',
        action: 'RESPONSIBILITY_CREATED',
        details: `Created & assigned "${resp.title}" to ${validEmpIds.length} employee(s).`,
        occurredAt: now,
      });

      const cycleRes = generateDueCyclesAndMarkOverdue({
        ext,
        users: db.users,
        existingNotifications: db.notifications,
        tz,
      });
      createdNotifs.push(...cycleRes.generatedNotifications);

      for (const empId of validEmpIds) {
        createdNotifs.push({
          notificationId: makeId('notif'),
          userId: empId,
          title: 'New Responsibility Assigned',
          message: `${req.user!.fullName} assigned "${resp.title}" (${resp.frequency}).`,
          type: 'RESP_ASSIGNED',
          isRead: false,
          createdAt: now,
        });
      }
      return resp;
    });

    if (createdNotifs.length > 0) {
      await mutateDb((mDb) => {
        mDb.notifications.push(...createdNotifs);
      });
    }

    res.status(201).json({ responsibility: createdResp });
  }));

  // Employee self-added responsibility proposal (strictly for self, PENDING_MANAGER_REVIEW)
  app.post('/api/responsibilities/self-added', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Enforce server-side: employees can NEVER create responsibilities for others.
    if (body.employeeId && String(body.employeeId) !== req.user!.userId) {
      res.status(403).json({ error: 'Employees can only propose responsibilities for themselves.' });
      return;
    }
    if (Array.isArray(body.employeeIds) && body.employeeIds.some((id) => String(id) !== req.user!.userId)) {
      res.status(403).json({ error: 'Employees can only propose responsibilities for themselves.' });
      return;
    }

    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
    if (title.length < 2) {
      res.status(400).json({ error: 'Responsibility title is required.' });
      return;
    }

    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const today = getTodayInTimezone(tz);
    const schedule = validateSchedulePayload(body, today);
    if (!schedule.ok) {
      res.status(400).json({ error: schedule.error });
      return;
    }

    const priorityRaw = String(body.priority || 'MEDIUM').toUpperCase();
    const priority: ResponsibilityPriority = VALID_RESP_PRIORITIES.includes(priorityRaw as ResponsibilityPriority)
      ? (priorityRaw as ResponsibilityPriority)
      : 'MEDIUM';
    const validCatId =
      typeof body.categoryId === 'string' && db.categories.some((c) => c.categoryId === body.categoryId)
        ? body.categoryId
        : (db.categories[0]?.categoryId ?? 'cat_general');
    const now = new Date().toISOString();

    const createdResp = await mutateExtendedDb((ext) => {
      const resp: ResponsibilityItem = {
        responsibilityId: makeId('resp'),
        title,
        description: typeof body.description === 'string' ? body.description.trim().slice(0, 2000) : '',
        instructions: typeof body.instructions === 'string' ? body.instructions.trim().slice(0, 3000) : '',
        departmentId: req.user!.departmentId,
        categoryId: validCatId,
        origin: 'SELF_ADDED',
        approvalStatus: 'PENDING_MANAGER_REVIEW',
        createdBy: req.user!.userId,
        createdByRole: req.user!.role,
        frequency: schedule.frequency,
        weekdays: schedule.weekdays,
        monthlyMode: schedule.monthlyMode,
        monthlyDay: schedule.monthlyDay,
        customIntervalDays: schedule.customIntervalDays,
        deadlineTime: schedule.deadlineTime,
        isMandatory: body.isMandatory !== false,
        proofRequired: Boolean(body.proofRequired),
        priority,
        effectiveFrom: schedule.effectiveFrom,
        effectiveUntil: schedule.effectiveUntil,
        isActive: false, // Inactive until approved by Manager!
        createdAt: now,
        updatedAt: now,
      };
      ext.responsibilities.push(resp);
      appendResponsibilityAudit(ext, {
        responsibilityId: resp.responsibilityId,
        actorUserId: req.user!.userId,
        actorName: req.user!.fullName,
        actorRole: req.user!.role,
        action: 'SELF_ADDED_PROPOSED',
        details: `${req.user!.fullName} proposed self-added responsibility "${resp.title}" for manager review.`,
        occurredAt: now,
      });
      return resp;
    });

    await mutateDb((mDb) => {
      for (const mgr of mDb.users.filter((u) => u.role === 'MANAGER' && u.isActive)) {
        mDb.notifications.push({
          notificationId: makeId('notif'),
          userId: mgr.userId,
          title: 'New Self-Added Responsibility Proposal',
          message: `${req.user!.fullName} submitted "${createdResp.title}" for your review.`,
          type: 'RESP_SELF_ADDED_SUBMITTED',
          isRead: false,
          createdAt: now,
        });
      }
    });

    res.status(201).json({ responsibility: createdResp });
  }));

  // Edit responsibility (Manager edits any; Employee edits & resubmits ONLY own SELF_ADDED in CHANGES_REQUESTED/REJECTED)
  app.patch('/api/responsibilities/:id', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const id = req.params.id;
    const isMgr = req.user!.role === 'MANAGER';
    const body = (req.body ?? {}) as Record<string, unknown>;
    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const today = getTodayInTimezone(tz);
    const now = new Date().toISOString();

    const result = await mutateExtendedDb((ext) => {
      const resp = ext.responsibilities.find((r) => r.responsibilityId === id);
      if (!resp) return { error: 'Responsibility not found.', status: 404 as const };

      if (!isMgr) {
        if (resp.origin !== 'SELF_ADDED' || resp.createdBy !== req.user!.userId) {
          return { error: 'You can only edit your own self-added responsibility proposals.', status: 403 as const };
        }
        if (resp.approvalStatus !== 'CHANGES_REQUESTED' && resp.approvalStatus !== 'REJECTED') {
          return {
            error: 'Approved or pending proposals cannot be edited directly by employees.',
            status: 403 as const,
          };
        }
      }

      if (typeof body.title === 'string' && body.title.trim().length >= 2) {
        resp.title = body.title.trim().slice(0, 200);
      }
      if (typeof body.description === 'string') {
        resp.description = body.description.trim().slice(0, 2000);
      }
      if (typeof body.instructions === 'string') {
        resp.instructions = body.instructions.trim().slice(0, 3000);
      }
      if (typeof body.categoryId === 'string' && db.categories.some((c) => c.categoryId === body.categoryId)) {
        resp.categoryId = body.categoryId;
      }
      if (isMgr && typeof body.departmentId === 'string' && db.departments.some((d) => d.departmentId === body.departmentId)) {
        resp.departmentId = body.departmentId;
      }
      if (body.priority) {
        const p = String(body.priority).toUpperCase();
        if (VALID_RESP_PRIORITIES.includes(p as ResponsibilityPriority)) {
          resp.priority = p as ResponsibilityPriority;
        }
      }
      if (typeof body.isMandatory === 'boolean') resp.isMandatory = body.isMandatory;
      if (typeof body.proofRequired === 'boolean') resp.proofRequired = body.proofRequired;

      if (body.frequency || body.effectiveFrom || body.effectiveUntil !== undefined || body.deadlineTime || body.monthlyDay !== undefined || body.monthlyMode) {
        const schedule = validateSchedulePayload(
          {
            frequency: body.frequency ?? resp.frequency,
            weekdays: body.weekdays ?? resp.weekdays,
            monthlyMode: body.monthlyMode ?? resp.monthlyMode,
            monthlyDay: body.monthlyDay ?? resp.monthlyDay,
            customIntervalDays: body.customIntervalDays ?? resp.customIntervalDays,
            deadlineTime: body.deadlineTime ?? resp.deadlineTime,
            effectiveFrom: body.effectiveFrom ?? resp.effectiveFrom,
            effectiveUntil: body.effectiveUntil === undefined ? resp.effectiveUntil : body.effectiveUntil,
          },
          today
        );
        if (!schedule.ok) return { error: schedule.error, status: 400 as const };
        resp.frequency = schedule.frequency;
        resp.weekdays = schedule.weekdays;
        resp.monthlyMode = schedule.monthlyMode;
        resp.monthlyDay = schedule.monthlyDay;
        resp.customIntervalDays = schedule.customIntervalDays;
        resp.deadlineTime = schedule.deadlineTime;
        resp.effectiveFrom = schedule.effectiveFrom;
        resp.effectiveUntil = schedule.effectiveUntil;
      }

      if (isMgr && Array.isArray(body.employeeIds)) {
        const validEmpIds = [...new Set(body.employeeIds.map(String))].filter((eid) =>
          db.users.some((u) => u.userId === eid && u.isActive)
        );
        if (validEmpIds.length > 0) {
          ensureAssignmentsForApprovedResponsibility(ext, resp, validEmpIds, req.user!.userId, now);
        }
      }

      let resubmitted = false;
      if (!isMgr && body.resubmit !== false) {
        resp.approvalStatus = 'PENDING_MANAGER_REVIEW';
        resp.isActive = false;
        resubmitted = true;
      }
      resp.updatedAt = now;

      appendResponsibilityAudit(ext, {
        responsibilityId: resp.responsibilityId,
        actorUserId: req.user!.userId,
        actorName: req.user!.fullName,
        actorRole: req.user!.role,
        action: resubmitted ? 'SELF_ADDED_RESUBMITTED' : 'RESPONSIBILITY_UPDATED',
        details: resubmitted
          ? `Employee edited and resubmitted "${resp.title}" for manager review.`
          : `Updated responsibility "${resp.title}".`,
        occurredAt: now,
      });

      return { resp, resubmitted, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    if (result.resubmitted) {
      await mutateDb((mDb) => {
        for (const mgr of mDb.users.filter((u) => u.role === 'MANAGER' && u.isActive)) {
          mDb.notifications.push({
            notificationId: makeId('notif'),
            userId: mgr.userId,
            title: 'Proposal Resubmitted',
            message: `${req.user!.fullName} resubmitted "${result.resp.title}" for review.`,
            type: 'RESP_SELF_ADDED_SUBMITTED',
            isRead: false,
            createdAt: now,
          });
        }
      });
    }

    res.json({ responsibility: result.resp });
  }));

  // Soft-deactivate responsibility (NEVER permanently deletes historical cycles/approvals)
  app.post('/api/responsibilities/:id/deactivate', requireAuth, requireManager, asyncHandler(async (req: AuthReq, res) => {
    const id = req.params.id;
    const now = new Date().toISOString();
    const result = await mutateExtendedDb((ext) => {
      const resp = ext.responsibilities.find((r) => r.responsibilityId === id);
      if (!resp) return { error: 'Responsibility not found.', status: 404 as const };
      resp.isActive = false;
      resp.deactivatedAt = now;
      resp.deactivatedBy = req.user!.userId;
      resp.updatedAt = now;
      appendResponsibilityAudit(ext, {
        responsibilityId: resp.responsibilityId,
        actorUserId: req.user!.userId,
        actorName: req.user!.fullName,
        actorRole: 'MANAGER',
        action: 'RESPONSIBILITY_DEACTIVATED',
        details: `Deactivated "${resp.title}". Historical cycles preserved.`,
        occurredAt: now,
      });
      return { resp, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ responsibility: result.resp });
  }));

  // Manager review self-added proposal: APPROVE, REJECT, REQUEST_CHANGES
  app.post('/api/responsibilities/:id/review-proposal', requireAuth, requireManager, asyncHandler(async (req: AuthReq, res) => {
    const id = req.params.id;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const decision = String(body.decision || '').toUpperCase();
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 1500) : '';

    if (decision !== 'APPROVE' && decision !== 'REJECT' && decision !== 'REQUEST_CHANGES') {
      res.status(400).json({ error: 'Decision must be APPROVE, REJECT, or REQUEST_CHANGES.' });
      return;
    }
    if ((decision === 'REJECT' || decision === 'REQUEST_CHANGES') && comment.length < 3) {
      res.status(400).json({ error: 'A review comment/reason is required.' });
      return;
    }

    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const now = new Date().toISOString();
    const generatedNotifs: AppNotification[] = [];

    const result = await mutateExtendedDb((ext) => {
      const resp = ext.responsibilities.find((r) => r.responsibilityId === id);
      if (!resp) return { error: 'Responsibility proposal not found.', status: 404 as const };
      if (resp.origin !== 'SELF_ADDED') {
        return { error: 'Only self-added proposals require proposal review.', status: 400 as const };
      }
      if (resp.createdBy === req.user!.userId && decision === 'APPROVE') {
        return { error: 'Users cannot approve their own self-added proposal.', status: 403 as const };
      }

      resp.reviewedBy = req.user!.userId;
      resp.reviewedAt = now;
      resp.reviewComment = comment || undefined;
      resp.updatedAt = now;

      if (decision === 'APPROVE') {
        resp.approvalStatus = 'APPROVED';
        resp.isActive = true;
        ensureAssignmentsForApprovedResponsibility(ext, resp, [resp.createdBy], req.user!.userId, now);
        const cycleRes = generateDueCyclesAndMarkOverdue({
          ext,
          users: db.users,
          existingNotifications: db.notifications,
          tz,
        });
        generatedNotifs.push(...cycleRes.generatedNotifications);
        generatedNotifs.push({
          notificationId: makeId('notif'),
          userId: resp.createdBy,
          title: 'Responsibility Proposal Approved',
          message: `Your proposed responsibility "${resp.title}" was approved and activated.`,
          type: 'RESP_PROPOSAL_APPROVED',
          isRead: false,
          createdAt: now,
        });
      } else if (decision === 'REJECT') {
        resp.approvalStatus = 'REJECTED';
        resp.isActive = false;
        generatedNotifs.push({
          notificationId: makeId('notif'),
          userId: resp.createdBy,
          title: 'Responsibility Proposal Rejected',
          message: `Your proposed responsibility "${resp.title}" was rejected: ${comment}`,
          type: 'RESP_PROPOSAL_REJECTED',
          isRead: false,
          createdAt: now,
        });
      } else {
        resp.approvalStatus = 'CHANGES_REQUESTED';
        resp.isActive = false;
        generatedNotifs.push({
          notificationId: makeId('notif'),
          userId: resp.createdBy,
          title: 'Changes Requested on Responsibility',
          message: `Changes requested for "${resp.title}": ${comment}`,
          type: 'RESP_CHANGES_REQUESTED',
          isRead: false,
          createdAt: now,
        });
      }

      appendResponsibilityAudit(ext, {
        responsibilityId: resp.responsibilityId,
        actorUserId: req.user!.userId,
        actorName: req.user!.fullName,
        actorRole: 'MANAGER',
        action: `PROPOSAL_${decision}`,
        details: `${decision} "${resp.title}"${comment ? `: ${comment}` : ''}`,
        occurredAt: now,
      });

      return { resp, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    if (generatedNotifs.length > 0) {
      await mutateDb((mDb) => {
        mDb.notifications.push(...generatedNotifs);
      });
    }

    res.json({ responsibility: result.resp });
  }));

  // Cycles listing with rich filtering
  app.get('/api/responsibilities/cycles', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const today = getTodayInTimezone(tz);
    const isMgr = req.user!.role === 'MANAGER';
    const uid = req.user!.userId;

    const statusFilter = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
    const employeeFilter = isMgr && typeof req.query.employeeId === 'string' ? req.query.employeeId : '';
    const deptFilter = typeof req.query.departmentId === 'string' ? req.query.departmentId : '';
    const respFilter = typeof req.query.responsibilityId === 'string' ? req.query.responsibilityId : '';
    const mandatoryFilter = typeof req.query.mandatory === 'string' ? req.query.mandatory : '';
    const originFilter = typeof req.query.origin === 'string' ? req.query.origin.toUpperCase() : '';
    const monthParam = req.query.month ? Number(req.query.month) : 0;
    const yearParam = req.query.year ? Number(req.query.year) : 0;
    let rangeStart = '';
    let rangeEnd = '';
    if (monthParam >= 1 && monthParam <= 12 && yearParam >= 2020) {
      const ym = `${yearParam}-${String(monthParam).padStart(2, '0')}-01`;
      rangeStart = getStartOfMonth(ym);
      rangeEnd = getEndOfMonth(ym);
    }

    const respOriginMap = new Map(ext.responsibilities.map((r) => [r.responsibilityId, r.origin]));
    const filtered = ext.cycles.filter((c) => {
      if (!isMgr && c.employeeId !== uid) return false;
      if (employeeFilter && c.employeeId !== employeeFilter) return false;
      if (deptFilter && c.departmentId !== deptFilter) return false;
      if (respFilter && c.responsibilityId !== respFilter) return false;
      if (mandatoryFilter === 'true' && !c.isMandatory) return false;
      if (mandatoryFilter === 'false' && c.isMandatory) return false;
      if (originFilter && respOriginMap.get(c.responsibilityId) !== originFilter) return false;
      if (rangeStart && c.dueDate < rangeStart) return false;
      if (rangeEnd && c.dueDate > rangeEnd) return false;
      if (statusFilter === 'DUE_TODAY') return c.status === 'PENDING' && c.dueDate === today;
      if (statusFilter === 'DUE_SOON') {
        const diff = daysBetween(today, c.dueDate);
        return c.status === 'PENDING' && diff > 0 && diff <= 3;
      }
      if (statusFilter === 'OVERDUE') {
        return c.status === 'OVERDUE' || (c.status === 'PENDING' && c.dueDate < today);
      }
      if (statusFilter && statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      return true;
    });

    res.json({
      cycles: buildCycleViews({ ext, db, cycles: filtered, today }),
      todayDate: today,
    });
  }));

  app.get('/api/responsibilities/approval-queue', requireAuth, requireManager, asyncHandler(async (_req, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const today = getTodayInTimezone(tz);
    const pending = ext.cycles.filter((c) => c.status === 'SUBMITTED_FOR_APPROVAL');
    res.json({
      cycles: buildCycleViews({ ext, db, cycles: pending, today }),
    });
  }));

  const runCycleGeneration = async () => {
    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const genRes = await mutateExtendedDb((ext) =>
      generateDueCyclesAndMarkOverdue({
        ext,
        users: db.users,
        existingNotifications: db.notifications,
        tz,
      })
    );
    const taskReminders = buildTaskDeadlineReminders({
      tasks: db.tasks,
      existingNotifications: db.notifications,
      tz,
      createId: () => makeId('notif'),
    });
    const allNotifs = [...genRes.generatedNotifications, ...taskReminders];
    if (allNotifs.length > 0) {
      await mutateDb((mDb) => {
        mDb.notifications.push(...allNotifs);
      });
    }
    return {
      createdCycles: genRes.createdCycles.length,
      markedOverdue: genRes.markedOverdueCount,
      notificationsCreated: allNotifs.length,
    };
  };

  app.post('/api/responsibilities/cycles/generate', requireAuth, requireManager, asyncHandler(async (_req, res) => {
    res.json(await runCycleGeneration());
  }));

  // Scheduled trigger endpoint protected by RESPONSIBILITY_SCHEDULER_SECRET (fail-closed)
  app.post('/api/responsibilities/cycles/generate-scheduled', asyncHandler(async (req, res) => {
    const configuredSecret = process.env.RESPONSIBILITY_SCHEDULER_SECRET?.trim();
    const provided = String(req.headers['x-scheduler-secret'] || '');
    if (!configuredSecret || !provided || !safeCompareSecret(provided, configuredSecret)) {
      res.status(401).json({ error: 'Unauthorized scheduler invocation.' });
      return;
    }
    res.json(await runCycleGeneration());
  }));

  // Employee submits completion for approval (with mandatory proof check & secure non-PG file storage)
  app.post('/api/responsibilities/cycles/:cycleId/submit', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const cycleId = req.params.cycleId;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const completionNotes = typeof body.completionNotes === 'string' ? body.completionNotes.trim().slice(0, 3000) : '';
    const rawProof = body.proof as { filename?: string; mimeType?: string; contentBase64?: string } | undefined;

    const extSnap = await readExtendedDb();
    const cycleSnap = extSnap.cycles.find((c) => c.cycleId === cycleId);
    if (!cycleSnap) {
      res.status(404).json({ error: 'Responsibility cycle not found.' });
      return;
    }
    if (cycleSnap.employeeId !== req.user!.userId && req.user!.role !== 'MANAGER') {
      res.status(403).json({ error: 'You can only submit your own assigned responsibility cycles.' });
      return;
    }
    if (cycleSnap.status === 'APPROVED') {
      res.status(400).json({ error: 'This cycle has already been approved.' });
      return;
    }
    if (cycleSnap.proofRequired && (!rawProof || !rawProof.contentBase64)) {
      res.status(400).json({ error: 'Proof document upload is mandatory for this responsibility.' });
      return;
    }

    const submissionId = makeId('rsub');
    const now = new Date().toISOString();
    let attachmentMeta: ResponsibilityAttachment | null = null;

    if (rawProof && rawProof.contentBase64) {
      let validated;
      try {
        validated = validateProofFilePayload({
          filename: String(rawProof.filename || 'proof'),
          mimeType: rawProof.mimeType,
          contentBase64: rawProof.contentBase64,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid proof file.' });
        return;
      }
      const stored = await storeProofFile(getActiveStoreInfo().workspaceId, validated);
      attachmentMeta = {
        attachmentId: makeId('att'),
        entityType: 'RESPONSIBILITY_SUBMISSION',
        entityId: submissionId,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        originalFilename: stored.originalFilename,
        mimeType: stored.mimeType,
        byteSize: stored.byteSize,
        sha256Hash: stored.sha256Hash,
        uploadedBy: req.user!.userId,
        uploadedAt: now,
      };
    }

    const result = await mutateExtendedDb((ext) => {
      const cycle = ext.cycles.find((c) => c.cycleId === cycleId);
      if (!cycle) return { error: 'Responsibility cycle not found.', status: 404 as const };
      if (cycle.status === 'APPROVED') return { error: 'This cycle is already approved.', status: 400 as const };
      const resp = ext.responsibilities.find((r) => r.responsibilityId === cycle.responsibilityId);

      const attemptNumber = cycle.submissionCount + 1;
      const sub: ResponsibilitySubmission = {
        submissionId,
        cycleId: cycle.cycleId,
        responsibilityId: cycle.responsibilityId,
        employeeId: cycle.employeeId,
        attemptNumber,
        completionNotes,
        attachmentId: attachmentMeta?.attachmentId,
        status: 'SUBMITTED',
        submittedAt: now,
      };
      ext.submissions.push(sub);
      if (attachmentMeta) ext.attachments.push(attachmentMeta);

      cycle.submissionCount = attemptNumber;
      cycle.latestSubmissionId = submissionId;
      cycle.latestAttachmentId = attachmentMeta?.attachmentId ?? cycle.latestAttachmentId;
      cycle.status = 'SUBMITTED_FOR_APPROVAL';
      cycle.submittedAt = now;
      cycle.updatedAt = now;

      appendResponsibilityAudit(ext, {
        responsibilityId: cycle.responsibilityId,
        cycleId: cycle.cycleId,
        actorUserId: req.user!.userId,
        actorName: req.user!.fullName,
        actorRole: req.user!.role,
        action: attemptNumber > 1 ? 'COMPLETION_RESUBMITTED' : 'COMPLETION_SUBMITTED',
        details: `Submitted "${resp?.title ?? 'Responsibility'}" (${cycle.periodLabel}) attempt #${attemptNumber}${attachmentMeta ? ` with proof "${attachmentMeta.originalFilename}"` : ''}.`,
        occurredAt: now,
      });

      return { cycle, sub, respTitle: resp?.title ?? 'Responsibility', status: 201 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    await mutateDb((mDb) => {
      for (const mgr of mDb.users.filter((u) => u.role === 'MANAGER' && u.isActive)) {
        mDb.notifications.push({
          notificationId: makeId('notif'),
          userId: mgr.userId,
          title: 'Responsibility Awaiting Approval',
          message: `${req.user!.fullName} submitted "${result.respTitle}" (${result.cycle.periodLabel}) for approval.`,
          type: 'RESP_SUBMITTED_FOR_APPROVAL',
          isRead: false,
          createdAt: now,
        });
      }
    });

    res.status(201).json({ cycle: result.cycle, submission: result.sub, attachment: attachmentMeta });
  }));

  // Manager approves or rejects submitted cycle (employees forbidden & self-approval blocked)
  app.post('/api/responsibilities/cycles/:cycleId/review', requireAuth, requireManager, asyncHandler(async (req: AuthReq, res) => {
    const cycleId = req.params.cycleId;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const decision = String(body.decision || '').toUpperCase();
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 1500) : '';

    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ error: 'Decision must be APPROVE or REJECT.' });
      return;
    }
    if (decision === 'REJECT' && comment.length < 3) {
      res.status(400).json({ error: 'A rejection reason is mandatory.' });
      return;
    }

    const now = new Date().toISOString();
    const result = await mutateExtendedDb((ext) => {
      const cycle = ext.cycles.find((c) => c.cycleId === cycleId);
      if (!cycle) return { error: 'Cycle not found.', status: 404 as const };
      if (cycle.status !== 'SUBMITTED_FOR_APPROVAL') {
        return { error: 'Only submitted cycles can be reviewed.', status: 400 as const };
      }
      if (cycle.employeeId === req.user!.userId) {
        return { error: 'You cannot approve or reject your own responsibility submission.', status: 403 as const };
      }

      const resp = ext.responsibilities.find((r) => r.responsibilityId === cycle.responsibilityId);
      const latestSub = ext.submissions.find((s) => s.submissionId === cycle.latestSubmissionId);
      if (latestSub) {
        latestSub.status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        latestSub.reviewedBy = req.user!.userId;
        latestSub.reviewedByName = req.user!.fullName;
        latestSub.reviewComment = comment || undefined;
        latestSub.reviewedAt = now;
      }

      if (decision === 'APPROVE') {
        cycle.status = 'APPROVED';
        cycle.approvedBy = req.user!.userId;
        cycle.approvedAt = now;
        cycle.rejectionReason = undefined;
      } else {
        cycle.status = 'REJECTED';
        cycle.rejectedBy = req.user!.userId;
        cycle.rejectedAt = now;
        cycle.rejectionReason = comment;
      }
      cycle.updatedAt = now;

      appendResponsibilityAudit(ext, {
        responsibilityId: cycle.responsibilityId,
        cycleId: cycle.cycleId,
        actorUserId: req.user!.userId,
        actorName: req.user!.fullName,
        actorRole: 'MANAGER',
        action: decision === 'APPROVE' ? 'COMPLETION_APPROVED' : 'COMPLETION_REJECTED',
        details: `${decision} "${resp?.title ?? 'Responsibility'}" (${cycle.periodLabel})${comment ? `: ${comment}` : ''}`,
        occurredAt: now,
      });

      return { cycle, respTitle: resp?.title ?? 'Responsibility', status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    await mutateDb((mDb) => {
      mDb.notifications.push({
        notificationId: makeId('notif'),
        userId: result.cycle.employeeId,
        title: decision === 'APPROVE' ? 'Responsibility Approved' : 'Responsibility Rejected',
        message:
          decision === 'APPROVE'
            ? `"${result.respTitle}" (${result.cycle.periodLabel}) was approved by ${req.user!.fullName}.`
            : `"${result.respTitle}" (${result.cycle.periodLabel}) was rejected: ${comment}`,
        type: decision === 'APPROVE' ? 'RESP_COMPLETION_APPROVED' : 'RESP_COMPLETION_REJECTED',
        isRead: false,
        createdAt: now,
      });
    });

    res.json({ cycle: result.cycle });
  }));

  // Authenticated, RBAC-scoped attachment download
  app.get('/api/responsibilities/attachments/:attachmentId/download', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const ext = await readExtendedDb();
    const att = ext.attachments.find((a) => a.attachmentId === req.params.attachmentId);
    if (!att) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }

    if (req.user!.role !== 'MANAGER' && att.uploadedBy !== req.user!.userId) {
      res.status(403).json({ error: 'You do not have permission to download this proof document.' });
      return;
    }

    try {
      const buf = await readProofFile(att.storageProvider, att.storageKey);
      res.setHeader('Content-Type', att.mimeType);
      res.setHeader('Content-Disposition', formatSafeContentDisposition(att.originalFilename));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buf);
    } catch {
      res.status(404).json({ error: 'Stored proof file is unavailable.' });
    }
  }));

  // Monthly Compliance Reporting
  app.get('/api/responsibilities/compliance', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const today = getTodayInTimezone(tz);
    const [defY, defM] = today.split('-').map(Number);
    const isMgr = req.user!.role === 'MANAGER';

    const month = req.query.month ? Number(req.query.month) : defM;
    const year = req.query.year ? Number(req.query.year) : defY;
    const employeeId = isMgr && typeof req.query.employeeId === 'string' && req.query.employeeId
      ? req.query.employeeId
      : isMgr
        ? undefined
        : req.user!.userId;
    const departmentId = typeof req.query.departmentId === 'string' && req.query.departmentId
      ? req.query.departmentId
      : undefined;
    const responsibilityId = typeof req.query.responsibilityId === 'string' && req.query.responsibilityId
      ? req.query.responsibilityId
      : undefined;

    const report = computeMonthlyComplianceReport({
      ext,
      users: db.users,
      departments: db.departments,
      month,
      year,
      employeeId,
      departmentId,
      responsibilityId,
      tz,
    });
    res.json({ report });
  }));

  // Responsibility Audit History
  app.get('/api/responsibilities/audit-logs', requireAuth, asyncHandler(async (req: AuthReq, res) => {
    const ext = await readExtendedDb();
    const isMgr = req.user!.role === 'MANAGER';
    const uid = req.user!.userId;
    const respId = typeof req.query.responsibilityId === 'string' ? req.query.responsibilityId : '';

    const ownRespIds = new Set(
      ext.assignments.filter((a) => a.employeeId === uid).map((a) => a.responsibilityId)
    );
    for (const r of ext.responsibilities) {
      if (r.createdBy === uid) ownRespIds.add(r.responsibilityId);
    }

    const logs = ext.auditLogs
      .filter((l) => {
        if (respId && l.responsibilityId !== respId) return false;
        if (isMgr) return true;
        return l.actorUserId === uid || (l.responsibilityId ? ownRespIds.has(l.responsibilityId) : false);
      })
      .sort((a, b) => (a.occurredAt > b.occurredAt ? -1 : 1))
      .slice(0, 200);

    res.json({ logs });
  }));
}
