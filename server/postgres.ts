import fs from 'node:fs';
import path from 'node:path';
import { Pool, types } from '@neondatabase/serverless';
import { DatabaseConfigurationError, DatabaseUnavailableError } from './errors.ts';
import { SCHEMA_SQL } from './schemaSql.ts';
import type {
  BackupCounts,
  BackupHistoryRecord,
  BackupOperationType,
  BackupStatus,
  RestoreMode,
  SafetyBackupSummary,
} from '../src/types/workhub.ts';
import {
  ALL_COLLECTIONS,
  type CollectionName,
  type DatabaseState,
  type SafetyBackupStorageEntry,
  type StoreBatchOp,
  type StoredDoc,
  type TransactionalMutationOptions,
  type WorkHubStoreDriver,
  buildStateFromCollections,
  computeDiffOps,
  stripUndefined,
} from './storeCore.ts';
import {
  applyExtendedDiffToPostgres,
  assertExtensionTablesExist,
  checkExtensionTablesExist,
  readExtendedFromPostgres,
} from './postgresExtended.ts';
import type { WorkHubExtendedData } from '../src/types/workhub.ts';

// Return PostgreSQL DATE (OID 1082) columns verbatim as 'YYYY-MM-DD' strings to prevent timezone shifts.
types.setTypeParser(1082, (val: string) => val);

export interface PgQueryResult<R = Record<string, unknown>> {
  rows: R[];
  rowCount?: number | null;
}

export interface PgQueryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<PgQueryResult<R>>;
}

export interface PgPoolClient extends PgQueryable {
  release(err?: boolean | Error): void;
}

export interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgPoolClient>;
  end(): Promise<void>;
}

const UPSERT_ORDER: CollectionName[] = [
  'settings',
  'departments',
  'categories',
  'users',
  'userSecrets',
  'recurringRules',
  'tasks',
  'taskInstances',
  'taskComments',
  'activityLogs',
  'notifications',
];

const DELETE_ORDER: CollectionName[] = [
  'notifications',
  'activityLogs',
  'taskComments',
  'taskInstances',
  'tasks',
  'recurringRules',
  'userSecrets',
  'users',
  'categories',
  'departments',
  'settings',
];

const UPSERT_RANK = new Map(UPSERT_ORDER.map((c, idx) => [c, idx]));
const DELETE_RANK = new Map(DELETE_ORDER.map((c, idx) => [c, idx]));

function sanitizeConnectionErrors(message: string): string {
  return message.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[redacted]');
}

export function resolvePostgresConfig(): { connectionString: string; databaseName: string } {
  const backend = process.env.DB_BACKEND?.trim().toLowerCase();
  if (backend && backend !== 'postgres' && backend !== 'neon') {
    throw new DatabaseConfigurationError(
      `Unsupported DB_BACKEND "${backend}". Configure DB_BACKEND=postgres to use Neon PostgreSQL.`
    );
  }
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) {
    throw new DatabaseConfigurationError(
      'Missing DATABASE_URL environment variable. Configure the Neon PostgreSQL pooled connection string on the server.'
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new DatabaseConfigurationError('DATABASE_URL is not a valid PostgreSQL connection URI.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new DatabaseConfigurationError('DATABASE_URL must use the postgresql:// or postgres:// scheme.');
  }
  const databaseName = parsed.pathname.replace(/^\/+/, '') || 'workhub';
  return { connectionString: raw, databaseName };
}

let cachedPool: Pool | null = null;
let cachedConnectionString: string | null = null;

export function getNeonPool(): Pool {
  const { connectionString } = resolvePostgresConfig();
  if (cachedPool && cachedConnectionString === connectionString) {
    return cachedPool;
  }
  if (cachedPool) {
    cachedPool.end().catch(() => {});
  }
  const rawMax = Number(process.env.PG_POOL_MAX);
  const maxPool = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(20, Math.floor(rawMax)) : 5;
  const pool = new Pool({
    connectionString,
    max: maxPool,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 10_000,
    allowExitOnIdle: true,
  });
  pool.on('error', (err: Error) => {
    console.error('[NeonPool] Unexpected idle client error:', sanitizeConnectionErrors(err.message));
  });
  cachedPool = pool;
  cachedConnectionString = connectionString;
  return pool;
}

let diagnosticPoolOverride: PgPoolLike | null = null;
let testPoolOverride: PgPoolLike | null = null;

export function setNeonDiagnosticPoolForTests(pool: PgPoolLike | null): void {
  diagnosticPoolOverride = pool;
}

export function setPostgresPoolForTests(pool: PgPoolLike | null): void {
  testPoolOverride = pool;
}

const recurringExtendedColumnsCache = new WeakMap<object, boolean>();

export function resetRecurringSchemaCacheForTests(): void {
  // Note: WeakMap entries are scoped per pool object; callers constructing a new pool get a fresh check.
}

const EXTENDED_RECURRING_COLUMNS = [
  'monthly_mode',
  'monthly_week_ordinal',
  'monthly_weekday',
  'custom_unit',
  'custom_interval',
  'recurrence_status',
] as const;

const taskTimelineColumnsCache = new WeakMap<object, boolean>();

const TASK_TIMELINE_COLUMNS = [
  'actual_start_at',
  'estimated_duration_value',
  'estimated_duration_unit',
  'original_deadline_at',
  'current_deadline_at',
] as const;

async function detectTaskTimelineColumns(q: PgQueryable, cacheKey?: object): Promise<boolean> {
  if (cacheKey && taskTimelineColumnsCache.has(cacheKey)) {
    return taskTimelineColumnsCache.get(cacheKey)!;
  }
  const res = await q.query<{ column_name?: string }>(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'tasks'`
  );
  const present = new Set(res.rows.map((r) => String(r.column_name ?? '').toLowerCase()));
  const hasAll = TASK_TIMELINE_COLUMNS.every((col) => present.has(col));
  if (cacheKey) {
    taskTimelineColumnsCache.set(cacheKey, hasAll);
  }
  return hasAll;
}

async function detectExtendedRecurringColumns(q: PgQueryable, cacheKey?: object): Promise<boolean> {
  if (cacheKey && recurringExtendedColumnsCache.has(cacheKey)) {
    return recurringExtendedColumnsCache.get(cacheKey)!;
  }
  const res = await q.query<{ column_name?: string }>(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'recurring_rules'`
  );
  // If a mock or minimal environment does not return any column rows, fall back to legacy 18-column SQL safely.
  const present = new Set(res.rows.map((r) => String(r.column_name ?? '').toLowerCase()));
  const hasAll = EXTENDED_RECURRING_COLUMNS.every((col) => present.has(col));
  if (cacheKey) {
    recurringExtendedColumnsCache.set(cacheKey, hasAll);
  }
  return hasAll;
}

function requiresExtendedRecurringColumns(data: Record<string, unknown>): boolean {
  if (data.monthlyMode === 'WEEKDAY_PATTERN') return true;
  if (data.frequency === 'CUSTOM') {
    const unit = data.customUnit;
    if (unit === 'MONTHS') return true;
    if (unit === 'WEEKS') {
      const interval = Number(data.customInterval ?? 1);
      const weekdays = Array.isArray(data.weekdays) ? data.weekdays : [];
      if (weekdays.length > 0 || interval * 7 > 365) return true;
    }
  }
  return false;
}

export async function closeNeonPoolForTests(): Promise<void> {
  if (cachedPool) {
    await cachedPool.end().catch(() => {});
    cachedPool = null;
    cachedConnectionString = null;
  }
}

export interface NeonDiagnosticResult {
  ok: boolean;
  pooledConnectionAcquired: boolean;
  selectOneOk: boolean;
  databaseName: string | null;
  serverVersion: string | null;
  latencyMs: number;
  checkedAt: string;
  error?: string;
}

function classifyDiagnosticError(err: unknown): string {
  if (err instanceof DatabaseConfigurationError) {
    return err.message;
  }
  const pgCode =
    err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const msg = err instanceof Error ? err.message : String(err);

  if (pgCode === '28P01' || pgCode === '28000' || /password authentication failed|authentication failed/i.test(msg)) {
    return 'Neon PostgreSQL authentication failed. Verify the credentials configured in Netlify DATABASE_URL.';
  }
  if (pgCode === '3D000' || /database .* does not exist/i.test(msg)) {
    return 'Target PostgreSQL database was not found. Verify the database name in Netlify DATABASE_URL.';
  }
  if (
    /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|timeout|WebSocket|fetch failed|certificate|SSL/i.test(msg)
  ) {
    return 'Unable to reach the Neon PostgreSQL endpoint over TLS/WebSocket. Verify the pooled host and sslmode settings in DATABASE_URL.';
  }
  return pgCode && /^[0-9A-Z]{5}$/.test(pgCode)
    ? `Neon PostgreSQL connectivity check failed (SQLSTATE ${pgCode}).`
    : 'Neon PostgreSQL connectivity check failed.';
}

/**
 * Strictly read-only live Neon diagnostic check:
 * - Acquires a pooled connection (`pool.connect()`)
 * - Executes only `SELECT 1` and `SELECT current_database(), version()`
 * - Never creates tables, mutates records, or exposes credentials/connection strings.
 */
export async function checkNeonConnectivityDiagnostic(poolOverride?: PgPoolLike): Promise<NeonDiagnosticResult> {
  const startedAt = Date.now();
  const checkedAt = new Date(startedAt).toISOString();
  let client: PgPoolClient | null = null;
  let pooledConnectionAcquired = false;

  try {
    const pool = poolOverride ?? diagnosticPoolOverride ?? (getNeonPool() as unknown as PgPoolLike);
    client = await pool.connect();
    pooledConnectionAcquired = true;

    const pingRes = await client.query<{ select_one?: number | string }>('SELECT 1 AS select_one');
    const selectOneOk = Number(pingRes.rows[0]?.select_one) === 1;

    const metaRes = await client.query<{ database_name?: string; server_version?: string }>(
      'SELECT current_database() AS database_name, version() AS server_version'
    );
    const databaseName = metaRes.rows[0]?.database_name ? String(metaRes.rows[0].database_name) : null;
    const serverVersion = metaRes.rows[0]?.server_version ? String(metaRes.rows[0].server_version) : null;

    return {
      ok: selectOneOk && Boolean(databaseName),
      pooledConnectionAcquired,
      selectOneOk,
      databaseName,
      serverVersion,
      latencyMs: Date.now() - startedAt,
      checkedAt,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    console.error('[NeonDiagnostic] Read-only connectivity check failed:', sanitizeConnectionErrors(rawMsg));
    return {
      ok: false,
      pooledConnectionAcquired,
      selectOneOk: false,
      databaseName: null,
      serverVersion: null,
      latencyMs: Date.now() - startedAt,
      checkedAt,
      error: classifyDiagnosticError(err),
    };
  } finally {
    if (client) {
      client.release();
    }
  }
}

export function splitSchemaStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inLineComment = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
      }
      continue;
    }

    if (!inSingleQuote && ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }

    if (ch === "'") {
      if (inSingleQuote && next === "'") {
        current += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }

    if (!inSingleQuote && ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      continue;
    }

    current += ch;
  }

  const trailing = current.trim();
  if (trailing) statements.push(trailing);
  return statements;
}

/**
 * Safely ensures all required PostgreSQL tables & indexes exist on a fresh Neon database.
 * - Verifies target database via `SELECT current_database()`
 * - Uses advisory lock + transaction with `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`
 * - Never drops tables or deletes existing records.
 */
export async function ensureFreshPostgresSchema(
  poolOverride?: PgPoolLike
): Promise<{ initializedNow: boolean; databaseName: string }> {
  let client: PgPoolClient | null = null;
  try {
    const pool = poolOverride ?? testPoolOverride ?? (getNeonPool() as unknown as PgPoolLike);
    client = await pool.connect();

    const dbRes = await client.query<{ database_name?: string }>(
      'SELECT current_database() AS database_name'
    );
    const databaseName = dbRes.rows[0]?.database_name ? String(dbRes.rows[0].database_name) : 'workhub';
    if (!poolOverride && !testPoolOverride) {
      const { databaseName: configuredDb } = resolvePostgresConfig();
      if (configuredDb && databaseName && configuredDb !== databaseName) {
        throw new DatabaseConfigurationError(
          `Connected PostgreSQL database "${databaseName}" does not match configured database "${configuredDb}".`
        );
      }
    }

    const tblRes = await client.query<Record<string, string | null>>(
      `SELECT
         to_regclass('public.settings') AS settings_tbl,
         to_regclass('public.departments') AS departments_tbl,
         to_regclass('public.categories') AS categories_tbl,
         to_regclass('public.users') AS users_tbl,
         to_regclass('public.user_secrets') AS user_secrets_tbl,
         to_regclass('public.sessions') AS sessions_tbl,
         to_regclass('public.recurring_rules') AS recurring_rules_tbl,
         to_regclass('public.tasks') AS tasks_tbl,
         to_regclass('public.task_instances') AS task_instances_tbl,
         to_regclass('public.task_comments') AS task_comments_tbl,
         to_regclass('public.activity_logs') AS activity_logs_tbl,
         to_regclass('public.notifications') AS notifications_tbl,
         to_regclass('public.safety_backups') AS safety_backups_tbl,
         to_regclass('public.backup_history') AS backup_history_tbl`
    );
    const tblRow = tblRes.rows[0] ?? {};
    const requiredKeys = [
      'settings_tbl',
      'departments_tbl',
      'categories_tbl',
      'users_tbl',
      'user_secrets_tbl',
      'sessions_tbl',
      'recurring_rules_tbl',
      'tasks_tbl',
      'task_instances_tbl',
      'task_comments_tbl',
      'activity_logs_tbl',
      'notifications_tbl',
      'safety_backups_tbl',
      'backup_history_tbl',
    ];
    const hasAllCoreTables = requiredKeys.every((k) => Boolean(tblRow[k]));
    if (hasAllCoreTables) {
      return { initializedNow: false, databaseName };
    }

    let ddl = SCHEMA_SQL;
    const diskSchemaPath = path.resolve(process.cwd(), 'db', 'schema.sql');
    if (fs.existsSync(diskSchemaPath)) {
      ddl = fs.readFileSync(diskSchemaPath, 'utf8');
    }
    const statements = splitSchemaStatements(ddl);

    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('workhub_schema_init'))");
    for (const stmt of statements) {
      await client.query(stmt);
    }
    await client.query('COMMIT');

    return { initializedNow: true, databaseName };
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    if (err instanceof DatabaseConfigurationError || err instanceof DatabaseUnavailableError) {
      throw err;
    }
    const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL schema error';
    throw new DatabaseUnavailableError(`PostgreSQL schema initialization failed: ${msg}`, err);
  } finally {
    if (client) {
      client.release();
    }
  }
}

function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toDateString(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function mapRowToDoc(collection: CollectionName | 'sessions', row: Record<string, unknown>): StoredDoc {
  switch (collection) {
    case 'settings': {
      const workspaceId = String(row.workspace_id);
      return {
        id: workspaceId,
        data: {
          workspaceId,
          workspaceName: String(row.workspace_name),
          timezone: String(row.timezone),
          defaultTheme: String(row.default_theme),
          autoRolloverEnabled: Boolean(row.auto_rollover_enabled),
          updatedAt: toIsoString(row.updated_at),
        },
      };
    }
    case 'departments': {
      const departmentId = String(row.department_id);
      return {
        id: departmentId,
        data: {
          workspaceId: String(row.workspace_id),
          departmentId,
          name: String(row.name),
          isActive: Boolean(row.is_active),
          createdAt: toIsoString(row.created_at),
        },
      };
    }
    case 'categories': {
      const categoryId = String(row.category_id);
      return {
        id: categoryId,
        data: {
          workspaceId: String(row.workspace_id),
          categoryId,
          name: String(row.name),
          color: String(row.color),
          isActive: Boolean(row.is_active),
          createdAt: toIsoString(row.created_at),
        },
      };
    }
    case 'users': {
      const userId = String(row.user_id);
      return {
        id: userId,
        data: {
          workspaceId: String(row.workspace_id),
          userId,
          fullName: String(row.full_name),
          username: String(row.username),
          role: String(row.role),
          departmentId: String(row.department_id),
          isActive: Boolean(row.is_active),
          themePreference: String(row.theme_preference),
          notificationsEnabled: Boolean(row.notifications_enabled),
          createdAt: toIsoString(row.created_at),
          updatedAt: toIsoString(row.updated_at),
        },
      };
    }
    case 'userSecrets': {
      const userId = String(row.user_id);
      return {
        id: userId,
        data: {
          workspaceId: String(row.workspace_id),
          userId,
          passwordHash: String(row.password_hash),
          updatedAt: toIsoString(row.updated_at),
        },
      };
    }
    case 'sessions': {
      const sessionId = String(row.session_id);
      const expiresAt = toIsoString(row.expires_at);
      return {
        id: sessionId,
        data: {
          workspaceId: String(row.workspace_id),
          sessionId,
          userId: String(row.user_id),
          role: String(row.role),
          tokenHash: String(row.token_hash),
          createdAt: toIsoString(row.created_at),
          expiresAt,
          expiresAtMs: Date.parse(expiresAt),
        },
      };
    }
    case 'recurringRules': {
      const ruleId = String(row.rule_id);
      const weekdays = Array.isArray(row.weekdays) ? row.weekdays.map(Number) : [];
      const hasStatus = row.recurrence_status !== undefined && row.recurrence_status !== null;
      const isActive = Boolean(row.is_active);
      return {
        id: ruleId,
        data: stripUndefined({
          workspaceId: String(row.workspace_id),
          ruleId,
          title: String(row.title),
          description: String(row.description ?? ''),
          assignedTo: String(row.assigned_to),
          createdBy: String(row.created_by),
          frequency: String(row.frequency),
          weekdays,
          monthlyDay: row.monthly_day !== null && row.monthly_day !== undefined ? Number(row.monthly_day) : undefined,
          monthlyMode:
            row.monthly_mode !== null && row.monthly_mode !== undefined ? String(row.monthly_mode) : undefined,
          monthlyWeekOrdinal:
            row.monthly_week_ordinal !== null && row.monthly_week_ordinal !== undefined
              ? Number(row.monthly_week_ordinal)
              : undefined,
          monthlyWeekday:
            row.monthly_weekday !== null && row.monthly_weekday !== undefined
              ? Number(row.monthly_weekday)
              : undefined,
          customIntervalDays:
            row.custom_interval_days !== null && row.custom_interval_days !== undefined
              ? Number(row.custom_interval_days)
              : undefined,
          customUnit:
            row.custom_unit !== null && row.custom_unit !== undefined ? String(row.custom_unit) : undefined,
          customInterval:
            row.custom_interval !== null && row.custom_interval !== undefined
              ? Number(row.custom_interval)
              : undefined,
          startDate: toDateString(row.start_date),
          endDate: row.end_date ? toDateString(row.end_date) : undefined,
          priority: String(row.priority),
          categoryId: String(row.category_id),
          isLocked: Boolean(row.is_locked),
          isActive,
          status: hasStatus ? String(row.recurrence_status) : isActive ? 'ACTIVE' : 'PAUSED',
          createdAt: toIsoString(row.created_at),
          updatedAt: toIsoString(row.updated_at),
        }),
      };
    }
    case 'tasks': {
      const taskId = String(row.task_id);
      return {
        id: taskId,
        data: stripUndefined({
          workspaceId: String(row.workspace_id),
          taskId,
          title: String(row.title),
          description: String(row.description ?? ''),
          assignedTo: String(row.assigned_to),
          createdBy: String(row.created_by),
          categoryId: String(row.category_id),
          priority: String(row.priority),
          status: String(row.status),
          isRecurring: Boolean(row.is_recurring),
          recurringRuleId: row.recurring_rule_id ? String(row.recurring_rule_id) : undefined,
          instanceId: row.instance_id ? String(row.instance_id) : undefined,
          frequency: String(row.frequency),
          isLocked: Boolean(row.is_locked),
          startDate: toDateString(row.start_date),
          dueDate: toDateString(row.due_date),
          originalDueDate: toDateString(row.original_due_date),
          carriedForwardCount: Number(row.carried_forward_count ?? 0),
          lastRolledOverDate: row.last_rolled_over_date ? toDateString(row.last_rolled_over_date) : undefined,
          completedAt: row.completed_at ? toIsoString(row.completed_at) : undefined,
          completedBy: row.completed_by ? String(row.completed_by) : undefined,
          actualStartAt: row.actual_start_at ? toIsoString(row.actual_start_at) : undefined,
          estimatedDurationValue:
            row.estimated_duration_value !== null && row.estimated_duration_value !== undefined
              ? Number(row.estimated_duration_value)
              : undefined,
          estimatedDurationUnit:
            row.estimated_duration_unit ? String(row.estimated_duration_unit) : undefined,
          originalDeadlineAt: row.original_deadline_at ? toIsoString(row.original_deadline_at) : undefined,
          currentDeadlineAt: row.current_deadline_at ? toIsoString(row.current_deadline_at) : undefined,
          createdAt: toIsoString(row.created_at),
          updatedAt: toIsoString(row.updated_at),
        }),
      };
    }
    case 'taskInstances': {
      const instanceId = String(row.instance_id);
      return {
        id: instanceId,
        data: stripUndefined({
          workspaceId: String(row.workspace_id),
          instanceId,
          recurringRuleId: String(row.recurring_rule_id),
          taskId: String(row.task_id),
          scheduledDate: toDateString(row.scheduled_date),
          currentDueDate: toDateString(row.current_due_date),
          originalDueDate: toDateString(row.original_due_date),
          assignedTo: String(row.assigned_to),
          status: String(row.status),
          carriedForwardCount: Number(row.carried_forward_count ?? 0),
          lastRolledOverDate: row.last_rolled_over_date ? toDateString(row.last_rolled_over_date) : undefined,
          completedAt: row.completed_at ? toIsoString(row.completed_at) : undefined,
          createdAt: toIsoString(row.created_at),
        }),
      };
    }
    case 'taskComments': {
      const commentId = String(row.comment_id);
      return {
        id: commentId,
        data: stripUndefined({
          workspaceId: String(row.workspace_id),
          commentId,
          taskId: String(row.task_id),
          instanceId: row.instance_id ? String(row.instance_id) : undefined,
          userId: String(row.user_id),
          userName: String(row.user_name),
          userRole: String(row.user_role),
          message: String(row.message),
          createdAt: toIsoString(row.created_at),
        }),
      };
    }
    case 'activityLogs': {
      const logId = String(row.log_id);
      return {
        id: logId,
        data: stripUndefined({
          workspaceId: String(row.workspace_id),
          logId,
          taskId: String(row.task_id),
          taskTitle: row.task_title ? String(row.task_title) : undefined,
          instanceId: row.instance_id ? String(row.instance_id) : undefined,
          userId: String(row.user_id),
          userName: String(row.user_name),
          action: String(row.action),
          changes: String(row.changes ?? ''),
          timestamp: toIsoString(row.occurred_at),
        }),
      };
    }
    case 'notifications': {
      const notificationId = String(row.notification_id);
      return {
        id: notificationId,
        data: stripUndefined({
          workspaceId: String(row.workspace_id),
          notificationId,
          userId: String(row.user_id),
          title: String(row.title),
          message: String(row.message),
          type: String(row.type),
          taskId: row.task_id ? String(row.task_id) : undefined,
          isRead: Boolean(row.is_read),
          createdAt: toIsoString(row.created_at),
        }),
      };
    }
  }
}

const LIST_SQL: Record<CollectionName, string> = {
  settings: `SELECT workspace_id, workspace_name, timezone, default_theme, auto_rollover_enabled, updated_at
             FROM settings WHERE workspace_id = $1`,
  departments: `SELECT department_id, workspace_id, name, is_active, created_at
                FROM departments WHERE workspace_id = $1`,
  categories: `SELECT category_id, workspace_id, name, color, is_active, created_at
               FROM categories WHERE workspace_id = $1`,
  users: `SELECT user_id, workspace_id, full_name, username, role, department_id, is_active,
                 theme_preference, notifications_enabled, created_at, updated_at
          FROM users WHERE workspace_id = $1`,
  userSecrets: `SELECT user_id, workspace_id, password_hash, updated_at
                FROM user_secrets WHERE workspace_id = $1`,
  recurringRules: `SELECT rule_id, workspace_id, title, description, assigned_to, created_by, frequency,
                          weekdays, monthly_day, custom_interval_days, start_date, end_date, priority,
                          category_id, is_locked, is_active, created_at, updated_at
                   FROM recurring_rules WHERE workspace_id = $1`,
  tasks: `SELECT t.task_id, t.workspace_id, t.title, t.description, t.assigned_to, t.created_by,
                 t.category_id, t.priority, t.status, t.is_recurring, t.recurring_rule_id,
                 ti.instance_id, t.frequency, t.is_locked, t.start_date, t.due_date,
                 t.original_due_date, t.carried_forward_count, t.last_rolled_over_date,
                 t.completed_at, t.completed_by, t.created_at, t.updated_at
          FROM tasks t
          LEFT JOIN task_instances ti ON ti.task_id = t.task_id
          WHERE t.workspace_id = $1`,
  taskInstances: `SELECT instance_id, workspace_id, recurring_rule_id, task_id, scheduled_date,
                         current_due_date, original_due_date, assigned_to, status,
                         carried_forward_count, last_rolled_over_date, completed_at, created_at
                  FROM task_instances WHERE workspace_id = $1`,
  taskComments: `SELECT comment_id, workspace_id, task_id, instance_id, user_id, user_name, user_role, message, created_at
                 FROM task_comments WHERE workspace_id = $1`,
  activityLogs: `SELECT log_id, workspace_id, task_id, task_title, instance_id, user_id, user_name, action, changes, occurred_at
                 FROM activity_logs WHERE workspace_id = $1`,
  notifications: `SELECT notification_id, workspace_id, user_id, title, message, type, task_id, is_read, created_at
                  FROM notifications WHERE workspace_id = $1`,
};

const LIST_TASKS_TIMELINE_SQL = `SELECT t.task_id, t.workspace_id, t.title, t.description, t.assigned_to, t.created_by,
                 t.category_id, t.priority, t.status, t.is_recurring, t.recurring_rule_id,
                 ti.instance_id, t.frequency, t.is_locked, t.start_date, t.due_date,
                 t.original_due_date, t.carried_forward_count, t.last_rolled_over_date,
                 t.completed_at, t.completed_by,
                 t.actual_start_at, t.estimated_duration_value, t.estimated_duration_unit,
                 t.original_deadline_at, t.current_deadline_at,
                 t.created_at, t.updated_at
          FROM tasks t
          LEFT JOIN task_instances ti ON ti.task_id = t.task_id
          WHERE t.workspace_id = $1`;

const GET_TASKS_TIMELINE_SQL = `SELECT t.task_id, t.workspace_id, t.title, t.description, t.assigned_to, t.created_by,
                 t.category_id, t.priority, t.status, t.is_recurring, t.recurring_rule_id,
                 ti.instance_id, t.frequency, t.is_locked, t.start_date, t.due_date,
                 t.original_due_date, t.carried_forward_count, t.last_rolled_over_date,
                 t.completed_at, t.completed_by,
                 t.actual_start_at, t.estimated_duration_value, t.estimated_duration_unit,
                 t.original_deadline_at, t.current_deadline_at,
                 t.created_at, t.updated_at
          FROM tasks t
          LEFT JOIN task_instances ti ON ti.task_id = t.task_id
          WHERE t.task_id = $1`;

const LIST_RECURRING_EXTENDED_SQL = `SELECT rule_id, workspace_id, title, description, assigned_to, created_by, frequency,
                          weekdays, monthly_day, monthly_mode, monthly_week_ordinal, monthly_weekday,
                          custom_interval_days, custom_unit, custom_interval, start_date, end_date, priority,
                          category_id, is_locked, is_active, recurrence_status, created_at, updated_at
                   FROM recurring_rules WHERE workspace_id = $1`;

const GET_RECURRING_EXTENDED_SQL = `SELECT rule_id, workspace_id, title, description, assigned_to, created_by, frequency,
                          weekdays, monthly_day, monthly_mode, monthly_week_ordinal, monthly_weekday,
                          custom_interval_days, custom_unit, custom_interval, start_date, end_date, priority,
                          category_id, is_locked, is_active, recurrence_status, created_at, updated_at
                   FROM recurring_rules WHERE rule_id = $1`;

const GET_SQL: Record<CollectionName | 'sessions', string> = {
  settings: `SELECT workspace_id, workspace_name, timezone, default_theme, auto_rollover_enabled, updated_at
             FROM settings WHERE workspace_id = $1`,
  departments: `SELECT department_id, workspace_id, name, is_active, created_at
                FROM departments WHERE department_id = $1`,
  categories: `SELECT category_id, workspace_id, name, color, is_active, created_at
               FROM categories WHERE category_id = $1`,
  users: `SELECT user_id, workspace_id, full_name, username, role, department_id, is_active,
                 theme_preference, notifications_enabled, created_at, updated_at
          FROM users WHERE user_id = $1`,
  userSecrets: `SELECT user_id, workspace_id, password_hash, updated_at
                FROM user_secrets WHERE user_id = $1`,
  sessions: `SELECT session_id, workspace_id, user_id, role, token_hash, created_at, expires_at
             FROM sessions WHERE session_id = $1`,
  recurringRules: `SELECT rule_id, workspace_id, title, description, assigned_to, created_by, frequency,
                          weekdays, monthly_day, custom_interval_days, start_date, end_date, priority,
                          category_id, is_locked, is_active, created_at, updated_at
                   FROM recurring_rules WHERE rule_id = $1`,
  tasks: `SELECT t.task_id, t.workspace_id, t.title, t.description, t.assigned_to, t.created_by,
                 t.category_id, t.priority, t.status, t.is_recurring, t.recurring_rule_id,
                 ti.instance_id, t.frequency, t.is_locked, t.start_date, t.due_date,
                 t.original_due_date, t.carried_forward_count, t.last_rolled_over_date,
                 t.completed_at, t.completed_by, t.created_at, t.updated_at
          FROM tasks t
          LEFT JOIN task_instances ti ON ti.task_id = t.task_id
          WHERE t.task_id = $1`,
  taskInstances: `SELECT instance_id, workspace_id, recurring_rule_id, task_id, scheduled_date,
                         current_due_date, original_due_date, assigned_to, status,
                         carried_forward_count, last_rolled_over_date, completed_at, created_at
                  FROM task_instances WHERE instance_id = $1`,
  taskComments: `SELECT comment_id, workspace_id, task_id, instance_id, user_id, user_name, user_role, message, created_at
                 FROM task_comments WHERE comment_id = $1`,
  activityLogs: `SELECT log_id, workspace_id, task_id, task_title, instance_id, user_id, user_name, action, changes, occurred_at
                 FROM activity_logs WHERE log_id = $1`,
  notifications: `SELECT notification_id, workspace_id, user_id, title, message, type, task_id, is_read, created_at
                  FROM notifications WHERE notification_id = $1`,
};

const DELETE_SQL: Record<CollectionName | 'sessions', string> = {
  settings: 'DELETE FROM settings WHERE workspace_id = $1',
  departments: 'DELETE FROM departments WHERE department_id = $1',
  categories: 'DELETE FROM categories WHERE category_id = $1',
  users: 'DELETE FROM users WHERE user_id = $1',
  userSecrets: 'DELETE FROM user_secrets WHERE user_id = $1',
  sessions: 'DELETE FROM sessions WHERE session_id = $1',
  recurringRules: 'DELETE FROM recurring_rules WHERE rule_id = $1',
  tasks: 'DELETE FROM tasks WHERE task_id = $1',
  taskInstances: 'DELETE FROM task_instances WHERE instance_id = $1',
  taskComments: 'DELETE FROM task_comments WHERE comment_id = $1',
  activityLogs: 'DELETE FROM activity_logs WHERE log_id = $1',
  notifications: 'DELETE FROM notifications WHERE notification_id = $1',
};

export async function upsertDocumentWithClient(
  client: PgQueryable,
  collection: CollectionName | 'sessions',
  id: string,
  data: Record<string, unknown>,
  options?: { extendedRecurring?: boolean; taskTimelineColumns?: boolean }
): Promise<void> {
  const workspaceId = String(data.workspaceId || 'workhub_default');

  switch (collection) {
    case 'settings':
      await client.query(
        `INSERT INTO settings (workspace_id, workspace_name, timezone, default_theme, auto_rollover_enabled, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (workspace_id) DO UPDATE SET
           workspace_name = EXCLUDED.workspace_name,
           timezone = EXCLUDED.timezone,
           default_theme = EXCLUDED.default_theme,
           auto_rollover_enabled = EXCLUDED.auto_rollover_enabled,
           updated_at = EXCLUDED.updated_at`,
        [
          id,
          String(data.workspaceName ?? 'Accounts WorkHub'),
          String(data.timezone ?? 'Asia/Kolkata'),
          String(data.defaultTheme ?? 'light'),
          Boolean(data.autoRolloverEnabled ?? true),
          String(data.updatedAt ?? new Date().toISOString()),
        ]
      );
      return;

    case 'departments':
      await client.query(
        `INSERT INTO departments (department_id, workspace_id, name, is_active, created_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (department_id) DO UPDATE SET
           name = EXCLUDED.name,
           is_active = EXCLUDED.is_active`,
        [
          id,
          workspaceId,
          String(data.name),
          Boolean(data.isActive ?? true),
          String(data.createdAt ?? new Date().toISOString()),
        ]
      );
      return;

    case 'categories':
      await client.query(
        `INSERT INTO categories (category_id, workspace_id, name, color, is_active, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (category_id) DO UPDATE SET
           name = EXCLUDED.name,
           color = EXCLUDED.color,
           is_active = EXCLUDED.is_active`,
        [
          id,
          workspaceId,
          String(data.name),
          String(data.color ?? '#6652ED'),
          Boolean(data.isActive ?? true),
          String(data.createdAt ?? new Date().toISOString()),
        ]
      );
      return;

    case 'users':
      await client.query(
        `INSERT INTO users (
           user_id, workspace_id, full_name, username, role, department_id,
           is_active, theme_preference, notifications_enabled, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (user_id) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           username = EXCLUDED.username,
           role = EXCLUDED.role,
           department_id = EXCLUDED.department_id,
           is_active = EXCLUDED.is_active,
           theme_preference = EXCLUDED.theme_preference,
           notifications_enabled = EXCLUDED.notifications_enabled,
           updated_at = EXCLUDED.updated_at`,
        [
          id,
          workspaceId,
          String(data.fullName),
          String(data.username).toLowerCase(),
          String(data.role),
          String(data.departmentId),
          Boolean(data.isActive ?? true),
          String(data.themePreference ?? 'light'),
          Boolean(data.notificationsEnabled ?? true),
          String(data.createdAt ?? new Date().toISOString()),
          String(data.updatedAt ?? new Date().toISOString()),
        ]
      );
      return;

    case 'userSecrets':
      await client.query(
        `INSERT INTO user_secrets (user_id, workspace_id, password_hash, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           updated_at = EXCLUDED.updated_at`,
        [
          id,
          workspaceId,
          String(data.passwordHash),
          String(data.updatedAt ?? new Date().toISOString()),
        ]
      );
      return;

    case 'sessions':
      await client.query(
        `INSERT INTO sessions (session_id, workspace_id, user_id, role, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (session_id) DO UPDATE SET
           token_hash = EXCLUDED.token_hash,
           role = EXCLUDED.role,
           expires_at = EXCLUDED.expires_at`,
        [
          id,
          workspaceId,
          String(data.userId),
          String(data.role),
          String(data.tokenHash),
          String(data.createdAt ?? new Date().toISOString()),
          String(data.expiresAt),
        ]
      );
      return;

    case 'recurringRules': {
      const hasExtended =
        options?.extendedRecurring !== undefined
          ? options.extendedRecurring
          : await detectExtendedRecurringColumns(client);
      const effectiveIsActive =
        data.status === 'PAUSED' || data.status === 'CANCELLED' ? false : Boolean(data.isActive ?? true);
      const effectiveStatus =
        data.status === 'ACTIVE' || data.status === 'PAUSED' || data.status === 'CANCELLED'
          ? String(data.status)
          : effectiveIsActive
            ? 'ACTIVE'
            : 'PAUSED';
      const normalizedIntervalDays =
        data.customIntervalDays !== undefined && data.customIntervalDays !== null
          ? Number(data.customIntervalDays)
          : data.frequency === 'CUSTOM' && data.customUnit === 'WEEKS'
            ? Math.min(365, Math.max(1, Number(data.customInterval ?? 1) * 7))
            : data.frequency === 'CUSTOM' && data.customUnit !== 'MONTHS'
              ? Math.min(365, Math.max(1, Number(data.customInterval ?? 1)))
              : null;

      if (!hasExtended) {
        if (requiresExtendedRecurringColumns(data)) {
          throw new DatabaseConfigurationError(
            'Database schema update required for monthly weekday patterns or custom week/month schedules. Apply db/migrations/002_extended_recurrence.sql to your Neon PostgreSQL database and retry.'
          );
        }
        await client.query(
          `INSERT INTO recurring_rules (
             rule_id, workspace_id, title, description, assigned_to, created_by,
             frequency, weekdays, monthly_day, custom_interval_days, start_date, end_date,
             priority, category_id, is_locked, is_active, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::smallint[], $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
           ON CONFLICT (rule_id) DO UPDATE SET
             title = EXCLUDED.title,
             description = EXCLUDED.description,
             assigned_to = EXCLUDED.assigned_to,
             frequency = EXCLUDED.frequency,
             weekdays = EXCLUDED.weekdays,
             monthly_day = EXCLUDED.monthly_day,
             custom_interval_days = EXCLUDED.custom_interval_days,
             start_date = EXCLUDED.start_date,
             end_date = EXCLUDED.end_date,
             priority = EXCLUDED.priority,
             category_id = EXCLUDED.category_id,
             is_locked = EXCLUDED.is_locked,
             is_active = EXCLUDED.is_active,
             updated_at = EXCLUDED.updated_at`,
          [
            id,
            workspaceId,
            String(data.title),
            String(data.description ?? ''),
            String(data.assignedTo),
            String(data.createdBy),
            String(data.frequency),
            Array.isArray(data.weekdays) ? data.weekdays.map(Number) : [],
            data.monthlyDay !== undefined && data.monthlyDay !== null ? Number(data.monthlyDay) : null,
            normalizedIntervalDays,
            String(data.startDate),
            data.endDate ? String(data.endDate) : null,
            String(data.priority),
            String(data.categoryId),
            Boolean(data.isLocked ?? false),
            effectiveIsActive,
            String(data.createdAt ?? new Date().toISOString()),
            String(data.updatedAt ?? new Date().toISOString()),
          ]
        );
        return;
      }

      await client.query(
        `INSERT INTO recurring_rules (
           rule_id, workspace_id, title, description, assigned_to, created_by,
           frequency, weekdays, monthly_day, monthly_mode, monthly_week_ordinal, monthly_weekday,
           custom_interval_days, custom_unit, custom_interval, start_date, end_date,
           priority, category_id, is_locked, is_active, recurrence_status, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::smallint[], $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
         ON CONFLICT (rule_id) DO UPDATE SET
           title = EXCLUDED.title,
           description = EXCLUDED.description,
           assigned_to = EXCLUDED.assigned_to,
           frequency = EXCLUDED.frequency,
           weekdays = EXCLUDED.weekdays,
           monthly_day = EXCLUDED.monthly_day,
           monthly_mode = EXCLUDED.monthly_mode,
           monthly_week_ordinal = EXCLUDED.monthly_week_ordinal,
           monthly_weekday = EXCLUDED.monthly_weekday,
           custom_interval_days = EXCLUDED.custom_interval_days,
           custom_unit = EXCLUDED.custom_unit,
           custom_interval = EXCLUDED.custom_interval,
           start_date = EXCLUDED.start_date,
           end_date = EXCLUDED.end_date,
           priority = EXCLUDED.priority,
           category_id = EXCLUDED.category_id,
           is_locked = EXCLUDED.is_locked,
           is_active = EXCLUDED.is_active,
           recurrence_status = EXCLUDED.recurrence_status,
           updated_at = EXCLUDED.updated_at`,
        [
          id,
          workspaceId,
          String(data.title),
          String(data.description ?? ''),
          String(data.assignedTo),
          String(data.createdBy),
          String(data.frequency),
          Array.isArray(data.weekdays) ? data.weekdays.map(Number) : [],
          data.monthlyDay !== undefined && data.monthlyDay !== null ? Number(data.monthlyDay) : null,
          data.monthlyMode === 'WEEKDAY_PATTERN' ? 'WEEKDAY_PATTERN' : 'DAY_OF_MONTH',
          data.monthlyWeekOrdinal !== undefined && data.monthlyWeekOrdinal !== null
            ? Number(data.monthlyWeekOrdinal)
            : null,
          data.monthlyWeekday !== undefined && data.monthlyWeekday !== null
            ? Number(data.monthlyWeekday)
            : null,
          normalizedIntervalDays,
          data.customUnit === 'WEEKS' || data.customUnit === 'MONTHS' ? String(data.customUnit) : 'DAYS',
          data.customInterval !== undefined && data.customInterval !== null
            ? Number(data.customInterval)
            : normalizedIntervalDays,
          String(data.startDate),
          data.endDate ? String(data.endDate) : null,
          String(data.priority),
          String(data.categoryId),
          Boolean(data.isLocked ?? false),
          effectiveIsActive,
          effectiveStatus,
          String(data.createdAt ?? new Date().toISOString()),
          String(data.updatedAt ?? new Date().toISOString()),
        ]
      );
      return;
    }

    case 'tasks': {
      const hasTimeline =
        options?.taskTimelineColumns !== undefined
          ? options.taskTimelineColumns
          : await detectTaskTimelineColumns(client);
      if (hasTimeline) {
        await client.query(
          `INSERT INTO tasks (
             task_id, workspace_id, title, description, assigned_to, created_by,
             category_id, priority, status, is_recurring, recurring_rule_id, frequency,
             is_locked, start_date, due_date, original_due_date, carried_forward_count,
             last_rolled_over_date, completed_at, completed_by,
             actual_start_at, estimated_duration_value, estimated_duration_unit,
             original_deadline_at, current_deadline_at,
             created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
           ON CONFLICT (task_id) DO UPDATE SET
             title = EXCLUDED.title,
             description = EXCLUDED.description,
             assigned_to = EXCLUDED.assigned_to,
             category_id = EXCLUDED.category_id,
             priority = EXCLUDED.priority,
             status = EXCLUDED.status,
             is_recurring = EXCLUDED.is_recurring,
             recurring_rule_id = EXCLUDED.recurring_rule_id,
             frequency = EXCLUDED.frequency,
             is_locked = EXCLUDED.is_locked,
             start_date = EXCLUDED.start_date,
             due_date = EXCLUDED.due_date,
             original_due_date = EXCLUDED.original_due_date,
             carried_forward_count = EXCLUDED.carried_forward_count,
             last_rolled_over_date = EXCLUDED.last_rolled_over_date,
             completed_at = EXCLUDED.completed_at,
             completed_by = EXCLUDED.completed_by,
             actual_start_at = EXCLUDED.actual_start_at,
             estimated_duration_value = EXCLUDED.estimated_duration_value,
             estimated_duration_unit = EXCLUDED.estimated_duration_unit,
             original_deadline_at = EXCLUDED.original_deadline_at,
             current_deadline_at = EXCLUDED.current_deadline_at,
             updated_at = EXCLUDED.updated_at`,
          [
            id,
            workspaceId,
            String(data.title),
            String(data.description ?? ''),
            String(data.assignedTo),
            String(data.createdBy),
            String(data.categoryId),
            String(data.priority),
            String(data.status),
            Boolean(data.isRecurring ?? false),
            data.recurringRuleId ? String(data.recurringRuleId) : null,
            String(data.frequency),
            Boolean(data.isLocked ?? false),
            String(data.startDate),
            String(data.dueDate),
            String(data.originalDueDate),
            Number(data.carriedForwardCount ?? 0),
            data.lastRolledOverDate ? String(data.lastRolledOverDate) : null,
            data.completedAt ? String(data.completedAt) : null,
            data.completedBy ? String(data.completedBy) : null,
            data.actualStartAt ? String(data.actualStartAt) : null,
            data.estimatedDurationValue !== undefined && data.estimatedDurationValue !== null
              ? Number(data.estimatedDurationValue)
              : null,
            data.estimatedDurationUnit ? String(data.estimatedDurationUnit) : null,
            data.originalDeadlineAt ? String(data.originalDeadlineAt) : null,
            data.currentDeadlineAt ? String(data.currentDeadlineAt) : null,
            String(data.createdAt ?? new Date().toISOString()),
            String(data.updatedAt ?? new Date().toISOString()),
          ]
        );
        return;
      }
      await client.query(
        `INSERT INTO tasks (
           task_id, workspace_id, title, description, assigned_to, created_by,
           category_id, priority, status, is_recurring, recurring_rule_id, frequency,
           is_locked, start_date, due_date, original_due_date, carried_forward_count,
           last_rolled_over_date, completed_at, completed_by, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
         ON CONFLICT (task_id) DO UPDATE SET
           title = EXCLUDED.title,
           description = EXCLUDED.description,
           assigned_to = EXCLUDED.assigned_to,
           category_id = EXCLUDED.category_id,
           priority = EXCLUDED.priority,
           status = EXCLUDED.status,
           is_recurring = EXCLUDED.is_recurring,
           recurring_rule_id = EXCLUDED.recurring_rule_id,
           frequency = EXCLUDED.frequency,
           is_locked = EXCLUDED.is_locked,
           start_date = EXCLUDED.start_date,
           due_date = EXCLUDED.due_date,
           original_due_date = EXCLUDED.original_due_date,
           carried_forward_count = EXCLUDED.carried_forward_count,
           last_rolled_over_date = EXCLUDED.last_rolled_over_date,
           completed_at = EXCLUDED.completed_at,
           completed_by = EXCLUDED.completed_by,
           updated_at = EXCLUDED.updated_at`,
        [
          id,
          workspaceId,
          String(data.title),
          String(data.description ?? ''),
          String(data.assignedTo),
          String(data.createdBy),
          String(data.categoryId),
          String(data.priority),
          String(data.status),
          Boolean(data.isRecurring ?? false),
          data.recurringRuleId ? String(data.recurringRuleId) : null,
          String(data.frequency),
          Boolean(data.isLocked ?? false),
          String(data.startDate),
          String(data.dueDate),
          String(data.originalDueDate),
          Number(data.carriedForwardCount ?? 0),
          data.lastRolledOverDate ? String(data.lastRolledOverDate) : null,
          data.completedAt ? String(data.completedAt) : null,
          data.completedBy ? String(data.completedBy) : null,
          String(data.createdAt ?? new Date().toISOString()),
          String(data.updatedAt ?? new Date().toISOString()),
        ]
      );
      return;
    }

    case 'taskInstances':
      await client.query(
        `INSERT INTO task_instances (
           instance_id, workspace_id, recurring_rule_id, task_id, scheduled_date,
           current_due_date, original_due_date, assigned_to, status,
           carried_forward_count, last_rolled_over_date, completed_at, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (instance_id) DO UPDATE SET
           current_due_date = EXCLUDED.current_due_date,
           assigned_to = EXCLUDED.assigned_to,
           status = EXCLUDED.status,
           carried_forward_count = EXCLUDED.carried_forward_count,
           last_rolled_over_date = EXCLUDED.last_rolled_over_date,
           completed_at = EXCLUDED.completed_at`,
        [
          id,
          workspaceId,
          String(data.recurringRuleId),
          String(data.taskId),
          String(data.scheduledDate),
          String(data.currentDueDate),
          String(data.originalDueDate),
          String(data.assignedTo),
          String(data.status),
          Number(data.carriedForwardCount ?? 0),
          data.lastRolledOverDate ? String(data.lastRolledOverDate) : null,
          data.completedAt ? String(data.completedAt) : null,
          String(data.createdAt ?? new Date().toISOString()),
        ]
      );
      return;

    case 'taskComments':
      await client.query(
        `INSERT INTO task_comments (
           comment_id, workspace_id, task_id, instance_id, user_id, user_name, user_role, message, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (comment_id) DO UPDATE SET
           message = EXCLUDED.message`,
        [
          id,
          workspaceId,
          String(data.taskId),
          data.instanceId ? String(data.instanceId) : null,
          String(data.userId),
          String(data.userName),
          String(data.userRole ?? 'TEAM_MEMBER'),
          String(data.message),
          String(data.createdAt ?? new Date().toISOString()),
        ]
      );
      return;

    case 'activityLogs':
      await client.query(
        `INSERT INTO activity_logs (
           log_id, workspace_id, task_id, task_title, instance_id, user_id, user_name, action, changes, occurred_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (log_id) DO NOTHING`,
        [
          id,
          workspaceId,
          String(data.taskId),
          data.taskTitle ? String(data.taskTitle) : null,
          data.instanceId ? String(data.instanceId) : null,
          String(data.userId),
          String(data.userName),
          String(data.action),
          String(data.changes ?? ''),
          String(data.timestamp ?? new Date().toISOString()),
        ]
      );
      return;

    case 'notifications':
      await client.query(
        `INSERT INTO notifications (
           notification_id, workspace_id, user_id, title, message, type, task_id, is_read, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (notification_id) DO UPDATE SET
           is_read = EXCLUDED.is_read`,
        [
          id,
          workspaceId,
          String(data.userId),
          String(data.title),
          String(data.message),
          String(data.type),
          data.taskId ? String(data.taskId) : null,
          Boolean(data.isRead ?? false),
          String(data.createdAt ?? new Date().toISOString()),
        ]
      );
      return;
  }
}

function sortOpsForPostgres(ops: StoreBatchOp[]): StoreBatchOp[] {
  const deletes = ops
    .filter((o) => o.type === 'delete')
    .sort((a, b) => (DELETE_RANK.get(a.collection) ?? 0) - (DELETE_RANK.get(b.collection) ?? 0));
  const sets = ops
    .filter((o) => o.type === 'set')
    .sort((a, b) => (UPSERT_RANK.get(a.collection) ?? 0) - (UPSERT_RANK.get(b.collection) ?? 0));
  return [...deletes, ...sets];
}

const BACKUP_TABLES_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS safety_backups (
    safety_backup_id VARCHAR(128) PRIMARY KEY,
    workspace_id     VARCHAR(128) NOT NULL REFERENCES settings(workspace_id) ON DELETE RESTRICT,
    created_by       VARCHAR(128) NOT NULL,
    created_by_name  VARCHAR(120) NOT NULL,
    reason           VARCHAR(64)  NOT NULL DEFAULT 'PRE_RESTORE',
    counts           JSONB        NOT NULL DEFAULT '{}'::jsonb,
    payload_json     JSONB        NOT NULL,
    byte_size        INTEGER      NOT NULL CHECK (byte_size >= 0),
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_safety_backups_ws_created ON safety_backups (workspace_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS backup_history (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_backup_history_ws_created ON backup_history (workspace_id, created_at DESC)`,
];

async function ensureBackupTablesExist(q: PgQueryable): Promise<void> {
  const regRes = await q.query<{ safety_tbl?: string | null; history_tbl?: string | null }>(
    `SELECT to_regclass('public.safety_backups') AS safety_tbl,
            to_regclass('public.backup_history') AS history_tbl`
  );
  const row = regRes.rows[0] ?? {};
  if (row.safety_tbl && row.history_tbl) return;
  for (const stmt of BACKUP_TABLES_STATEMENTS) {
    await q.query(stmt);
  }
}

function normalizeCountsJson(raw: unknown): BackupCounts {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    users: Number(src.users ?? 0),
    departments: Number(src.departments ?? 0),
    categories: Number(src.categories ?? 0),
    recurringRules: Number(src.recurringRules ?? 0),
    tasks: Number(src.tasks ?? 0),
    taskInstances: Number(src.taskInstances ?? 0),
    taskComments: Number(src.taskComments ?? 0),
    activityLogs: Number(src.activityLogs ?? 0),
    notifications: Number(src.notifications ?? 0),
  };
}

export function createPostgresDriver(options?: {
  pool?: PgPoolLike;
  databaseName?: string;
}): WorkHubStoreDriver {
  const getPool = (): PgPoolLike => {
    if (options?.pool) return options.pool;
    if (testPoolOverride) return testPoolOverride;
    return getNeonPool() as unknown as PgPoolLike;
  };

  const resolveDbLabel = (): string => {
    if (options?.databaseName) return options.databaseName;
    try {
      return resolvePostgresConfig().databaseName;
    } catch {
      return 'workhub';
    }
  };

  const listCollectionWithQueryable = async (
    q: PgQueryable,
    collection: CollectionName,
    workspaceId: string,
    cacheKey?: object
  ): Promise<StoredDoc[]> => {
    if (collection === 'recurringRules') {
      const hasExtended = await detectExtendedRecurringColumns(q, cacheKey);
      const res = await q.query(hasExtended ? LIST_RECURRING_EXTENDED_SQL : LIST_SQL.recurringRules, [workspaceId]);
      return res.rows.map((r) => mapRowToDoc(collection, r));
    }
    if (collection === 'tasks') {
      const hasTimeline = await detectTaskTimelineColumns(q, cacheKey);
      const res = await q.query(hasTimeline ? LIST_TASKS_TIMELINE_SQL : LIST_SQL.tasks, [workspaceId]);
      return res.rows.map((r) => mapRowToDoc(collection, r));
    }
    const res = await q.query(LIST_SQL[collection], [workspaceId]);
    return res.rows.map((r) => mapRowToDoc(collection, r));
  };

  return {
    mode: 'postgres',
    projectId: 'neon-postgresql',
    get databaseId() {
      return resolveDbLabel();
    },
    async listCollection(collection: CollectionName, workspaceId: string): Promise<StoredDoc[]> {
      try {
        const pool = getPool();
        return await listCollectionWithQueryable(pool, collection, workspaceId, pool);
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL query failed (${collection}): ${msg}`, err);
      }
    },
    async getDocument(collection: CollectionName | 'sessions', id: string): Promise<Record<string, unknown> | null> {
      try {
        const pool = getPool();
        if (collection === 'recurringRules') {
          const hasExtended = await detectExtendedRecurringColumns(pool, pool);
          const res = await pool.query(hasExtended ? GET_RECURRING_EXTENDED_SQL : GET_SQL.recurringRules, [id]);
          if (res.rows.length === 0) return null;
          return mapRowToDoc(collection, res.rows[0]).data;
        }
        if (collection === 'tasks') {
          const hasTimeline = await detectTaskTimelineColumns(pool, pool);
          const res = await pool.query(hasTimeline ? GET_TASKS_TIMELINE_SQL : GET_SQL.tasks, [id]);
          if (res.rows.length === 0) return null;
          return mapRowToDoc(collection, res.rows[0]).data;
        }
        const res = await pool.query(GET_SQL[collection], [id]);
        if (res.rows.length === 0) return null;
        return mapRowToDoc(collection, res.rows[0]).data;
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL getDocument failed (${collection}): ${msg}`, err);
      }
    },
    async setDocument(
      collection: CollectionName | 'sessions',
      id: string,
      data: Record<string, unknown>
    ): Promise<void> {
      try {
        const pool = getPool();
        const extendedRecurring =
          collection === 'recurringRules' ? await detectExtendedRecurringColumns(pool, pool) : undefined;
        const taskTimelineColumns =
          collection === 'tasks' ? await detectTaskTimelineColumns(pool, pool) : undefined;
        await upsertDocumentWithClient(pool, collection, id, data, { extendedRecurring, taskTimelineColumns });
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL setDocument failed (${collection}): ${msg}`, err);
      }
    },
    async deleteDocument(collection: CollectionName | 'sessions', id: string): Promise<void> {
      try {
        await getPool().query(DELETE_SQL[collection], [id]);
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL deleteDocument failed (${collection}): ${msg}`, err);
      }
    },
    async runTransactionalStateMutation<T>(
      workspaceId: string,
      fn: (current: DatabaseState) => Promise<{ nextState: DatabaseState; result: T }>,
      txOptions?: TransactionalMutationOptions
    ): Promise<T> {
      let client: PgPoolClient | null = null;
      try {
        const pool = getPool();
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [workspaceId]);

        const extendedRecurring = await detectExtendedRecurringColumns(client, pool);
        const taskTimelineColumns = await detectTaskTimelineColumns(client, pool);
        const rawCollections = {} as Record<CollectionName, StoredDoc[]>;
        for (const col of ALL_COLLECTIONS) {
          rawCollections[col] = await listCollectionWithQueryable(client, col, workspaceId, pool);
        }

        const { state: baseState, initializedDefaults } = buildStateFromCollections(rawCollections, workspaceId);
        const beforeSnapshot = JSON.parse(JSON.stringify(baseState)) as DatabaseState;
        const { nextState, result } = await fn(baseState);
        const ops = sortOpsForPostgres(
          computeDiffOps(beforeSnapshot, nextState, workspaceId, initializedDefaults, {
            allowReplaceActivityLogs: txOptions?.allowReplaceActivityLogs,
          })
        );

        if (txOptions?.clearNonPreservedSessions) {
          if (txOptions.preserveSessionId) {
            await client.query(
              'DELETE FROM sessions WHERE workspace_id = $1 AND session_id <> $2',
              [workspaceId, txOptions.preserveSessionId]
            );
          } else {
            await client.query('DELETE FROM sessions WHERE workspace_id = $1', [workspaceId]);
          }
        }

        for (const op of ops) {
          if (op.type === 'set' && op.data) {
            await upsertDocumentWithClient(client, op.collection, op.id, op.data, {
              extendedRecurring,
              taskTimelineColumns,
            });
          } else if (op.type === 'delete') {
            await client.query(DELETE_SQL[op.collection], [op.id]);
          }
        }

        await client.query('COMMIT');
        return result;
      } catch (err) {
        if (client) {
          await client.query('ROLLBACK').catch(() => {});
        }
        if (err instanceof DatabaseConfigurationError || err instanceof DatabaseUnavailableError) {
          throw err;
        }
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL transaction error';
        throw new DatabaseUnavailableError(`PostgreSQL transaction failed: ${msg}`, err);
      } finally {
        if (client) {
          client.release();
        }
      }
    },
    async listBackupHistory(
      workspaceId: string,
      limit = 50
    ): Promise<{ history: BackupHistoryRecord[]; safetyBackups: SafetyBackupSummary[] }> {
      try {
        const pool = getPool();
        await ensureBackupTablesExist(pool);
        const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
        const safetyRes = await pool.query<Record<string, unknown>>(
          `SELECT safety_backup_id, created_by, created_by_name, reason, counts, byte_size, created_at
           FROM safety_backups
           WHERE workspace_id = $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [workspaceId]
        );
        const safetyBackups: SafetyBackupSummary[] = safetyRes.rows.map((r) => ({
          safetyBackupId: String(r.safety_backup_id),
          createdBy: String(r.created_by),
          createdByName: String(r.created_by_name),
          reason: String(r.reason),
          counts: normalizeCountsJson(r.counts),
          byteSize: Number(r.byte_size ?? 0),
          createdAt: toIsoString(r.created_at),
        }));
        const availableSafetyIds = new Set(safetyBackups.map((s) => s.safetyBackupId));

        const historyRes = await pool.query<Record<string, unknown>>(
          `SELECT history_id, operation_type, restore_mode, filename, backup_version, backup_date, restore_date,
                  manager_user_id, manager_name, imported_count, skipped_count, status, safety_backup_id, summary, created_at
           FROM backup_history
           WHERE workspace_id = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [workspaceId, safeLimit]
        );
        const history: BackupHistoryRecord[] = historyRes.rows.map((r) => {
          const sbId = r.safety_backup_id ? String(r.safety_backup_id) : null;
          return {
            historyId: String(r.history_id),
            operationType: String(r.operation_type) as BackupOperationType,
            restoreMode: r.restore_mode ? (String(r.restore_mode) as RestoreMode) : null,
            filename: String(r.filename),
            backupVersion: r.backup_version ? String(r.backup_version) : null,
            backupDate: r.backup_date ? toIsoString(r.backup_date) : null,
            restoreDate: r.restore_date ? toIsoString(r.restore_date) : null,
            managerUserId: String(r.manager_user_id),
            managerName: String(r.manager_name),
            importedCount: Number(r.imported_count ?? 0),
            skippedCount: Number(r.skipped_count ?? 0),
            status: String(r.status) as BackupStatus,
            safetyBackupId: sbId,
            summary: String(r.summary ?? ''),
            createdAt: toIsoString(r.created_at),
            hasSafetySnapshot: Boolean(sbId && availableSafetyIds.has(sbId)),
          };
        });
        return { history, safetyBackups };
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL listBackupHistory failed: ${msg}`, err);
      }
    },
    async recordBackupHistory(workspaceId: string, record: BackupHistoryRecord): Promise<void> {
      try {
        const pool = getPool();
        await ensureBackupTablesExist(pool);
        await pool.query(
          `INSERT INTO backup_history (
             history_id, workspace_id, operation_type, restore_mode, filename, backup_version,
             backup_date, restore_date, manager_user_id, manager_name, imported_count, skipped_count,
             status, safety_backup_id, summary, created_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [
            record.historyId,
            workspaceId,
            record.operationType,
            record.restoreMode ?? null,
            record.filename,
            record.backupVersion ?? null,
            record.backupDate ?? null,
            record.restoreDate ?? null,
            record.managerUserId,
            record.managerName,
            record.importedCount,
            record.skippedCount,
            record.status,
            record.safetyBackupId ?? null,
            record.summary,
            record.createdAt,
          ]
        );
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL recordBackupHistory failed: ${msg}`, err);
      }
    },
    async saveSafetyBackup(
      workspaceId: string,
      entry: SafetyBackupStorageEntry,
      maxKeep = 3
    ): Promise<SafetyBackupSummary> {
      let client: PgPoolClient | null = null;
      try {
        client = await getPool().connect();
        await ensureBackupTablesExist(client);
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${workspaceId}_safety`]);

        await client.query(
          `INSERT INTO safety_backups (
             safety_backup_id, workspace_id, created_by, created_by_name, reason,
             counts, payload_json, byte_size, created_at
           )
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)`,
          [
            entry.safetyBackupId,
            workspaceId,
            entry.createdBy,
            entry.createdByName,
            entry.reason,
            JSON.stringify(entry.counts),
            entry.payloadJson,
            entry.byteSize,
            entry.createdAt,
          ]
        );

        const keepCount = Math.max(1, Math.min(10, Math.floor(maxKeep)));
        await client.query(
          `DELETE FROM safety_backups
           WHERE workspace_id = $1
             AND safety_backup_id NOT IN (
               SELECT safety_backup_id
               FROM safety_backups
               WHERE workspace_id = $1
               ORDER BY created_at DESC
               LIMIT $2
             )`,
          [workspaceId, keepCount]
        );

        await client.query('COMMIT');
        return {
          safetyBackupId: entry.safetyBackupId,
          createdBy: entry.createdBy,
          createdByName: entry.createdByName,
          reason: entry.reason,
          counts: entry.counts,
          byteSize: entry.byteSize,
          createdAt: entry.createdAt,
        };
      } catch (err) {
        if (client) {
          await client.query('ROLLBACK').catch(() => {});
        }
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL saveSafetyBackup failed: ${msg}`, err);
      } finally {
        if (client) {
          client.release();
        }
      }
    },
    async getSafetyBackup(
      workspaceId: string,
      safetyBackupId: string
    ): Promise<{ summary: SafetyBackupSummary; payloadJson: string } | null> {
      try {
        const pool = getPool();
        await ensureBackupTablesExist(pool);
        const res = await pool.query<Record<string, unknown>>(
          `SELECT safety_backup_id, created_by, created_by_name, reason, counts, payload_json, byte_size, created_at
           FROM safety_backups
           WHERE workspace_id = $1 AND safety_backup_id = $2`,
          [workspaceId, safetyBackupId]
        );
        if (res.rows.length === 0) return null;
        const row = res.rows[0];
        const rawPayload = row.payload_json;
        const payloadJson = typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload);
        return {
          summary: {
            safetyBackupId: String(row.safety_backup_id),
            createdBy: String(row.created_by),
            createdByName: String(row.created_by_name),
            reason: String(row.reason),
            counts: normalizeCountsJson(row.counts),
            byteSize: Number(row.byte_size ?? Buffer.byteLength(payloadJson, 'utf8')),
            createdAt: toIsoString(row.created_at),
          },
          payloadJson,
        };
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL getSafetyBackup failed: ${msg}`, err);
      }
    },
    async hasExtendedSchema(): Promise<{ taskTimelineColumns: boolean; extensionTables: boolean }> {
      try {
        const pool = getPool();
        const [taskTimelineColumns, extensionTables] = await Promise.all([
          detectTaskTimelineColumns(pool, pool),
          checkExtensionTablesExist(pool),
        ]);
        return { taskTimelineColumns, extensionTables };
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL hasExtendedSchema failed: ${msg}`, err);
      }
    },
    async readExtendedState(workspaceId: string): Promise<WorkHubExtendedData> {
      try {
        return await readExtendedFromPostgres(getPool(), workspaceId);
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL readExtendedState failed: ${msg}`, err);
      }
    },
    async runTransactionalExtendedMutation<T>(
      workspaceId: string,
      fn: (ext: WorkHubExtendedData) => Promise<{ nextExt: WorkHubExtendedData; result: T }>
    ): Promise<T> {
      let client: PgPoolClient | null = null;
      try {
        client = await getPool().connect();
        await assertExtensionTablesExist(client);
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${workspaceId}_ext`]);
        const current = await readExtendedFromPostgres(client, workspaceId);
        const beforeSnapshot = JSON.parse(JSON.stringify(current)) as WorkHubExtendedData;
        const { nextExt, result } = await fn(current);
        await applyExtendedDiffToPostgres(client, workspaceId, beforeSnapshot, nextExt);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        if (client) {
          await client.query('ROLLBACK').catch(() => {});
        }
        if (err instanceof DatabaseConfigurationError || err instanceof DatabaseUnavailableError) {
          throw err;
        }
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL extended transaction failed: ${msg}`, err);
      } finally {
        if (client) {
          client.release();
        }
      }
    },
    async ping(workspaceId: string): Promise<void> {
      try {
        await getPool().query('SELECT 1 AS ok FROM (SELECT $1::text AS ws) t', [workspaceId]);
      } catch (err) {
        if (err instanceof DatabaseConfigurationError) throw err;
        const msg = err instanceof Error ? sanitizeConnectionErrors(err.message) : 'Unknown PostgreSQL error';
        throw new DatabaseUnavailableError(`PostgreSQL ping failed: ${msg}`, err);
      }
    },
  };
}
