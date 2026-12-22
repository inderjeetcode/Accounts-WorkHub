import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp, ensureBootstrapManagerFromEnv } from '../server/app.ts';
import { addDays, getTodayInTimezone } from '../server/dateUtils.ts';
import { DatabaseConfigurationError, DatabaseUnavailableError } from '../server/errors.ts';
import { handler as netlifyHandler, resetNetlifyInitForTests } from '../netlify/functions/api.ts';
import {
  type FirestoreCollectionReader,
  applyPostgresSchema,
  exportFirestoreSnapshot,
  importSnapshotToPostgres,
  validateSnapshotForPostgres,
  verifyMigrationIntegrity,
} from '../server/migrateFirestoreToNeon.ts';
import {
  type PgPoolClient,
  type PgPoolLike,
  type PgQueryResult,
  closeNeonPoolForTests,
  createPostgresDriver,
  ensureFreshPostgresSchema,
  resolvePostgresConfig,
  setNeonDiagnosticPoolForTests,
  setPostgresPoolForTests,
} from '../server/postgres.ts';
import {
  type StoredDoc,
  createConfiguredDriver,
  createInMemoryFirestoreDriver,
  getActiveStoreInfo,
  setStoreDriverForTests,
} from '../server/store.ts';

process.env.SESSION_SECRET = 'test-session-secret-for-workhub-neon-migration-02';

type TableMap = Map<string, Record<string, unknown>>;

/**
 * Stateful in-memory PostgreSQL pool harness implementing transactions (BEGIN/COMMIT/ROLLBACK),
 * advisory locks, UPSERT, DELETE, JOINs, and COUNT queries matching server/postgres.ts & db/schema.sql.
 */
function createStatefulPgPoolHarness(): PgPoolLike & {
  tables: Record<string, TableMap>;
  checkpoints: Map<string, { run_id: string; table_name: string; batch_index: number; inserted_count: number; duplicate_count: number }>;
  appliedDdlStatements: string[];
  txEvents: string[];
  advisoryLocks: string[];
  failOnSql?: ((sql: string, params: unknown[]) => Error | null) | null;
} {
  const tableNames = [
    'settings',
    'departments',
    'categories',
    'users',
    'user_secrets',
    'sessions',
    'recurring_rules',
    'tasks',
    'task_instances',
    'task_comments',
    'activity_logs',
    'notifications',
    'safety_backups',
    'backup_history',
  ] as const;

  let tables: Record<string, TableMap> = Object.fromEntries(tableNames.map((t) => [t, new Map()]));
  let checkpoints = new Map<
    string,
    { run_id: string; table_name: string; batch_index: number; inserted_count: number; duplicate_count: number }
  >();
  const appliedDdlStatements: string[] = [];
  const createdTables = new Set<string>();
  const txEvents: string[] = [];
  const advisoryLocks: string[] = [];

  const cloneTables = (src: Record<string, TableMap>): Record<string, TableMap> => {
    const out: Record<string, TableMap> = {};
    for (const key of Object.keys(src)) {
      out[key] = new Map(
        Array.from(src[key].entries()).map(([k, v]) => [k, JSON.parse(JSON.stringify(v)) as Record<string, unknown>])
      );
    }
    return out;
  };

  const cloneCheckpoints = (
    src: Map<string, { run_id: string; table_name: string; batch_index: number; inserted_count: number; duplicate_count: number }>
  ) => new Map(Array.from(src.entries()).map(([k, v]) => [k, { ...v }]));

  const harness = {
    tables,
    checkpoints,
    appliedDdlStatements,
    txEvents,
    advisoryLocks,
    failOnSql: null as ((sql: string, params: unknown[]) => Error | null) | null,

    async query<R = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<PgQueryResult<R>> {
      const client = await harness.connect();
      try {
        return await client.query<R>(text, params);
      } finally {
        client.release();
      }
    },

    async connect(): Promise<PgPoolClient> {
      let inTx = false;
      let stagedTables: Record<string, TableMap> | null = null;
      let stagedCheckpoints: typeof checkpoints | null = null;

      const activeTables = () => stagedTables ?? tables;
      const activeCheckpoints = () => stagedCheckpoints ?? checkpoints;

      const execQuery = async <R = Record<string, unknown>>(
        rawSql: string,
        params: unknown[] = []
      ): Promise<PgQueryResult<R>> => {
        const sql = rawSql.replace(/\s+/g, ' ').trim();
        const upper = sql.toUpperCase();

        if (harness.failOnSql) {
          const injected = harness.failOnSql(sql, params);
          if (injected) throw injected;
        }

        if (upper === 'BEGIN') {
          inTx = true;
          stagedTables = cloneTables(tables);
          stagedCheckpoints = cloneCheckpoints(checkpoints);
          txEvents.push('BEGIN');
          return { rows: [], rowCount: 0 };
        }
        if (upper === 'COMMIT') {
          if (inTx && stagedTables && stagedCheckpoints) {
            tables = stagedTables;
            checkpoints = stagedCheckpoints;
            harness.tables = tables;
            harness.checkpoints = checkpoints;
          }
          inTx = false;
          stagedTables = null;
          stagedCheckpoints = null;
          txEvents.push('COMMIT');
          return { rows: [], rowCount: 0 };
        }
        if (upper === 'ROLLBACK') {
          inTx = false;
          stagedTables = null;
          stagedCheckpoints = null;
          txEvents.push('ROLLBACK');
          return { rows: [], rowCount: 0 };
        }
        if (upper.startsWith('SELECT PG_ADVISORY_XACT_LOCK')) {
          advisoryLocks.push(String(params[0] ?? ''));
          return { rows: [], rowCount: 0 };
        }
        if (upper === 'SELECT 1 AS SELECT_ONE') {
          return { rows: [{ select_one: 1 } as unknown as R], rowCount: 1 };
        }
        if (upper.startsWith('SELECT 1 AS OK')) {
          return { rows: [{ ok: 1 } as unknown as R], rowCount: 1 };
        }
        if (upper.startsWith('SELECT CURRENT_DATABASE() AS DATABASE_NAME')) {
          return {
            rows: [{ database_name: 'workhub', server_version: 'PostgreSQL 16 (Neon Mock)' } as unknown as R],
            rowCount: 1,
          };
        }
        if (upper.startsWith('SELECT CURRENT_DATABASE()')) {
          return { rows: [{ db: 'workhub', pg_version: 'PostgreSQL 16 (Neon Mock)' } as unknown as R], rowCount: 1 };
        }
        if (upper.includes('FROM INFORMATION_SCHEMA.COLUMNS') && upper.includes('RECURRING_RULES')) {
          const cols = [
            'rule_id',
            'workspace_id',
            'title',
            'description',
            'assigned_to',
            'created_by',
            'frequency',
            'weekdays',
            'monthly_day',
            'monthly_mode',
            'monthly_week_ordinal',
            'monthly_weekday',
            'custom_interval_days',
            'custom_unit',
            'custom_interval',
            'start_date',
            'end_date',
            'priority',
            'category_id',
            'is_locked',
            'is_active',
            'recurrence_status',
            'created_at',
            'updated_at',
          ];
          return {
            rows: cols.map((column_name) => ({ column_name } as unknown as R)),
            rowCount: cols.length,
          };
        }
        if (upper.startsWith('SELECT TO_REGCLASS')) {
          const row: Record<string, string | null> = {
            settings_tbl: createdTables.has('settings') ? 'settings' : null,
            departments_tbl: createdTables.has('departments') ? 'departments' : null,
            categories_tbl: createdTables.has('categories') ? 'categories' : null,
            users_tbl: createdTables.has('users') ? 'users' : null,
            user_secrets_tbl: createdTables.has('user_secrets') ? 'user_secrets' : null,
            sessions_tbl: createdTables.has('sessions') ? 'sessions' : null,
            recurring_rules_tbl: createdTables.has('recurring_rules') ? 'recurring_rules' : null,
            tasks_tbl: createdTables.has('tasks') ? 'tasks' : null,
            task_instances_tbl: createdTables.has('task_instances') ? 'task_instances' : null,
            task_comments_tbl: createdTables.has('task_comments') ? 'task_comments' : null,
            activity_logs_tbl: createdTables.has('activity_logs') ? 'activity_logs' : null,
            notifications_tbl: createdTables.has('notifications') ? 'notifications' : null,
            safety_backups_tbl: createdTables.has('safety_backups') ? 'safety_backups' : null,
            backup_history_tbl: createdTables.has('backup_history') ? 'backup_history' : null,
            safety_tbl: createdTables.has('safety_backups') ? 'safety_backups' : null,
            history_tbl: createdTables.has('backup_history') ? 'backup_history' : null,
          };
          return { rows: [row as unknown as R], rowCount: 1 };
        }
        if (upper.startsWith('CREATE TABLE IF NOT EXISTS')) {
          appliedDdlStatements.push(sql);
          const tblMatch = sql.match(/^CREATE TABLE IF NOT EXISTS ([a-z_]+)/i);
          if (tblMatch) {
            createdTables.add(tblMatch[1].toLowerCase());
          }
          return { rows: [], rowCount: 0 };
        }
        if (upper.startsWith('CREATE INDEX IF NOT EXISTS') || upper.startsWith('CREATE UNIQUE INDEX IF NOT EXISTS')) {
          appliedDdlStatements.push(sql);
          return { rows: [], rowCount: 0 };
        }

        const t = activeTables();
        const cp = activeCheckpoints();

        // Checkpoints queries
        if (upper.startsWith('SELECT BATCH_INDEX FROM MIGRATION_CHECKPOINTS')) {
          const [runId, tableName, batchIndex] = params;
          const key = `${runId}::${tableName}::${batchIndex}`;
          const rec = cp.get(key);
          return { rows: rec ? ([{ batch_index: rec.batch_index }] as unknown as R[]) : [], rowCount: rec ? 1 : 0 };
        }
        if (upper.startsWith('INSERT INTO MIGRATION_CHECKPOINTS')) {
          const [run_id, table_name, batch_index, inserted_count, duplicate_count] = params as [
            string,
            string,
            number,
            number,
            number,
          ];
          cp.set(`${run_id}::${table_name}::${batch_index}`, {
            run_id,
            table_name,
            batch_index,
            inserted_count,
            duplicate_count,
          });
          return { rows: [], rowCount: 1 };
        }

        // COUNT(*) queries
        const countMatch = sql.match(/^SELECT COUNT\(\*\)::int AS total FROM ([a-z_]+) WHERE workspace_id = \$1(.*)$/i);
        if (countMatch) {
          const tblName = countMatch[1];
          const wsId = String(params[0]);
          const rows = Array.from(t[tblName]?.values() ?? []).filter((r) => r.workspace_id === wsId);
          if (tblName === 'sessions' && params[1]) {
            const cutoffMs = Date.parse(String(params[1]));
            const active = rows.filter((r) => Date.parse(String(r.expires_at)) > cutoffMs).length;
            return { rows: [{ total: active } as unknown as R], rowCount: 1 };
          }
          return { rows: [{ total: rows.length } as unknown as R], rowCount: 1 };
        }

        // UPSERT queries per table
        if (upper.startsWith('INSERT INTO SETTINGS ')) {
          const [workspace_id, workspace_name, timezone, default_theme, auto_rollover_enabled, updated_at] = params;
          t.settings.set(String(workspace_id), {
            workspace_id,
            workspace_name,
            timezone,
            default_theme,
            auto_rollover_enabled,
            updated_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO DEPARTMENTS ')) {
          const [department_id, workspace_id, name, is_active, created_at] = params;
          const prev = t.departments.get(String(department_id));
          t.departments.set(String(department_id), {
            department_id,
            workspace_id,
            name,
            is_active,
            created_at: prev ? prev.created_at : created_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO CATEGORIES ')) {
          const [category_id, workspace_id, name, color, is_active, created_at] = params;
          const prev = t.categories.get(String(category_id));
          t.categories.set(String(category_id), {
            category_id,
            workspace_id,
            name,
            color,
            is_active,
            created_at: prev ? prev.created_at : created_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO USERS ')) {
          const [
            user_id,
            workspace_id,
            full_name,
            username,
            role,
            department_id,
            is_active,
            theme_preference,
            notifications_enabled,
            created_at,
            updated_at,
          ] = params;
          // Enforce unique username per workspace
          for (const [existingId, existingRow] of t.users.entries()) {
            if (
              existingId !== user_id &&
              existingRow.workspace_id === workspace_id &&
              String(existingRow.username).toLowerCase() === String(username).toLowerCase()
            ) {
              throw new Error(`duplicate key value violates unique constraint "uq_users_workspace_username_lower"`);
            }
          }
          const prev = t.users.get(String(user_id));
          t.users.set(String(user_id), {
            user_id,
            workspace_id,
            full_name,
            username,
            role,
            department_id,
            is_active,
            theme_preference,
            notifications_enabled,
            created_at: prev ? prev.created_at : created_at,
            updated_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO USER_SECRETS ')) {
          const [user_id, workspace_id, password_hash, updated_at] = params;
          t.user_secrets.set(String(user_id), { user_id, workspace_id, password_hash, updated_at });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO SESSIONS ')) {
          const [session_id, workspace_id, user_id, role, token_hash, created_at, expires_at] = params;
          const prev = t.sessions.get(String(session_id));
          t.sessions.set(String(session_id), {
            session_id,
            workspace_id,
            user_id,
            role,
            token_hash,
            created_at: prev ? prev.created_at : created_at,
            expires_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO RECURRING_RULES ')) {
          if (params.length >= 24) {
            const [
              rule_id,
              workspace_id,
              title,
              description,
              assigned_to,
              created_by,
              frequency,
              weekdays,
              monthly_day,
              monthly_mode,
              monthly_week_ordinal,
              monthly_weekday,
              custom_interval_days,
              custom_unit,
              custom_interval,
              start_date,
              end_date,
              priority,
              category_id,
              is_locked,
              is_active,
              recurrence_status,
              created_at,
              updated_at,
            ] = params;
            const prev = t.recurring_rules.get(String(rule_id));
            t.recurring_rules.set(String(rule_id), {
              rule_id,
              workspace_id,
              title,
              description,
              assigned_to,
              created_by,
              frequency,
              weekdays,
              monthly_day,
              monthly_mode,
              monthly_week_ordinal,
              monthly_weekday,
              custom_interval_days,
              custom_unit,
              custom_interval,
              start_date,
              end_date,
              priority,
              category_id,
              is_locked,
              is_active,
              recurrence_status,
              created_at: prev ? prev.created_at : created_at,
              updated_at,
            });
            return { rows: [], rowCount: 1 };
          }
          const [
            rule_id,
            workspace_id,
            title,
            description,
            assigned_to,
            created_by,
            frequency,
            weekdays,
            monthly_day,
            custom_interval_days,
            start_date,
            end_date,
            priority,
            category_id,
            is_locked,
            is_active,
            created_at,
            updated_at,
          ] = params;
          const prev = t.recurring_rules.get(String(rule_id));
          t.recurring_rules.set(String(rule_id), {
            rule_id,
            workspace_id,
            title,
            description,
            assigned_to,
            created_by,
            frequency,
            weekdays,
            monthly_day,
            custom_interval_days,
            start_date,
            end_date,
            priority,
            category_id,
            is_locked,
            is_active,
            created_at: prev ? prev.created_at : created_at,
            updated_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO TASKS ')) {
          const [
            task_id,
            workspace_id,
            title,
            description,
            assigned_to,
            created_by,
            category_id,
            priority,
            status,
            is_recurring,
            recurring_rule_id,
            frequency,
            is_locked,
            start_date,
            due_date,
            original_due_date,
            carried_forward_count,
            last_rolled_over_date,
            completed_at,
            completed_by,
            created_at,
            updated_at,
          ] = params;
          const prev = t.tasks.get(String(task_id));
          t.tasks.set(String(task_id), {
            task_id,
            workspace_id,
            title,
            description,
            assigned_to,
            created_by,
            category_id,
            priority,
            status,
            is_recurring,
            recurring_rule_id,
            frequency,
            is_locked,
            start_date,
            due_date,
            original_due_date,
            carried_forward_count,
            last_rolled_over_date,
            completed_at,
            completed_by,
            created_at: prev ? prev.created_at : created_at,
            updated_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO TASK_INSTANCES ')) {
          const [
            instance_id,
            workspace_id,
            recurring_rule_id,
            task_id,
            scheduled_date,
            current_due_date,
            original_due_date,
            assigned_to,
            status,
            carried_forward_count,
            last_rolled_over_date,
            completed_at,
            created_at,
          ] = params;
          const prev = t.task_instances.get(String(instance_id));
          t.task_instances.set(String(instance_id), {
            instance_id,
            workspace_id,
            recurring_rule_id,
            task_id,
            scheduled_date,
            current_due_date,
            original_due_date,
            assigned_to,
            status,
            carried_forward_count,
            last_rolled_over_date,
            completed_at,
            created_at: prev ? prev.created_at : created_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO TASK_COMMENTS ')) {
          const [comment_id, workspace_id, task_id, instance_id, user_id, user_name, user_role, message, created_at] =
            params;
          const prev = t.task_comments.get(String(comment_id));
          t.task_comments.set(String(comment_id), {
            comment_id,
            workspace_id,
            task_id,
            instance_id,
            user_id,
            user_name,
            user_role,
            message,
            created_at: prev ? prev.created_at : created_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO ACTIVITY_LOGS ')) {
          const [log_id, workspace_id, task_id, task_title, instance_id, user_id, user_name, action, changes, occurred_at] =
            params;
          if (!t.activity_logs.has(String(log_id))) {
            t.activity_logs.set(String(log_id), {
              log_id,
              workspace_id,
              task_id,
              task_title,
              instance_id,
              user_id,
              user_name,
              action,
              changes,
              occurred_at,
            });
          }
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO NOTIFICATIONS ')) {
          const [notification_id, workspace_id, user_id, title, message, type, task_id, is_read, created_at] = params;
          const prev = t.notifications.get(String(notification_id));
          t.notifications.set(String(notification_id), {
            notification_id,
            workspace_id,
            user_id,
            title,
            message,
            type,
            task_id,
            is_read,
            created_at: prev ? prev.created_at : created_at,
          });
          return { rows: [], rowCount: 1 };
        }

        if (upper.startsWith('INSERT INTO SAFETY_BACKUPS ')) {
          const [safety_backup_id, workspace_id, created_by, created_by_name, reason, counts, payload_json, byte_size, created_at] = params;
          t.safety_backups.set(String(safety_backup_id), {
            safety_backup_id,
            workspace_id,
            created_by,
            created_by_name,
            reason,
            counts: typeof counts === 'string' ? JSON.parse(counts) : counts,
            payload_json: typeof payload_json === 'string' ? payload_json : JSON.stringify(payload_json),
            byte_size,
            created_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (upper.startsWith('INSERT INTO BACKUP_HISTORY ')) {
          const [
            history_id,
            workspace_id,
            operation_type,
            restore_mode,
            filename,
            backup_version,
            backup_date,
            restore_date,
            manager_user_id,
            manager_name,
            imported_count,
            skipped_count,
            status,
            safety_backup_id,
            summary,
            created_at,
          ] = params;
          t.backup_history.set(String(history_id), {
            history_id,
            workspace_id,
            operation_type,
            restore_mode,
            filename,
            backup_version,
            backup_date,
            restore_date,
            manager_user_id,
            manager_name,
            imported_count,
            skipped_count,
            status,
            safety_backup_id,
            summary,
            created_at,
          });
          return { rows: [], rowCount: 1 };
        }

        // Bounded retention delete on safety_backups
        if (upper.startsWith('DELETE FROM SAFETY_BACKUPS WHERE WORKSPACE_ID = $1 AND SAFETY_BACKUP_ID NOT IN')) {
          const wsId = String(params[0]);
          const keepCount = Number(params[1] ?? 3);
          const wsEntries = Array.from(t.safety_backups.values())
            .filter((r) => r.workspace_id === wsId)
            .sort((a, b) => (String(a.created_at) > String(b.created_at) ? -1 : 1));
          let deleted = 0;
          for (const stale of wsEntries.slice(keepCount)) {
            if (t.safety_backups.delete(String(stale.safety_backup_id))) deleted += 1;
          }
          return { rows: [], rowCount: deleted };
        }

        // Non-preserved session delete during Replace restore
        if (upper.startsWith('DELETE FROM SESSIONS WHERE WORKSPACE_ID = $1 AND SESSION_ID <> $2')) {
          const [wsId, keepSid] = params;
          let deleted = 0;
          for (const [sid, sRow] of t.sessions.entries()) {
            if (sRow.workspace_id === wsId && sid !== keepSid) {
              t.sessions.delete(sid);
              deleted += 1;
            }
          }
          return { rows: [], rowCount: deleted };
        }

        // DELETE queries
        const deleteMatch = sql.match(/^DELETE FROM ([a-z_]+) WHERE ([a-z_]+) = \$1$/i);
        if (deleteMatch) {
          const [, tblName, pkCol] = deleteMatch;
          const key = String(params[0]);
          if (tblName === 'sessions' && pkCol === 'workspace_id') {
            let deleted = 0;
            for (const [sid, sRow] of t.sessions.entries()) {
              if (sRow.workspace_id === key) {
                t.sessions.delete(sid);
                deleted += 1;
              }
            }
            return { rows: [], rowCount: deleted };
          }
          const existed = t[tblName]?.delete(key) ?? false;
          // Mirror ON DELETE CASCADE for tasks -> task_instances & task_comments
          if (tblName === 'tasks' && pkCol === 'task_id') {
            for (const [instId, inst] of t.task_instances.entries()) {
              if (inst.task_id === key) t.task_instances.delete(instId);
            }
            for (const [cmId, cm] of t.task_comments.entries()) {
              if (cm.task_id === key) t.task_comments.delete(cmId);
            }
          }
          return { rows: [], rowCount: existed ? 1 : 0 };
        }

        // SELECT queries (list or get)
        if (upper.includes('FROM TASKS T LEFT JOIN TASK_INSTANCES TI ON TI.TASK_ID = T.TASK_ID')) {
          const rows: Array<Record<string, unknown>> = Array.from(t.tasks.values()).map((taskRow) => {
            const linkedInstance = Array.from(t.task_instances.values()).find((i) => i.task_id === taskRow.task_id);
            return {
              ...taskRow,
              instance_id: linkedInstance ? linkedInstance.instance_id : null,
            };
          });
          const filtered = upper.includes('WHERE T.WORKSPACE_ID = $1')
            ? rows.filter((r) => r.workspace_id === params[0])
            : rows.filter((r) => r.task_id === params[0]);
          return { rows: filtered.map((r) => ({ ...r })) as unknown as R[], rowCount: filtered.length };
        }

        if (upper.includes('FROM SAFETY_BACKUPS WHERE WORKSPACE_ID = $1 AND SAFETY_BACKUP_ID = $2')) {
          const [wsId, sbId] = params;
          const row = t.safety_backups.get(String(sbId));
          const rows = row && row.workspace_id === wsId ? [{ ...row }] : [];
          return { rows: rows as unknown as R[], rowCount: rows.length };
        }

        if (upper.includes('FROM SAFETY_BACKUPS WHERE WORKSPACE_ID = $1 ORDER BY CREATED_AT DESC')) {
          const wsId = String(params[0]);
          const rows = Array.from(t.safety_backups.values())
            .filter((r) => r.workspace_id === wsId)
            .sort((a, b) => (String(a.created_at) > String(b.created_at) ? -1 : 1))
            .slice(0, 20)
            .map((r) => ({ ...r }));
          return { rows: rows as unknown as R[], rowCount: rows.length };
        }

        if (upper.includes('FROM BACKUP_HISTORY WHERE WORKSPACE_ID = $1 ORDER BY CREATED_AT DESC LIMIT $2')) {
          const wsId = String(params[0]);
          const lim = Number(params[1] ?? 50);
          const rows = Array.from(t.backup_history.values())
            .filter((r) => r.workspace_id === wsId)
            .sort((a, b) => (String(a.created_at) > String(b.created_at) ? -1 : 1))
            .slice(0, lim)
            .map((r) => ({ ...r }));
          return { rows: rows as unknown as R[], rowCount: rows.length };
        }

        const selectMatch = sql.match(/FROM ([a-z_]+) WHERE ([a-z_]+) = \$1$/i);
        if (selectMatch) {
          const [, tblName, col] = selectMatch;
          const val = params[0];
          const filtered = Array.from(t[tblName]?.values() ?? [])
            .filter((r) => r[col] === val)
            .map((r) => ({ ...r }));
          return { rows: filtered as unknown as R[], rowCount: filtered.length };
        }

        if (upper.includes('FROM INFORMATION_SCHEMA.COLUMNS')) {
          return { rows: [] as unknown as R[], rowCount: 0 };
        }

        if (upper.includes('TO_REGCLASS(')) {
          return { rows: [] as unknown as R[], rowCount: 0 };
        }

        throw new Error(`Unhandled SQL in test PG harness: ${sql}`);
      };

      return {
        query: execQuery,
        release() {
          // no-op
        },
      };
    },

    async end() {
      // no-op
    },
  };

  return harness;
}

describe('Neon PostgreSQL Configuration & Safe Cutover Flag', () => {
  it('validates DATABASE_URL, enforces Neon PostgreSQL as the only production backend, and rejects Firestore', () => {
    const prevUrl = process.env.DATABASE_URL;
    const prevBackend = process.env.DB_BACKEND;

    try {
      delete process.env.DATABASE_URL;
      assert.throws(() => resolvePostgresConfig(), DatabaseConfigurationError);

      process.env.DATABASE_URL = 'https://not-postgres.example.com/workhub';
      assert.throws(() => resolvePostgresConfig(), DatabaseConfigurationError);

      process.env.DATABASE_URL = 'postgresql://workhub_user:supersecret@ep-demo.ap-southeast-1.aws.neon.tech/workhub?sslmode=require';
      const cfg = resolvePostgresConfig();
      assert.equal(cfg.databaseName, 'workhub');

      // Neon PostgreSQL is active by default even if DB_BACKEND is omitted, and also when DB_BACKEND=postgres/neon.
      delete process.env.DB_BACKEND;
      assert.equal(createConfiguredDriver().mode, 'postgres');

      process.env.DB_BACKEND = 'postgres';
      assert.equal(createConfiguredDriver().mode, 'postgres');

      // Legacy Firestore backend is disabled.
      process.env.DB_BACKEND = 'firestore';
      assert.throws(() => createConfiguredDriver(), DatabaseConfigurationError);
      assert.throws(() => resolvePostgresConfig(), DatabaseConfigurationError);
    } finally {
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;

      if (prevBackend === undefined) delete process.env.DB_BACKEND;
      else process.env.DB_BACKEND = prevBackend;

      void closeNeonPoolForTests();
    }
  });

  it('applies db/schema.sql statements inside a transaction and scrubs credentials in driver error messages', async () => {
    const pool = createStatefulPgPoolHarness();
    await applyPostgresSchema(pool);

    assert.ok(pool.appliedDdlStatements.length >= 20, 'Expected all CREATE TABLE and CREATE INDEX DDL statements');
    assert.ok(pool.appliedDdlStatements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS tasks')));
    assert.ok(pool.appliedDdlStatements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS activity_logs')));
    assert.equal(pool.txEvents[0], 'BEGIN');
    assert.equal(pool.txEvents[pool.txEvents.length - 1], 'COMMIT');

    // Driver error message redaction
    pool.failOnSql = () =>
      new Error('connect failed for postgresql://admin:mySecretPass@ep-host.neon.tech/workhub');
    const driver = createPostgresDriver({ pool, databaseName: 'workhub' });
    await assert.rejects(
      () => driver.ping('workhub_default'),
      (err: unknown) => {
        assert.ok(err instanceof DatabaseUnavailableError);
        assert.ok(!err.message.includes('mySecretPass'));
        assert.ok(err.message.includes('postgresql://[redacted]'));
        return true;
      }
    );
  });
});

describe('Accounts WorkHub Full Application Flow on Neon PostgreSQL Driver', () => {
  const pool = createStatefulPgPoolHarness();
  let server: http.Server;
  let baseUrl = '';
  let managerCookie = '';
  let empCookie = '';
  let empId = '';
  let dailyTaskId = '';
  let oneTimeTaskId = '';

  async function api(
    endpoint: string,
    opts: { method?: string; cookie?: string; body?: unknown } = {}
  ): Promise<{ status: number; json: any; setCookie: string | null }> {
    const headers: Record<string, string> = { 'X-Requested-With': 'WorkHub' };
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const setCookieHeader = res.headers.get('set-cookie');
    const cookie = setCookieHeader ? setCookieHeader.split(';')[0] : null;
    const text = await res.text();
    return {
      status: res.status,
      json: text ? JSON.parse(text) : null,
      setCookie: cookie,
    };
  }

  before(async () => {
    await applyPostgresSchema(pool);
    const pgDriver = createPostgresDriver({ pool, databaseName: 'workhub' });
    setStoreDriverForTests(pgDriver);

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
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    setStoreDriverForTests(null);
  });

  it('supports custom username/password auth, cookie sessions, recurring rollover, comments, MIS, and preserves audit logs on delete', async () => {
    // 1. Setup manager (with no public self-signup after)
    const setup = await api('/api/auth/setup-manager', {
      method: 'POST',
      body: {
        fullName: 'Asha Verma',
        username: 'asha.mgr',
        password: 'ManagerPassword!9',
        workspaceName: 'Accounts WorkHub Neon',
      },
    });
    assert.equal(setup.status, 201);
    assert.ok(setup.setCookie, 'Expected HttpOnly session cookie on manager setup');
    managerCookie = setup.setCookie!;

    // Verify advisory transaction lock was taken inside PG
    assert.ok(pool.advisoryLocks.includes('workhub_default'));

    // Verify second setup blocked (no public registration)
    const blockedSetup = await api('/api/auth/setup-manager', {
      method: 'POST',
      body: { fullName: 'Rogue', username: 'rogue', password: 'Password123' },
    });
    assert.equal(blockedSetup.status, 403);

    // 2. Manager creates employee + verify duplicate username rejected
    const createEmp = await api('/api/employees', {
      method: 'POST',
      cookie: managerCookie,
      body: {
        fullName: 'Rohan Kulkarni',
        username: 'rohan.acct',
        password: 'RohanPass!2026',
        departmentId: 'dept_accounts',
        role: 'TEAM_MEMBER',
        isActive: true,
      },
    });
    assert.equal(createEmp.status, 201);
    empId = createEmp.json.employee.userId;

    // Verify bcrypt hash persisted in user_secrets
    const secretRow = pool.tables.user_secrets.get(empId);
    assert.ok(secretRow && String(secretRow.password_hash).startsWith('$2'));

    // Employee cookie-only login + /api/auth/me check
    const loginEmp = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'rohan.acct', password: 'RohanPass!2026' },
    });
    assert.equal(loginEmp.status, 200);
    assert.ok(loginEmp.setCookie);
    empCookie = loginEmp.setCookie!;

    const me = await api('/api/auth/me', { cookie: empCookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.username, 'rohan.acct');

    // 3. Create one-time task + daily recurring task starting today (Asia/Kolkata)
    const todayStr = getTodayInTimezone('Asia/Kolkata');
    const twoDaysLater = addDays(todayStr, 2);

    const createOneTime = await api('/api/tasks', {
      method: 'POST',
      cookie: managerCookie,
      body: {
        title: 'Prepare Bank Reconciliation',
        description: 'Reconcile HDFC & ICICI statements before EOD.',
        assignedTo: empId,
        categoryId: 'cat_reconciliation',
        priority: 'HIGH',
        frequency: 'ONE_TIME',
        startDate: todayStr,
        dueDate: todayStr,
        isLocked: false,
      },
    });
    assert.equal(createOneTime.status, 201);
    oneTimeTaskId = createOneTime.json.task.taskId;

    const createRecurring = await api('/api/tasks', {
      method: 'POST',
      cookie: managerCookie,
      body: {
        title: 'Daily Cashbook Tally',
        description: 'Verify opening and closing petty cash register.',
        assignedTo: empId,
        categoryId: 'cat_audit',
        priority: 'URGENT',
        frequency: 'DAILY',
        startDate: todayStr,
        dueDate: todayStr,
        isLocked: true,
      },
    });
    assert.equal(createRecurring.status, 201);
    dailyTaskId = createRecurring.json.task.taskId;
    assert.ok(createRecurring.json.task.instanceId, 'Expected LEFT JOIN task_instances to populate instanceId');

    // 4. Trigger recurrence rollover simulating +2 days -> recurring task shifts forward & one-time alerts overdue
    const rollover = await api('/api/recurring-rules/run-rollover', {
      method: 'POST',
      cookie: managerCookie,
      body: { simulateDate: twoDaysLater },
    });
    assert.equal(rollover.status, 200);
    assert.ok(rollover.json.shiftedCount >= 1);
    assert.ok(rollover.json.overdueNotifiedCount >= 1);

    // 5. Employee adds comment and completes the recurring task -> next occurrence created
    const commentRes = await api(`/api/tasks/${dailyTaskId}/comments`, {
      method: 'POST',
      cookie: empCookie,
      body: { message: 'Petty cash tallied with zero variance.' },
    });
    assert.equal(commentRes.status, 201);

    const completeRes = await api(`/api/tasks/${dailyTaskId}`, {
      method: 'PATCH',
      cookie: empCookie,
      body: { status: 'COMPLETED' },
    });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.json.task.status, 'COMPLETED');

    const listTasks = await api('/api/tasks', { cookie: managerCookie });
    assert.equal(listTasks.status, 200);
    const sameTitleTasks = listTasks.json.tasks.filter((t: any) => t.title === 'Daily Cashbook Tally');
    assert.ok(sameTitleTasks.length >= 2, 'Completing recurring task must generate next occurrence in PG');
    const shiftedRecurring = listTasks.json.tasks.find((t: any) => t.taskId === dailyTaskId);
    assert.equal(shiftedRecurring.dueDate, twoDaysLater);
    assert.equal(shiftedRecurring.originalDueDate, todayStr);
    assert.equal(shiftedRecurring.carriedForwardCount, 2);

    // 6. Dashboard & MIS metrics
    const dash = await api('/api/dashboard', { cookie: managerCookie });
    assert.equal(dash.status, 200);
    assert.ok(dash.json.kpis.totalTasks >= 2);

    const mis = await api('/api/mis', { cookie: managerCookie });
    assert.equal(mis.status, 200);
    assert.ok(Array.isArray(mis.json.employees));
    assert.ok(mis.json.totalFilteredTasks >= 2);

    // 7. Delete one-time task & verify activity_logs preserve TASK_DELETED audit row
    const delRes = await api(`/api/tasks/${oneTimeTaskId}`, {
      method: 'DELETE',
      cookie: managerCookie,
    });
    assert.equal(delRes.status, 200);

    const logsRes = await api('/api/activity-logs', { cookie: managerCookie });
    assert.equal(logsRes.status, 200);
    assert.ok(
      logsRes.json.logs.some((l: any) => l.taskId === oneTimeTaskId && l.action === 'TASK_DELETED'),
      'activity_logs must retain audit history after task deletion'
    );

    // 8. Transient PG error during request returns 503 and rolls back without clearing valid session
    const prevCountBeforeError = pool.tables.tasks.size;
    pool.failOnSql = (sql) => {
      if (sql.toUpperCase().startsWith('INSERT INTO TASKS')) {
        return new Error('Simulated PG failure mid-tx');
      }
      return null;
    };
    const failedCreate = await api('/api/tasks', {
      method: 'POST',
      cookie: managerCookie,
      body: {
        title: 'Should Rollback',
        description: 'Must not partially commit',
        assignedTo: empId,
        categoryId: 'cat_audit',
        priority: 'LOW',
        frequency: 'ONE_TIME',
        startDate: todayStr,
        dueDate: todayStr,
      },
    });
    pool.failOnSql = null;
    assert.equal(failedCreate.status, 503);
    assert.equal(pool.tables.tasks.size, prevCountBeforeError);
    assert.ok(pool.txEvents.includes('ROLLBACK'));

    // Existing session still works cleanly once PG recovers
    const stillAuthed = await api('/api/auth/me', { cookie: managerCookie });
    assert.equal(stillAuthed.status, 200);
    assert.equal(stillAuthed.json.user.username, 'asha.mgr');
  });
});

describe('Firestore-to-Neon Migration Pipeline (Export, Dry-Run, Resumable Import, Conflict Detection, Verification)', () => {
  const nowMs = Date.UTC(2026, 11, 17, 12, 0, 0);
  const validExp = new Date(nowMs + 7 * 86_400_000).toISOString();
  const expiredExp = new Date(nowMs - 3600_000).toISOString();

  function buildSampleFirestoreData(): Record<string, StoredDoc[]> {
    const ws = 'workhub_default';
    const mgrHash = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
    const empHash = '$2a$10$7EqJtq98hPqEX7fNZaFWoO5vQJv7i4z1s4I8G6rZ7lV4C6a0O3K6K';
    return {
      settings: [
        {
          id: ws,
          data: {
            workspaceId: ws,
            workspaceName: 'Accounts WorkHub Prod',
            timezone: 'Asia/Kolkata',
            defaultTheme: 'light',
            autoRolloverEnabled: true,
            updatedAt: '2026-12-10T10:00:00.000Z',
          },
        },
      ],
      departments: [
        { id: 'dept_accounts', data: { workspaceId: ws, departmentId: 'dept_accounts', name: 'Accounts', isActive: true, createdAt: '2026-12-01T00:00:00.000Z' } },
        { id: 'dept_tax', data: { workspaceId: ws, departmentId: 'dept_tax', name: 'Direct Tax', isActive: true, createdAt: '2026-12-01T00:00:00.000Z' } },
      ],
      categories: [
        { id: 'cat_gst', data: { workspaceId: ws, categoryId: 'cat_gst', name: 'GST Filing', color: '#6652ED', isActive: true, createdAt: '2026-12-01T00:00:00.000Z' } },
        { id: 'cat_tds', data: { workspaceId: ws, categoryId: 'cat_tds', name: 'TDS', color: '#2F6FED', isActive: true, createdAt: '2026-12-01T00:00:00.000Z' } },
      ],
      users: [
        {
          id: 'usr_mgr',
          data: {
            workspaceId: ws,
            userId: 'usr_mgr',
            fullName: 'Prod Manager',
            username: 'prod.mgr',
            role: 'MANAGER',
            departmentId: 'dept_accounts',
            isActive: true,
            themePreference: 'light',
            notificationsEnabled: true,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        },
        {
          id: 'usr_emp1',
          data: {
            workspaceId: ws,
            userId: 'usr_emp1',
            fullName: 'Meera Patel',
            username: 'meera.p',
            role: 'TEAM_MEMBER',
            departmentId: 'dept_tax',
            isActive: true,
            themePreference: 'dark',
            notificationsEnabled: true,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        },
      ],
      userSecrets: [
        { id: 'usr_mgr', data: { workspaceId: ws, userId: 'usr_mgr', passwordHash: mgrHash, updatedAt: '2026-12-01T00:00:00.000Z' } },
        { id: 'usr_emp1', data: { workspaceId: ws, userId: 'usr_emp1', passwordHash: empHash, updatedAt: '2026-12-01T00:00:00.000Z' } },
      ],
      sessions: [
        {
          id: 'ses_active',
          data: {
            workspaceId: ws,
            sessionId: 'ses_active',
            userId: 'usr_mgr',
            role: 'MANAGER',
            tokenHash: crypto.createHash('sha256').update('active-token').digest('hex'),
            createdAt: '2026-12-17T08:00:00.000Z',
            expiresAt: validExp,
            expiresAtMs: Date.parse(validExp),
          },
        },
        {
          id: 'ses_expired',
          data: {
            workspaceId: ws,
            sessionId: 'ses_expired',
            userId: 'usr_emp1',
            role: 'TEAM_MEMBER',
            tokenHash: crypto.createHash('sha256').update('old-token').digest('hex'),
            createdAt: '2026-12-01T08:00:00.000Z',
            expiresAt: expiredExp,
            expiresAtMs: Date.parse(expiredExp),
          },
        },
      ],
      recurringRules: [
        {
          id: 'rule_1',
          data: {
            workspaceId: ws,
            ruleId: 'rule_1',
            title: 'GSTR-1 Check',
            description: 'Verify B2B invoices on GST portal',
            assignedTo: 'usr_emp1',
            createdBy: 'usr_mgr',
            frequency: 'WEEKLY',
            weekdays: [1, 4],
            startDate: '2026-12-01',
            priority: 'HIGH',
            categoryId: 'cat_gst',
            isLocked: true,
            isActive: true,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        },
      ],
      tasks: [
        {
          id: 'task_1',
          data: {
            workspaceId: ws,
            taskId: 'task_1',
            title: 'GSTR-1 Check',
            description: 'Verify B2B invoices on GST portal',
            assignedTo: 'usr_emp1',
            createdBy: 'usr_mgr',
            categoryId: 'cat_gst',
            priority: 'HIGH',
            status: 'IN_PROGRESS',
            isRecurring: true,
            recurringRuleId: 'rule_1',
            instanceId: 'inst_1',
            frequency: 'WEEKLY',
            isLocked: true,
            startDate: '2026-12-14',
            dueDate: '2026-12-17',
            originalDueDate: '2026-12-14',
            carriedForwardCount: 3,
            lastRolledOverDate: '2026-12-17',
            createdAt: '2026-12-14T09:00:00.000Z',
            updatedAt: '2026-12-17T01:00:00.000Z',
          },
        },
        {
          id: 'task_2',
          data: {
            workspaceId: ws,
            taskId: 'task_2',
            title: 'TDS 26Q Challan',
            description: 'Download Form 26Q challan receipts',
            assignedTo: 'usr_emp1',
            createdBy: 'usr_mgr',
            categoryId: 'cat_tds',
            priority: 'URGENT',
            status: 'TO_DO',
            isRecurring: false,
            frequency: 'ONE_TIME',
            isLocked: false,
            startDate: '2026-12-17',
            dueDate: '2026-12-18',
            originalDueDate: '2026-12-18',
            carriedForwardCount: 0,
            createdAt: '2026-12-17T09:00:00.000Z',
            updatedAt: '2026-12-17T09:00:00.000Z',
          },
        },
      ],
      taskInstances: [
        {
          id: 'inst_1',
          data: {
            workspaceId: ws,
            instanceId: 'inst_1',
            recurringRuleId: 'rule_1',
            taskId: 'task_1',
            scheduledDate: '2026-12-14',
            currentDueDate: '2026-12-17',
            originalDueDate: '2026-12-14',
            assignedTo: 'usr_emp1',
            status: 'IN_PROGRESS',
            carriedForwardCount: 3,
            lastRolledOverDate: '2026-12-17',
            createdAt: '2026-12-14T09:00:00.000Z',
          },
        },
      ],
      taskComments: [
        {
          id: 'cmt_1',
          data: {
            workspaceId: ws,
            commentId: 'cmt_1',
            taskId: 'task_1',
            instanceId: 'inst_1',
            userId: 'usr_emp1',
            userName: 'Meera Patel',
            userRole: 'TEAM_MEMBER',
            message: 'Matched 42 of 45 invoices.',
            createdAt: '2026-12-17T05:00:00.000Z',
          },
        },
      ],
      activityLogs: [
        {
          id: 'log_1',
          data: {
            workspaceId: ws,
            logId: 'log_1',
            taskId: 'task_deleted_earlier',
            taskTitle: 'Old Deleted Task',
            userId: 'usr_mgr',
            userName: 'Prod Manager',
            action: 'TASK_DELETED',
            changes: 'Deleted historical task',
            timestamp: '2026-12-16T11:00:00.000Z',
          },
        },
      ],
      notifications: [
        {
          id: 'notif_1',
          data: {
            workspaceId: ws,
            notificationId: 'notif_1',
            userId: 'usr_emp1',
            title: 'Task Assigned',
            message: 'TDS 26Q Challan assigned to you',
            type: 'TASK_ASSIGNED',
            taskId: 'task_2',
            isRead: false,
            createdAt: '2026-12-17T09:00:00.000Z',
          },
        },
      ],
    };
  }

  it('exports Firestore collections strictly read-only and explains Spark quota exhaustion clearly', async () => {
    const sample = buildSampleFirestoreData();
    const readCalls: string[] = [];
    const reader: FirestoreCollectionReader = {
      projectId: 'accounts-workhub-prod',
      databaseId: '(default)',
      async listCollection(collection) {
        readCalls.push(collection);
        return sample[collection] ?? [];
      },
    };

    const snapshot = await exportFirestoreSnapshot({ reader });
    assert.equal(snapshot.sourceProjectId, 'accounts-workhub-prod');
    assert.equal(snapshot.counts.users, 2);
    assert.equal(snapshot.counts.tasks, 2);
    assert.equal(readCalls.length, 12);
    assert.ok(/^[0-9a-f]{64}$/.test(snapshot.checksumSha256));

    // Quota exhaustion handling during export
    const quotaReader: FirestoreCollectionReader = {
      projectId: 'accounts-workhub-prod',
      databaseId: '(default)',
      async listCollection() {
        const err = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.');
        (err as { code?: number }).code = 8;
        throw err;
      },
    };
    await assert.rejects(
      () => exportFirestoreSnapshot({ reader: quotaReader }),
      /quota resets at midnight Pacific/i
    );
  });

  it('validates snapshots and detects duplicate usernames, orphan references, invalid ranges, and duplicate instances', async () => {
    const sample = buildSampleFirestoreData();
    const cleanSnapshot = await exportFirestoreSnapshot({
      reader: {
        projectId: 'accounts-workhub-prod',
        databaseId: '(default)',
        async listCollection(c) {
          return sample[c] ?? [];
        },
      },
    });
    const okResult = validateSnapshotForPostgres(cleanSnapshot);
    assert.equal(okResult.valid, true);
    assert.equal(okResult.errors.length, 0);

    // Inject multiple integrity issues
    const badSnapshot = structuredClone(cleanSnapshot);
    badSnapshot.collections.users.push({
      id: 'usr_dup',
      data: {
        ...badSnapshot.collections.users[0].data,
        userId: 'usr_dup',
        username: 'PROD.MGR',
        departmentId: 'dept_missing',
      },
    });
    badSnapshot.collections.recurringRules[0].data.endDate = '2026-11-01'; // < startDate
    badSnapshot.collections.taskInstances.push({
      id: 'inst_dup',
      data: {
        ...badSnapshot.collections.taskInstances[0].data,
        instanceId: 'inst_dup',
      },
    });
    badSnapshot.collections.taskComments.push({
      id: 'cmt_orphan',
      data: {
        ...badSnapshot.collections.taskComments[0].data,
        commentId: 'cmt_orphan',
        taskId: 'task_missing',
      },
    });

    const badResult = validateSnapshotForPostgres(badSnapshot);
    assert.equal(badResult.valid, false);
    const codes = new Set(badResult.errors.map((e) => e.code));
    assert.ok(codes.has('DUPLICATE_USERNAME'));
    assert.ok(codes.has('ORPHAN_DEPARTMENT_REF'));
    assert.ok(codes.has('INVALID_DATE_RANGE'));
    assert.ok(codes.has('DUPLICATE_RULE_SCHEDULE_DATE'));
    assert.ok(codes.has('ORPHAN_TASK_COMMENT'));
  });

  it('runs dry-run, resumes interrupted batched import via checkpoints, rejects conflicts, and passes full integrity verification', async () => {
    const sample = buildSampleFirestoreData();
    const snapshot = await exportFirestoreSnapshot({
      reader: {
        projectId: 'accounts-workhub-prod',
        databaseId: '(default)',
        async listCollection(c) {
          return sample[c] ?? [];
        },
      },
    });

    const pool = createStatefulPgPoolHarness();
    await applyPostgresSchema(pool);

    // 1. Dry-run reports expected inserts without mutating PostgreSQL
    const dryReport = await importSnapshotToPostgres(snapshot, pool, { dryRun: true, batchSize: 1, nowMs });
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.insertedCounts.users, 2);
    assert.equal(dryReport.insertedCounts.tasks, 2);
    assert.equal(dryReport.skippedExpiredSessions, 1);
    assert.equal(pool.tables.users.size, 0, 'Dry run must not insert rows into PostgreSQL');

    // 2. Simulate interruption on first tasks batch (batchSize=1)
    let injectedOnce = false;
    pool.failOnSql = (sql) => {
      if (!injectedOnce && sql.toUpperCase().startsWith('INSERT INTO TASKS')) {
        injectedOnce = true;
        return new Error('Simulated network drop during tasks batch');
      }
      return null;
    };
    await assert.rejects(
      () => importSnapshotToPostgres(snapshot, pool, { runId: 'run_resume_1', batchSize: 1, nowMs }),
      /Simulated network drop/
    );
    pool.failOnSql = null;
    assert.ok(pool.checkpoints.size > 0, 'Completed earlier batches must have persisted checkpoints');
    assert.equal(pool.tables.tasks.size, 0, 'Failed batch rolled back cleanly');

    // 3. Resume with the same runId -> skips earlier checkpoints & imports remaining data
    const resumedReport = await importSnapshotToPostgres(snapshot, pool, {
      runId: 'run_resume_1',
      batchSize: 1,
      nowMs,
    });
    assert.equal(resumedReport.resumedFromCheckpoint, true);
    assert.ok(resumedReport.skippedCheckpointBatches > 0);
    assert.equal(resumedReport.insertedCounts.tasks, 2);
    assert.equal(resumedReport.conflicts.length, 0);
    assert.equal(pool.tables.sessions.size, 1, 'Expired session must remain excluded');

    // 4. Re-running with a new runId detects identical duplicates without failing or duplicating
    const idempotentReport = await importSnapshotToPostgres(snapshot, pool, {
      runId: 'run_idempotent_2',
      batchSize: 50,
      nowMs,
    });
    assert.equal(idempotentReport.insertedCounts.tasks, 0);
    assert.equal(idempotentReport.identicalDuplicateCounts.tasks, 2);
    assert.equal(idempotentReport.identicalDuplicateCounts.users, 2);

    // 5. Verify integrity report passes across all 12 tables with 0 field mismatches
    const verification = await verifyMigrationIntegrity(snapshot, pool, { nowMs });
    assert.equal(verification.passed, true, verification.summary);
    assert.equal(verification.tableComparisons.length, 12);
    assert.equal(verification.fieldMismatches.length, 0);

    // 6. Verify conflict detection when an existing PG row has different content
    const modifiedSnapshot = structuredClone(snapshot);
    modifiedSnapshot.collections.tasks[0].data.title = 'Conflicting Title Edit';
    const dryConflict = await importSnapshotToPostgres(modifiedSnapshot, pool, {
      dryRun: true,
      batchSize: 50,
      nowMs,
    });
    assert.equal(dryConflict.conflicts.length, 1);
    assert.equal(dryConflict.conflicts[0].table, 'tasks');
    assert.equal(dryConflict.conflicts[0].id, 'task_1');

    await assert.rejects(
      () => importSnapshotToPostgres(modifiedSnapshot, pool, { runId: 'run_conflict_3', batchSize: 50, nowMs }),
      /Conflict detected/
    );

    // 7. Verify integrity check detects tampered bcrypt hash or task mismatch
    const mgrSecret = pool.tables.user_secrets.get('usr_mgr')!;
    mgrSecret.password_hash = '$2a$10$tamperedhashvalue0000000000000000000000000000000000';
    const tamperedVerification = await verifyMigrationIntegrity(snapshot, pool, { nowMs });
    assert.equal(tamperedVerification.passed, false);
    assert.ok(tamperedVerification.fieldMismatches.some((m) => m.table === 'userSecrets' && m.field === 'passwordHash'));
  });
});

describe('Temporary Admin-Authenticated Neon Connectivity Diagnostic Endpoint', () => {
  let server: http.Server;
  let baseUrl = '';
  let managerCookie = '';
  let employeeCookie = '';

  async function requestDiag(cookie?: string): Promise<{ status: number; json: any; cacheControl: string | null }> {
    const headers: Record<string, string> = { 'X-Requested-With': 'WorkHub' };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${baseUrl}/api/admin/neon-connectivity`, { headers });
    const json = await res.json();
    return { status: res.status, json, cacheControl: res.headers.get('cache-control') };
  }

  before(async () => {
    // Keep production-equivalent Firestore driver active (NOT postgres)
    setStoreDriverForTests(createInMemoryFirestoreDriver());
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const setupRes = await fetch(`${baseUrl}/api/auth/setup-manager`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'WorkHub' },
      body: JSON.stringify({
        fullName: 'Diag Manager',
        username: 'diag.mgr',
        password: 'ManagerStrongPass!1',
        workspaceName: 'Accounts WorkHub Prod',
      }),
    });
    assert.equal(setupRes.status, 201);
    managerCookie = setupRes.headers.get('set-cookie')!.split(';')[0];

    const empCreate = await fetch(`${baseUrl}/api/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'WorkHub',
        Cookie: managerCookie,
      },
      body: JSON.stringify({
        fullName: 'Diag Employee',
        username: 'diag.emp',
        password: 'EmpStrongPass!1',
        departmentId: 'dept_accounts',
        role: 'TEAM_MEMBER',
        isActive: true,
      }),
    });
    assert.equal(empCreate.status, 201);

    const empLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'WorkHub' },
      body: JSON.stringify({ username: 'diag.emp', password: 'EmpStrongPass!1' }),
    });
    assert.equal(empLogin.status, 200);
    employeeCookie = empLogin.headers.get('set-cookie')!.split(';')[0];
  });

  after(async () => {
    setNeonDiagnosticPoolForTests(null);
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    setStoreDriverForTests(null);
  });

  it('blocks unauthenticated callers (401) and non-manager employees (403)', async () => {
    const noAuth = await requestDiag();
    assert.equal(noAuth.status, 401);

    const forged = await requestDiag('workhub_session=forged.token.value');
    assert.equal(forged.status, 401);

    const employee = await requestDiag(employeeCookie);
    assert.equal(employee.status, 403);
  });

  it('succeeds for authenticated manager using read-only SELECT 1 & metadata queries while keeping Firestore active', async () => {
    const executedSql: string[] = [];
    let releasedCount = 0;

    const readOnlyPool: PgPoolLike = {
      async query<R = Record<string, unknown>>(): Promise<PgQueryResult<R>> {
        throw new Error('Diagnostic must acquire a pooled client via pool.connect()');
      },
      async connect(): Promise<PgPoolClient> {
        return {
          async query<R = Record<string, unknown>>(sql: string): Promise<PgQueryResult<R>> {
            executedSql.push(sql.trim());
            if (sql.includes('SELECT 1')) {
              return { rows: [{ select_one: 1 } as unknown as R], rowCount: 1 };
            }
            if (sql.includes('current_database()')) {
              return {
                rows: [
                  {
                    database_name: 'workhub',
                    server_version: 'PostgreSQL 16.6 on x86_64-pc-linux-gnu',
                  } as unknown as R,
                ],
                rowCount: 1,
              };
            }
            throw new Error(`Unexpected SQL statement during diagnostic: ${sql}`);
          },
          release() {
            releasedCount += 1;
          },
        };
      },
      async end() {},
    };

    setNeonDiagnosticPoolForTests(readOnlyPool);
    const res = await requestDiag(managerCookie);
    setNeonDiagnosticPoolForTests(null);

    assert.equal(res.status, 200);
    assert.equal(res.cacheControl, 'no-store');
    assert.equal(res.json.status, 'connected');
    assert.equal(res.json.ok, true);
    assert.equal(res.json.temporaryEndpoint, true);
    assert.equal(res.json.activeProductionBackend, 'test-memory');
    assert.equal(res.json.pooledConnectionAcquired, true);
    assert.equal(res.json.selectOneOk, true);
    assert.equal(res.json.databaseName, 'workhub');
    assert.equal(res.json.serverVersion, 'PostgreSQL 16.6 on x86_64-pc-linux-gnu');
    assert.equal(releasedCount, 1);

    // Strictly read-only SQL verification
    assert.deepEqual(executedSql, [
      'SELECT 1 AS select_one',
      'SELECT current_database() AS database_name, version() AS server_version',
    ]);
  });

  it('reports connection failure (503) safely when DATABASE_URL is missing or pool fails without leaking credentials', async () => {
    const prevUrl = process.env.DATABASE_URL;
    try {
      // Case 1: Missing DATABASE_URL
      delete process.env.DATABASE_URL;
      setNeonDiagnosticPoolForTests(null);
      const missingRes = await requestDiag(managerCookie);
      assert.equal(missingRes.status, 503);
      assert.equal(missingRes.json.status, 'failed');
      assert.equal(missingRes.json.ok, false);
      assert.equal(missingRes.json.pooledConnectionAcquired, false);
      assert.equal(missingRes.json.selectOneOk, false);
      assert.equal(missingRes.json.databaseName, null);
      assert.equal(missingRes.json.serverVersion, null);
      assert.equal(missingRes.json.activeProductionBackend, 'test-memory');
      assert.match(missingRes.json.error, /Missing DATABASE_URL/i);

      // Case 2: Auth failure containing URI credentials must be scrubbed from HTTP response
      setNeonDiagnosticPoolForTests({
        async query() {
          throw new Error('unused');
        },
        async connect() {
          const err = new Error(
            'password authentication failed for user "neondb_owner" at postgresql://neondb_owner:TopSecret99@ep-secret-host.neon.tech/workhub'
          );
          (err as { code?: string }).code = '28P01';
          throw err;
        },
        async end() {},
      });
      const authFailRes = await requestDiag(managerCookie);
      assert.equal(authFailRes.status, 503);
      assert.equal(authFailRes.json.ok, false);
      assert.equal(authFailRes.json.pooledConnectionAcquired, false);
      const serialized = JSON.stringify(authFailRes.json);
      assert.ok(!serialized.includes('TopSecret99'), 'Response must never expose passwords');
      assert.ok(!serialized.includes('neondb_owner'), 'Response must never expose database usernames');
      assert.ok(!serialized.includes('ep-secret-host'), 'Response must never expose endpoint hostnames');
      assert.ok(!serialized.includes('postgresql://'), 'Response must never expose connection URIs');

      // Case 3: Pooled client acquired, query throws -> client is still released cleanly
      let releasedOnFailure = 0;
      setNeonDiagnosticPoolForTests({
        async query() {
          throw new Error('unused');
        },
        async connect() {
          return {
            async query() {
              throw new Error('ECONNRESET while executing SELECT 1');
            },
            release() {
              releasedOnFailure += 1;
            },
          };
        },
        async end() {},
      });
      const queryFailRes = await requestDiag(managerCookie);
      assert.equal(queryFailRes.status, 503);
      assert.equal(queryFailRes.json.ok, false);
      assert.equal(queryFailRes.json.pooledConnectionAcquired, true);
      assert.equal(queryFailRes.json.selectOneOk, false);
      assert.equal(releasedOnFailure, 1);
    } finally {
      setNeonDiagnosticPoolForTests(null);
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;
    }
  });
});

describe('Fresh Neon Database Schema, Idempotent Manager Bootstrap & Netlify Handler', () => {
  it('initializes empty schema once safely without deleting records on subsequent runs', async () => {
    const freshPool = createStatefulPgPoolHarness();
    const first = await ensureFreshPostgresSchema(freshPool);
    assert.equal(first.initializedNow, true);
    assert.equal(first.databaseName, 'workhub');
    assert.ok(freshPool.appliedDdlStatements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS settings')));
    assert.ok(freshPool.appliedDdlStatements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS notifications')));

    // Insert a sample row to verify idempotent second check never drops or deletes records
    freshPool.tables.departments.set('dept_custom', {
      department_id: 'dept_custom',
      workspace_id: 'workhub_default',
      name: 'Treasury',
      is_active: true,
      created_at: '2026-12-18T00:00:00.000Z',
    });

    const ddlCountBefore = freshPool.appliedDdlStatements.length;
    const second = await ensureFreshPostgresSchema(freshPool);
    assert.equal(second.initializedNow, false);
    assert.equal(freshPool.appliedDdlStatements.length, ddlCountBefore);
    assert.ok(freshPool.tables.departments.has('dept_custom'));
  });

  it('creates one bcrypt-hashed initial manager concurrently, rejects partial credentials, and never overwrites', async () => {
    const freshPool = createStatefulPgPoolHarness();
    await applyPostgresSchema(freshPool);
    const pgDriver = createPostgresDriver({ pool: freshPool, databaseName: 'workhub' });
    setStoreDriverForTests(pgDriver);

    const prevName = process.env.BOOTSTRAP_MANAGER_NAME;
    const prevUser = process.env.BOOTSTRAP_MANAGER_USERNAME;
    const prevPass = process.env.BOOTSTRAP_MANAGER_PASSWORD;

    try {
      // Partial configuration is rejected clearly without leaking values
      process.env.BOOTSTRAP_MANAGER_USERNAME = 'partial.mgr';
      delete process.env.BOOTSTRAP_MANAGER_PASSWORD;
      await assert.rejects(() => ensureBootstrapManagerFromEnv(), DatabaseConfigurationError);

      process.env.BOOTSTRAP_MANAGER_NAME = 'Chief Accounts Officer';
      process.env.BOOTSTRAP_MANAGER_USERNAME = 'chief.accounts';
      process.env.BOOTSTRAP_MANAGER_PASSWORD = 'FreshNeonPass!2026';

      // Parallel bootstrap invocations must only produce 1 manager
      await Promise.all([ensureBootstrapManagerFromEnv(), ensureBootstrapManagerFromEnv()]);
      assert.equal(freshPool.tables.users.size, 1);
      assert.equal(freshPool.tables.user_secrets.size, 1);

      const createdMgr = Array.from(freshPool.tables.users.values())[0];
      assert.equal(createdMgr.role, 'MANAGER');
      assert.equal(createdMgr.username, 'chief.accounts');
      const secret = freshPool.tables.user_secrets.get(String(createdMgr.user_id));
      assert.ok(secret);
      assert.notEqual(secret.password_hash, 'FreshNeonPass!2026');
      assert.ok(String(secret.password_hash).startsWith('$2'));

      // Changing bootstrap env vars later must NEVER overwrite existing manager
      process.env.BOOTSTRAP_MANAGER_USERNAME = 'other.mgr';
      process.env.BOOTSTRAP_MANAGER_PASSWORD = 'OtherStrongPass!2026';
      await ensureBootstrapManagerFromEnv();
      assert.equal(freshPool.tables.users.size, 1);
      const afterMgr = Array.from(freshPool.tables.users.values())[0];
      assert.equal(afterMgr.username, 'chief.accounts');
    } finally {
      setStoreDriverForTests(null);
      if (prevName === undefined) delete process.env.BOOTSTRAP_MANAGER_NAME;
      else process.env.BOOTSTRAP_MANAGER_NAME = prevName;
      if (prevUser === undefined) delete process.env.BOOTSTRAP_MANAGER_USERNAME;
      else process.env.BOOTSTRAP_MANAGER_USERNAME = prevUser;
      if (prevPass === undefined) delete process.env.BOOTSTRAP_MANAGER_PASSWORD;
      else process.env.BOOTSTRAP_MANAGER_PASSWORD = prevPass;
    }
  });

  it('boots Netlify Function cold start on empty Neon DB, exposes /api/health, logs in, and reports 503 when unconfigured', async () => {
    const freshPool = createStatefulPgPoolHarness();
    const prevName = process.env.BOOTSTRAP_MANAGER_NAME;
    const prevUser = process.env.BOOTSTRAP_MANAGER_USERNAME;
    const prevPass = process.env.BOOTSTRAP_MANAGER_PASSWORD;
    const prevUrl = process.env.DATABASE_URL;
    const prevBackend = process.env.DB_BACKEND;

    try {
      process.env.DB_BACKEND = 'postgres';
      process.env.DATABASE_URL = 'postgresql://workhub:test@localhost/workhub?sslmode=require';
      process.env.BOOTSTRAP_MANAGER_NAME = 'WorkHub Admin';
      process.env.BOOTSTRAP_MANAGER_USERNAME = 'admin.workhub';
      process.env.BOOTSTRAP_MANAGER_PASSWORD = 'AdminNeonPass!2026';

      setPostgresPoolForTests(freshPool);
      setStoreDriverForTests(createPostgresDriver());
      resetNetlifyInitForTests();

      // 1. Cold start via Netlify /api/health initializes all 12 tables and manager
      const healthRes = (await netlifyHandler(
        {
          httpMethod: 'GET',
          path: '/.netlify/functions/api/health',
          headers: {},
          queryStringParameters: {},
        },
        {}
      )) as { statusCode: number; body: string };

      assert.equal(healthRes.statusCode, 200);
      const healthBody = JSON.parse(healthRes.body);
      assert.equal(healthBody.status, 'ok');
      assert.equal(healthBody.activeBackend, 'postgres');
      assert.equal(healthBody.database.ok, true);
      assert.equal(healthBody.database.available, true);
      assert.equal(healthBody.database.connected, true);
      assert.equal(healthBody.database.backend, 'postgres');
      assert.equal(healthBody.database.databaseName, 'workhub');
      assert.ok(healthBody.checkedAt);
      assert.equal(freshPool.tables.users.size, 1);

      // 2. Public manager setup is blocked (403) because env bootstrap already created the manager
      const blockedRes = (await netlifyHandler(
        {
          httpMethod: 'POST',
          path: '/api/auth/setup-manager',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'WorkHub' },
          body: JSON.stringify({
            fullName: 'Intruder',
            username: 'intruder',
            password: 'IntruderPass!123',
          }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(blockedRes.statusCode, 403);

      // 3. Manager logs in with custom username/password -> 200 & valid session cookie
      const loginRes = (await netlifyHandler(
        {
          httpMethod: 'POST',
          path: '/api/auth/login',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'WorkHub' },
          body: JSON.stringify({
            username: 'admin.workhub',
            password: 'AdminNeonPass!2026',
          }),
        },
        {}
      )) as { statusCode: number; headers?: Record<string, unknown>; multiValueHeaders?: Record<string, string[]>; body: string };
      assert.equal(loginRes.statusCode, 200);
      const loginJson = JSON.parse(loginRes.body);
      assert.equal(loginJson.user.role, 'MANAGER');
      assert.ok(loginJson.token);
      const mgrAuthHeader = `Bearer ${loginJson.token}`;

      // 3b. Manager creates employee + employee logs in + task create, update, completion via Netlify handler
      const empCreateRes = (await netlifyHandler(
        {
          httpMethod: 'POST',
          path: '/api/employees',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'WorkHub',
            authorization: mgrAuthHeader,
          },
          body: JSON.stringify({
            fullName: 'Neha Sharma',
            username: 'neha.acct',
            password: 'EmployeePass!2026',
            departmentId: 'dept_accounts',
            role: 'TEAM_MEMBER',
            isActive: true,
          }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(empCreateRes.statusCode, 201);
      const createdEmp = JSON.parse(empCreateRes.body).employee;

      const empLoginRes = (await netlifyHandler(
        {
          httpMethod: 'POST',
          path: '/api/auth/login',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'WorkHub' },
          body: JSON.stringify({
            username: 'neha.acct',
            password: 'EmployeePass!2026',
          }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(empLoginRes.statusCode, 200);
      const empToken = JSON.parse(empLoginRes.body).token;
      const empAuthHeader = `Bearer ${empToken}`;

      const todayStr = getTodayInTimezone('Asia/Kolkata');
      const taskCreateRes = (await netlifyHandler(
        {
          httpMethod: 'POST',
          path: '/api/tasks',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'WorkHub',
            authorization: mgrAuthHeader,
          },
          body: JSON.stringify({
            title: 'Verify GST Input Credit',
            description: 'Reconcile GSTR-2B register',
            assignedTo: createdEmp.userId,
            categoryId: 'cat_reconciliation',
            priority: 'HIGH',
            taskType: 'ONE_TIME',
            startDate: todayStr,
            dueDate: todayStr,
          }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(taskCreateRes.statusCode, 201);
      const createdTask = JSON.parse(taskCreateRes.body).task;

      const taskProgressRes = (await netlifyHandler(
        {
          httpMethod: 'PATCH',
          path: `/api/tasks/${createdTask.taskId}`,
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'WorkHub',
            authorization: empAuthHeader,
          },
          body: JSON.stringify({ status: 'IN_PROGRESS' }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(taskProgressRes.statusCode, 200);
      assert.equal(JSON.parse(taskProgressRes.body).task.status, 'IN_PROGRESS');

      const taskCompleteRes = (await netlifyHandler(
        {
          httpMethod: 'PATCH',
          path: `/api/tasks/${createdTask.taskId}`,
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'WorkHub',
            authorization: empAuthHeader,
          },
          body: JSON.stringify({ status: 'COMPLETED' }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(taskCompleteRes.statusCode, 200);
      assert.equal(JSON.parse(taskCompleteRes.body).task.status, 'COMPLETED');

      // 3b. Backup & Restore lifecycle directly on Neon PostgreSQL driver via Netlify handler
      const pgExportRes = (await netlifyHandler(
        {
          httpMethod: 'GET',
          path: '/api/backup/export',
          headers: { authorization: mgrAuthHeader },
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(pgExportRes.statusCode, 200);
      const pgBackup = JSON.parse(pgExportRes.body);
      assert.equal(pgBackup.backupVersion, '1.0');
      assert.equal(pgBackup.data.tasks.length, 1);

      const pgPreviewRes = (await netlifyHandler(
        {
          httpMethod: 'POST',
          path: '/api/backup/preview',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'WorkHub',
            authorization: mgrAuthHeader,
          },
          body: JSON.stringify({ filename: 'pg-snap.json', backup: pgBackup }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(pgPreviewRes.statusCode, 200);
      assert.equal(JSON.parse(pgPreviewRes.body).valid, true);

      const pgReplaceRes = (await netlifyHandler(
        {
          httpMethod: 'POST',
          path: '/api/backup/restore',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'WorkHub',
            authorization: mgrAuthHeader,
          },
          body: JSON.stringify({
            filename: 'pg-snap.json',
            backup: pgBackup,
            mode: 'REPLACE',
            confirm: true,
            confirmReplace: true,
          }),
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(pgReplaceRes.statusCode, 200);
      const pgReplaceJson = JSON.parse(pgReplaceRes.body);
      assert.equal(pgReplaceJson.success, true);
      assert.ok(pgReplaceJson.safetyBackup.safetyBackupId);

      const pgHistoryRes = (await netlifyHandler(
        {
          httpMethod: 'GET',
          path: '/api/backup/history',
          headers: { authorization: mgrAuthHeader },
        },
        {}
      )) as { statusCode: number; body: string };
      assert.equal(pgHistoryRes.statusCode, 200);
      const pgHistJson = JSON.parse(pgHistoryRes.body);
      assert.ok(pgHistJson.lastBackupDate);
      assert.ok(pgHistJson.lastRestoreDate);
      assert.ok(pgHistJson.history.some((h: { operationType: string }) => h.operationType === 'RESTORE_REPLACE'));

      // 4. Cold start fails cleanly with 503 JSON + CORS headers when DATABASE_URL is missing,
      // and OPTIONS preflight always succeeds (204) without triggering browser Failed-to-fetch errors.
      setPostgresPoolForTests(null);
      delete process.env.DATABASE_URL;
      resetNetlifyInitForTests();
      setStoreDriverForTests(createPostgresDriver());

      const preflightRes = (await netlifyHandler(
        {
          httpMethod: 'OPTIONS',
          path: '/api/auth/bootstrap-status',
          headers: {
            origin: 'https://deploy-preview-1--accountsworkhub.netlify.app',
          },
          queryStringParameters: {},
        },
        {}
      )) as { statusCode: number; headers?: Record<string, string>; body: string };
      assert.equal(preflightRes.statusCode, 204);
      assert.equal(
        preflightRes.headers?.['Access-Control-Allow-Origin'],
        'https://deploy-preview-1--accountsworkhub.netlify.app'
      );

      const missingDbRes = (await netlifyHandler(
        {
          httpMethod: 'GET',
          path: '/api/health',
          headers: {
            origin: 'https://deploy-preview-1--accountsworkhub.netlify.app',
          },
          queryStringParameters: {},
        },
        {}
      )) as { statusCode: number; headers?: Record<string, string>; body: string };
      assert.equal(missingDbRes.statusCode, 503);
      assert.equal(
        missingDbRes.headers?.['Access-Control-Allow-Origin'],
        'https://deploy-preview-1--accountsworkhub.netlify.app'
      );
      const missingJson = JSON.parse(missingDbRes.body);
      assert.equal(missingJson.status, 'degraded');
      assert.equal(missingJson.activeBackend, 'postgres');
      assert.equal(missingJson.database.ok, false);
      assert.equal(missingJson.code, 'DatabaseConfigurationError');
    } finally {
      setPostgresPoolForTests(null);
      resetNetlifyInitForTests();
      setStoreDriverForTests(null);
      if (prevName === undefined) delete process.env.BOOTSTRAP_MANAGER_NAME;
      else process.env.BOOTSTRAP_MANAGER_NAME = prevName;
      if (prevUser === undefined) delete process.env.BOOTSTRAP_MANAGER_USERNAME;
      else process.env.BOOTSTRAP_MANAGER_USERNAME = prevUser;
      if (prevPass === undefined) delete process.env.BOOTSTRAP_MANAGER_PASSWORD;
      else process.env.BOOTSTRAP_MANAGER_PASSWORD = prevPass;
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;
      if (prevBackend === undefined) delete process.env.DB_BACKEND;
      else process.env.DB_BACKEND = prevBackend;
    }
  });
});


