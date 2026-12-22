import type {
  ActivityLog,
  AppNotification,
  BackupHistoryRecord,
  Category,
  Department,
  RecurringRule,
  SafetyBackupSummary,
  TaskComment,
  TaskInstance,
  TaskItem,
  UserProfile,
  UserRole,
  UserSecret,
  WorkHubExtendedData,
  WorkspaceSettings,
} from '../src/types/workhub.ts';
import { DEFAULT_TIMEZONE } from './dateUtils.ts';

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

export function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function stripWorkspaceField<T extends Record<string, unknown>>(doc: T): T {
  const copy = { ...doc };
  delete (copy as Record<string, unknown>).workspaceId;
  return copy;
}

export function docIdForRecord(
  collection: CollectionName,
  record: Record<string, unknown>,
  workspaceId: string
): string {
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

export interface StoreBatchOp {
  type: 'set' | 'delete';
  collection: CollectionName;
  id: string;
  data?: Record<string, unknown>;
}

export type FirestoreBatchOp = StoreBatchOp;

export interface TransactionalMutationOptions {
  allowReplaceActivityLogs?: boolean;
  clearNonPreservedSessions?: boolean;
  preserveSessionId?: string;
}

export interface SafetyBackupStorageEntry extends SafetyBackupSummary {
  payloadJson: string;
}

export interface WorkHubStoreDriver {
  readonly mode: 'firebase-admin' | 'postgres' | 'test-memory';
  readonly projectId: string;
  readonly databaseId: string;
  listCollection(collection: CollectionName, workspaceId: string, pageSize?: number): Promise<StoredDoc[]>;
  getDocument(collection: CollectionName | 'sessions', id: string): Promise<Record<string, unknown> | null>;
  setDocument?(collection: CollectionName | 'sessions', id: string, data: Record<string, unknown>): Promise<void>;
  deleteDocument?(collection: CollectionName | 'sessions', id: string): Promise<void>;
  runTransactionalStateMutation<T>(
    workspaceId: string,
    fn: (current: DatabaseState) => Promise<{ nextState: DatabaseState; result: T }>,
    options?: TransactionalMutationOptions
  ): Promise<T>;
  listBackupHistory?(
    workspaceId: string,
    limit?: number
  ): Promise<{ history: BackupHistoryRecord[]; safetyBackups: SafetyBackupSummary[] }>;
  recordBackupHistory?(workspaceId: string, record: BackupHistoryRecord): Promise<void>;
  saveSafetyBackup?(
    workspaceId: string,
    entry: SafetyBackupStorageEntry,
    maxKeep?: number
  ): Promise<SafetyBackupSummary>;
  getSafetyBackup?(
    workspaceId: string,
    safetyBackupId: string
  ): Promise<{ summary: SafetyBackupSummary; payloadJson: string } | null>;
  hasExtendedSchema?(workspaceId: string): Promise<{ taskTimelineColumns: boolean; extensionTables: boolean }>;
  readExtendedState?(workspaceId: string): Promise<WorkHubExtendedData>;
  runTransactionalExtendedMutation?<T>(
    workspaceId: string,
    fn: (ext: WorkHubExtendedData) => Promise<{ nextExt: WorkHubExtendedData; result: T }>
  ): Promise<T>;
  ping(workspaceId: string): Promise<void>;
}

export type FirestoreStoreDriver = WorkHubStoreDriver;

export function buildStateFromCollections(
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

export function stateToDocMaps(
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
  settingsMap.set(
    workspaceId,
    stripUndefined({ ...(state.settings as unknown as Record<string, unknown>), workspaceId })
  );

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

export function computeDiffOps(
  before: DatabaseState,
  after: DatabaseState,
  workspaceId: string,
  forceDefaultsSeed: boolean,
  options?: Pick<TransactionalMutationOptions, 'allowReplaceActivityLogs'>
): StoreBatchOp[] {
  const beforeMaps = stateToDocMaps(before, workspaceId);
  const afterMaps = stateToDocMaps(after, workspaceId);
  const ops: StoreBatchOp[] = [];
  const allowReplaceActivityLogs = Boolean(options?.allowReplaceActivityLogs);

  for (const col of ALL_COLLECTIONS) {
    const prev = beforeMaps[col];
    const next = afterMaps[col];

    for (const [id, nextDoc] of next.entries()) {
      const prevDoc = prev.get(id);
      if (!prevDoc || (forceDefaultsSeed && (col === 'settings' || col === 'departments' || col === 'categories'))) {
        if (!prevDoc || JSON.stringify(prevDoc) !== JSON.stringify(nextDoc)) {
          ops.push({ type: 'set', collection: col, id, data: nextDoc });
        } else if (forceDefaultsSeed) {
          ops.push({ type: 'set', collection: col, id, data: nextDoc });
        }
      } else if (JSON.stringify(prevDoc) !== JSON.stringify(nextDoc)) {
        ops.push({ type: 'set', collection: col, id, data: nextDoc });
      }
    }

    // settings is never wiped on diff; activityLogs is only replaced during explicit REPLACE restore
    if (col !== 'settings' && (col !== 'activityLogs' || allowReplaceActivityLogs)) {
      for (const id of prev.keys()) {
        if (!next.has(id)) {
          ops.push({ type: 'delete', collection: col, id });
        }
      }
    }
  }

  return ops;
}
