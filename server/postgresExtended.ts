import type {
  AttachmentEntityType,
  DeadlineExtensionEntryType,
  DeadlineExtensionStatus,
  ProofStorageProvider,
  ResponsibilityApprovalStatus,
  ResponsibilityAssignment,
  ResponsibilityAttachment,
  ResponsibilityAuditLog,
  ResponsibilityCycle,
  ResponsibilityCycleStatus,
  ResponsibilityFrequency,
  ResponsibilityItem,
  ResponsibilityMonthlyMode,
  ResponsibilityOrigin,
  ResponsibilityPriority,
  ResponsibilitySubmission,
  TaskDeadlineExtensionRequest,
  UserRole,
  WorkHubExtendedData,
} from '../src/types/workhub.ts';
import { DatabaseConfigurationError } from './errors.ts';
import type { PgQueryable } from './postgres.ts';

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

const REQUIRED_EXTENSION_TABLES = [
  'responsibilities',
  'responsibility_assignments',
  'responsibility_cycles',
  'responsibility_submissions',
  'responsibility_attachments',
  'responsibility_audit_logs',
  'task_deadline_extension_requests',
] as const;

export async function checkExtensionTablesExist(q: PgQueryable): Promise<boolean> {
  const res = await q.query<Record<string, string | null>>(
    `SELECT
       to_regclass('public.responsibilities') AS t1,
       to_regclass('public.responsibility_assignments') AS t2,
       to_regclass('public.responsibility_cycles') AS t3,
       to_regclass('public.responsibility_submissions') AS t4,
       to_regclass('public.responsibility_attachments') AS t5,
       to_regclass('public.responsibility_audit_logs') AS t6,
       to_regclass('public.task_deadline_extension_requests') AS t7`
  );
  const row = res.rows[0] ?? {};
  return Boolean(row.t1 && row.t2 && row.t3 && row.t4 && row.t5 && row.t6 && row.t7);
}

export async function assertExtensionTablesExist(q: PgQueryable): Promise<void> {
  const ok = await checkExtensionTablesExist(q);
  if (!ok) {
    throw new DatabaseConfigurationError(
      'Database migration required for Responsibilities and Deadline Extensions. Review and execute db/migrations/003_responsibilities_and_task_timeline.sql manually on your Neon PostgreSQL database.'
    );
  }
}

export { REQUIRED_EXTENSION_TABLES };

export async function readExtendedFromPostgres(
  q: PgQueryable,
  workspaceId: string
): Promise<WorkHubExtendedData> {
  const ok = await checkExtensionTablesExist(q);
  if (!ok) {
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

  const [rRes, aRes, cRes, sRes, attRes, audRes, extRes] = await Promise.all([
    q.query<Record<string, unknown>>(
      `SELECT responsibility_id, title, description, instructions, department_id, category_id,
              origin, approval_status, created_by, created_by_role, reviewed_by, reviewed_at,
              review_comment, frequency, weekdays, monthly_mode, monthly_day, custom_interval_days,
              deadline_time, is_mandatory, proof_required, priority, effective_from, effective_until,
              is_active, deactivated_at, deactivated_by, created_at, updated_at
       FROM responsibilities WHERE workspace_id = $1 ORDER BY created_at DESC`,
      [workspaceId]
    ),
    q.query<Record<string, unknown>>(
      `SELECT assignment_id, responsibility_id, employee_id, assigned_by, is_active, created_at, updated_at
       FROM responsibility_assignments WHERE workspace_id = $1`,
      [workspaceId]
    ),
    q.query<Record<string, unknown>>(
      `SELECT cycle_id, responsibility_id, assignment_id, employee_id, department_id,
              period_key, period_label, cycle_start_date, cycle_end_date, due_date, due_at,
              is_mandatory, proof_required, status, latest_submission_id, latest_attachment_id,
              submission_count, submitted_at, approved_by, approved_at, rejected_by, rejected_at,
              rejection_reason, was_overdue_before_done, created_at, updated_at
       FROM responsibility_cycles WHERE workspace_id = $1 ORDER BY due_date DESC`,
      [workspaceId]
    ),
    q.query<Record<string, unknown>>(
      `SELECT submission_id, cycle_id, responsibility_id, employee_id, attempt_number,
              completion_notes, attachment_id, status, reviewed_by, reviewed_by_name,
              review_comment, submitted_at, reviewed_at
       FROM responsibility_submissions WHERE workspace_id = $1 ORDER BY submitted_at DESC`,
      [workspaceId]
    ),
    q.query<Record<string, unknown>>(
      `SELECT attachment_id, entity_type, entity_id, storage_provider, storage_key,
              original_filename, mime_type, byte_size, sha256_hash, uploaded_by, uploaded_at
       FROM responsibility_attachments WHERE workspace_id = $1`,
      [workspaceId]
    ),
    q.query<Record<string, unknown>>(
      `SELECT audit_id, responsibility_id, cycle_id, actor_user_id, actor_name, actor_role,
              action, details, occurred_at
       FROM responsibility_audit_logs WHERE workspace_id = $1 ORDER BY occurred_at DESC`,
      [workspaceId]
    ),
    q.query<Record<string, unknown>>(
      `SELECT request_id, task_id, requested_by, requested_by_name, entry_type,
              previous_deadline_at, requested_deadline_at, approved_deadline_at, reason, status,
              reviewed_by, reviewed_by_name, review_comment, attachment_id, attachment_filename,
              created_at, reviewed_at
       FROM task_deadline_extension_requests WHERE workspace_id = $1 ORDER BY created_at DESC`,
      [workspaceId]
    ),
  ]);

  return {
    responsibilities: rRes.rows.map((r): ResponsibilityItem => ({
      responsibilityId: String(r.responsibility_id),
      title: String(r.title),
      description: String(r.description ?? ''),
      instructions: String(r.instructions ?? ''),
      departmentId: String(r.department_id),
      categoryId: String(r.category_id),
      origin: String(r.origin) as ResponsibilityOrigin,
      approvalStatus: String(r.approval_status) as ResponsibilityApprovalStatus,
      createdBy: String(r.created_by),
      createdByRole: String(r.created_by_role) as UserRole,
      reviewedBy: r.reviewed_by ? String(r.reviewed_by) : undefined,
      reviewedAt: r.reviewed_at ? toIso(r.reviewed_at) : undefined,
      reviewComment: r.review_comment ? String(r.review_comment) : undefined,
      frequency: String(r.frequency) as ResponsibilityFrequency,
      weekdays: Array.isArray(r.weekdays) ? r.weekdays.map(Number) : [],
      monthlyMode: String(r.monthly_mode || 'DAY_OF_MONTH') as ResponsibilityMonthlyMode,
      monthlyDay: r.monthly_day !== null && r.monthly_day !== undefined ? Number(r.monthly_day) : undefined,
      customIntervalDays:
        r.custom_interval_days !== null && r.custom_interval_days !== undefined
          ? Number(r.custom_interval_days)
          : undefined,
      deadlineTime: String(r.deadline_time || '18:00'),
      isMandatory: Boolean(r.is_mandatory),
      proofRequired: Boolean(r.proof_required),
      priority: String(r.priority || 'MEDIUM') as ResponsibilityPriority,
      effectiveFrom: toDate(r.effective_from),
      effectiveUntil: r.effective_until ? toDate(r.effective_until) : undefined,
      isActive: Boolean(r.is_active),
      deactivatedAt: r.deactivated_at ? toIso(r.deactivated_at) : undefined,
      deactivatedBy: r.deactivated_by ? String(r.deactivated_by) : undefined,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    })),
    assignments: aRes.rows.map((r): ResponsibilityAssignment => ({
      assignmentId: String(r.assignment_id),
      responsibilityId: String(r.responsibility_id),
      employeeId: String(r.employee_id),
      assignedBy: String(r.assigned_by),
      isActive: Boolean(r.is_active),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    })),
    cycles: cRes.rows.map((r): ResponsibilityCycle => ({
      cycleId: String(r.cycle_id),
      responsibilityId: String(r.responsibility_id),
      assignmentId: String(r.assignment_id),
      employeeId: String(r.employee_id),
      departmentId: String(r.department_id),
      periodKey: String(r.period_key),
      periodLabel: String(r.period_label),
      cycleStartDate: toDate(r.cycle_start_date),
      cycleEndDate: toDate(r.cycle_end_date),
      dueDate: toDate(r.due_date),
      dueAt: toIso(r.due_at),
      isMandatory: Boolean(r.is_mandatory),
      proofRequired: Boolean(r.proof_required),
      status: String(r.status) as ResponsibilityCycleStatus,
      latestSubmissionId: r.latest_submission_id ? String(r.latest_submission_id) : undefined,
      latestAttachmentId: r.latest_attachment_id ? String(r.latest_attachment_id) : undefined,
      submissionCount: Number(r.submission_count ?? 0),
      submittedAt: r.submitted_at ? toIso(r.submitted_at) : undefined,
      approvedBy: r.approved_by ? String(r.approved_by) : undefined,
      approvedAt: r.approved_at ? toIso(r.approved_at) : undefined,
      rejectedBy: r.rejected_by ? String(r.rejected_by) : undefined,
      rejectedAt: r.rejected_at ? toIso(r.rejected_at) : undefined,
      rejectionReason: r.rejection_reason ? String(r.rejection_reason) : undefined,
      wasOverdueBeforeDone: Boolean(r.was_overdue_before_done),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    })),
    submissions: sRes.rows.map((r): ResponsibilitySubmission => ({
      submissionId: String(r.submission_id),
      cycleId: String(r.cycle_id),
      responsibilityId: String(r.responsibility_id),
      employeeId: String(r.employee_id),
      attemptNumber: Number(r.attempt_number ?? 1),
      completionNotes: String(r.completion_notes ?? ''),
      attachmentId: r.attachment_id ? String(r.attachment_id) : undefined,
      status: String(r.status) as ResponsibilitySubmission['status'],
      reviewedBy: r.reviewed_by ? String(r.reviewed_by) : undefined,
      reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : undefined,
      reviewComment: r.review_comment ? String(r.review_comment) : undefined,
      submittedAt: toIso(r.submitted_at),
      reviewedAt: r.reviewed_at ? toIso(r.reviewed_at) : undefined,
    })),
    attachments: attRes.rows.map((r): ResponsibilityAttachment => ({
      attachmentId: String(r.attachment_id),
      entityType: String(r.entity_type) as AttachmentEntityType,
      entityId: String(r.entity_id),
      storageProvider: String(r.storage_provider) as ProofStorageProvider,
      storageKey: String(r.storage_key),
      originalFilename: String(r.original_filename),
      mimeType: String(r.mime_type),
      byteSize: Number(r.byte_size ?? 0),
      sha256Hash: String(r.sha256_hash),
      uploadedBy: String(r.uploaded_by),
      uploadedAt: toIso(r.uploaded_at),
    })),
    auditLogs: audRes.rows.map((r): ResponsibilityAuditLog => ({
      auditId: String(r.audit_id),
      responsibilityId: r.responsibility_id ? String(r.responsibility_id) : undefined,
      cycleId: r.cycle_id ? String(r.cycle_id) : undefined,
      actorUserId: String(r.actor_user_id),
      actorName: String(r.actor_name),
      actorRole: String(r.actor_role) as UserRole,
      action: String(r.action),
      details: String(r.details ?? ''),
      occurredAt: toIso(r.occurred_at),
    })),
    taskExtensions: extRes.rows.map((r): TaskDeadlineExtensionRequest => ({
      requestId: String(r.request_id),
      taskId: String(r.task_id),
      requestedBy: String(r.requested_by),
      requestedByName: String(r.requested_by_name),
      entryType: String(r.entry_type) as DeadlineExtensionEntryType,
      previousDeadlineAt: toIso(r.previous_deadline_at),
      requestedDeadlineAt: toIso(r.requested_deadline_at),
      approvedDeadlineAt: r.approved_deadline_at ? toIso(r.approved_deadline_at) : undefined,
      reason: String(r.reason),
      status: String(r.status) as DeadlineExtensionStatus,
      reviewedBy: r.reviewed_by ? String(r.reviewed_by) : undefined,
      reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : undefined,
      reviewComment: r.review_comment ? String(r.review_comment) : undefined,
      attachmentId: r.attachment_id ? String(r.attachment_id) : undefined,
      attachmentFilename: r.attachment_filename ? String(r.attachment_filename) : undefined,
      createdAt: toIso(r.created_at),
      reviewedAt: r.reviewed_at ? toIso(r.reviewed_at) : undefined,
    })),
  };
}

function diffById<T>(
  before: T[],
  after: T[],
  keyFn: (item: T) => string
): T[] {
  const prevMap = new Map(before.map((item) => [keyFn(item), JSON.stringify(item)]));
  return after.filter((item) => prevMap.get(keyFn(item)) !== JSON.stringify(item));
}

/**
 * Applies ONLY changed/added rows with parameterized SQL — never deletes or truncates historical rows.
 */
export async function applyExtendedDiffToPostgres(
  client: PgQueryable,
  workspaceId: string,
  before: WorkHubExtendedData,
  after: WorkHubExtendedData
): Promise<void> {
  for (const r of diffById(before.responsibilities, after.responsibilities, (x) => x.responsibilityId)) {
    await client.query(
      `INSERT INTO responsibilities (
         responsibility_id, workspace_id, title, description, instructions, department_id, category_id,
         origin, approval_status, created_by, created_by_role, reviewed_by, reviewed_at, review_comment,
         frequency, weekdays, monthly_mode, monthly_day, custom_interval_days, deadline_time,
         is_mandatory, proof_required, priority, effective_from, effective_until,
         is_active, deactivated_at, deactivated_by, created_at, updated_at
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::smallint[],$17,$18,$19,$20,
         $21,$22,$23,$24,$25,$26,$27,$28,$29,$30
       )
       ON CONFLICT (responsibility_id) DO UPDATE SET
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         instructions = EXCLUDED.instructions,
         department_id = EXCLUDED.department_id,
         category_id = EXCLUDED.category_id,
         approval_status = EXCLUDED.approval_status,
         reviewed_by = EXCLUDED.reviewed_by,
         reviewed_at = EXCLUDED.reviewed_at,
         review_comment = EXCLUDED.review_comment,
         frequency = EXCLUDED.frequency,
         weekdays = EXCLUDED.weekdays,
         monthly_mode = EXCLUDED.monthly_mode,
         monthly_day = EXCLUDED.monthly_day,
         custom_interval_days = EXCLUDED.custom_interval_days,
         deadline_time = EXCLUDED.deadline_time,
         is_mandatory = EXCLUDED.is_mandatory,
         proof_required = EXCLUDED.proof_required,
         priority = EXCLUDED.priority,
         effective_from = EXCLUDED.effective_from,
         effective_until = EXCLUDED.effective_until,
         is_active = EXCLUDED.is_active,
         deactivated_at = EXCLUDED.deactivated_at,
         deactivated_by = EXCLUDED.deactivated_by,
         updated_at = EXCLUDED.updated_at`,
      [
        r.responsibilityId, workspaceId, r.title, r.description, r.instructions, r.departmentId, r.categoryId,
        r.origin, r.approvalStatus, r.createdBy, r.createdByRole, r.reviewedBy ?? null, r.reviewedAt ?? null,
        r.reviewComment ?? null, r.frequency, r.weekdays ?? [], r.monthlyMode, r.monthlyDay ?? null,
        r.customIntervalDays ?? null, r.deadlineTime, r.isMandatory, r.proofRequired, r.priority,
        r.effectiveFrom, r.effectiveUntil ?? null, r.isActive, r.deactivatedAt ?? null, r.deactivatedBy ?? null,
        r.createdAt, r.updatedAt,
      ]
    );
  }

  for (const a of diffById(before.assignments, after.assignments, (x) => x.assignmentId)) {
    await client.query(
      `INSERT INTO responsibility_assignments (
         assignment_id, workspace_id, responsibility_id, employee_id, assigned_by, is_active, created_at, updated_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (assignment_id) DO UPDATE SET
         is_active = EXCLUDED.is_active,
         updated_at = EXCLUDED.updated_at`,
      [a.assignmentId, workspaceId, a.responsibilityId, a.employeeId, a.assignedBy, a.isActive, a.createdAt, a.updatedAt]
    );
  }

  for (const c of diffById(before.cycles, after.cycles, (x) => x.cycleId)) {
    await client.query(
      `INSERT INTO responsibility_cycles (
         cycle_id, workspace_id, responsibility_id, assignment_id, employee_id, department_id,
         period_key, period_label, cycle_start_date, cycle_end_date, due_date, due_at,
         is_mandatory, proof_required, status, latest_submission_id, latest_attachment_id,
         submission_count, submitted_at, approved_by, approved_at, rejected_by, rejected_at,
         rejection_reason, was_overdue_before_done, created_at, updated_at
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27
       )
       ON CONFLICT (cycle_id) DO UPDATE SET
         status = EXCLUDED.status,
         latest_submission_id = EXCLUDED.latest_submission_id,
         latest_attachment_id = EXCLUDED.latest_attachment_id,
         submission_count = EXCLUDED.submission_count,
         submitted_at = EXCLUDED.submitted_at,
         approved_by = EXCLUDED.approved_by,
         approved_at = EXCLUDED.approved_at,
         rejected_by = EXCLUDED.rejected_by,
         rejected_at = EXCLUDED.rejected_at,
         rejection_reason = EXCLUDED.rejection_reason,
         was_overdue_before_done = EXCLUDED.was_overdue_before_done,
         updated_at = EXCLUDED.updated_at`,
      [
        c.cycleId, workspaceId, c.responsibilityId, c.assignmentId, c.employeeId, c.departmentId,
        c.periodKey, c.periodLabel, c.cycleStartDate, c.cycleEndDate, c.dueDate, c.dueAt,
        c.isMandatory, c.proofRequired, c.status, c.latestSubmissionId ?? null, c.latestAttachmentId ?? null,
        c.submissionCount, c.submittedAt ?? null, c.approvedBy ?? null, c.approvedAt ?? null,
        c.rejectedBy ?? null, c.rejectedAt ?? null, c.rejectionReason ?? null, c.wasOverdueBeforeDone,
        c.createdAt, c.updatedAt,
      ]
    );
  }

  for (const s of diffById(before.submissions, after.submissions, (x) => x.submissionId)) {
    await client.query(
      `INSERT INTO responsibility_submissions (
         submission_id, workspace_id, cycle_id, responsibility_id, employee_id, attempt_number,
         completion_notes, attachment_id, status, reviewed_by, reviewed_by_name,
         review_comment, submitted_at, reviewed_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (submission_id) DO UPDATE SET
         status = EXCLUDED.status,
         reviewed_by = EXCLUDED.reviewed_by,
         reviewed_by_name = EXCLUDED.reviewed_by_name,
         review_comment = EXCLUDED.review_comment,
         reviewed_at = EXCLUDED.reviewed_at`,
      [
        s.submissionId, workspaceId, s.cycleId, s.responsibilityId, s.employeeId, s.attemptNumber,
        s.completionNotes, s.attachmentId ?? null, s.status, s.reviewedBy ?? null,
        s.reviewedByName ?? null, s.reviewComment ?? null, s.submittedAt, s.reviewedAt ?? null,
      ]
    );
  }

  for (const att of diffById(before.attachments, after.attachments, (x) => x.attachmentId)) {
    await client.query(
      `INSERT INTO responsibility_attachments (
         attachment_id, workspace_id, entity_type, entity_id, storage_provider, storage_key,
         original_filename, mime_type, byte_size, sha256_hash, uploaded_by, uploaded_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (attachment_id) DO NOTHING`,
      [
        att.attachmentId, workspaceId, att.entityType, att.entityId, att.storageProvider,
        att.storageKey, att.originalFilename, att.mimeType, att.byteSize, att.sha256Hash,
        att.uploadedBy, att.uploadedAt,
      ]
    );
  }

  for (const log of diffById(before.auditLogs, after.auditLogs, (x) => x.auditId)) {
    await client.query(
      `INSERT INTO responsibility_audit_logs (
         audit_id, workspace_id, responsibility_id, cycle_id, actor_user_id, actor_name, actor_role,
         action, details, occurred_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (audit_id) DO NOTHING`,
      [
        log.auditId, workspaceId, log.responsibilityId ?? null, log.cycleId ?? null,
        log.actorUserId, log.actorName, log.actorRole, log.action, log.details, log.occurredAt,
      ]
    );
  }

  for (const ext of diffById(before.taskExtensions, after.taskExtensions, (x) => x.requestId)) {
    await client.query(
      `INSERT INTO task_deadline_extension_requests (
         request_id, workspace_id, task_id, requested_by, requested_by_name, entry_type,
         previous_deadline_at, requested_deadline_at, approved_deadline_at, reason, status,
         reviewed_by, reviewed_by_name, review_comment, attachment_id, attachment_filename,
         created_at, reviewed_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (request_id) DO UPDATE SET
         approved_deadline_at = EXCLUDED.approved_deadline_at,
         status = EXCLUDED.status,
         reviewed_by = EXCLUDED.reviewed_by,
         reviewed_by_name = EXCLUDED.reviewed_by_name,
         review_comment = EXCLUDED.review_comment,
         reviewed_at = EXCLUDED.reviewed_at`,
      [
        ext.requestId, workspaceId, ext.taskId, ext.requestedBy, ext.requestedByName, ext.entryType,
        ext.previousDeadlineAt, ext.requestedDeadlineAt, ext.approvedDeadlineAt ?? null, ext.reason,
        ext.status, ext.reviewedBy ?? null, ext.reviewedByName ?? null, ext.reviewComment ?? null,
        ext.attachmentId ?? null, ext.attachmentFilename ?? null, ext.createdAt, ext.reviewedAt ?? null,
      ]
    );
  }
}
