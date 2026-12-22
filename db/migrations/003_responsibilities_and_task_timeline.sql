-- =============================================================================
-- Accounts WorkHub — Additive Migration 003
-- Modules:
--   1. Employee Responsibilities Management (7 new tables)
--   2. Task Timeline & Deadline Tracking (5 optional nullable columns on tasks
--      + task_deadline_extension_requests table)
--   3. Additive CHECK constraint extensions on activity_logs.action and
--      notifications.type (preserves ALL existing values)
--
-- IMPORTANT PRODUCTION SAFETY NOTICE:
--   - DO NOT run this migration automatically on application startup.
--   - Review and execute manually on Neon PostgreSQL (database: workhub)
--     after taking a verified backup snapshot.
--   - This script is strictly ADDITIVE and IDEMPOTENT:
--     * Zero DROP TABLE / TRUNCATE / DELETE / UPDATE of existing data rows.
--     * Existing tasks without the new optional columns continue working as-is.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Optional additive timeline columns on existing `tasks` table
-- -----------------------------------------------------------------------------
ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS actual_start_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS estimated_duration_value INTEGER
    CHECK (estimated_duration_value IS NULL OR (estimated_duration_value > 0 AND estimated_duration_value <= 525600)),
  ADD COLUMN IF NOT EXISTS estimated_duration_unit VARCHAR(16)
    CHECK (estimated_duration_unit IS NULL OR estimated_duration_unit IN ('MINUTES', 'HOURS', 'DAYS')),
  ADD COLUMN IF NOT EXISTS original_deadline_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS current_deadline_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tasks_ws_current_deadline
  ON tasks (workspace_id, current_deadline_at)
  WHERE current_deadline_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Task Deadline Extension Requests (Employee requests + Manager direct logs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS task_deadline_extension_requests (
  request_id             VARCHAR(128) PRIMARY KEY,
  workspace_id           VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  task_id                VARCHAR(128) NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
  requested_by           VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  requested_by_name      VARCHAR(120) NOT NULL,
  entry_type             VARCHAR(24)  NOT NULL DEFAULT 'EMPLOYEE_REQUEST'
                           CHECK (entry_type IN ('EMPLOYEE_REQUEST', 'MANAGER_DIRECT')),
  previous_deadline_at   TIMESTAMPTZ  NOT NULL,
  requested_deadline_at  TIMESTAMPTZ  NOT NULL,
  approved_deadline_at   TIMESTAMPTZ,
  reason                 TEXT         NOT NULL,
  status                 VARCHAR(16)  NOT NULL DEFAULT 'PENDING'
                           CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'MANAGER_DIRECT')),
  reviewed_by            VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  reviewed_by_name       VARCHAR(120),
  review_comment         TEXT,
  attachment_id          VARCHAR(128),
  attachment_filename    VARCHAR(255),
  created_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  reviewed_at            TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_task_ext_ws_task
  ON task_deadline_extension_requests (workspace_id, task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_task_ext_ws_status
  ON task_deadline_extension_requests (workspace_id, status, created_at DESC);

-- Enforce at most one active PENDING employee extension request per task
CREATE UNIQUE INDEX IF NOT EXISTS uq_task_ext_one_pending_per_task
  ON task_deadline_extension_requests (task_id)
  WHERE status = 'PENDING';

-- -----------------------------------------------------------------------------
-- 3. Employee Responsibilities Management Tables
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS responsibilities (
  responsibility_id     VARCHAR(128) PRIMARY KEY,
  workspace_id          VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  title                 VARCHAR(200) NOT NULL,
  description           TEXT         NOT NULL DEFAULT '',
  instructions          TEXT         NOT NULL DEFAULT '',
  department_id         VARCHAR(128) NOT NULL REFERENCES departments(department_id) ON DELETE RESTRICT,
  category_id           VARCHAR(128) NOT NULL REFERENCES categories(category_id) ON DELETE RESTRICT,
  origin                VARCHAR(24)  NOT NULL
                          CHECK (origin IN ('MANAGER_ASSIGNED', 'SELF_ADDED')),
  approval_status       VARCHAR(32)  NOT NULL
                          CHECK (approval_status IN ('APPROVED', 'PENDING_MANAGER_REVIEW', 'REJECTED', 'CHANGES_REQUESTED')),
  created_by            VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  created_by_role       VARCHAR(20)  NOT NULL CHECK (created_by_role IN ('MANAGER', 'TEAM_MEMBER')),
  reviewed_by           VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  reviewed_at           TIMESTAMPTZ,
  review_comment        TEXT,
  frequency             VARCHAR(16)  NOT NULL
                          CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM')),
  weekdays              SMALLINT[]   NOT NULL DEFAULT '{}'
                          CHECK (weekdays <@ ARRAY[0,1,2,3,4,5,6]::SMALLINT[]),
  monthly_mode          VARCHAR(16)  NOT NULL DEFAULT 'DAY_OF_MONTH'
                          CHECK (monthly_mode IN ('DAY_OF_MONTH', 'LAST_DAY')),
  monthly_day           SMALLINT     CHECK (monthly_day IS NULL OR (monthly_day BETWEEN 1 AND 31)),
  custom_interval_days  SMALLINT     CHECK (custom_interval_days IS NULL OR (custom_interval_days BETWEEN 1 AND 365)),
  deadline_time         VARCHAR(5)   NOT NULL DEFAULT '18:00',
  is_mandatory          BOOLEAN      NOT NULL DEFAULT TRUE,
  proof_required        BOOLEAN      NOT NULL DEFAULT FALSE,
  priority              VARCHAR(12)  NOT NULL DEFAULT 'MEDIUM'
                          CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  effective_from        DATE         NOT NULL,
  effective_until       DATE,
  is_active             BOOLEAN      NOT NULL DEFAULT TRUE,
  deactivated_at        TIMESTAMPTZ,
  deactivated_by        VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CHECK (effective_until IS NULL OR effective_until >= effective_from)
);

CREATE INDEX IF NOT EXISTS idx_responsibilities_ws_active_status
  ON responsibilities (workspace_id, is_active, approval_status);

CREATE INDEX IF NOT EXISTS idx_responsibilities_ws_dept
  ON responsibilities (workspace_id, department_id);

CREATE TABLE IF NOT EXISTS responsibility_assignments (
  assignment_id     VARCHAR(128) PRIMARY KEY,
  workspace_id      VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  responsibility_id VARCHAR(128) NOT NULL REFERENCES responsibilities(responsibility_id) ON DELETE RESTRICT,
  employee_id       VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  assigned_by       VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  is_active         BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, responsibility_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_resp_assignments_ws_emp
  ON responsibility_assignments (workspace_id, employee_id, is_active);

CREATE TABLE IF NOT EXISTS responsibility_cycles (
  cycle_id                VARCHAR(128) PRIMARY KEY,
  workspace_id            VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  responsibility_id       VARCHAR(128) NOT NULL REFERENCES responsibilities(responsibility_id) ON DELETE RESTRICT,
  assignment_id           VARCHAR(128) NOT NULL REFERENCES responsibility_assignments(assignment_id) ON DELETE RESTRICT,
  employee_id             VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  department_id           VARCHAR(128) NOT NULL REFERENCES departments(department_id) ON DELETE RESTRICT,
  period_key              VARCHAR(64)  NOT NULL,
  period_label            VARCHAR(100) NOT NULL,
  cycle_start_date        DATE         NOT NULL,
  cycle_end_date          DATE         NOT NULL,
  due_date                DATE         NOT NULL,
  due_at                  TIMESTAMPTZ  NOT NULL,
  is_mandatory            BOOLEAN      NOT NULL DEFAULT TRUE,
  proof_required          BOOLEAN      NOT NULL DEFAULT FALSE,
  status                  VARCHAR(28)  NOT NULL DEFAULT 'PENDING'
                            CHECK (status IN ('PENDING', 'SUBMITTED_FOR_APPROVAL', 'APPROVED', 'REJECTED', 'OVERDUE')),
  latest_submission_id    VARCHAR(128),
  latest_attachment_id    VARCHAR(128),
  submission_count        INTEGER      NOT NULL DEFAULT 0 CHECK (submission_count >= 0),
  submitted_at            TIMESTAMPTZ,
  approved_by             VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  approved_at             TIMESTAMPTZ,
  rejected_by             VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  rejected_at             TIMESTAMPTZ,
  rejection_reason        TEXT,
  was_overdue_before_done BOOLEAN      NOT NULL DEFAULT FALSE,
  created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_resp_cycle_period UNIQUE (workspace_id, responsibility_id, employee_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_resp_cycles_ws_emp_due
  ON responsibility_cycles (workspace_id, employee_id, due_date DESC);

CREATE INDEX IF NOT EXISTS idx_resp_cycles_ws_status_due
  ON responsibility_cycles (workspace_id, status, due_date);

CREATE INDEX IF NOT EXISTS idx_resp_cycles_ws_dept_due
  ON responsibility_cycles (workspace_id, department_id, due_date);

CREATE TABLE IF NOT EXISTS responsibility_submissions (
  submission_id     VARCHAR(128) PRIMARY KEY,
  workspace_id      VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  cycle_id          VARCHAR(128) NOT NULL REFERENCES responsibility_cycles(cycle_id) ON DELETE RESTRICT,
  responsibility_id VARCHAR(128) NOT NULL REFERENCES responsibilities(responsibility_id) ON DELETE RESTRICT,
  employee_id       VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  attempt_number    INTEGER      NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  completion_notes  TEXT         NOT NULL DEFAULT '',
  attachment_id     VARCHAR(128),
  status            VARCHAR(20)  NOT NULL DEFAULT 'SUBMITTED'
                      CHECK (status IN ('SUBMITTED', 'APPROVED', 'REJECTED')),
  reviewed_by       VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  reviewed_by_name  VARCHAR(120),
  review_comment    TEXT,
  submitted_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  reviewed_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_resp_submissions_ws_cycle
  ON responsibility_submissions (workspace_id, cycle_id, attempt_number DESC);

-- Stores ONLY file metadata and storage key — NEVER raw large Base64 blobs in PostgreSQL.
CREATE TABLE IF NOT EXISTS responsibility_attachments (
  attachment_id     VARCHAR(128) PRIMARY KEY,
  workspace_id      VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  entity_type       VARCHAR(32)  NOT NULL
                      CHECK (entity_type IN ('RESPONSIBILITY_SUBMISSION', 'TASK_EXTENSION_REQUEST')),
  entity_id         VARCHAR(128) NOT NULL,
  storage_provider  VARCHAR(24)  NOT NULL CHECK (storage_provider IN ('LOCAL_CONFINED', 'S3_COMPATIBLE')),
  storage_key       VARCHAR(512) NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  mime_type         VARCHAR(120) NOT NULL,
  byte_size         INTEGER      NOT NULL CHECK (byte_size > 0 AND byte_size <= 10485760),
  sha256_hash       CHAR(64)     NOT NULL,
  uploaded_by       VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  uploaded_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_resp_attachments_ws_entity
  ON responsibility_attachments (workspace_id, entity_type, entity_id);

CREATE TABLE IF NOT EXISTS responsibility_audit_logs (
  audit_id          VARCHAR(128) PRIMARY KEY,
  workspace_id      VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  responsibility_id VARCHAR(128),
  cycle_id          VARCHAR(128),
  actor_user_id     VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  actor_name        VARCHAR(120) NOT NULL,
  actor_role        VARCHAR(20)  NOT NULL CHECK (actor_role IN ('MANAGER', 'TEAM_MEMBER')),
  action            VARCHAR(48)  NOT NULL,
  details           TEXT         NOT NULL DEFAULT '',
  occurred_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_resp_audit_ws_occurred
  ON responsibility_audit_logs (workspace_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_resp_audit_ws_resp
  ON responsibility_audit_logs (workspace_id, responsibility_id, occurred_at DESC);

-- -----------------------------------------------------------------------------
-- 4. Additive CHECK constraint updates (preserving 100% of existing enum values)
-- -----------------------------------------------------------------------------
ALTER TABLE activity_logs DROP CONSTRAINT IF EXISTS activity_logs_action_check;
ALTER TABLE activity_logs ADD CONSTRAINT activity_logs_action_check CHECK (action IN (
  'TASK_CREATED', 'TASK_ASSIGNED', 'TASK_EDITED', 'PRIORITY_CHANGED',
  'EMPLOYEE_REASSIGNED', 'TASK_LOCKED', 'TASK_UNLOCKED', 'TASK_STARTED',
  'WORK_UPDATE_ADDED', 'TASK_CARRIED_FORWARD', 'TASK_COMPLETED',
  'TASK_REOPENED', 'TASK_RESCHEDULED', 'TASK_DELETED',
  'DEADLINE_EXTENSION_REQUESTED', 'DEADLINE_EXTENSION_APPROVED',
  'DEADLINE_EXTENSION_REJECTED', 'DEADLINE_EXTENDED_BY_MANAGER'
));

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
  'TASK_ASSIGNED', 'PRIORITY_CHANGED', 'DUE_DATE_CHANGED', 'TASK_OVERDUE',
  'TASK_CARRIED_FORWARD', 'COMMENT_ADDED', 'TASK_COMPLETED', 'TASK_REASSIGNED',
  'TASK_DUE_SOON', 'TASK_DUE_TOMORROW', 'TASK_DUE_TODAY', 'TASK_UNSTARTED_WARNING',
  'EXTENSION_REQUESTED', 'EXTENSION_APPROVED', 'EXTENSION_REJECTED', 'DEADLINE_EXTENDED',
  'RESP_ASSIGNED', 'RESP_SELF_ADDED_SUBMITTED', 'RESP_PROPOSAL_APPROVED',
  'RESP_PROPOSAL_REJECTED', 'RESP_CHANGES_REQUESTED', 'RESP_CYCLE_CREATED',
  'RESP_DUE_SOON', 'RESP_DUE_TODAY', 'RESP_OVERDUE',
  'RESP_SUBMITTED_FOR_APPROVAL', 'RESP_COMPLETION_APPROVED', 'RESP_COMPLETION_REJECTED'
));

COMMIT;
