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
  completed_at          TIMESTAMPTZ,
  completed_by          VARCHAR(128) REFERENCES users(user_id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW()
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
    'TASK_REOPENED', 'TASK_RESCHEDULED', 'TASK_DELETED'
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
    'TASK_CARRIED_FORWARD', 'COMMENT_ADDED', 'TASK_COMPLETED', 'TASK_REASSIGNED'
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

