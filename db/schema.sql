-- Accounts WorkHub — Normalized PostgreSQL Schema (Neon PostgreSQL / database: workhub)
-- Preserves all existing document IDs, relationships, task descriptions, comments,
-- audit activity logs, bcrypt password hashes, and server-side session hashes.

CREATE TABLE IF NOT EXISTS settings (
  workspace_id          VARCHAR(128) PRIMARY KEY,
  workspace_name        VARCHAR(120) NOT NULL DEFAULT 'Accounts WorkHub',
  timezone              VARCHAR(64)  NOT NULL DEFAULT 'Asia/Kolkata',
  default_theme         VARCHAR(10)  NOT NULL DEFAULT 'light'
                          CHECK (default_theme IN ('light', 'dark')),
  auto_rollover_enabled BOOLEAN      NOT NULL DEFAULT TRUE,
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS departments (
  department_id VARCHAR(128) PRIMARY KEY,
  workspace_id  VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  name          VARCHAR(100) NOT NULL,
  is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_departments_workspace_active
  ON departments (workspace_id, is_active);

CREATE TABLE IF NOT EXISTS categories (
  category_id  VARCHAR(128) PRIMARY KEY,
  workspace_id VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  name         VARCHAR(100) NOT NULL,
  color        CHAR(7)      NOT NULL DEFAULT '#6652ED'
                 CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  is_active    BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_categories_workspace_active
  ON categories (workspace_id, is_active);

CREATE TABLE IF NOT EXISTS users (
  user_id               VARCHAR(128) PRIMARY KEY,
  workspace_id          VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  full_name             VARCHAR(120) NOT NULL,
  username              VARCHAR(64)  NOT NULL,
  role                  VARCHAR(20)  NOT NULL CHECK (role IN ('MANAGER', 'TEAM_MEMBER')),
  department_id         VARCHAR(128) NOT NULL REFERENCES departments(department_id) ON DELETE RESTRICT,
  is_active             BOOLEAN      NOT NULL DEFAULT TRUE,
  theme_preference      VARCHAR(10)  NOT NULL DEFAULT 'light'
                          CHECK (theme_preference IN ('light', 'dark')),
  notifications_enabled BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_workspace_username_lower
  ON users (workspace_id, LOWER(username));

CREATE INDEX IF NOT EXISTS idx_users_workspace_role_active
  ON users (workspace_id, role, is_active);

CREATE TABLE IF NOT EXISTS user_secrets (
  user_id       VARCHAR(128) PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
  workspace_id  VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  password_hash VARCHAR(255) NOT NULL,
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id   VARCHAR(128) PRIMARY KEY,
  workspace_id VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  user_id      VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  role         VARCHAR(20)  NOT NULL CHECK (role IN ('MANAGER', 'TEAM_MEMBER')),
  token_hash   CHAR(64)     NOT NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  expires_at   TIMESTAMPTZ  NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id
  ON sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
  ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS recurring_rules (
  rule_id              VARCHAR(128) PRIMARY KEY,
  workspace_id         VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  title                VARCHAR(200) NOT NULL,
  description          TEXT         NOT NULL DEFAULT '',
  assigned_to          VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  created_by           VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  frequency            VARCHAR(16)  NOT NULL CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM')),
  weekdays             SMALLINT[]   NOT NULL DEFAULT '{}'
                         CHECK (weekdays <@ ARRAY[0,1,2,3,4,5,6]::SMALLINT[]),
  monthly_day          SMALLINT     CHECK (monthly_day BETWEEN 1 AND 31),
  monthly_mode         VARCHAR(20)  NOT NULL DEFAULT 'DAY_OF_MONTH'
                         CHECK (monthly_mode IN ('DAY_OF_MONTH', 'WEEKDAY_PATTERN')),
  monthly_week_ordinal SMALLINT     CHECK (monthly_week_ordinal IN (1, 2, 3, 4, -1)),
  monthly_weekday      SMALLINT     CHECK (monthly_weekday BETWEEN 0 AND 6),
  custom_interval_days SMALLINT     CHECK (custom_interval_days BETWEEN 1 AND 365),
  custom_unit          VARCHAR(12)  NOT NULL DEFAULT 'DAYS'
                         CHECK (custom_unit IN ('DAYS', 'WEEKS', 'MONTHS')),
  custom_interval      SMALLINT     CHECK (custom_interval BETWEEN 1 AND 365),
  start_date           DATE         NOT NULL,
  end_date             DATE,
  priority             VARCHAR(10)  NOT NULL CHECK (priority IN ('URGENT', 'HIGH', 'MEDIUM', 'LOW')),
  category_id          VARCHAR(128) NOT NULL REFERENCES categories(category_id) ON DELETE RESTRICT,
  is_locked            BOOLEAN      NOT NULL DEFAULT FALSE,
  is_active            BOOLEAN      NOT NULL DEFAULT TRUE,
  recurrence_status    VARCHAR(16)  NOT NULL DEFAULT 'ACTIVE'
                         CHECK (recurrence_status IN ('ACTIVE', 'PAUSED', 'CANCELLED')),
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_recurring_rules_ws_active
  ON recurring_rules (workspace_id, is_active, assigned_to);

CREATE TABLE IF NOT EXISTS tasks (
  task_id               VARCHAR(128) PRIMARY KEY,
  workspace_id          VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  title                 VARCHAR(200) NOT NULL,
  description           TEXT         NOT NULL DEFAULT '',
  assigned_to           VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  created_by            VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  category_id           VARCHAR(128) NOT NULL REFERENCES categories(category_id) ON DELETE RESTRICT,
  priority              VARCHAR(10)  NOT NULL CHECK (priority IN ('URGENT', 'HIGH', 'MEDIUM', 'LOW')),
  status                VARCHAR(16)  NOT NULL CHECK (status IN ('TO_DO', 'IN_PROGRESS', 'COMPLETED')),
  is_recurring          BOOLEAN      NOT NULL DEFAULT FALSE,
  recurring_rule_id     VARCHAR(128) REFERENCES recurring_rules(rule_id) ON DELETE SET NULL,
  frequency             VARCHAR(16)  NOT NULL CHECK (frequency IN ('ONE_TIME', 'DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM')),
  is_locked             BOOLEAN      NOT NULL DEFAULT FALSE,
  start_date            DATE         NOT NULL,
  due_date              DATE         NOT NULL,
  original_due_date     DATE         NOT NULL,
  carried_forward_count INTEGER      NOT NULL DEFAULT 0 CHECK (carried_forward_count >= 0),
  last_rolled_over_date DATE,
  completed_at             TIMESTAMPTZ,
  completed_by             VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  actual_start_at          TIMESTAMPTZ,
  estimated_duration_value INTEGER CHECK (estimated_duration_value IS NULL OR (estimated_duration_value > 0 AND estimated_duration_value <= 525600)),
  estimated_duration_unit  VARCHAR(16) CHECK (estimated_duration_unit IS NULL OR estimated_duration_unit IN ('MINUTES', 'HOURS', 'DAYS')),
  original_deadline_at     TIMESTAMPTZ,
  current_deadline_at      TIMESTAMPTZ,
  created_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tasks_ws_status_due
  ON tasks (workspace_id, status, due_date);

CREATE INDEX IF NOT EXISTS idx_tasks_ws_assigned_due
  ON tasks (workspace_id, assigned_to, due_date);

CREATE INDEX IF NOT EXISTS idx_tasks_ws_rule
  ON tasks (workspace_id, recurring_rule_id)
  WHERE recurring_rule_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_instances (
  instance_id           VARCHAR(128) PRIMARY KEY,
  workspace_id          VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  recurring_rule_id     VARCHAR(128) NOT NULL REFERENCES recurring_rules(rule_id) ON DELETE RESTRICT,
  task_id               VARCHAR(128) NOT NULL UNIQUE REFERENCES tasks(task_id) ON DELETE CASCADE,
  scheduled_date        DATE         NOT NULL,
  current_due_date      DATE         NOT NULL,
  original_due_date     DATE         NOT NULL,
  assigned_to           VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  status                VARCHAR(16)  NOT NULL CHECK (status IN ('TO_DO', 'IN_PROGRESS', 'COMPLETED')),
  carried_forward_count INTEGER      NOT NULL DEFAULT 0 CHECK (carried_forward_count >= 0),
  last_rolled_over_date DATE,
  completed_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  UNIQUE (recurring_rule_id, scheduled_date)
);

CREATE INDEX IF NOT EXISTS idx_task_instances_ws_rule_status
  ON task_instances (workspace_id, recurring_rule_id, status);

CREATE TABLE IF NOT EXISTS task_comments (
  comment_id   VARCHAR(128) PRIMARY KEY,
  workspace_id VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  task_id      VARCHAR(128) NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
  instance_id  VARCHAR(128) REFERENCES task_instances(instance_id) ON DELETE SET NULL,
  user_id      VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  user_name    VARCHAR(120) NOT NULL,
  user_role    VARCHAR(20)  NOT NULL CHECK (user_role IN ('MANAGER', 'TEAM_MEMBER')),
  message      TEXT         NOT NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_task_comments_ws_task_created
  ON task_comments (workspace_id, task_id, created_at ASC);

CREATE TABLE IF NOT EXISTS activity_logs (
  log_id       VARCHAR(128) PRIMARY KEY,
  workspace_id VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  task_id      VARCHAR(128) NOT NULL,
  task_title   VARCHAR(200),
  instance_id  VARCHAR(128),
  user_id      VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  user_name    VARCHAR(120) NOT NULL,
  action       VARCHAR(40)  NOT NULL CHECK (action IN (
    'TASK_CREATED', 'TASK_ASSIGNED', 'TASK_EDITED', 'PRIORITY_CHANGED',
    'EMPLOYEE_REASSIGNED', 'TASK_LOCKED', 'TASK_UNLOCKED', 'TASK_STARTED',
    'WORK_UPDATE_ADDED', 'TASK_CARRIED_FORWARD', 'TASK_COMPLETED',
    'TASK_REOPENED', 'TASK_RESCHEDULED', 'TASK_DELETED',
    'DEADLINE_EXTENSION_REQUESTED', 'DEADLINE_EXTENSION_APPROVED',
    'DEADLINE_EXTENSION_REJECTED', 'DEADLINE_EXTENDED_BY_MANAGER'
  )),
  changes      TEXT         NOT NULL DEFAULT '',
  occurred_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_ws_occurred
  ON activity_logs (workspace_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_logs_ws_task
  ON activity_logs (workspace_id, task_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  notification_id VARCHAR(128) PRIMARY KEY,
  workspace_id    VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  user_id         VARCHAR(128) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  title           VARCHAR(200) NOT NULL,
  message         TEXT         NOT NULL,
  type            VARCHAR(40)  NOT NULL CHECK (type IN (
    'TASK_ASSIGNED', 'PRIORITY_CHANGED', 'DUE_DATE_CHANGED', 'TASK_OVERDUE',
    'TASK_CARRIED_FORWARD', 'COMMENT_ADDED', 'TASK_COMPLETED', 'TASK_REASSIGNED',
    'TASK_DUE_SOON', 'TASK_DUE_TOMORROW', 'TASK_DUE_TODAY', 'TASK_UNSTARTED_WARNING',
    'EXTENSION_REQUESTED', 'EXTENSION_APPROVED', 'EXTENSION_REJECTED', 'DEADLINE_EXTENDED',
    'RESP_ASSIGNED', 'RESP_SELF_ADDED_SUBMITTED', 'RESP_PROPOSAL_APPROVED',
    'RESP_PROPOSAL_REJECTED', 'RESP_CHANGES_REQUESTED', 'RESP_CYCLE_CREATED',
    'RESP_DUE_SOON', 'RESP_DUE_TODAY', 'RESP_OVERDUE',
    'RESP_SUBMITTED_FOR_APPROVAL', 'RESP_COMPLETION_APPROVED', 'RESP_COMPLETION_REJECTED'
  )),
  task_id         VARCHAR(128) REFERENCES tasks(task_id) ON DELETE SET NULL,
  is_read         BOOLEAN      NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_ws_user_read
  ON notifications (workspace_id, user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS safety_backups (
  safety_backup_id VARCHAR(128) PRIMARY KEY,
  workspace_id     VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  created_by       VARCHAR(128) NOT NULL,
  created_by_name  VARCHAR(120) NOT NULL,
  reason           VARCHAR(64)  NOT NULL DEFAULT 'PRE_RESTORE',
  counts           JSONB        NOT NULL DEFAULT '{}'::jsonb,
  payload_json     JSONB        NOT NULL,
  byte_size        INTEGER      NOT NULL CHECK (byte_size >= 0),
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_safety_backups_ws_created
  ON safety_backups (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS backup_history (
  history_id       VARCHAR(128) PRIMARY KEY,
  workspace_id     VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
  operation_type   VARCHAR(24)  NOT NULL CHECK (operation_type IN ('EXPORT', 'SAFETY_BACKUP', 'RESTORE_MERGE', 'RESTORE_REPLACE')),
  restore_mode     VARCHAR(16)  CHECK (restore_mode IN ('MERGE', 'REPLACE')),
  filename         VARCHAR(255) NOT NULL,
  backup_version   VARCHAR(32),
  backup_date      TIMESTAMPTZ,
  restore_date     TIMESTAMPTZ,
  manager_user_id  VARCHAR(128) NOT NULL,
  manager_name     VARCHAR(120) NOT NULL,
  imported_count   INTEGER      NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
  skipped_count    INTEGER      NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  status           VARCHAR(24)  NOT NULL CHECK (status IN ('SUCCESS', 'FAILED', 'ABORTED')),
  safety_backup_id VARCHAR(128),
  summary          TEXT         NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backup_history_ws_created
  ON backup_history (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tasks_ws_current_deadline
  ON tasks (workspace_id, current_deadline_at)
  WHERE current_deadline_at IS NOT NULL;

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

CREATE UNIQUE INDEX IF NOT EXISTS uq_task_ext_one_pending_per_task
  ON task_deadline_extension_requests (task_id)
  WHERE status = 'PENDING';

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


