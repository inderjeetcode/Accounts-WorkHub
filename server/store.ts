import type {
  AppNotification,
  BackupHistoryRecord,
  Category,
  Department,
  SafetyBackupSummary,
  UserProfile,
  UserSecret,
  WorkHubExtendedData,
  WorkspaceSettings,
} from '../src/types/workhub.ts';
import { createEmptyExtendedData } from './responsibilities.ts';
import {
  DEFAULT_WORKSPACE_ID,
  DatabaseConfigurationError,
  DatabaseUnavailableError,
} from './errors.ts';
import { createPostgresDriver } from './postgres.ts';
import {
  ALL_COLLECTIONS,
  type CollectionName,
  type DatabaseState,
  type FirestoreBatchOp,
  type FirestoreStoreDriver,
  type SafetyBackupStorageEntry,
  type SessionRecord,
  type StoreBatchOp,
  type StoredDoc,
  type TransactionalMutationOptions,
  type WorkHubStoreDriver,
  buildStateFromCollections,
  computeDiffOps,
  createDefaultCategories,
  createDefaultDepartments,
  createDefaultSettings,
  createInitialDatabaseState,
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

function sanitizeErrorText(msg: string): string {
  return msg.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[redacted]');
}

async function runDbOp<T>(operationName: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DatabaseConfigurationError || err instanceof DatabaseUnavailableError) {
      throw err;
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = sanitizeErrorText(rawMsg);
    console.error(`[PostgresStore] ${operationName} failed: ${safeMsg}`);
    throw new DatabaseUnavailableError(
      `PostgreSQL ${operationName} failed: ${safeMsg || 'Database unavailable'}`,
      err
    );
  }
}

/**
 * In-memory store driver strictly for isolated automated unit testing via setStoreDriverForTests.
 * Never used in production or fallback paths.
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
  const safetyBackups = new Map<string, SafetyBackupStorageEntry & { workspaceId: string }>();
  const backupHistory: Array<BackupHistoryRecord & { workspaceId: string }> = [];
  const extendedByWorkspace = new Map<string, WorkHubExtendedData>();
  const getExt = (ws: string): WorkHubExtendedData => {
    let entry = extendedByWorkspace.get(ws);
    if (!entry) {
      entry = createEmptyExtendedData();
      extendedByWorkspace.set(ws, entry);
    }
    return entry;
  };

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
      fn: (current: DatabaseState) => Promise<{ nextState: DatabaseState; result: T }>,
      txOptions?: TransactionalMutationOptions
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
        const ops = computeDiffOps(beforeSnapshot, out.nextState, workspaceId, initializedDefaults, {
          allowReplaceActivityLogs: txOptions?.allowReplaceActivityLogs,
        });

        if (txOptions?.clearNonPreservedSessions) {
          for (const [sid, sData] of sessions.entries()) {
            if (sData.workspaceId === workspaceId && sid !== txOptions.preserveSessionId) {
              sessions.delete(sid);
            }
          }
        }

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
    async listBackupHistory(
      workspaceId: string,
      limit = 50
    ): Promise<{ history: BackupHistoryRecord[]; safetyBackups: SafetyBackupSummary[] }> {
      const wsSafety = Array.from(safetyBackups.values())
        .filter((s) => s.workspaceId === workspaceId)
        .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1))
        .slice(0, 20)
        .map(({ workspaceId: _ws, payloadJson: _pj, ...summary }) => ({ ...summary }));
      const availableIds = new Set(wsSafety.map((s) => s.safetyBackupId));
      const wsHistory = backupHistory
        .filter((h) => h.workspaceId === workspaceId)
        .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1))
        .slice(0, Math.min(200, Math.max(1, limit)))
        .map(({ workspaceId: _ws, ...rec }) => ({
          ...rec,
          hasSafetySnapshot: Boolean(rec.safetyBackupId && availableIds.has(rec.safetyBackupId)),
        }));
      return { history: wsHistory, safetyBackups: wsSafety };
    },
    async recordBackupHistory(workspaceId: string, record: BackupHistoryRecord): Promise<void> {
      backupHistory.push({ ...(JSON.parse(JSON.stringify(record)) as BackupHistoryRecord), workspaceId });
    },
    async saveSafetyBackup(
      workspaceId: string,
      entry: SafetyBackupStorageEntry,
      maxKeep = 3
    ): Promise<SafetyBackupSummary> {
      const stored: SafetyBackupStorageEntry & { workspaceId: string } = {
        ...(JSON.parse(JSON.stringify(entry)) as SafetyBackupStorageEntry),
        workspaceId,
      };
      safetyBackups.set(entry.safetyBackupId, stored);
      const keepCount = Math.max(1, Math.min(10, Math.floor(maxKeep)));
      const wsEntries = Array.from(safetyBackups.values())
        .filter((s) => s.workspaceId === workspaceId)
        .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
      for (const stale of wsEntries.slice(keepCount)) {
        safetyBackups.delete(stale.safetyBackupId);
      }
      const { workspaceId: _ws, payloadJson: _pj, ...summary } = stored;
      return summary;
    },
    async getSafetyBackup(
      workspaceId: string,
      safetyBackupId: string
    ): Promise<{ summary: SafetyBackupSummary; payloadJson: string } | null> {
      const found = safetyBackups.get(safetyBackupId);
      if (!found || found.workspaceId !== workspaceId) return null;
      const { workspaceId: _ws, payloadJson, ...summary } = found;
      return { summary: { ...summary }, payloadJson };
    },
    async hasExtendedSchema(): Promise<{ taskTimelineColumns: boolean; extensionTables: boolean }> {
      return { taskTimelineColumns: true, extensionTables: true };
    },
    async readExtendedState(workspaceId: string): Promise<WorkHubExtendedData> {
      return JSON.parse(JSON.stringify(getExt(workspaceId))) as WorkHubExtendedData;
    },
    async runTransactionalExtendedMutation<T>(
      workspaceId: string,
      fn: (ext: WorkHubExtendedData) => Promise<{ nextExt: WorkHubExtendedData; result: T }>
    ): Promise<T> {
      let result!: T;
      const run = txLock.then(async () => {
        const snapshot = JSON.parse(JSON.stringify(getExt(workspaceId))) as WorkHubExtendedData;
        const out = await fn(snapshot);
        result = out.result;
        extendedByWorkspace.set(workspaceId, JSON.parse(JSON.stringify(out.nextExt)) as WorkHubExtendedData);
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
 * Neon PostgreSQL is the sole active production database driver.
 * Firestore/Firebase backends are disabled; DB_BACKEND must be 'postgres' (or unset, defaulting to 'postgres').
 */
export function createConfiguredDriver(): WorkHubStoreDriver {
  const backend = process.env.DB_BACKEND?.trim().toLowerCase();
  if (backend && backend !== 'postgres' && backend !== 'neon') {
    throw new DatabaseConfigurationError(
      `Unsupported DB_BACKEND "${backend}". Accounts WorkHub runs exclusively on Neon PostgreSQL (DB_BACKEND=postgres).`
    );
  }
  return createPostgresDriver();
}

let activeDriver: WorkHubStoreDriver = (() => {
  const backend = process.env.DB_BACKEND?.trim().toLowerCase();
  if (backend && backend !== 'postgres' && backend !== 'neon') {
    return createPostgresDriver();
  }
  return createConfiguredDriver();
})();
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
  return {
    mode: activeDriver.mode,
    projectId: activeDriver.projectId,
    databaseId: activeDriver.databaseId,
    workspaceId: activeWorkspaceId,
  };
}

export async function readDb(workspaceId = activeWorkspaceId): Promise<DatabaseState> {
  return runDbOp('readDb', async () => {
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
  workspaceId = activeWorkspaceId,
  options?: TransactionalMutationOptions
): Promise<T> {
  return runDbOp('mutateDb', async () => {
    return activeDriver.runTransactionalStateMutation(
      workspaceId,
      async (db) => {
        const result = await mutator(db);
        return { nextState: db, result };
      },
      options
    );
  });
}

export async function getSettingsRecord(workspaceId = activeWorkspaceId): Promise<WorkspaceSettings> {
  return runDbOp('getSettings', async () => {
    const raw = await activeDriver.getDocument('settings', workspaceId);
    if (!raw || raw.workspaceId !== workspaceId) {
      return createDefaultSettings();
    }
    return stripWorkspaceField(raw) as unknown as WorkspaceSettings;
  });
}

export async function listWorkspaceUsers(workspaceId = activeWorkspaceId): Promise<UserProfile[]> {
  return runDbOp('listUsers', async () => {
    const docs = await activeDriver.listCollection('users', workspaceId);
    return docs.map((d) => stripWorkspaceField(d.data) as unknown as UserProfile);
  });
}

export async function getUserSecretById(
  userId: string,
  workspaceId = activeWorkspaceId
): Promise<UserSecret | null> {
  return runDbOp('getUserSecret', async () => {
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
  return runDbOp('readMetadata', async () => {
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
  return runDbOp('listNotifications', async () => {
    const docs = await activeDriver.listCollection('notifications', workspaceId);
    return docs
      .map((d) => stripWorkspaceField(d.data) as unknown as AppNotification)
      .filter((n) => n.userId === userId)
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
  });
}

/**
 * Ensures default workspace settings, departments, and categories exist ONLY if missing.
 */
export async function ensureWorkspaceDefaults(workspaceId = activeWorkspaceId): Promise<void> {
  const existingSettings = await runDbOp('checkWorkspaceDefaults', () =>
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
  await runDbOp('ping', () => activeDriver.ping(workspaceId));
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
  await runDbOp('createSession', async () => {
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
  return runDbOp('getSession', async () => {
    const raw = await activeDriver.getDocument('sessions', sessionId);
    if (!raw || raw.workspaceId !== workspaceId) return null;
    return raw as unknown as SessionRecord;
  });
}

export async function deleteSessionRecord(sessionId: string): Promise<void> {
  await runDbOp('deleteSession', async () => {
    if (activeDriver.deleteDocument) {
      await activeDriver.deleteDocument('sessions', sessionId);
    }
  });
}

export async function getUserRecordById(
  userId: string,
  workspaceId = activeWorkspaceId
): Promise<UserProfile | null> {
  return runDbOp('getUser', async () => {
    const raw = await activeDriver.getDocument('users', userId);
    if (!raw || raw.workspaceId !== workspaceId) return null;
    return stripWorkspaceField(raw) as unknown as UserProfile;
  });
}

export async function listWorkspaceBackupHistory(
  limit = 50,
  workspaceId = activeWorkspaceId
): Promise<{ history: BackupHistoryRecord[]; safetyBackups: SafetyBackupSummary[] }> {
  return runDbOp('listBackupHistory', async () => {
    if (!activeDriver.listBackupHistory) {
      return { history: [], safetyBackups: [] };
    }
    return activeDriver.listBackupHistory(workspaceId, limit);
  });
}

export async function recordWorkspaceBackupHistory(
  record: BackupHistoryRecord,
  workspaceId = activeWorkspaceId
): Promise<void> {
  await runDbOp('recordBackupHistory', async () => {
    if (activeDriver.recordBackupHistory) {
      await activeDriver.recordBackupHistory(workspaceId, record);
    }
  });
}

export async function saveWorkspaceSafetyBackup(
  entry: SafetyBackupStorageEntry,
  maxKeep = 3,
  workspaceId = activeWorkspaceId
): Promise<SafetyBackupSummary> {
  return runDbOp('saveSafetyBackup', async () => {
    if (!activeDriver.saveSafetyBackup) {
      throw new DatabaseUnavailableError('Active database driver does not support safety backup storage.');
    }
    return activeDriver.saveSafetyBackup(workspaceId, entry, maxKeep);
  });
}

export async function getWorkspaceSafetyBackup(
  safetyBackupId: string,
  workspaceId = activeWorkspaceId
): Promise<{ summary: SafetyBackupSummary; payloadJson: string } | null> {
  return runDbOp('getSafetyBackup', async () => {
    if (!activeDriver.getSafetyBackup) {
      return null;
    }
    return activeDriver.getSafetyBackup(workspaceId, safetyBackupId);
  });
}

export async function getExtendedSchemaStatus(
  workspaceId = activeWorkspaceId
): Promise<{ taskTimelineColumns: boolean; extensionTables: boolean }> {
  return runDbOp('getExtendedSchemaStatus', async () => {
    if (!activeDriver.hasExtendedSchema) {
      return { taskTimelineColumns: false, extensionTables: false };
    }
    return activeDriver.hasExtendedSchema(workspaceId);
  });
}

export async function readExtendedDb(
  workspaceId = activeWorkspaceId
): Promise<WorkHubExtendedData> {
  return runDbOp('readExtendedDb', async () => {
    if (!activeDriver.readExtendedState) {
      return createEmptyExtendedData();
    }
    return activeDriver.readExtendedState(workspaceId);
  });
}

export async function mutateExtendedDb<T>(
  mutator: (ext: WorkHubExtendedData) => T | Promise<T>,
  workspaceId = activeWorkspaceId
): Promise<T> {
  return runDbOp('mutateExtendedDb', async () => {
    if (!activeDriver.runTransactionalExtendedMutation) {
      throw new DatabaseConfigurationError(
        'Active database driver does not support Responsibilities and Deadline Extension mutations.'
      );
    }
    return activeDriver.runTransactionalExtendedMutation(workspaceId, async (ext) => {
      const result = await mutator(ext);
      return { nextExt: ext, result };
    });
  });
}

