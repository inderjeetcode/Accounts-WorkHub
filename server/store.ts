import type {
  ActivityLog,
  AppNotification,
  Category,
  Department,
  RecurringRule,
  TaskComment,
  TaskInstance,
  TaskItem,
  UserProfile,
  UserRole,
  UserSecret,
  WorkspaceSettings,
} from '../src/types/workhub.ts';

export interface SessionRecord {
  sessionId: string;
  workspaceId: string;
  userId: string;
  role: UserRole;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  expiresAtMs: number;
}
import { DEFAULT_TIMEZONE } from './dateUtils.ts';
import {
  DEFAULT_WORKSPACE_ID,
  DatabaseConfigurationError,
  DatabaseUnavailableError,
  getAdminFirestore,
  resolveFirebaseConfig,
} from './firebaseAdmin.ts';

export interface DatabaseState {
  users: UserProfile[];
  userSecrets: UserSecret[];
  departments: Department[];
  categories: Category[];
  recurringRules: RecurringRule[];
  tasks: TaskItem[];
  taskInstances: TaskInstance[];
  taskComments: TaskComment[];
  activityLogs: ActivityLog[];
  notifications: AppNotification[];
  settings: WorkspaceSettings;
}

export type CollectionName =
  | 'users'
  | 'userSecrets'
  | 'departments'
  | 'categories'
  | 'recurringRules'
  | 'tasks'
  | 'taskInstances'
  | 'taskComments'
  | 'activityLogs'
  | 'notifications'
  | 'settings';

export const ALL_COLLECTIONS: CollectionName[] = [
  'users',
  'userSecrets',
  'departments',
  'categories',
  'recurringRules',
  'tasks',
  'taskInstances',
  'taskComments',
  'activityLogs',
  'notifications',
  'settings',
];

const DEFAULT_CATEGORIES: Array<{ id: string; name: string; color: string }> = [
  { id: 'cat_bank_recon', name: 'Bank Reconciliation', color: '#6652ED' },
  { id: 'cat_payment_ver', name: 'Payment Verification', color: '#0EA5E9' },
  { id: 'cat_vendor_mgmt', name: 'Vendor Management', color: '#8B5CF6' },
  { id: 'cat_invoice_chk', name: 'Invoice Checking', color: '#EC4899' },
  { id: 'cat_ap', name: 'Accounts Payable', color: '#F59E0B' },
  { id: 'cat_ar', name: 'Accounts Receivable', color: '#10B981' },
  { id: 'cat_gst_tax', name: 'GST / Taxation', color: '#EF4444' },
  { id: 'cat_docs', name: 'Documentation', color: '#6366F1' },
  { id: 'cat_reporting', name: 'Reporting', color: '#14B8A6' },
  { id: 'cat_general', name: 'General Accounts', color: '#64748B' },
  { id: 'cat_other', name: 'Other', color: '#94A3B8' },
];

const DEFAULT_DEPARTMENTS: Array<{ id: string; name: string }> = [
  { id: 'dept_accounts', name: 'Accounts & Finance' },
  { id: 'dept_tax', name: 'Taxation & Compliance' },
  { id: 'dept_ap_ar', name: 'Payables & Receivables' },
  { id: 'dept_audit', name: 'Audit & Reconciliation' },
];

export function createDefaultDepartments(now = new Date().toISOString()): Department[] {
  return DEFAULT_DEPARTMENTS.map((d) => ({
    departmentId: d.id,
    name: d.name,
    isActive: true,
    createdAt: now,
  }));
}

export function createDefaultCategories(now = new Date().toISOString()): Category[] {
  return DEFAULT_CATEGORIES.map((c) => ({
    categoryId: c.id,
    name: c.name,
    color: c.color,
    isActive: true,
    createdAt: now,
  }));
}

export function createDefaultSettings(now = new Date().toISOString()): WorkspaceSettings {
  return {
    workspaceName: 'Accounts WorkHub',
    timezone: DEFAULT_TIMEZONE,
    defaultTheme: 'light',
    autoRolloverEnabled: true,
    updatedAt: now,
  };
}

export function createInitialDatabaseState(): DatabaseState {
  const now = new Date().toISOString();
  return {
    users: [],
    userSecrets: [],
    departments: createDefaultDepartments(now),
    categories: createDefaultCategories(now),
    recurringRules: [],
    tasks: [],
    taskInstances: [],
    taskComments: [],
    activityLogs: [],
    notifications: [],
    settings: createDefaultSettings(now),
  };
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function stripWorkspaceField<T extends Record<string, unknown>>(doc: T): T {
  const copy = { ...doc };
  delete (copy as Record<string, unknown>).workspaceId;
  return copy;
}

function docIdForRecord(collection: CollectionName, record: Record<string, unknown>, workspaceId: string): string {
  switch (collection) {
    case 'users':
    case 'userSecrets':
      return String(record.userId);
    case 'departments':
      return String(record.departmentId);
    case 'categories':
      return String(record.categoryId);
    case 'recurringRules':
      return String(record.ruleId);
    case 'tasks':
      return String(record.taskId);
    case 'taskInstances':
      return String(record.instanceId);
    case 'taskComments':
      return String(record.commentId);
    case 'activityLogs':
      return String(record.logId);
    case 'notifications':
      return String(record.notificationId);
    case 'settings':
      return workspaceId;
  }
}

export interface StoredDoc {
  id: string;
  data: Record<string, unknown>;
}

export interface FirestoreBatchOp {
  type: 'set' | 'delete';
  collection: CollectionName;
  id: string;
  data?: Record<string, unknown>;
}

export interface FirestoreStoreDriver {
  readonly mode: 'firebase-admin' | 'test-memory';
  readonly projectId: string;
  readonly databaseId: string;
  listCollection(collection: CollectionName, workspaceId: string, pageSize?: number): Promise<StoredDoc[]>;
  getDocument(collection: CollectionName | 'sessions', id: string): Promise<Record<string, unknown> | null>;
  setDocument?(collection: CollectionName | 'sessions', id: string, data: Record<string, unknown>): Promise<void>;
  deleteDocument?(collection: CollectionName | 'sessions', id: string): Promise<void>;
  runTransactionalStateMutation<T>(
    workspaceId: string,
    fn: (current: DatabaseState) => Promise<{ nextState: DatabaseState; result: T }>
  ): Promise<T>;
  ping(workspaceId: string): Promise<void>;
}

const TRANSIENT_CODES = new Set([4, 10, 13, 14, 'ABORTED', 'DEADLINE_EXCEEDED', 'INTERNAL', 'UNAVAILABLE']);

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === 8 || code === 'RESOURCE_EXHAUSTED') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg);
}

function isTransientFirestoreError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (isQuotaExceededError(err)) return false;
  const code = (err as { code?: unknown }).code;
  if (TRANSIENT_CODES.has(code as string | number)) return true;
  const msg = err instanceof Error ? err.message : '';
  return /ABORTED|DEADLINE_EXCEEDED|UNAVAILABLE|ECONNRESET|ETIMEDOUT/i.test(msg);
}

async function withRetry<T>(operationName: string, fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (err instanceof DatabaseConfigurationError) {
        throw err;
      }
      if (isQuotaExceededError(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[FirestoreStore] ${operationName} quota exceeded: ${msg}`);
        throw new DatabaseUnavailableError(
          'Firestore daily free-tier quota exceeded (resets at midnight Pacific).',
          err
        );
      }
      if (!isTransientFirestoreError(err) || attempt === maxAttempts) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[FirestoreStore] ${operationName} failed (attempt ${attempt}/${maxAttempts}): ${msg}`);
        throw new DatabaseUnavailableError(
          `Firestore ${operationName} failed: ${err instanceof Error ? err.message : 'Unknown database error'}`,
          err
        );
      }
      const delayMs = 75 * attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new DatabaseUnavailableError(`Firestore ${operationName} failed`, lastError);
}

function buildStateFromCollections(
  collections: Record<CollectionName, StoredDoc[]>,
  workspaceId: string
): { state: DatabaseState; initializedDefaults: boolean } {
  const now = new Date().toISOString();
  const settingsDocs = collections.settings;
  const existingSettings = settingsDocs.find((d) => d.id === workspaceId)?.data ?? settingsDocs[0]?.data;

  const hasSettings = Boolean(existingSettings);
  const departments =
    collections.departments.length > 0
      ? collections.departments.map((d) => stripWorkspaceField(d.data) as unknown as Department)
      : createDefaultDepartments(now);
  const categories =
    collections.categories.length > 0
      ? collections.categories.map((d) => stripWorkspaceField(d.data) as unknown as Category)
      : createDefaultCategories(now);

  const settings = existingSettings
    ? (stripWorkspaceField(existingSettings) as unknown as WorkspaceSettings)
    : createDefaultSettings(now);

  return {
    initializedDefaults: !hasSettings || collections.departments.length === 0 || collections.categories.length === 0,
    state: {
      users: collections.users.map((d) => stripWorkspaceField(d.data) as unknown as UserProfile),
      userSecrets: collections.userSecrets.map((d) => stripWorkspaceField(d.data) as unknown as UserSecret),
      departments,
      categories,
      recurringRules: collections.recurringRules.map((d) => stripWorkspaceField(d.data) as unknown as RecurringRule),
      tasks: collections.tasks.map((d) => stripWorkspaceField(d.data) as unknown as TaskItem),
      taskInstances: collections.taskInstances.map((d) => stripWorkspaceField(d.data) as unknown as TaskInstance),
      taskComments: collections.taskComments.map((d) => stripWorkspaceField(d.data) as unknown as TaskComment),
      activityLogs: collections.activityLogs.map((d) => stripWorkspaceField(d.data) as unknown as ActivityLog),
      notifications: collections.notifications.map((d) => stripWorkspaceField(d.data) as unknown as AppNotification),
      settings,
    },
  };
}

function stateToDocMaps(
  state: DatabaseState,
  workspaceId: string
): Record<CollectionName, Map<string, Record<string, unknown>>> {
  const mapList = <T extends object>(col: CollectionName, items: T[]): Map<string, Record<string, unknown>> => {
    const map = new Map<string, Record<string, unknown>>();
    for (const item of items) {
      const rec = stripUndefined({ ...(item as Record<string, unknown>), workspaceId });
      const id = docIdForRecord(col, rec, workspaceId);
      map.set(id, rec);
    }
    return map;
  };

  const settingsMap = new Map<string, Record<string, unknown>>();
  settingsMap.set(workspaceId, stripUndefined({ ...(state.settings as unknown as Record<string, unknown>), workspaceId }));

  return {
    users: mapList('users', state.users),
    userSecrets: mapList('userSecrets', state.userSecrets),
    departments: mapList('departments', state.departments),
    categories: mapList('categories', state.categories),
    recurringRules: mapList('recurringRules', state.recurringRules),
    tasks: mapList('tasks', state.tasks),
    taskInstances: mapList('taskInstances', state.taskInstances),
    taskComments: mapList('taskComments', state.taskComments),
    activityLogs: mapList('activityLogs', state.activityLogs),
    notifications: mapList('notifications', state.notifications),
    settings: settingsMap,
  };
}

function computeDiffOps(
  before: DatabaseState,
  after: DatabaseState,
  workspaceId: string,
  forceDefaultsSeed: boolean
): FirestoreBatchOp[] {
  const beforeMaps = stateToDocMaps(before, workspaceId);
  const afterMaps = stateToDocMaps(after, workspaceId);
  const ops: FirestoreBatchOp[] = [];

  for (const col of ALL_COLLECTIONS) {
    const prev = beforeMaps[col];
    const next = afterMaps[col];

    for (const [id, nextDoc] of next.entries()) {
      const prevDoc = prev.get(id);
      if (!prevDoc || forceDefaultsSeed && (col === 'settings' || col === 'departments' || col === 'categories')) {
        if (!prevDoc || JSON.stringify(prevDoc) !== JSON.stringify(nextDoc)) {
          ops.push({ type: 'set', collection: col, id, data: nextDoc });
        } else if (forceDefaultsSeed) {
          ops.push({ type: 'set', collection: col, id, data: nextDoc });
        }
      } else if (JSON.stringify(prevDoc) !== JSON.stringify(nextDoc)) {
        ops.push({ type: 'set', collection: col, id, data: nextDoc });
      }
    }

    // activityLogs and userSecrets/users must never be wiped automatically on diff unless explicitly removed
    if (col !== 'activityLogs' && col !== 'settings') {
      for (const id of prev.keys()) {
        if (!next.has(id)) {
          ops.push({ type: 'delete', collection: col, id });
        }
      }
    }
  }

  return ops;
}

function createFirebaseAdminDriver(): FirestoreStoreDriver {
  return {
    mode: 'firebase-admin',
    get projectId() {
      return resolveFirebaseConfig().projectId;
    },
    get databaseId() {
      return resolveFirebaseConfig().databaseId;
    },
    async listCollection(collection: CollectionName, workspaceId: string, pageSize = 500): Promise<StoredDoc[]> {
      const db = getAdminFirestore();
      const results: StoredDoc[] = [];
      let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;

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
    async getDocument(collection: CollectionName | 'sessions', id: string): Promise<Record<string, unknown> | null> {
      const db = getAdminFirestore();
      const snap = await db.collection(collection).doc(id).get();
      return snap.exists ? (snap.data() ?? null) : null;
    },
    async setDocument(
      collection: CollectionName | 'sessions',
      id: string,
      data: Record<string, unknown>
    ): Promise<void> {
      const db = getAdminFirestore();
      await db.collection(collection).doc(id).set(stripUndefined(data));
    },
    async deleteDocument(collection: CollectionName | 'sessions', id: string): Promise<void> {
      const db = getAdminFirestore();
      await db.collection(collection).doc(id).delete();
    },
    async runTransactionalStateMutation<T>(
      workspaceId: string,
      fn: (current: DatabaseState) => Promise<{ nextState: DatabaseState; result: T }>
    ): Promise<T> {
      const db = getAdminFirestore();
      // Read collections via cursor pagination before transaction, and read critical anchor docs inside tx
      const rawCollections = {} as Record<CollectionName, StoredDoc[]>;
      for (const col of ALL_COLLECTIONS) {
        rawCollections[col] = await this.listCollection(col, workspaceId);
      }
      const { state: baseState, initializedDefaults } = buildStateFromCollections(rawCollections, workspaceId);
      const beforeSnapshot = JSON.parse(JSON.stringify(baseState)) as DatabaseState;
      const { nextState, result } = await fn(baseState);
      const ops = computeDiffOps(beforeSnapshot, nextState, workspaceId, initializedDefaults);

      if (ops.length === 0) {
        return result;
      }

      if (ops.length <= 450) {
        await db.runTransaction(async (tx) => {
          // Ensure settings workspace doc is locked in the transaction to serialize concurrent critical mutations
          const settingsRef = db.collection('settings').doc(workspaceId);
          await tx.get(settingsRef);

          for (const op of ops) {
            const ref = db.collection(op.collection).doc(op.id);
            if (op.type === 'set' && op.data) {
              tx.set(ref, op.data);
            } else if (op.type === 'delete') {
              tx.delete(ref);
            }
          }
        });
      } else {
        for (let i = 0; i < ops.length; i += 450) {
          const chunk = ops.slice(i, i + 450);
          const batch = db.batch();
          for (const op of chunk) {
            const ref = db.collection(op.collection).doc(op.id);
            if (op.type === 'set' && op.data) {
              batch.set(ref, op.data);
            } else if (op.type === 'delete') {
              batch.delete(ref);
            }
          }
          await batch.commit();
        }
      }

      return result;
    },
    async ping(workspaceId: string): Promise<void> {
      const db = getAdminFirestore();
      await db.collection('settings').doc(workspaceId).get();
    },
  };
}

/**
 * In-memory Firestore-compatible driver strictly for automated unit/integration testing
 * when live service-account credentials are not present in the CI/sandbox environment.
 */
export function createInMemoryFirestoreDriver(): FirestoreStoreDriver & {
  _dumpCollections(): Record<CollectionName, Map<string, Record<string, unknown>>>;
  _dumpSessions(): Map<string, Record<string, unknown>>;
} {
  const store: Record<CollectionName, Map<string, Record<string, unknown>>> = {
    users: new Map(),
    userSecrets: new Map(),
    departments: new Map(),
    categories: new Map(),
    recurringRules: new Map(),
    tasks: new Map(),
    taskInstances: new Map(),
    taskComments: new Map(),
    activityLogs: new Map(),
    notifications: new Map(),
    settings: new Map(),
  };
  const sessions = new Map<string, Record<string, unknown>>();

  const getMapFor = (collection: CollectionName | 'sessions') =>
    collection === 'sessions' ? sessions : store[collection];

  let txLock: Promise<void> = Promise.resolve();

  return {
    mode: 'test-memory',
    projectId: 'inmemory-test-project',
    databaseId: 'inmemory-default',
    _dumpCollections() {
      return store;
    },
    _dumpSessions() {
      return sessions;
    },
    async listCollection(collection: CollectionName, workspaceId: string, pageSize = 500): Promise<StoredDoc[]> {
      const all: StoredDoc[] = [];
      for (const [id, data] of store[collection].entries()) {
        if (data.workspaceId === workspaceId) {
          all.push({ id, data: JSON.parse(JSON.stringify(data)) as Record<string, unknown> });
        }
      }
      // Exercise pagination slicing deterministically
      const paged: StoredDoc[] = [];
      for (let i = 0; i < all.length; i += pageSize) {
        paged.push(...all.slice(i, i + pageSize));
      }
      return paged;
    },
    async getDocument(collection: CollectionName | 'sessions', id: string): Promise<Record<string, unknown> | null> {
      const val = getMapFor(collection).get(id);
      return val ? (JSON.parse(JSON.stringify(val)) as Record<string, unknown>) : null;
    },
    async setDocument(
      collection: CollectionName | 'sessions',
      id: string,
      data: Record<string, unknown>
    ): Promise<void> {
      getMapFor(collection).set(id, JSON.parse(JSON.stringify(data)) as Record<string, unknown>);
    },
    async deleteDocument(collection: CollectionName | 'sessions', id: string): Promise<void> {
      getMapFor(collection).delete(id);
    },
    async runTransactionalStateMutation<T>(
      workspaceId: string,
      fn: (current: DatabaseState) => Promise<{ nextState: DatabaseState; result: T }>
    ): Promise<T> {
      let result!: T;
      const run = txLock.then(async () => {
        const rawCollections = {} as Record<CollectionName, StoredDoc[]>;
        for (const col of ALL_COLLECTIONS) {
          rawCollections[col] = await this.listCollection(col, workspaceId);
        }
        const { state: baseState, initializedDefaults } = buildStateFromCollections(rawCollections, workspaceId);
        const beforeSnapshot = JSON.parse(JSON.stringify(baseState)) as DatabaseState;
        const out = await fn(baseState);
        result = out.result;
        const ops = computeDiffOps(beforeSnapshot, out.nextState, workspaceId, initializedDefaults);

        // Stage writes first so thrown errors abort atomically before mutating store
        for (const op of ops) {
          if (op.type === 'set' && op.data) {
            store[op.collection].set(op.id, JSON.parse(JSON.stringify(op.data)) as Record<string, unknown>);
          } else if (op.type === 'delete') {
            store[op.collection].delete(op.id);
          }
        }
      });
      txLock = run.catch(() => {});
      await run;
      return result;
    },
    async ping(): Promise<void> {
      // No-op healthy in test memory driver
    },
  };
}

let activeDriver: FirestoreStoreDriver = createFirebaseAdminDriver();
let activeWorkspaceId = DEFAULT_WORKSPACE_ID;

export function setStoreDriverForTests(driver: FirestoreStoreDriver | null): void {
  activeDriver = driver ?? createFirebaseAdminDriver();
}

export function setWorkspaceIdForTests(workspaceId: string): void {
  activeWorkspaceId = workspaceId || DEFAULT_WORKSPACE_ID;
}

export function getActiveStoreInfo(): {
  mode: 'firebase-admin' | 'test-memory';
  projectId: string;
  databaseId: string;
  workspaceId: string;
} {
  if (activeDriver.mode === 'test-memory') {
    return {
      mode: activeDriver.mode,
      projectId: activeDriver.projectId,
      databaseId: activeDriver.databaseId,
      workspaceId: activeWorkspaceId,
    };
  }
  let resolvedProject = process.env.FIREBASE_PROJECT_ID?.trim() || 'unconfigured';
  let resolvedDb = process.env.FIRESTORE_DATABASE_ID?.trim() || 'default';
  try {
    const cfg = resolveFirebaseConfig();
    resolvedProject = cfg.projectId;
    resolvedDb = cfg.databaseId;
  } catch {
    // fallback if config unavailable at call time
  }
  return {
    mode: activeDriver.mode,
    projectId: resolvedProject,
    databaseId: resolvedDb,
    workspaceId: activeWorkspaceId,
  };
}

export async function readDb(workspaceId = activeWorkspaceId): Promise<DatabaseState> {
  return withRetry('readDb', async () => {
    const rawCollections = {} as Record<CollectionName, StoredDoc[]>;
    for (const col of ALL_COLLECTIONS) {
      rawCollections[col] = await activeDriver.listCollection(col, workspaceId);
    }
    const { state } = buildStateFromCollections(rawCollections, workspaceId);
    return state;
  });
}

export async function mutateDb<T>(
  mutator: (db: DatabaseState) => T | Promise<T>,
  workspaceId = activeWorkspaceId
): Promise<T> {
  return withRetry('mutateDb', async () => {
    return activeDriver.runTransactionalStateMutation(workspaceId, async (db) => {
      const result = await mutator(db);
      return { nextState: db, result };
    });
  });
}

export async function getSettingsRecord(workspaceId = activeWorkspaceId): Promise<WorkspaceSettings> {
  return withRetry('getSettings', async () => {
    const raw = await activeDriver.getDocument('settings', workspaceId);
    if (!raw || raw.workspaceId !== workspaceId) {
      return createDefaultSettings();
    }
    return stripWorkspaceField(raw) as unknown as WorkspaceSettings;
  });
}

export async function listWorkspaceUsers(workspaceId = activeWorkspaceId): Promise<UserProfile[]> {
  return withRetry('listUsers', async () => {
    const docs = await activeDriver.listCollection('users', workspaceId);
    return docs.map((d) => stripWorkspaceField(d.data) as unknown as UserProfile);
  });
}

export async function getUserSecretById(
  userId: string,
  workspaceId = activeWorkspaceId
): Promise<UserSecret | null> {
  return withRetry('getUserSecret', async () => {
    const raw = await activeDriver.getDocument('userSecrets', userId);
    if (!raw || raw.workspaceId !== workspaceId) return null;
    return stripWorkspaceField(raw) as unknown as UserSecret;
  });
}

export async function readMetadataState(workspaceId = activeWorkspaceId): Promise<{
  departments: Department[];
  categories: Category[];
  settings: WorkspaceSettings;
  users: UserProfile[];
}> {
  return withRetry('readMetadata', async () => {
    const [deptDocs, catDocs, settingsDoc, userDocs] = await Promise.all([
      activeDriver.listCollection('departments', workspaceId),
      activeDriver.listCollection('categories', workspaceId),
      activeDriver.getDocument('settings', workspaceId),
      activeDriver.listCollection('users', workspaceId),
    ]);
    const now = new Date().toISOString();
    return {
      departments:
        deptDocs.length > 0
          ? deptDocs.map((d) => stripWorkspaceField(d.data) as unknown as Department)
          : createDefaultDepartments(now),
      categories:
        catDocs.length > 0
          ? catDocs.map((d) => stripWorkspaceField(d.data) as unknown as Category)
          : createDefaultCategories(now),
      settings:
        settingsDoc && settingsDoc.workspaceId === workspaceId
          ? (stripWorkspaceField(settingsDoc) as unknown as WorkspaceSettings)
          : createDefaultSettings(now),
      users: userDocs.map((d) => stripWorkspaceField(d.data) as unknown as UserProfile),
    };
  });
}

export async function listWorkspaceNotifications(
  userId: string,
  workspaceId = activeWorkspaceId
): Promise<AppNotification[]> {
  return withRetry('listNotifications', async () => {
    const docs = await activeDriver.listCollection('notifications', workspaceId);
    return docs
      .map((d) => stripWorkspaceField(d.data) as unknown as AppNotification)
      .filter((n) => n.userId === userId)
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
  });
}

/**
 * Ensures default workspace settings, departments, and categories exist ONLY if missing.
 * Checks the settings anchor doc first (1 read) to avoid scanning all 11 collections.
 */
export async function ensureWorkspaceDefaults(workspaceId = activeWorkspaceId): Promise<void> {
  const existingSettings = await withRetry('checkWorkspaceDefaults', () =>
    activeDriver.getDocument('settings', workspaceId)
  );
  if (existingSettings && existingSettings.workspaceId === workspaceId) {
    return;
  }
  await mutateDb((_db) => {
    // mutateDb persists initial defaults only when settings/departments/categories are absent
    return true;
  }, workspaceId);
}

export async function checkDatabaseHealth(workspaceId = activeWorkspaceId): Promise<{
  ok: boolean;
  mode: string;
  projectId: string;
  databaseId: string;
  workspaceId: string;
}> {
  if (activeDriver.mode === 'firebase-admin') {
    const cfg = resolveFirebaseConfig();
    await withRetry('ping', () => activeDriver.ping(workspaceId), 2);
    return {
      ok: true,
      mode: activeDriver.mode,
      projectId: cfg.projectId,
      databaseId: cfg.databaseId,
      workspaceId,
    };
  }
  await activeDriver.ping(workspaceId);
  return {
    ok: true,
    mode: activeDriver.mode,
    projectId: activeDriver.projectId,
    databaseId: activeDriver.databaseId,
    workspaceId,
  };
}

export async function createSessionRecord(
  session: Omit<SessionRecord, 'workspaceId'>,
  workspaceId = activeWorkspaceId
): Promise<SessionRecord> {
  const full: SessionRecord = { ...session, workspaceId };
  await withRetry('createSession', async () => {
    if (!activeDriver.setDocument) {
      throw new DatabaseUnavailableError('Session storage driver does not support writes.');
    }
    await activeDriver.setDocument('sessions', full.sessionId, full as unknown as Record<string, unknown>);
  });
  return full;
}

export async function getSessionRecord(
  sessionId: string,
  workspaceId = activeWorkspaceId
): Promise<SessionRecord | null> {
  return withRetry('getSession', async () => {
    const raw = await activeDriver.getDocument('sessions', sessionId);
    if (!raw || raw.workspaceId !== workspaceId) return null;
    return raw as unknown as SessionRecord;
  });
}

export async function deleteSessionRecord(sessionId: string): Promise<void> {
  await withRetry('deleteSession', async () => {
    if (activeDriver.deleteDocument) {
      await activeDriver.deleteDocument('sessions', sessionId);
    }
  });
}

export async function getUserRecordById(
  userId: string,
  workspaceId = activeWorkspaceId
): Promise<UserProfile | null> {
  return withRetry('getUser', async () => {
    const raw = await activeDriver.getDocument('users', userId);
    if (!raw || raw.workspaceId !== workspaceId) return null;
    return stripWorkspaceField(raw) as unknown as UserProfile;
  });
}
