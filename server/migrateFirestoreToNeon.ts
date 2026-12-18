import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_WORKSPACE_ID, DatabaseConfigurationError } from './errors.ts';
import { getAdminFirestore, resolveFirebaseConfig } from './firebaseAdmin.ts';
import {
  type PgPoolLike,
  type PgQueryable,
  closeNeonPoolForTests,
  createPostgresDriver,
  getNeonPool,
  upsertDocumentWithClient,
} from './postgres.ts';
import {
  ALL_COLLECTIONS,
  type CollectionName,
  type SessionRecord,
  type StoredDoc,
  createDefaultSettings,
} from './store.ts';
import { stripUndefined } from './storeCore.ts';

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === 8 || code === 'RESOURCE_EXHAUSTED') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg);
}

export type MigrationTableKey = CollectionName | 'sessions';

export const MIGRATION_IMPORT_ORDER: MigrationTableKey[] = [
  'settings',
  'departments',
  'categories',
  'users',
  'userSecrets',
  'sessions',
  'recurringRules',
  'tasks',
  'taskInstances',
  'taskComments',
  'activityLogs',
  'notifications',
];

const PG_TABLE_INFO: Record<MigrationTableKey, { table: string; pkColumn: string }> = {
  settings: { table: 'settings', pkColumn: 'workspace_id' },
  departments: { table: 'departments', pkColumn: 'department_id' },
  categories: { table: 'categories', pkColumn: 'category_id' },
  users: { table: 'users', pkColumn: 'user_id' },
  userSecrets: { table: 'user_secrets', pkColumn: 'user_id' },
  sessions: { table: 'sessions', pkColumn: 'session_id' },
  recurringRules: { table: 'recurring_rules', pkColumn: 'rule_id' },
  tasks: { table: 'tasks', pkColumn: 'task_id' },
  taskInstances: { table: 'task_instances', pkColumn: 'instance_id' },
  taskComments: { table: 'task_comments', pkColumn: 'comment_id' },
  activityLogs: { table: 'activity_logs', pkColumn: 'log_id' },
  notifications: { table: 'notifications', pkColumn: 'notification_id' },
};

export interface FirestoreExportSnapshot {
  exportedAt: string;
  workspaceId: string;
  sourceProjectId: string;
  sourceDatabaseId: string;
  checksumSha256: string;
  counts: Record<MigrationTableKey, number>;
  collections: Record<MigrationTableKey, StoredDoc[]>;
}

export interface ValidationIssue {
  table: MigrationTableKey;
  id: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface MigrationValidationResult {
  valid: boolean;
  workspaceId: string;
  counts: Record<MigrationTableKey, number>;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface ConflictRecord {
  table: MigrationTableKey;
  id: string;
  reason: string;
}

export interface ImportReport {
  runId: string;
  workspaceId: string;
  dryRun: boolean;
  resumedFromCheckpoint: boolean;
  insertedCounts: Record<MigrationTableKey, number>;
  identicalDuplicateCounts: Record<MigrationTableKey, number>;
  skippedExpiredSessions: number;
  skippedCheckpointBatches: number;
  conflicts: ConflictRecord[];
  completedTables: MigrationTableKey[];
}

export interface TableCountComparison {
  table: MigrationTableKey;
  pgTable: string;
  expectedCount: number;
  actualCount: number;
  matches: boolean;
}

export interface MigrationVerificationReport {
  verifiedAt: string;
  workspaceId: string;
  passed: boolean;
  tableComparisons: TableCountComparison[];
  fieldMismatches: Array<{ table: MigrationTableKey; id: string; field: string; reason: string }>;
  summary: string;
}

export interface FirestoreCollectionReader {
  projectId: string;
  databaseId: string;
  listCollection(collection: MigrationTableKey, workspaceId: string): Promise<StoredDoc[]>;
}

function emptyCounts(): Record<MigrationTableKey, number> {
  return {
    settings: 0,
    departments: 0,
    categories: 0,
    users: 0,
    userSecrets: 0,
    sessions: 0,
    recurringRules: 0,
    tasks: 0,
    taskInstances: 0,
    taskComments: 0,
    activityLogs: 0,
    notifications: 0,
  };
}

function createAdminSnapshotReader(): FirestoreCollectionReader {
  const cfg = resolveFirebaseConfig();
  const db = getAdminFirestore();

  return {
    projectId: cfg.projectId,
    databaseId: cfg.databaseId,
    async listCollection(collection: MigrationTableKey, workspaceId: string): Promise<StoredDoc[]> {
      const results: StoredDoc[] = [];
      let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
      const pageSize = 500;

      while (true) {
        let q: FirebaseFirestore.Query = db
          .collection(collection)
          .where('workspaceId', '==', workspaceId)
          .limit(pageSize);
        if (lastDoc) {
          q = q.startAfter(lastDoc);
        }
        const snap = await q.get();
        if (snap.empty) break;
        for (const doc of snap.docs) {
          results.push({ id: doc.id, data: doc.data() });
        }
        if (snap.size < pageSize) break;
        lastDoc = snap.docs[snap.docs.length - 1];
      }
      return results;
    },
  };
}

/**
 * Step 1: Strictly read-only export of all Firestore collections + active sessions.
 * Never modifies or deletes any Firestore records.
 */
export async function exportFirestoreSnapshot(options?: {
  workspaceId?: string;
  reader?: FirestoreCollectionReader;
  outputFile?: string;
}): Promise<FirestoreExportSnapshot> {
  const workspaceId = options?.workspaceId || DEFAULT_WORKSPACE_ID;
  const reader = options?.reader ?? createAdminSnapshotReader();

  const collections = {} as Record<MigrationTableKey, StoredDoc[]>;
  const counts = emptyCounts();

  try {
    for (const table of MIGRATION_IMPORT_ORDER) {
      const docs = await reader.listCollection(table, workspaceId);
      collections[table] = docs.map((d) => ({
        id: d.id,
        data: stripUndefined({ ...d.data, workspaceId }),
      }));
      counts[table] = docs.length;
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new Error(
        'Firestore export blocked by daily free-tier quota (8 RESOURCE_EXHAUSTED). Wait until quota resets at midnight Pacific and re-run export; no data was modified.'
      );
    }
    throw err;
  }

  const canonical = JSON.stringify({ workspaceId, counts, collections });
  const checksumSha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');

  const snapshot: FirestoreExportSnapshot = {
    exportedAt: new Date().toISOString(),
    workspaceId,
    sourceProjectId: reader.projectId,
    sourceDatabaseId: reader.databaseId,
    checksumSha256,
    counts,
    collections,
  };

  if (options?.outputFile) {
    const resolvedOut = path.resolve(process.cwd(), options.outputFile);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, JSON.stringify(snapshot, null, 2), 'utf8');
  }

  return snapshot;
}

/**
 * Step 2: Dry-run relational & constraint validator before PostgreSQL import.
 */
export function validateSnapshotForPostgres(snapshot: FirestoreExportSnapshot): MigrationValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const c = snapshot.collections;

  const idSet = (key: MigrationTableKey) => new Set(c[key].map((d) => d.id));
  const deptIds = idSet('departments');
  const catIds = idSet('categories');
  const userIds = idSet('users');
  const ruleIds = idSet('recurringRules');
  const taskIds = idSet('tasks');
  const instIds = idSet('taskInstances');

  // Check duplicate PKs in snapshot
  for (const table of MIGRATION_IMPORT_ORDER) {
    const seen = new Set<string>();
    for (const doc of c[table]) {
      if (seen.has(doc.id)) {
        errors.push({
          table,
          id: doc.id,
          severity: 'error',
          code: 'DUPLICATE_ID',
          message: `Duplicate primary key "${doc.id}" in "${table}".`,
        });
      }
      seen.add(doc.id);
    }
  }

  if (c.settings.length === 0) {
    warnings.push({
      table: 'settings',
      id: snapshot.workspaceId,
      severity: 'warning',
      code: 'MISSING_SETTINGS_DEFAULT',
      message: 'No settings document found; default workspace settings row will be inserted to satisfy FKs.',
    });
  }

  // Unique usernames check
  const usernames = new Map<string, string>();
  for (const u of c.users) {
    const uname = String(u.data.username ?? '').trim().toLowerCase();
    if (!uname) {
      errors.push({
        table: 'users',
        id: u.id,
        severity: 'error',
        code: 'MISSING_USERNAME',
        message: `User "${u.id}" is missing username.`,
      });
    } else if (usernames.has(uname)) {
      errors.push({
        table: 'users',
        id: u.id,
        severity: 'error',
        code: 'DUPLICATE_USERNAME',
        message: `Duplicate username "${uname}" on "${u.id}" and "${usernames.get(uname)}".`,
      });
    } else {
      usernames.set(uname, u.id);
    }

    const deptId = String(u.data.departmentId ?? '');
    if (!deptIds.has(deptId)) {
      errors.push({
        table: 'users',
        id: u.id,
        severity: 'error',
        code: 'ORPHAN_DEPARTMENT_REF',
        message: `User "${u.id}" references missing department "${deptId}".`,
      });
    }
  }

  for (const s of c.userSecrets) {
    const uid = String(s.data.userId ?? s.id);
    if (!userIds.has(uid)) {
      errors.push({
        table: 'userSecrets',
        id: s.id,
        severity: 'error',
        code: 'ORPHAN_USER_SECRET',
        message: `userSecret "${s.id}" references missing user "${uid}".`,
      });
    }
    if (!String(s.data.passwordHash ?? '').startsWith('$2')) {
      warnings.push({
        table: 'userSecrets',
        id: s.id,
        severity: 'warning',
        code: 'NON_BCRYPT_HASH',
        message: `userSecret "${s.id}" does not have a standard bcrypt prefix.`,
      });
    }
  }

  for (const r of c.recurringRules) {
    if (!userIds.has(String(r.data.assignedTo ?? ''))) {
      errors.push({
        table: 'recurringRules',
        id: r.id,
        severity: 'error',
        code: 'ORPHAN_ASSIGNEE',
        message: `Recurring rule "${r.id}" references missing assignedTo "${r.data.assignedTo}".`,
      });
    }
    if (!userIds.has(String(r.data.createdBy ?? ''))) {
      errors.push({
        table: 'recurringRules',
        id: r.id,
        severity: 'error',
        code: 'ORPHAN_CREATOR',
        message: `Recurring rule "${r.id}" references missing createdBy "${r.data.createdBy}".`,
      });
    }
    if (!catIds.has(String(r.data.categoryId ?? ''))) {
      errors.push({
        table: 'recurringRules',
        id: r.id,
        severity: 'error',
        code: 'ORPHAN_CATEGORY',
        message: `Recurring rule "${r.id}" references missing categoryId "${r.data.categoryId}".`,
      });
    }
    if (r.data.endDate && String(r.data.endDate) < String(r.data.startDate)) {
      errors.push({
        table: 'recurringRules',
        id: r.id,
        severity: 'error',
        code: 'INVALID_DATE_RANGE',
        message: `Recurring rule "${r.id}" has endDate (${r.data.endDate}) < startDate (${r.data.startDate}).`,
      });
    }
  }

  for (const t of c.tasks) {
    if (!userIds.has(String(t.data.assignedTo ?? ''))) {
      errors.push({
        table: 'tasks',
        id: t.id,
        severity: 'error',
        code: 'ORPHAN_ASSIGNEE',
        message: `Task "${t.id}" references missing assignedTo "${t.data.assignedTo}".`,
      });
    }
    if (!userIds.has(String(t.data.createdBy ?? ''))) {
      errors.push({
        table: 'tasks',
        id: t.id,
        severity: 'error',
        code: 'ORPHAN_CREATOR',
        message: `Task "${t.id}" references missing createdBy "${t.data.createdBy}".`,
      });
    }
    if (!catIds.has(String(t.data.categoryId ?? ''))) {
      errors.push({
        table: 'tasks',
        id: t.id,
        severity: 'error',
        code: 'ORPHAN_CATEGORY',
        message: `Task "${t.id}" references missing categoryId "${t.data.categoryId}".`,
      });
    }
    if (t.data.recurringRuleId && !ruleIds.has(String(t.data.recurringRuleId))) {
      warnings.push({
        table: 'tasks',
        id: t.id,
        severity: 'warning',
        code: 'MISSING_RULE_REF',
        message: `Task "${t.id}" references missing recurringRuleId "${t.data.recurringRuleId}".`,
      });
    }
  }

  const ruleDatePairs = new Set<string>();
  for (const inst of c.taskInstances) {
    if (!ruleIds.has(String(inst.data.recurringRuleId ?? ''))) {
      errors.push({
        table: 'taskInstances',
        id: inst.id,
        severity: 'error',
        code: 'ORPHAN_RULE',
        message: `TaskInstance "${inst.id}" references missing rule "${inst.data.recurringRuleId}".`,
      });
    }
    if (!taskIds.has(String(inst.data.taskId ?? ''))) {
      errors.push({
        table: 'taskInstances',
        id: inst.id,
        severity: 'error',
        code: 'ORPHAN_TASK',
        message: `TaskInstance "${inst.id}" references missing task "${inst.data.taskId}".`,
      });
    }
    const pairKey = `${inst.data.recurringRuleId}::${inst.data.scheduledDate}`;
    if (ruleDatePairs.has(pairKey)) {
      errors.push({
        table: 'taskInstances',
        id: inst.id,
        severity: 'error',
        code: 'DUPLICATE_RULE_SCHEDULE_DATE',
        message: `Duplicate taskInstance for (rule, scheduledDate) = (${pairKey}).`,
      });
    }
    ruleDatePairs.add(pairKey);
  }

  for (const cm of c.taskComments) {
    if (!taskIds.has(String(cm.data.taskId ?? ''))) {
      errors.push({
        table: 'taskComments',
        id: cm.id,
        severity: 'error',
        code: 'ORPHAN_TASK_COMMENT',
        message: `Comment "${cm.id}" references missing/deleted task "${cm.data.taskId}".`,
      });
    }
    if (cm.data.instanceId && !instIds.has(String(cm.data.instanceId))) {
      warnings.push({
        table: 'taskComments',
        id: cm.id,
        severity: 'warning',
        code: 'ORPHAN_COMMENT_INSTANCE',
        message: `Comment "${cm.id}" references missing instanceId "${cm.data.instanceId}" (will import with NULL instance_id).`,
      });
    }
  }

  for (const log of c.activityLogs) {
    if (!userIds.has(String(log.data.userId ?? ''))) {
      errors.push({
        table: 'activityLogs',
        id: log.id,
        severity: 'error',
        code: 'ORPHAN_LOG_USER',
        message: `ActivityLog "${log.id}" references missing user "${log.data.userId}".`,
      });
    }
  }

  for (const notif of c.notifications) {
    if (!userIds.has(String(notif.data.userId ?? ''))) {
      errors.push({
        table: 'notifications',
        id: notif.id,
        severity: 'error',
        code: 'ORPHAN_NOTIFICATION_USER',
        message: `Notification "${notif.id}" references missing user "${notif.data.userId}".`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    workspaceId: snapshot.workspaceId,
    counts: snapshot.counts,
    errors,
    warnings,
  };
}

function splitSqlStatements(sql: string): string[] {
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
        current += ch;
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

export async function applyPostgresSchema(pool: PgPoolLike | PgQueryable, schemaPath?: string): Promise<void> {
  const resolved = schemaPath ?? path.resolve(process.cwd(), 'db', 'schema.sql');
  const ddl = fs.readFileSync(resolved, 'utf8');
  const statements = splitSqlStatements(ddl);

  if ('connect' in pool && typeof pool.connect === 'function') {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const stmt of statements) {
        await client.query(stmt);
      }
      await client.query('COMMIT');
      return;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  for (const stmt of statements) {
    await pool.query(stmt);
  }
}

async function ensureCheckpointTable(pool: PgQueryable): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS migration_checkpoints (
      run_id          VARCHAR(128) NOT NULL,
      table_name      VARCHAR(64)  NOT NULL,
      batch_index     INTEGER      NOT NULL,
      inserted_count  INTEGER      NOT NULL DEFAULT 0,
      duplicate_count INTEGER      NOT NULL DEFAULT 0,
      completed_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      PRIMARY KEY (run_id, table_name, batch_index)
    )
  `);
}

function normalizeForComparison(
  table: MigrationTableKey,
  doc: Record<string, unknown>
): Record<string, unknown> {
  switch (table) {
    case 'settings':
      return {
        workspaceName: String(doc.workspaceName ?? ''),
        timezone: String(doc.timezone ?? ''),
        defaultTheme: String(doc.defaultTheme ?? 'light'),
        autoRolloverEnabled: Boolean(doc.autoRolloverEnabled ?? true),
      };
    case 'departments':
      return {
        name: String(doc.name ?? ''),
        isActive: Boolean(doc.isActive ?? true),
      };
    case 'categories':
      return {
        name: String(doc.name ?? ''),
        color: String(doc.color ?? '#6652ED'),
        isActive: Boolean(doc.isActive ?? true),
      };
    case 'users':
      return {
        fullName: String(doc.fullName ?? ''),
        username: String(doc.username ?? '').toLowerCase(),
        role: String(doc.role ?? ''),
        departmentId: String(doc.departmentId ?? ''),
        isActive: Boolean(doc.isActive ?? true),
      };
    case 'userSecrets':
      return {
        userId: String(doc.userId ?? ''),
        passwordHash: String(doc.passwordHash ?? ''),
      };
    case 'sessions':
      return {
        userId: String(doc.userId ?? ''),
        tokenHash: String(doc.tokenHash ?? ''),
      };
    case 'recurringRules':
      return {
        title: String(doc.title ?? ''),
        description: String(doc.description ?? ''),
        assignedTo: String(doc.assignedTo ?? ''),
        frequency: String(doc.frequency ?? ''),
        weekdays: Array.isArray(doc.weekdays) ? doc.weekdays.map(Number) : [],
        monthlyDay: doc.monthlyDay ?? null,
        customIntervalDays: doc.customIntervalDays ?? null,
        startDate: String(doc.startDate ?? ''),
        endDate: doc.endDate ? String(doc.endDate) : null,
        priority: String(doc.priority ?? ''),
        categoryId: String(doc.categoryId ?? ''),
        isLocked: Boolean(doc.isLocked ?? false),
        isActive: Boolean(doc.isActive ?? true),
      };
    case 'tasks':
      return {
        title: String(doc.title ?? ''),
        description: String(doc.description ?? ''),
        assignedTo: String(doc.assignedTo ?? ''),
        categoryId: String(doc.categoryId ?? ''),
        priority: String(doc.priority ?? ''),
        status: String(doc.status ?? ''),
        isRecurring: Boolean(doc.isRecurring ?? false),
        recurringRuleId: doc.recurringRuleId ? String(doc.recurringRuleId) : null,
        frequency: String(doc.frequency ?? ''),
        startDate: String(doc.startDate ?? ''),
        dueDate: String(doc.dueDate ?? ''),
        originalDueDate: String(doc.originalDueDate ?? ''),
        carriedForwardCount: Number(doc.carriedForwardCount ?? 0),
        lastRolledOverDate: doc.lastRolledOverDate ? String(doc.lastRolledOverDate) : null,
        completedAt: doc.completedAt ? String(doc.completedAt) : null,
        completedBy: doc.completedBy ? String(doc.completedBy) : null,
        isLocked: Boolean(doc.isLocked ?? false),
      };
    case 'taskInstances':
      return {
        recurringRuleId: String(doc.recurringRuleId ?? ''),
        taskId: String(doc.taskId ?? ''),
        scheduledDate: String(doc.scheduledDate ?? ''),
        currentDueDate: String(doc.currentDueDate ?? ''),
        originalDueDate: String(doc.originalDueDate ?? ''),
        status: String(doc.status ?? ''),
        carriedForwardCount: Number(doc.carriedForwardCount ?? 0),
        lastRolledOverDate: doc.lastRolledOverDate ? String(doc.lastRolledOverDate) : null,
      };
    case 'taskComments':
      return {
        taskId: String(doc.taskId ?? ''),
        instanceId: doc.instanceId ? String(doc.instanceId) : null,
        userId: String(doc.userId ?? ''),
        userName: String(doc.userName ?? ''),
        userRole: String(doc.userRole ?? 'TEAM_MEMBER'),
        message: String(doc.message ?? ''),
      };
    case 'activityLogs':
      return {
        taskId: String(doc.taskId ?? ''),
        taskTitle: doc.taskTitle ? String(doc.taskTitle) : null,
        userId: String(doc.userId ?? ''),
        action: String(doc.action ?? ''),
        changes: String(doc.changes ?? ''),
      };
    case 'notifications':
      return {
        userId: String(doc.userId ?? ''),
        title: String(doc.title ?? ''),
        message: String(doc.message ?? ''),
        type: String(doc.type ?? ''),
        isRead: Boolean(doc.isRead ?? false),
      };
  }
}

/**
 * Step 3: Batched, transactional, resumable import from snapshot into Neon PostgreSQL.
 * Detects duplicates and aborts on conflicting payloads rather than silently overwriting.
 */
export async function importSnapshotToPostgres(
  snapshot: FirestoreExportSnapshot,
  pool: PgPoolLike,
  options?: {
    runId?: string;
    batchSize?: number;
    dryRun?: boolean;
    nowMs?: number;
    databaseName?: string;
  }
): Promise<ImportReport> {
  const validation = validateSnapshotForPostgres(snapshot);
  if (!validation.valid) {
    throw new Error(
      `Snapshot failed pre-import validation (${validation.errors.length} error(s)): ${validation.errors
        .slice(0, 5)
        .map((e) => e.message)
        .join('; ')}`
    );
  }

  const runId = options?.runId || `mig_${snapshot.checksumSha256.slice(0, 12)}`;
  const batchSize = Math.max(1, options?.batchSize ?? 100);
  const dryRun = Boolean(options?.dryRun);
  const nowMs = options?.nowMs ?? Date.now();
  const pgDriver = createPostgresDriver({ pool, databaseName: options?.databaseName || 'workhub' });

  const insertedCounts = emptyCounts();
  const identicalDuplicateCounts = emptyCounts();
  const conflicts: ConflictRecord[] = [];
  const completedTables: MigrationTableKey[] = [];
  let skippedExpiredSessions = 0;
  let skippedCheckpointBatches = 0;
  let resumedFromCheckpoint = false;

  if (!dryRun) {
    await ensureCheckpointTable(pool);
  }

  // Ensure settings anchor exists if snapshot had no settings doc
  const preparedCollections: Record<MigrationTableKey, StoredDoc[]> = {
    ...snapshot.collections,
    settings:
      snapshot.collections.settings.length > 0
        ? snapshot.collections.settings
        : [
            {
              id: snapshot.workspaceId,
              data: {
                ...(createDefaultSettings() as unknown as Record<string, unknown>),
                workspaceId: snapshot.workspaceId,
              },
            },
          ],
  };

  for (const table of MIGRATION_IMPORT_ORDER) {
    const rawDocs = preparedCollections[table];
    const docsToProcess =
      table === 'sessions'
        ? rawDocs.filter((d) => {
            const expMs =
              typeof d.data.expiresAtMs === 'number'
                ? d.data.expiresAtMs
                : Date.parse(String(d.data.expiresAt ?? ''));
            if (!Number.isFinite(expMs) || expMs <= nowMs) {
              skippedExpiredSessions += 1;
              return false;
            }
            return true;
          })
        : rawDocs;

    // Normalize optional instanceId on comments if target instance absent
    const instSet = new Set(preparedCollections.taskInstances.map((i) => i.id));
    const cleanedDocs =
      table === 'taskComments'
        ? docsToProcess.map((d) =>
            d.data.instanceId && !instSet.has(String(d.data.instanceId))
              ? { id: d.id, data: { ...d.data, instanceId: undefined } }
              : d
          )
        : docsToProcess;

    if (cleanedDocs.length === 0) {
      completedTables.push(table);
      continue;
    }

    const totalBatches = Math.ceil(cleanedDocs.length / batchSize);

    for (let batchIndex = 0; batchIndex < totalBatches; batchIndex += 1) {
      if (!dryRun) {
        const cpRes = await pool.query<{ batch_index: number }>(
          `SELECT batch_index FROM migration_checkpoints
           WHERE run_id = $1 AND table_name = $2 AND batch_index = $3`,
          [runId, table, batchIndex]
        );
        if (cpRes.rows.length > 0) {
          resumedFromCheckpoint = true;
          skippedCheckpointBatches += 1;
          continue;
        }
      }

      const slice = cleanedDocs.slice(batchIndex * batchSize, (batchIndex + 1) * batchSize);

      if (dryRun) {
        for (const doc of slice) {
          const existing = await pgDriver.getDocument(table, doc.id);
          if (!existing) {
            insertedCounts[table] += 1;
          } else {
            const left = JSON.stringify(normalizeForComparison(table, existing));
            const right = JSON.stringify(normalizeForComparison(table, doc.data));
            if (left === right) {
              identicalDuplicateCounts[table] += 1;
            } else {
              conflicts.push({
                table,
                id: doc.id,
                reason: `Existing PostgreSQL row differs from Firestore snapshot for ${table}("${doc.id}").`,
              });
            }
          }
        }
        continue;
      }

      const client = await pool.connect();
      let batchInserted = 0;
      let batchDuplicates = 0;
      try {
        await client.query('BEGIN');
        const info = PG_TABLE_INFO[table];

        for (const doc of slice) {
          const existing = await pgDriver.getDocument(table, doc.id);
          if (existing) {
            const left = JSON.stringify(normalizeForComparison(table, existing));
            const right = JSON.stringify(normalizeForComparison(table, doc.data));
            if (left === right) {
              batchDuplicates += 1;
              continue;
            }
            conflicts.push({
              table,
              id: doc.id,
              reason: `Existing PostgreSQL row differs from Firestore snapshot for ${table}("${doc.id}").`,
            });
            throw new Error(`Conflict detected on ${info.table} PK "${doc.id}". Aborting batch.`);
          }
          await upsertDocumentWithClient(client, table, doc.id, doc.data);
          batchInserted += 1;
        }

        await client.query(
          `INSERT INTO migration_checkpoints (run_id, table_name, batch_index, inserted_count, duplicate_count)
           VALUES ($1, $2, $3, $4, $5)`,
          [runId, table, batchIndex, batchInserted, batchDuplicates]
        );

        await client.query('COMMIT');
        insertedCounts[table] += batchInserted;
        identicalDuplicateCounts[table] += batchDuplicates;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    completedTables.push(table);
  }

  return {
    runId,
    workspaceId: snapshot.workspaceId,
    dryRun,
    resumedFromCheckpoint,
    insertedCounts,
    identicalDuplicateCounts,
    skippedExpiredSessions,
    skippedCheckpointBatches,
    conflicts,
    completedTables,
  };
}

/**
 * Step 4: Verifies PostgreSQL row counts and field fidelity against Firestore export snapshot.
 */
export async function verifyMigrationIntegrity(
  snapshot: FirestoreExportSnapshot,
  pool: PgPoolLike,
  options?: { nowMs?: number; databaseName?: string }
): Promise<MigrationVerificationReport> {
  const nowMs = options?.nowMs ?? Date.now();
  const pgDriver = createPostgresDriver({ pool, databaseName: options?.databaseName || 'workhub' });
  const tableComparisons: TableCountComparison[] = [];
  const fieldMismatches: Array<{ table: MigrationTableKey; id: string; field: string; reason: string }> = [];

  for (const table of MIGRATION_IMPORT_ORDER) {
    const info = PG_TABLE_INFO[table];
    let expectedCount = snapshot.counts[table];
    if (table === 'settings' && expectedCount === 0) {
      expectedCount = 1;
    }
    if (table === 'sessions') {
      expectedCount = snapshot.collections.sessions.filter((s) => {
        const expMs =
          typeof s.data.expiresAtMs === 'number'
            ? s.data.expiresAtMs
            : Date.parse(String(s.data.expiresAt ?? ''));
        return Number.isFinite(expMs) && expMs > nowMs;
      }).length;
    }

    const countRes = await pool.query<{ total: string | number }>(
      table === 'sessions'
        ? `SELECT COUNT(*)::int AS total FROM sessions WHERE workspace_id = $1 AND expires_at > $2`
        : `SELECT COUNT(*)::int AS total FROM ${info.table} WHERE workspace_id = $1`,
      table === 'sessions' ? [snapshot.workspaceId, new Date(nowMs).toISOString()] : [snapshot.workspaceId]
    );
    const actualCount = Number(countRes.rows[0]?.total ?? 0);

    tableComparisons.push({
      table,
      pgTable: info.table,
      expectedCount,
      actualCount,
      matches: actualCount >= expectedCount && (table !== 'sessions' ? actualCount === expectedCount : true),
    });
  }

  // Deep field comparison across core domain records
  for (const col of ALL_COLLECTIONS) {
    const docs = snapshot.collections[col];
    if (docs.length === 0) continue;
    const pgDocs = await pgDriver.listCollection(col, snapshot.workspaceId);
    const pgMap = new Map(pgDocs.map((d) => [d.id, d.data]));

    for (const src of docs) {
      const target = pgMap.get(src.id);
      if (!target) {
        fieldMismatches.push({ table: col, id: src.id, field: '*', reason: 'Missing in PostgreSQL' });
        continue;
      }
      const left = normalizeForComparison(col, src.data);
      const right = normalizeForComparison(col, target);
      for (const key of Object.keys(left)) {
        if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) {
          fieldMismatches.push({
            table: col,
            id: src.id,
            field: key,
            reason: `Mismatch on "${key}"`,
          });
        }
      }
    }
  }

  // Check active sessions and password hashes specifically
  for (const secret of snapshot.collections.userSecrets) {
    const targetSecret = await pgDriver.getDocument('userSecrets', secret.id);
    if (!targetSecret || targetSecret.passwordHash !== secret.data.passwordHash) {
      fieldMismatches.push({
        table: 'userSecrets',
        id: secret.id,
        field: 'passwordHash',
        reason: 'bcrypt passwordHash mismatch',
      });
    }
  }

  for (const ses of snapshot.collections.sessions) {
    const expMs =
      typeof ses.data.expiresAtMs === 'number'
        ? ses.data.expiresAtMs
        : Date.parse(String(ses.data.expiresAt ?? ''));
    if (!Number.isFinite(expMs) || expMs <= nowMs) continue;
    const targetSes = await pgDriver.getDocument('sessions', ses.id);
    if (!targetSes || targetSes.tokenHash !== ses.data.tokenHash) {
      fieldMismatches.push({
        table: 'sessions',
        id: ses.id,
        field: 'tokenHash',
        reason: 'Session tokenHash missing or mismatched',
      });
    }
  }

  const allCountsMatch = tableComparisons.every((t) => t.matches);
  const passed = allCountsMatch && fieldMismatches.length === 0;

  return {
    verifiedAt: new Date().toISOString(),
    workspaceId: snapshot.workspaceId,
    passed,
    tableComparisons,
    fieldMismatches,
    summary: passed
      ? `Verification PASSED across all ${tableComparisons.length} tables with 0 field mismatches.`
      : `Verification FAILED: ${tableComparisons.filter((t) => !t.matches).length} count mismatch(es), ${fieldMismatches.length} field mismatch(es).`,
  };
}

// --- CLI Entry Point ---
function getCliArg(prefix: string): string | undefined {
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

async function runCli() {
  const checkNeon = process.argv.includes('--check-neon');
  const applySchemaFlag = process.argv.includes('--apply-schema');
  const exportFlag = process.argv.includes('--export');
  const dryRunFlag = process.argv.includes('--dry-run');
  const importFlag = process.argv.includes('--import');
  const verifyFlag = process.argv.includes('--verify');
  const snapshotPath = getCliArg('--snapshot=');
  const runId = getCliArg('--run-id=');
  const batchSize = Number(getCliArg('--batch-size=') || 100);
  const workspaceId = getCliArg('--workspace=') || DEFAULT_WORKSPACE_ID;

  if (!checkNeon && !applySchemaFlag && !exportFlag && !dryRunFlag && !importFlag && !verifyFlag) {
    console.log(
      [
        'Usage: npx tsx server/migrateFirestoreToNeon.ts [options]',
        '  --check-neon            Verify Neon DATABASE_URL connectivity (read-only SELECT 1)',
        '  --apply-schema          Apply db/schema.sql (CREATE TABLE IF NOT EXISTS) to Neon',
        '  --export                Export Firestore collections read-only to --snapshot=<path>',
        '  --dry-run               Validate snapshot integrity & check Neon conflicts without writing',
        '  --import                Run resumable batched transactional import into Neon',
        '  --verify                Compare Firestore snapshot counts & field values vs Neon',
        '  --snapshot=<file>       Path to snapshot JSON (default: .tmp/firestore-snapshot.json)',
        '  --run-id=<id>           Checkpoint run ID for resumable --import',
        '  --batch-size=<n>        Batch size per PG transaction (default: 100)',
      ].join('\n')
    );
    return;
  }

  const resolvedSnapshotPath = snapshotPath || '.tmp/firestore-snapshot.json';

  if (checkNeon) {
    const pool = getNeonPool();
    await pool.query('SELECT current_database() AS db, version() AS pg_version');
    console.log('Neon PostgreSQL connection OK (database verified via DATABASE_URL).');
  }

  if (applySchemaFlag) {
    const pool = getNeonPool();
    await applyPostgresSchema(pool as unknown as PgQueryable);
    console.log('Applied db/schema.sql cleanly.');
  }

  let snapshot: FirestoreExportSnapshot | null = null;
  if (exportFlag) {
    snapshot = await exportFirestoreSnapshot({
      workspaceId,
      outputFile: resolvedSnapshotPath,
    });
    console.log('Read-only Firestore export complete:', JSON.stringify(snapshot.counts, null, 2));
  } else if ((dryRunFlag || importFlag || verifyFlag) && fs.existsSync(path.resolve(process.cwd(), resolvedSnapshotPath))) {
    snapshot = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), resolvedSnapshotPath), 'utf8')
    ) as FirestoreExportSnapshot;
  } else if (dryRunFlag || importFlag || verifyFlag) {
    throw new DatabaseConfigurationError(
      `Snapshot file not found at "${resolvedSnapshotPath}". Run with --export first or provide --snapshot=<path>.`
    );
  }

  if (dryRunFlag && snapshot) {
    const validation = validateSnapshotForPostgres(snapshot);
    console.log('Snapshot validation:', JSON.stringify(validation, null, 2));
    if (process.env.DATABASE_URL?.trim()) {
      const pool = getNeonPool();
      const dryReport = await importSnapshotToPostgres(snapshot, pool as unknown as PgPoolLike, {
        runId,
        batchSize,
        dryRun: true,
      });
      console.log('Neon dry-run conflict scan:', JSON.stringify(dryReport, null, 2));
    }
  }

  if (importFlag && snapshot) {
    const pool = getNeonPool();
    const report = await importSnapshotToPostgres(snapshot, pool as unknown as PgPoolLike, {
      runId,
      batchSize,
      dryRun: false,
    });
    console.log('Neon import complete:', JSON.stringify(report, null, 2));
  }

  if (verifyFlag && snapshot) {
    const pool = getNeonPool();
    const report = await verifyMigrationIntegrity(snapshot, pool as unknown as PgPoolLike);
    console.log('Migration verification report:', JSON.stringify(report, null, 2));
    if (!report.passed) {
      process.exitCode = 1;
    }
  }
}

const invokedScript = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedScript && import.meta.url === `file://${invokedScript}`) {
  runCli()
    .then(async () => {
      await closeNeonPoolForTests();
    })
    .catch(async (err) => {
      console.error('Migration tool error:', err instanceof Error ? err.message : err);
      await closeNeonPoolForTests();
      process.exit(1);
    });
}

// Re-export helper for reading a saved snapshot JSON
export function loadSnapshotFromFile(filePath: string): FirestoreExportSnapshot {
  return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), filePath), 'utf8')) as FirestoreExportSnapshot;
}

export function serializeSessionRecordForMigration(ses: SessionRecord): StoredDoc {
  return {
    id: ses.sessionId,
    data: stripUndefined({ ...(ses as unknown as Record<string, unknown>) }),
  };
}
