import type {
  AppNotification,
  Category,
  Department,
  UserProfile,
  UserSecret,
  WorkspaceSettings,
} from '../src/types/workhub.ts';
import {
  DEFAULT_WORKSPACE_ID,
  DatabaseConfigurationError,
  DatabaseUnavailableError,
} from './errors.ts';
import { getAdminFirestore, resolveFirebaseConfig } from './firebaseAdmin.ts';
import { createPostgresDriver } from './postgres.ts';
import {
  ALL_COLLECTIONS,
  type CollectionName,
  type DatabaseState,
  type FirestoreBatchOp,
  type FirestoreStoreDriver,
  type SessionRecord,
  type StoreBatchOp,
  type StoredDoc,
  type WorkHubStoreDriver,
  buildStateFromCollections,
  computeDiffOps,
  createDefaultCategories,
  createDefaultDepartments,
  createDefaultSettings,
  createInitialDatabaseState,
  stripUndefined,
  stripWorkspaceField,
} from './storeCore.ts';

export {
  ALL_COLLECTIONS,
  createDefaultCategories,
  createDefaultDepartments,
  createDefaultSettings,
  createInitialDatabaseState,
};
export type {
  CollectionName,
  DatabaseState,
  FirestoreBatchOp,
  FirestoreStoreDriver,
  SessionRecord,
  StoreBatchOp,
  StoredDoc,
  WorkHubStoreDriver,
};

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
  const backendLabel = activeDriver.mode === 'postgres' ? 'PostgreSQL' : 'Firestore';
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
        console.error(`[${backendLabel}Store] ${operationName} quota exceeded: ${msg}`);
        throw new DatabaseUnavailableError(
          'Firestore daily free-tier quota exceeded (resets at midnight Pacific).',
          err
        );
      }
      if (err instanceof DatabaseUnavailableError && !isTransientFirestoreError(err)) {
        throw err;
      }
      if (!isTransientFirestoreError(err) || attempt === maxAttempts) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[${backendLabel}Store] ${operationName} failed (attempt ${attempt}/${maxAttempts}): ${msg}`);
        throw new DatabaseUnavailableError(
          `${backendLabel} ${operationName} failed: ${err instanceof Error ? err.message : 'Unknown database error'}`,
          err
        );
      }
      const delayMs = 75 * attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new DatabaseUnavailableError(`${backendLabel} ${operationName} failed`, lastError);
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

/**
 * Keeps Firestore as the default production driver until DB_BACKEND=postgres is explicitly set
 * after data migration and verification.
 */
export function createConfiguredDriver(): WorkHubStoreDriver {
  const backend = process.env.DB_BACKEND?.trim().toLowerCase();
  if (backend === 'postgres' || backend === 'neon') {
    return createPostgresDriver();
  }
  return createFirebaseAdminDriver();
}

let activeDriver: WorkHubStoreDriver = createConfiguredDriver();
let activeWorkspaceId = DEFAULT_WORKSPACE_ID;

export function setStoreDriverForTests(driver: WorkHubStoreDriver | null): void {
  activeDriver = driver ?? createConfiguredDriver();
}

export function setWorkspaceIdForTests(workspaceId: string): void {
  activeWorkspaceId = workspaceId || DEFAULT_WORKSPACE_ID;
}

export function getActiveStoreInfo(): {
  mode: 'firebase-admin' | 'postgres' | 'test-memory';
  projectId: string;
  databaseId: string;
  workspaceId: string;
} {
  if (activeDriver.mode === 'test-memory' || activeDriver.mode === 'postgres') {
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
