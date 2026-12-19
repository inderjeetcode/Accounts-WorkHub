import crypto from 'node:crypto';
import type {
  ActivityAction,
  ActivityLog,
  AppNotification,
  BackupCounts,
  BackupHistoryRecord,
  BackupPayloadData,
  BackupPreviewResponse,
  BackupRestoreResponse,
  Category,
  Department,
  RecurrenceFrequency,
  RecurringRule,
  RestoreMode,
  SafetyBackupSummary,
  TaskComment,
  TaskFrequency,
  TaskInstance,
  TaskItem,
  TaskPriority,
  TaskStatus,
  UserProfile,
  UserRole,
  UserSecret,
  WorkHubBackupDocument,
  WorkspaceSettings,
} from '../src/types/workhub.ts';
import { hashPassword } from './auth.ts';
import { DEFAULT_TIMEZONE, isValidDateString } from './dateUtils.ts';
import {
  type DatabaseState,
  getActiveStoreInfo,
  getWorkspaceSafetyBackup,
  mutateDb,
  readDb,
  recordWorkspaceBackupHistory,
  saveWorkspaceSafetyBackup,
} from './store.ts';

export const CURRENT_BACKUP_VERSION = '1.0';
export const CURRENT_SCHEMA_VERSION = 1;
export const MAX_BACKUP_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_SAFETY_BACKUPS_PER_WORKSPACE = 3;

const ALLOWED_ROLES = new Set<UserRole>(['MANAGER', 'TEAM_MEMBER']);
const ALLOWED_PRIORITIES = new Set<TaskPriority>(['URGENT', 'HIGH', 'MEDIUM', 'LOW']);
const ALLOWED_STATUSES = new Set<TaskStatus>(['TO_DO', 'IN_PROGRESS', 'COMPLETED']);
const ALLOWED_FREQUENCIES = new Set<TaskFrequency>(['ONE_TIME', 'DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM']);
const ALLOWED_RECUR_FREQUENCIES = new Set<RecurrenceFrequency>(['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM']);
const ALLOWED_ACTIVITY_ACTIONS = new Set<ActivityAction>([
  'TASK_CREATED',
  'TASK_ASSIGNED',
  'TASK_EDITED',
  'PRIORITY_CHANGED',
  'EMPLOYEE_REASSIGNED',
  'TASK_LOCKED',
  'TASK_UNLOCKED',
  'TASK_STARTED',
  'WORK_UPDATE_ADDED',
  'TASK_CARRIED_FORWARD',
  'TASK_COMPLETED',
  'TASK_REOPENED',
  'TASK_RESCHEDULED',
  'TASK_DELETED',
]);
const ALLOWED_NOTIFICATION_TYPES = new Set<AppNotification['type']>([
  'TASK_ASSIGNED',
  'PRIORITY_CHANGED',
  'DUE_DATE_CHANGED',
  'TASK_OVERDUE',
  'TASK_CARRIED_FORWARD',
  'COMMENT_ADDED',
  'TASK_COMPLETED',
  'TASK_REASSIGNED',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class BackupValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'BackupValidationError';
    this.statusCode = statusCode;
  }
}

function makeBackupId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertNoForbiddenKeys(value: unknown, pathLabel = 'backup'): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenKeys(value[i], `${pathLabel}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new BackupValidationError(`Rejected unsafe property "${key}" in ${pathLabel}.`);
      }
      assertNoForbiddenKeys((value as Record<string, unknown>)[key], `${pathLabel}.${key}`);
    }
  }
}

function requireNonEmptyString(obj: Record<string, unknown>, field: string, ctx: string, maxLen = 500): string {
  const val = obj[field];
  if (typeof val !== 'string' || !val.trim()) {
    throw new BackupValidationError(`Invalid or missing "${field}" in ${ctx}.`);
  }
  return val.trim().slice(0, maxLen);
}

function optionalString(obj: Record<string, unknown>, field: string, maxLen = 1000): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val !== 'string') {
    throw new BackupValidationError(`Invalid non-string value for "${field}".`);
  }
  return val.slice(0, maxLen);
}

function requireIsoTimestamp(obj: Record<string, unknown>, field: string, ctx: string, fallback?: string): string {
  const raw = obj[field];
  if (raw === undefined || raw === null) {
    if (fallback) return fallback;
    throw new BackupValidationError(`Missing timestamp "${field}" in ${ctx}.`);
  }
  if (typeof raw !== 'string' || Number.isNaN(Date.parse(raw))) {
    throw new BackupValidationError(`Invalid timestamp "${field}" in ${ctx}.`);
  }
  return new Date(raw).toISOString();
}

function requireDateYmd(obj: Record<string, unknown>, field: string, ctx: string): string {
  const raw = obj[field];
  if (typeof raw !== 'string') {
    throw new BackupValidationError(`Invalid or missing date "${field}" in ${ctx}.`);
  }
  const ymd = raw.slice(0, 10);
  if (!isValidDateString(ymd)) {
    throw new BackupValidationError(`Invalid YYYY-MM-DD date "${field}" in ${ctx}.`);
  }
  return ymd;
}

export function computeDataCounts(data: Pick<BackupPayloadData, Exclude<keyof BackupPayloadData, 'settings'>>): BackupCounts {
  return {
    users: data.users.length,
    departments: data.departments.length,
    categories: data.categories.length,
    recurringRules: data.recurringRules.length,
    tasks: data.tasks.length,
    taskInstances: data.taskInstances.length,
    taskComments: data.taskComments.length,
    activityLogs: data.activityLogs.length,
    notifications: data.notifications.length,
  };
}

export function emptyCounts(): BackupCounts {
  return {
    users: 0,
    departments: 0,
    categories: 0,
    recurringRules: 0,
    tasks: 0,
    taskInstances: 0,
    taskComments: 0,
    activityLogs: 0,
    notifications: 0,
  };
}

export function sumCounts(counts: BackupCounts): number {
  return (
    counts.users +
    counts.departments +
    counts.categories +
    counts.recurringRules +
    counts.tasks +
    counts.taskInstances +
    counts.taskComments +
    counts.activityLogs +
    counts.notifications
  );
}

/**
 * Generates a complete, backward-compatible WorkHub JSON backup snapshot.
 * Password hashes (`userSecrets`) and active sessions are strictly excluded.
 */
export function buildBackupDocument(
  db: DatabaseState,
  storeInfo: { projectId: string; databaseId: string; workspaceId: string }
): WorkHubBackupDocument {
  const data: BackupPayloadData = {
    settings: JSON.parse(JSON.stringify(db.settings)) as WorkspaceSettings,
    departments: JSON.parse(JSON.stringify(db.departments)) as Department[],
    categories: JSON.parse(JSON.stringify(db.categories)) as Category[],
    users: JSON.parse(JSON.stringify(db.users)) as UserProfile[],
    recurringRules: JSON.parse(JSON.stringify(db.recurringRules)) as RecurringRule[],
    tasks: JSON.parse(JSON.stringify(db.tasks)) as TaskItem[],
    taskInstances: JSON.parse(JSON.stringify(db.taskInstances)) as TaskInstance[],
    taskComments: JSON.parse(JSON.stringify(db.taskComments)) as TaskComment[],
    activityLogs: JSON.parse(JSON.stringify(db.activityLogs)) as ActivityLog[],
    notifications: JSON.parse(JSON.stringify(db.notifications)) as AppNotification[],
  };

  return {
    backupVersion: CURRENT_BACKUP_VERSION,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    projectId: storeInfo.projectId,
    databaseId: storeInfo.databaseId,
    workspaceId: storeInfo.workspaceId,
    counts: computeDataCounts(data),
    data,
  };
}

export interface NormalizedBackup {
  filename: string;
  backupVersion: string;
  schemaVersion: number;
  backupCreatedAt: string;
  sourceWorkspaceId: string;
  counts: BackupCounts;
  data: BackupPayloadData;
  warnings: string[];
}

export function sanitizeBackupFilename(filename: string | undefined): string {
  const raw = typeof filename === 'string' ? filename.trim() : '';
  const base = raw ? raw.split(/[\\/]/).pop()?.trim() ?? '' : '';
  if (!base) return 'workhub-backup.json';
  return base.slice(0, 200);
}

export function validateAndNormalizeBackup(
  rawInput: unknown,
  meta?: { filename?: string; byteSize?: number }
): NormalizedBackup {
  const filename = sanitizeBackupFilename(meta?.filename);
  if (meta?.filename && !filename.toLowerCase().endsWith('.json')) {
    throw new BackupValidationError('Backup file must be a .json file.');
  }

  if (typeof meta?.byteSize === 'number' && meta.byteSize > MAX_BACKUP_FILE_BYTES) {
    throw new BackupValidationError(
      `Backup file exceeds maximum allowed size of ${Math.round(MAX_BACKUP_FILE_BYTES / (1024 * 1024))} MB.`,
      413
    );
  }

  let parsed: unknown = rawInput;
  if (typeof rawInput === 'string') {
    const byteLength = Buffer.byteLength(rawInput, 'utf8');
    if (byteLength > MAX_BACKUP_FILE_BYTES) {
      throw new BackupValidationError(
        `Backup file exceeds maximum allowed size of ${Math.round(MAX_BACKUP_FILE_BYTES / (1024 * 1024))} MB.`,
        413
      );
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      throw new BackupValidationError('Corrupted or malformed JSON backup file.');
    }
  }

  if (!isPlainObject(parsed)) {
    throw new BackupValidationError('Backup payload must be a valid JSON object.');
  }

  assertNoForbiddenKeys(parsed, 'backup');

  const estimatedBytes = Buffer.byteLength(JSON.stringify(parsed), 'utf8');
  if (estimatedBytes > MAX_BACKUP_FILE_BYTES) {
    throw new BackupValidationError(
      `Backup payload exceeds maximum allowed size of ${Math.round(MAX_BACKUP_FILE_BYTES / (1024 * 1024))} MB.`,
      413
    );
  }

  const warnings: string[] = [];

  // Validate backupVersion & schemaVersion (supports legacy exports lacking version fields)
  const rawVersion = parsed.backupVersion;
  const rawSchemaVersion = parsed.schemaVersion;
  let normalizedVersion = CURRENT_BACKUP_VERSION;
  let normalizedSchemaVersion = CURRENT_SCHEMA_VERSION;

  if (rawVersion === undefined && rawSchemaVersion === undefined) {
    normalizedVersion = 'legacy';
    normalizedSchemaVersion = 1;
    warnings.push('Legacy WorkHub backup format detected (pre-versioned). Fully compatible with current schema.');
  } else {
    if (rawVersion !== undefined) {
      if (typeof rawVersion !== 'string' || (rawVersion !== '1.0' && rawVersion !== '1' && rawVersion !== 'legacy')) {
        throw new BackupValidationError(`Incompatible backupVersion "${String(rawVersion)}". Supported versions: 1.0, legacy.`);
      }
      normalizedVersion = rawVersion === '1' ? '1.0' : rawVersion;
    }
    if (rawSchemaVersion !== undefined) {
      if (typeof rawSchemaVersion !== 'number' || rawSchemaVersion !== 1) {
        throw new BackupValidationError(
          `Incompatible backup schemaVersion "${String(rawSchemaVersion)}". Expected schemaVersion 1.`
        );
      }
      normalizedSchemaVersion = 1;
    }
  }

  const rawExportedAt = parsed.exportedAt;
  if (typeof rawExportedAt !== 'string' || Number.isNaN(Date.parse(rawExportedAt))) {
    throw new BackupValidationError('Missing or invalid "exportedAt" timestamp in backup file.');
  }
  const backupCreatedAt = new Date(rawExportedAt).toISOString();

  const sourceWorkspaceId =
    typeof parsed.workspaceId === 'string' && parsed.workspaceId.trim()
      ? parsed.workspaceId.trim().slice(0, 128)
      : 'unknown';

  if (sourceWorkspaceId === 'unknown') {
    warnings.push('Backup file does not specify a source workspaceId.');
  }

  const rawData = parsed.data;
  if (!isPlainObject(rawData)) {
    throw new BackupValidationError('Backup file is missing the required "data" object.');
  }

  const requiredCollections = [
    'settings',
    'departments',
    'categories',
    'users',
    'recurringRules',
    'tasks',
    'taskInstances',
    'taskComments',
    'activityLogs',
    'notifications',
  ] as const;

  for (const key of requiredCollections) {
    if (!(key in rawData)) {
      throw new BackupValidationError(`Backup is missing required table "${key}".`);
    }
  }

  if (!isPlainObject(rawData.settings)) {
    throw new BackupValidationError('Backup "data.settings" must be a valid object.');
  }
  const s = rawData.settings;
  const settings: WorkspaceSettings = {
    workspaceName:
      typeof s.workspaceName === 'string' && s.workspaceName.trim()
        ? s.workspaceName.trim().slice(0, 120)
        : 'Accounts WorkHub',
    timezone: typeof s.timezone === 'string' && s.timezone.trim() ? s.timezone.trim().slice(0, 64) : DEFAULT_TIMEZONE,
    defaultTheme: s.defaultTheme === 'dark' ? 'dark' : 'light',
    autoRolloverEnabled: typeof s.autoRolloverEnabled === 'boolean' ? s.autoRolloverEnabled : true,
    updatedAt: requireIsoTimestamp(s, 'updatedAt', 'settings', backupCreatedAt),
  };

  const ensureArray = (val: unknown, name: string): unknown[] => {
    if (!Array.isArray(val)) {
      throw new BackupValidationError(`Backup "data.${name}" must be an array.`);
    }
    return val;
  };

  // 1. Departments
  const deptIds = new Set<string>();
  const departments: Department[] = ensureArray(rawData.departments, 'departments').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid department entry at index ${idx}.`);
    const departmentId = requireNonEmptyString(item, 'departmentId', `departments[${idx}]`, 128);
    if (deptIds.has(departmentId)) {
      throw new BackupValidationError(`Duplicate departmentId "${departmentId}" found in backup.`);
    }
    deptIds.add(departmentId);
    return {
      departmentId,
      name: requireNonEmptyString(item, 'name', `departments[${idx}]`, 100),
      isActive: typeof item.isActive === 'boolean' ? item.isActive : true,
      createdAt: requireIsoTimestamp(item, 'createdAt', `departments[${idx}]`, backupCreatedAt),
    };
  });
  if (departments.length === 0) {
    throw new BackupValidationError('Backup must contain at least one department.');
  }

  // 2. Categories
  const catIds = new Set<string>();
  const categories: Category[] = ensureArray(rawData.categories, 'categories').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid category entry at index ${idx}.`);
    const categoryId = requireNonEmptyString(item, 'categoryId', `categories[${idx}]`, 128);
    if (catIds.has(categoryId)) {
      throw new BackupValidationError(`Duplicate categoryId "${categoryId}" found in backup.`);
    }
    catIds.add(categoryId);
    const rawColor = typeof item.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(item.color) ? item.color : '#6652ED';
    return {
      categoryId,
      name: requireNonEmptyString(item, 'name', `categories[${idx}]`, 100),
      color: rawColor,
      isActive: typeof item.isActive === 'boolean' ? item.isActive : true,
      createdAt: requireIsoTimestamp(item, 'createdAt', `categories[${idx}]`, backupCreatedAt),
    };
  });
  if (categories.length === 0) {
    throw new BackupValidationError('Backup must contain at least one category.');
  }

  // 3. Users
  const userIds = new Set<string>();
  const usernamesLower = new Set<string>();
  const users: UserProfile[] = ensureArray(rawData.users, 'users').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid user entry at index ${idx}.`);
    const userId = requireNonEmptyString(item, 'userId', `users[${idx}]`, 128);
    if (userIds.has(userId)) {
      throw new BackupValidationError(`Duplicate userId "${userId}" found in backup.`);
    }
    userIds.add(userId);
    const username = requireNonEmptyString(item, 'username', `users[${idx}]`, 64).toLowerCase();
    if (usernamesLower.has(username)) {
      throw new BackupValidationError(`Duplicate username "@${username}" found in backup.`);
    }
    usernamesLower.add(username);
    const role = String(item.role) as UserRole;
    if (!ALLOWED_ROLES.has(role)) {
      throw new BackupValidationError(`Invalid role "${String(item.role)}" in users[${idx}].`);
    }
    const departmentId = requireNonEmptyString(item, 'departmentId', `users[${idx}]`, 128);
    if (!deptIds.has(departmentId)) {
      throw new BackupValidationError(
        `User "${username}" references unknown departmentId "${departmentId}".`
      );
    }
    return {
      userId,
      fullName: requireNonEmptyString(item, 'fullName', `users[${idx}]`, 120),
      username,
      role,
      departmentId,
      isActive: typeof item.isActive === 'boolean' ? item.isActive : true,
      themePreference: item.themePreference === 'dark' ? 'dark' : 'light',
      notificationsEnabled: typeof item.notificationsEnabled === 'boolean' ? item.notificationsEnabled : true,
      createdAt: requireIsoTimestamp(item, 'createdAt', `users[${idx}]`, backupCreatedAt),
      updatedAt: requireIsoTimestamp(item, 'updatedAt', `users[${idx}]`, backupCreatedAt),
    };
  });

  // 4. Recurring Rules
  const ruleIds = new Set<string>();
  const recurringRules: RecurringRule[] = ensureArray(rawData.recurringRules, 'recurringRules').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid recurring rule entry at index ${idx}.`);
    const ruleId = requireNonEmptyString(item, 'ruleId', `recurringRules[${idx}]`, 128);
    if (ruleIds.has(ruleId)) {
      throw new BackupValidationError(`Duplicate ruleId "${ruleId}" found in backup.`);
    }
    ruleIds.add(ruleId);
    const assignedTo = requireNonEmptyString(item, 'assignedTo', `recurringRules[${idx}]`, 128);
    const createdBy = requireNonEmptyString(item, 'createdBy', `recurringRules[${idx}]`, 128);
    const categoryId = requireNonEmptyString(item, 'categoryId', `recurringRules[${idx}]`, 128);
    if (!userIds.has(assignedTo)) {
      throw new BackupValidationError(`Recurring rule "${ruleId}" references missing user "${assignedTo}".`);
    }
    if (!userIds.has(createdBy)) {
      throw new BackupValidationError(`Recurring rule "${ruleId}" references missing creator "${createdBy}".`);
    }
    if (!catIds.has(categoryId)) {
      throw new BackupValidationError(`Recurring rule "${ruleId}" references missing category "${categoryId}".`);
    }
    const frequency = String(item.frequency) as RecurrenceFrequency;
    if (!ALLOWED_RECUR_FREQUENCIES.has(frequency)) {
      throw new BackupValidationError(`Invalid frequency "${String(item.frequency)}" in recurring rule "${ruleId}".`);
    }
    const priority = String(item.priority) as TaskPriority;
    if (!ALLOWED_PRIORITIES.has(priority)) {
      throw new BackupValidationError(`Invalid priority "${String(item.priority)}" in recurring rule "${ruleId}".`);
    }
    const weekdays = Array.isArray(item.weekdays)
      ? item.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      : [];
    const startDate = requireDateYmd(item, 'startDate', `recurringRules[${idx}]`);
    const endDate = item.endDate ? requireDateYmd(item, 'endDate', `recurringRules[${idx}]`) : undefined;
    if (endDate && endDate < startDate) {
      throw new BackupValidationError(`Recurring rule "${ruleId}" has endDate before startDate.`);
    }
    const monthlyMode =
      item.monthlyMode === 'WEEKDAY_PATTERN' || item.monthlyMode === 'DAY_OF_MONTH'
        ? item.monthlyMode
        : undefined;
    const rawOrdinal =
      item.monthlyWeekOrdinal !== undefined && item.monthlyWeekOrdinal !== null
        ? Number(item.monthlyWeekOrdinal)
        : undefined;
    const monthlyWeekOrdinal =
      rawOrdinal !== undefined && [1, 2, 3, 4, -1].includes(rawOrdinal) ? rawOrdinal : undefined;
    const rawMonthlyWeekday =
      item.monthlyWeekday !== undefined && item.monthlyWeekday !== null
        ? Number(item.monthlyWeekday)
        : undefined;
    const monthlyWeekday =
      rawMonthlyWeekday !== undefined && Number.isInteger(rawMonthlyWeekday) && rawMonthlyWeekday >= 0 && rawMonthlyWeekday <= 6
        ? rawMonthlyWeekday
        : undefined;
    const customUnit =
      item.customUnit === 'DAYS' || item.customUnit === 'WEEKS' || item.customUnit === 'MONTHS'
        ? item.customUnit
        : undefined;
    const rawCustomInterval =
      item.customInterval !== undefined && item.customInterval !== null
        ? Number(item.customInterval)
        : undefined;
    const customInterval =
      rawCustomInterval !== undefined && Number.isInteger(rawCustomInterval) && rawCustomInterval >= 1 && rawCustomInterval <= 365
        ? rawCustomInterval
        : undefined;
    const status =
      item.status === 'ACTIVE' || item.status === 'PAUSED' || item.status === 'CANCELLED'
        ? item.status
        : undefined;
    const isActive = status ? status === 'ACTIVE' : typeof item.isActive === 'boolean' ? item.isActive : true;
    return {
      ruleId,
      title: requireNonEmptyString(item, 'title', `recurringRules[${idx}]`, 200),
      description: optionalString(item, 'description', 10000) ?? '',
      assignedTo,
      createdBy,
      frequency,
      weekdays,
      monthlyDay:
        item.monthlyDay !== undefined && item.monthlyDay !== null ? Number(item.monthlyDay) : undefined,
      ...(monthlyMode ? { monthlyMode } : {}),
      ...(monthlyWeekOrdinal !== undefined ? { monthlyWeekOrdinal } : {}),
      ...(monthlyWeekday !== undefined ? { monthlyWeekday } : {}),
      customIntervalDays:
        item.customIntervalDays !== undefined && item.customIntervalDays !== null
          ? Number(item.customIntervalDays)
          : undefined,
      ...(customUnit ? { customUnit } : {}),
      ...(customInterval !== undefined ? { customInterval } : {}),
      startDate,
      ...(endDate ? { endDate } : {}),
      priority,
      categoryId,
      isLocked: typeof item.isLocked === 'boolean' ? item.isLocked : false,
      isActive,
      ...(status ? { status } : {}),
      createdAt: requireIsoTimestamp(item, 'createdAt', `recurringRules[${idx}]`, backupCreatedAt),
      updatedAt: requireIsoTimestamp(item, 'updatedAt', `recurringRules[${idx}]`, backupCreatedAt),
    };
  });

  // 5. Tasks
  const taskIds = new Set<string>();
  const tasks: TaskItem[] = ensureArray(rawData.tasks, 'tasks').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid task entry at index ${idx}.`);
    const taskId = requireNonEmptyString(item, 'taskId', `tasks[${idx}]`, 128);
    if (taskIds.has(taskId)) {
      throw new BackupValidationError(`Duplicate taskId "${taskId}" found in backup.`);
    }
    taskIds.add(taskId);
    const assignedTo = requireNonEmptyString(item, 'assignedTo', `tasks[${idx}]`, 128);
    const createdBy = requireNonEmptyString(item, 'createdBy', `tasks[${idx}]`, 128);
    const categoryId = requireNonEmptyString(item, 'categoryId', `tasks[${idx}]`, 128);
    if (!userIds.has(assignedTo)) {
      throw new BackupValidationError(`Task "${taskId}" references missing user "${assignedTo}".`);
    }
    if (!userIds.has(createdBy)) {
      throw new BackupValidationError(`Task "${taskId}" references missing creator "${createdBy}".`);
    }
    if (!catIds.has(categoryId)) {
      throw new BackupValidationError(`Task "${taskId}" references missing category "${categoryId}".`);
    }
    const recurringRuleId = optionalString(item, 'recurringRuleId', 128);
    if (recurringRuleId && !ruleIds.has(recurringRuleId)) {
      throw new BackupValidationError(`Task "${taskId}" references missing recurringRuleId "${recurringRuleId}".`);
    }
    const completedBy = optionalString(item, 'completedBy', 128);
    if (completedBy && !userIds.has(completedBy)) {
      throw new BackupValidationError(`Task "${taskId}" references missing completedBy user "${completedBy}".`);
    }
    const priority = String(item.priority) as TaskPriority;
    if (!ALLOWED_PRIORITIES.has(priority)) {
      throw new BackupValidationError(`Invalid priority "${String(item.priority)}" in task "${taskId}".`);
    }
    const status = String(item.status) as TaskStatus;
    if (!ALLOWED_STATUSES.has(status)) {
      throw new BackupValidationError(`Invalid status "${String(item.status)}" in task "${taskId}".`);
    }
    const frequency = String(item.frequency) as TaskFrequency;
    if (!ALLOWED_FREQUENCIES.has(frequency)) {
      throw new BackupValidationError(`Invalid frequency "${String(item.frequency)}" in task "${taskId}".`);
    }
    const carriedForwardCount = Number(item.carriedForwardCount ?? 0);
    if (!Number.isInteger(carriedForwardCount) || carriedForwardCount < 0) {
      throw new BackupValidationError(`Invalid carriedForwardCount in task "${taskId}".`);
    }
    const startDate = requireDateYmd(item, 'startDate', `tasks[${idx}]`);
    const dueDate = requireDateYmd(item, 'dueDate', `tasks[${idx}]`);
    const originalDueDate = requireDateYmd(item, 'originalDueDate', `tasks[${idx}]`);
    const lastRolledOverDate = item.lastRolledOverDate
      ? requireDateYmd(item, 'lastRolledOverDate', `tasks[${idx}]`)
      : undefined;
    const completedAt = item.completedAt
      ? requireIsoTimestamp(item, 'completedAt', `tasks[${idx}]`)
      : undefined;
    const instanceId = optionalString(item, 'instanceId', 128);
    return {
      taskId,
      title: requireNonEmptyString(item, 'title', `tasks[${idx}]`, 200),
      description: optionalString(item, 'description', 20000) ?? '',
      assignedTo,
      createdBy,
      categoryId,
      priority,
      status,
      isRecurring: Boolean(item.isRecurring),
      ...(recurringRuleId ? { recurringRuleId } : {}),
      ...(instanceId ? { instanceId } : {}),
      frequency,
      isLocked: Boolean(item.isLocked),
      startDate,
      dueDate,
      originalDueDate,
      carriedForwardCount,
      ...(lastRolledOverDate ? { lastRolledOverDate } : {}),
      ...(completedAt ? { completedAt } : {}),
      ...(completedBy ? { completedBy } : {}),
      createdAt: requireIsoTimestamp(item, 'createdAt', `tasks[${idx}]`, backupCreatedAt),
      updatedAt: requireIsoTimestamp(item, 'updatedAt', `tasks[${idx}]`, backupCreatedAt),
    };
  });

  // 6. Task Instances
  const instanceIds = new Set<string>();
  const instanceTaskIds = new Set<string>();
  const instanceScheduleKeys = new Set<string>();
  const taskInstances: TaskInstance[] = ensureArray(rawData.taskInstances, 'taskInstances').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid taskInstance entry at index ${idx}.`);
    const instanceId = requireNonEmptyString(item, 'instanceId', `taskInstances[${idx}]`, 128);
    if (instanceIds.has(instanceId)) {
      throw new BackupValidationError(`Duplicate instanceId "${instanceId}" found in backup.`);
    }
    instanceIds.add(instanceId);
    const recurringRuleId = requireNonEmptyString(item, 'recurringRuleId', `taskInstances[${idx}]`, 128);
    const taskId = requireNonEmptyString(item, 'taskId', `taskInstances[${idx}]`, 128);
    const assignedTo = requireNonEmptyString(item, 'assignedTo', `taskInstances[${idx}]`, 128);
    if (!ruleIds.has(recurringRuleId)) {
      throw new BackupValidationError(`TaskInstance "${instanceId}" references missing rule "${recurringRuleId}".`);
    }
    if (!taskIds.has(taskId)) {
      throw new BackupValidationError(`TaskInstance "${instanceId}" references missing task "${taskId}".`);
    }
    if (!userIds.has(assignedTo)) {
      throw new BackupValidationError(`TaskInstance "${instanceId}" references missing user "${assignedTo}".`);
    }
    if (instanceTaskIds.has(taskId)) {
      throw new BackupValidationError(`Duplicate taskInstance mapping for taskId "${taskId}".`);
    }
    instanceTaskIds.add(taskId);
    const scheduledDate = requireDateYmd(item, 'scheduledDate', `taskInstances[${idx}]`);
    const scheduleKey = `${recurringRuleId}::${scheduledDate}`;
    if (instanceScheduleKeys.has(scheduleKey)) {
      throw new BackupValidationError(
        `Duplicate recurring schedule "${scheduledDate}" for rule "${recurringRuleId}" in taskInstances.`
      );
    }
    instanceScheduleKeys.add(scheduleKey);
    const status = String(item.status) as TaskStatus;
    if (!ALLOWED_STATUSES.has(status)) {
      throw new BackupValidationError(`Invalid status "${String(item.status)}" in taskInstance "${instanceId}".`);
    }
    const carriedForwardCount = Number(item.carriedForwardCount ?? 0);
    if (!Number.isInteger(carriedForwardCount) || carriedForwardCount < 0) {
      throw new BackupValidationError(`Invalid carriedForwardCount in taskInstance "${instanceId}".`);
    }
    const lastRolledOverDate = item.lastRolledOverDate
      ? requireDateYmd(item, 'lastRolledOverDate', `taskInstances[${idx}]`)
      : undefined;
    const completedAt = item.completedAt
      ? requireIsoTimestamp(item, 'completedAt', `taskInstances[${idx}]`)
      : undefined;
    return {
      instanceId,
      recurringRuleId,
      taskId,
      scheduledDate,
      currentDueDate: requireDateYmd(item, 'currentDueDate', `taskInstances[${idx}]`),
      originalDueDate: requireDateYmd(item, 'originalDueDate', `taskInstances[${idx}]`),
      assignedTo,
      status,
      carriedForwardCount,
      ...(lastRolledOverDate ? { lastRolledOverDate } : {}),
      ...(completedAt ? { completedAt } : {}),
      createdAt: requireIsoTimestamp(item, 'createdAt', `taskInstances[${idx}]`, backupCreatedAt),
    };
  });

  // 7. Task Comments
  const commentIds = new Set<string>();
  const taskComments: TaskComment[] = ensureArray(rawData.taskComments, 'taskComments').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid taskComment entry at index ${idx}.`);
    const commentId = requireNonEmptyString(item, 'commentId', `taskComments[${idx}]`, 128);
    if (commentIds.has(commentId)) {
      throw new BackupValidationError(`Duplicate commentId "${commentId}" found in backup.`);
    }
    commentIds.add(commentId);
    const taskId = requireNonEmptyString(item, 'taskId', `taskComments[${idx}]`, 128);
    const userId = requireNonEmptyString(item, 'userId', `taskComments[${idx}]`, 128);
    if (!taskIds.has(taskId)) {
      throw new BackupValidationError(`Comment "${commentId}" references missing task "${taskId}".`);
    }
    if (!userIds.has(userId)) {
      throw new BackupValidationError(`Comment "${commentId}" references missing user "${userId}".`);
    }
    const instanceId = optionalString(item, 'instanceId', 128);
    if (instanceId && !instanceIds.has(instanceId)) {
      throw new BackupValidationError(`Comment "${commentId}" references missing instance "${instanceId}".`);
    }
    const userRole = String(item.userRole) as UserRole;
    if (!ALLOWED_ROLES.has(userRole)) {
      throw new BackupValidationError(`Invalid userRole "${String(item.userRole)}" in comment "${commentId}".`);
    }
    return {
      commentId,
      taskId,
      ...(instanceId ? { instanceId } : {}),
      userId,
      userName: requireNonEmptyString(item, 'userName', `taskComments[${idx}]`, 120),
      userRole,
      message: requireNonEmptyString(item, 'message', `taskComments[${idx}]`, 10000),
      createdAt: requireIsoTimestamp(item, 'createdAt', `taskComments[${idx}]`, backupCreatedAt),
    };
  });

  // 8. Activity Logs
  const logIds = new Set<string>();
  const activityLogs: ActivityLog[] = ensureArray(rawData.activityLogs, 'activityLogs').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid activityLog entry at index ${idx}.`);
    const logId = requireNonEmptyString(item, 'logId', `activityLogs[${idx}]`, 128);
    if (logIds.has(logId)) {
      throw new BackupValidationError(`Duplicate logId "${logId}" found in backup.`);
    }
    logIds.add(logId);
    const userId = requireNonEmptyString(item, 'userId', `activityLogs[${idx}]`, 128);
    if (!userIds.has(userId)) {
      throw new BackupValidationError(`Activity log "${logId}" references missing user "${userId}".`);
    }
    const action = String(item.action) as ActivityAction;
    if (!ALLOWED_ACTIVITY_ACTIONS.has(action)) {
      throw new BackupValidationError(`Invalid activity action "${String(item.action)}" in log "${logId}".`);
    }
    const taskTitle = optionalString(item, 'taskTitle', 200);
    const instanceId = optionalString(item, 'instanceId', 128);
    return {
      logId,
      taskId: requireNonEmptyString(item, 'taskId', `activityLogs[${idx}]`, 128),
      ...(taskTitle ? { taskTitle } : {}),
      ...(instanceId ? { instanceId } : {}),
      userId,
      userName: requireNonEmptyString(item, 'userName', `activityLogs[${idx}]`, 120),
      action,
      changes: optionalString(item, 'changes', 4000) ?? '',
      timestamp: requireIsoTimestamp(item, 'timestamp', `activityLogs[${idx}]`, backupCreatedAt),
    };
  });

  // 9. Notifications
  const notificationIds = new Set<string>();
  const notifications: AppNotification[] = ensureArray(rawData.notifications, 'notifications').map((item, idx) => {
    if (!isPlainObject(item)) throw new BackupValidationError(`Invalid notification entry at index ${idx}.`);
    const notificationId = requireNonEmptyString(item, 'notificationId', `notifications[${idx}]`, 128);
    if (notificationIds.has(notificationId)) {
      throw new BackupValidationError(`Duplicate notificationId "${notificationId}" found in backup.`);
    }
    notificationIds.add(notificationId);
    const userId = requireNonEmptyString(item, 'userId', `notifications[${idx}]`, 128);
    if (!userIds.has(userId)) {
      throw new BackupValidationError(`Notification "${notificationId}" references missing user "${userId}".`);
    }
    const taskId = optionalString(item, 'taskId', 128);
    if (taskId && !taskIds.has(taskId)) {
      throw new BackupValidationError(`Notification "${notificationId}" references missing task "${taskId}".`);
    }
    const type = String(item.type) as AppNotification['type'];
    if (!ALLOWED_NOTIFICATION_TYPES.has(type)) {
      throw new BackupValidationError(`Invalid notification type "${String(item.type)}" in "${notificationId}".`);
    }
    return {
      notificationId,
      userId,
      title: requireNonEmptyString(item, 'title', `notifications[${idx}]`, 200),
      message: requireNonEmptyString(item, 'message', `notifications[${idx}]`, 4000),
      type,
      ...(taskId ? { taskId } : {}),
      isRead: Boolean(item.isRead),
      createdAt: requireIsoTimestamp(item, 'createdAt', `notifications[${idx}]`, backupCreatedAt),
    };
  });

  const data: BackupPayloadData = {
    settings,
    departments,
    categories,
    users,
    recurringRules,
    tasks,
    taskInstances,
    taskComments,
    activityLogs,
    notifications,
  };

  return {
    filename,
    backupVersion: normalizedVersion,
    schemaVersion: normalizedSchemaVersion,
    backupCreatedAt,
    sourceWorkspaceId,
    counts: computeDataCounts(data),
    data,
    warnings,
  };
}

interface MergePlan {
  toImport: BackupCounts;
  toSkip: BackupCounts;
  userIdRemap: Map<string, string>;
  importedDeptIds: Set<string>;
  importedCatIds: Set<string>;
  importedUserIds: Set<string>;
  importedRuleIds: Set<string>;
  importedTaskIds: Set<string>;
  importedInstanceIds: Set<string>;
  importedCommentIds: Set<string>;
  importedLogIds: Set<string>;
  importedNotificationIds: Set<string>;
  conflicts: string[];
}

function buildMergePlan(normalized: NormalizedBackup, currentDb: DatabaseState): MergePlan {
  const toImport = emptyCounts();
  const toSkip = emptyCounts();
  const conflicts: string[] = [];

  const existingDeptIds = new Set(currentDb.departments.map((d) => d.departmentId));
  const importedDeptIds = new Set<string>();
  for (const d of normalized.data.departments) {
    if (existingDeptIds.has(d.departmentId)) {
      toSkip.departments += 1;
    } else {
      importedDeptIds.add(d.departmentId);
      toImport.departments += 1;
    }
  }
  if (toSkip.departments > 0) {
    conflicts.push(`${toSkip.departments} existing department(s) match current IDs and will be kept intact.`);
  }

  const existingCatIds = new Set(currentDb.categories.map((c) => c.categoryId));
  const importedCatIds = new Set<string>();
  for (const c of normalized.data.categories) {
    if (existingCatIds.has(c.categoryId)) {
      toSkip.categories += 1;
    } else {
      importedCatIds.add(c.categoryId);
      toImport.categories += 1;
    }
  }
  if (toSkip.categories > 0) {
    conflicts.push(`${toSkip.categories} existing category(s) match current IDs and will be kept intact.`);
  }

  const existingUserIds = new Set(currentDb.users.map((u) => u.userId));
  const existingUserByUsername = new Map(currentDb.users.map((u) => [u.username.toLowerCase(), u]));
  const userIdRemap = new Map<string, string>();
  const importedUserIds = new Set<string>();
  let usernameConflictCount = 0;

  for (const u of normalized.data.users) {
    if (existingUserIds.has(u.userId)) {
      toSkip.users += 1;
      continue;
    }
    const sameUsernameUser = existingUserByUsername.get(u.username.toLowerCase());
    if (sameUsernameUser) {
      toSkip.users += 1;
      usernameConflictCount += 1;
      userIdRemap.set(u.userId, sameUsernameUser.userId);
      continue;
    }
    importedUserIds.add(u.userId);
    toImport.users += 1;
  }
  if (toSkip.users > 0) {
    const extraNote =
      usernameConflictCount > 0 ? ` (${usernameConflictCount} matched existing username)` : '';
    conflicts.push(`${toSkip.users} user(s) already exist and will be skipped${extraNote}.`);
  }

  const existingRuleIds = new Set(currentDb.recurringRules.map((r) => r.ruleId));
  const importedRuleIds = new Set<string>();
  for (const r of normalized.data.recurringRules) {
    if (existingRuleIds.has(r.ruleId)) {
      toSkip.recurringRules += 1;
    } else {
      importedRuleIds.add(r.ruleId);
      toImport.recurringRules += 1;
    }
  }

  const existingTaskIds = new Set(currentDb.tasks.map((t) => t.taskId));
  const importedTaskIds = new Set<string>();
  for (const t of normalized.data.tasks) {
    if (existingTaskIds.has(t.taskId)) {
      toSkip.tasks += 1;
    } else {
      importedTaskIds.add(t.taskId);
      toImport.tasks += 1;
    }
  }
  if (toSkip.tasks > 0) {
    conflicts.push(`${toSkip.tasks} existing task(s) match current IDs and will be skipped.`);
  }

  const existingInstanceIds = new Set(currentDb.taskInstances.map((ti) => ti.instanceId));
  const existingInstanceTaskIds = new Set(currentDb.taskInstances.map((ti) => ti.taskId));
  const existingInstanceSchedules = new Set(
    currentDb.taskInstances.map((ti) => `${ti.recurringRuleId}::${ti.scheduledDate}`)
  );
  const importedInstanceIds = new Set<string>();
  for (const ti of normalized.data.taskInstances) {
    const scheduleKey = `${ti.recurringRuleId}::${ti.scheduledDate}`;
    if (
      existingInstanceIds.has(ti.instanceId) ||
      existingInstanceTaskIds.has(ti.taskId) ||
      existingInstanceSchedules.has(scheduleKey)
    ) {
      toSkip.taskInstances += 1;
    } else {
      importedInstanceIds.add(ti.instanceId);
      existingInstanceTaskIds.add(ti.taskId);
      existingInstanceSchedules.add(scheduleKey);
      toImport.taskInstances += 1;
    }
  }

  const existingCommentIds = new Set(currentDb.taskComments.map((c) => c.commentId));
  const importedCommentIds = new Set<string>();
  for (const c of normalized.data.taskComments) {
    if (existingCommentIds.has(c.commentId)) {
      toSkip.taskComments += 1;
    } else {
      importedCommentIds.add(c.commentId);
      toImport.taskComments += 1;
    }
  }

  const existingLogIds = new Set(currentDb.activityLogs.map((l) => l.logId));
  const importedLogIds = new Set<string>();
  for (const l of normalized.data.activityLogs) {
    if (existingLogIds.has(l.logId)) {
      toSkip.activityLogs += 1;
    } else {
      importedLogIds.add(l.logId);
      toImport.activityLogs += 1;
    }
  }

  const existingNotificationIds = new Set(currentDb.notifications.map((n) => n.notificationId));
  const importedNotificationIds = new Set<string>();
  for (const n of normalized.data.notifications) {
    if (existingNotificationIds.has(n.notificationId)) {
      toSkip.notifications += 1;
    } else {
      importedNotificationIds.add(n.notificationId);
      toImport.notifications += 1;
    }
  }

  return {
    toImport,
    toSkip,
    userIdRemap,
    importedDeptIds,
    importedCatIds,
    importedUserIds,
    importedRuleIds,
    importedTaskIds,
    importedInstanceIds,
    importedCommentIds,
    importedLogIds,
    importedNotificationIds,
    conflicts,
  };
}

export function previewWorkspaceBackup(
  rawInput: unknown,
  currentDb: DatabaseState,
  targetWorkspaceId: string,
  meta?: { filename?: string; byteSize?: number }
): BackupPreviewResponse {
  const normalized = validateAndNormalizeBackup(rawInput, meta);
  const warnings = [...normalized.warnings];

  if (normalized.sourceWorkspaceId !== 'unknown' && normalized.sourceWorkspaceId !== targetWorkspaceId) {
    warnings.push(
      `Source workspace (${normalized.sourceWorkspaceId}) differs from current workspace (${targetWorkspaceId}). Restore will safely isolate records to the current workspace.`
    );
  }

  const hasActiveManager = normalized.data.users.some((u) => u.role === 'MANAGER' && u.isActive);
  if (!hasActiveManager) {
    warnings.push(
      'Backup contains no active Manager profile. Your current Manager account and active session will be preserved automatically.'
    );
  }

  warnings.push(
    'Password hashes and active sessions are excluded from backups for security. Existing user passwords remain intact; newly added users require a Manager password reset.'
  );

  const plan = buildMergePlan(normalized, currentDb);

  return {
    valid: true,
    filename: normalized.filename,
    backupVersion: normalized.backupVersion,
    schemaVersion: normalized.schemaVersion,
    backupCreatedAt: normalized.backupCreatedAt,
    sourceWorkspaceId: normalized.sourceWorkspaceId,
    targetWorkspaceId: targetWorkspaceId,
    totalRecords: sumCounts(normalized.counts),
    counts: normalized.counts,
    mergeEstimate: {
      toImport: plan.toImport,
      toSkip: plan.toSkip,
      totalToImport: sumCounts(plan.toImport),
      totalToSkip: sumCounts(plan.toSkip),
    },
    warnings,
    conflicts: plan.conflicts,
    canMerge: true,
    canReplace: true,
  };
}

function verifyDatabaseStateIntegrity(db: DatabaseState): number {
  const deptIds = new Set(db.departments.map((d) => d.departmentId));
  const catIds = new Set(db.categories.map((c) => c.categoryId));
  const userIds = new Set(db.users.map((u) => u.userId));
  const ruleIds = new Set(db.recurringRules.map((r) => r.ruleId));
  const taskIds = new Set(db.tasks.map((t) => t.taskId));
  const instanceIds = new Set(db.taskInstances.map((ti) => ti.instanceId));

  if (db.departments.length === 0 || db.categories.length === 0) {
    throw new BackupValidationError('Post-restore verification failed: departments or categories empty.', 500);
  }
  const hasManager = db.users.some((u) => u.role === 'MANAGER' && u.isActive);
  if (!hasManager) {
    throw new BackupValidationError('Post-restore verification failed: no active Manager remains.', 500);
  }
  for (const u of db.users) {
    if (!deptIds.has(u.departmentId)) {
      throw new BackupValidationError(`Post-restore FK check failed for user "${u.userId}".`, 500);
    }
  }
  for (const r of db.recurringRules) {
    if (!userIds.has(r.assignedTo) || !userIds.has(r.createdBy) || !catIds.has(r.categoryId)) {
      throw new BackupValidationError(`Post-restore FK check failed for recurring rule "${r.ruleId}".`, 500);
    }
  }
  for (const t of db.tasks) {
    if (!userIds.has(t.assignedTo) || !userIds.has(t.createdBy) || !catIds.has(t.categoryId)) {
      throw new BackupValidationError(`Post-restore FK check failed for task "${t.taskId}".`, 500);
    }
    if (t.recurringRuleId && !ruleIds.has(t.recurringRuleId)) {
      throw new BackupValidationError(`Post-restore rule FK check failed for task "${t.taskId}".`, 500);
    }
  }
  for (const ti of db.taskInstances) {
    if (!ruleIds.has(ti.recurringRuleId) || !taskIds.has(ti.taskId) || !userIds.has(ti.assignedTo)) {
      throw new BackupValidationError(`Post-restore FK check failed for taskInstance "${ti.instanceId}".`, 500);
    }
  }
  for (const c of db.taskComments) {
    if (!taskIds.has(c.taskId) || !userIds.has(c.userId) || (c.instanceId && !instanceIds.has(c.instanceId))) {
      throw new BackupValidationError(`Post-restore FK check failed for comment "${c.commentId}".`, 500);
    }
  }
  for (const n of db.notifications) {
    if (!userIds.has(n.userId) || (n.taskId && !taskIds.has(n.taskId))) {
      throw new BackupValidationError(`Post-restore FK check failed for notification "${n.notificationId}".`, 500);
    }
  }

  return sumCounts(computeDataCounts(db));
}

function remapUserId(id: string, map: Map<string, string>): string {
  return map.get(id) ?? id;
}

export async function createAndVerifySafetyBackup(params: {
  actingUser: UserProfile;
  reason: string;
}): Promise<SafetyBackupSummary> {
  const storeInfo = getActiveStoreInfo();
  const currentDb = await readDb();
  const doc = buildBackupDocument(currentDb, storeInfo);
  const payloadJson = JSON.stringify(doc);
  const byteSize = Buffer.byteLength(payloadJson, 'utf8');

  // Verify snapshot parses back cleanly and matches current counts
  const reparsed = validateAndNormalizeBackup(payloadJson, {
    filename: 'safety-backup.json',
    byteSize,
  });
  const expectedCounts = computeDataCounts(currentDb);
  if (
    reparsed.counts.tasks !== expectedCounts.tasks ||
    reparsed.counts.users !== expectedCounts.users ||
    reparsed.counts.departments !== expectedCounts.departments
  ) {
    throw new Error('Safety backup verification count mismatch.');
  }

  const safetyBackupId = makeBackupId('sbk');
  const createdAt = new Date().toISOString();
  const saved = await saveWorkspaceSafetyBackup(
    {
      safetyBackupId,
      createdBy: params.actingUser.userId,
      createdByName: params.actingUser.fullName,
      reason: params.reason,
      counts: expectedCounts,
      payloadJson,
      byteSize,
      createdAt,
    },
    MAX_SAFETY_BACKUPS_PER_WORKSPACE
  );

  // Read-back verification to guarantee persistence before any mutation occurs
  const persisted = await getWorkspaceSafetyBackup(saved.safetyBackupId);
  if (!persisted || persisted.summary.safetyBackupId !== saved.safetyBackupId) {
    throw new Error('Safety backup could not be verified after persistence.');
  }

  return saved;
}

export async function recordExportHistoryEntry(params: {
  actingUser: UserProfile;
  filename: string;
  counts: BackupCounts;
  exportedAt: string;
}): Promise<void> {
  const total = sumCounts(params.counts);
  const entry: BackupHistoryRecord = {
    historyId: makeBackupId('bh'),
    operationType: 'EXPORT',
    restoreMode: null,
    filename: params.filename,
    backupVersion: CURRENT_BACKUP_VERSION,
    backupDate: params.exportedAt,
    restoreDate: null,
    managerUserId: params.actingUser.userId,
    managerName: params.actingUser.fullName,
    importedCount: 0,
    skippedCount: 0,
    status: 'SUCCESS',
    safetyBackupId: null,
    summary: `Exported ${total} workspace records (${params.counts.tasks} tasks, ${params.counts.users} users).`,
    createdAt: new Date().toISOString(),
  };
  await recordWorkspaceBackupHistory(entry);
}

export async function executeWorkspaceRestore(params: {
  rawPayload: unknown;
  mode: RestoreMode;
  confirm: boolean;
  confirmReplace?: boolean;
  filename?: string;
  byteSize?: number;
  actingUser: UserProfile;
  actingSessionId?: string;
}): Promise<BackupRestoreResponse> {
  if (params.mode !== 'MERGE' && params.mode !== 'REPLACE') {
    throw new BackupValidationError('Restore mode must be either MERGE or REPLACE.');
  }
  if (!params.confirm) {
    throw new BackupValidationError('Explicit manager confirmation is required before restoring a backup.');
  }
  if (params.mode === 'REPLACE' && !params.confirmReplace) {
    throw new BackupValidationError(
      'Replace Workspace Data requires explicit destructive replacement confirmation.'
    );
  }

  const storeInfo = getActiveStoreInfo();
  const normalized = validateAndNormalizeBackup(params.rawPayload, {
    filename: params.filename,
    byteSize: params.byteSize,
  });

  // Step 1: Validate preview/compatibility first before creating safety snapshot or touching data
  const preReadDb = await readDb();
  const prePreview = previewWorkspaceBackup(params.rawPayload, preReadDb, storeInfo.workspaceId, {
    filename: params.filename,
    byteSize: params.byteSize,
  });

  // Step 2: Create & verify automatic safety backup BEFORE any restore mutation
  let safetyBackup: SafetyBackupSummary;
  try {
    safetyBackup = await createAndVerifySafetyBackup({
      actingUser: params.actingUser,
      reason: `PRE_${params.mode}_RESTORE`,
    });
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : 'Safety backup failed';
    await recordWorkspaceBackupHistory({
      historyId: makeBackupId('bh'),
      operationType: params.mode === 'MERGE' ? 'RESTORE_MERGE' : 'RESTORE_REPLACE',
      restoreMode: params.mode,
      filename: normalized.filename,
      backupVersion: normalized.backupVersion,
      backupDate: normalized.backupCreatedAt,
      restoreDate: null,
      managerUserId: params.actingUser.userId,
      managerName: params.actingUser.fullName,
      importedCount: 0,
      skippedCount: 0,
      status: 'ABORTED',
      safetyBackupId: null,
      summary: `Restore aborted because pre-restore safety backup failed: ${safeMsg}`,
      createdAt: new Date().toISOString(),
    }).catch(() => {});
    throw err;
  }

  // Record safety backup in history
  await recordWorkspaceBackupHistory({
    historyId: makeBackupId('bh'),
    operationType: 'SAFETY_BACKUP',
    restoreMode: null,
    filename: `safety-backup-${safetyBackup.createdAt.slice(0, 10)}.json`,
    backupVersion: CURRENT_BACKUP_VERSION,
    backupDate: safetyBackup.createdAt,
    restoreDate: null,
    managerUserId: params.actingUser.userId,
    managerName: params.actingUser.fullName,
    importedCount: 0,
    skippedCount: 0,
    status: 'SUCCESS',
    safetyBackupId: safetyBackup.safetyBackupId,
    summary: `Automatic safety backup before ${params.mode} restore (${sumCounts(safetyBackup.counts)} records).`,
    createdAt: safetyBackup.createdAt,
  }).catch(() => {});

  const now = new Date().toISOString();

  try {
    const txOutcome = await mutateDb(
      (db) => {
        const importedByTable = emptyCounts();
        const skippedByTable = emptyCounts();

        if (params.mode === 'MERGE') {
          const plan = buildMergePlan(normalized, db);

          for (const d of normalized.data.departments) {
            if (plan.importedDeptIds.has(d.departmentId)) {
              db.departments.push({ ...d });
              importedByTable.departments += 1;
            } else {
              skippedByTable.departments += 1;
            }
          }

          for (const c of normalized.data.categories) {
            if (plan.importedCatIds.has(c.categoryId)) {
              db.categories.push({ ...c });
              importedByTable.categories += 1;
            } else {
              skippedByTable.categories += 1;
            }
          }

          const existingSecretIds = new Set(db.userSecrets.map((s) => s.userId));
          for (const u of normalized.data.users) {
            if (plan.importedUserIds.has(u.userId)) {
              db.users.push({ ...u });
              if (!existingSecretIds.has(u.userId)) {
                db.userSecrets.push({
                  userId: u.userId,
                  passwordHash: hashPassword(crypto.randomBytes(32).toString('hex')),
                  updatedAt: now,
                });
                existingSecretIds.add(u.userId);
              }
              importedByTable.users += 1;
            } else {
              skippedByTable.users += 1;
            }
          }

          for (const r of normalized.data.recurringRules) {
            if (plan.importedRuleIds.has(r.ruleId)) {
              db.recurringRules.push({
                ...r,
                assignedTo: remapUserId(r.assignedTo, plan.userIdRemap),
                createdBy: remapUserId(r.createdBy, plan.userIdRemap),
              });
              importedByTable.recurringRules += 1;
            } else {
              skippedByTable.recurringRules += 1;
            }
          }

          for (const t of normalized.data.tasks) {
            if (plan.importedTaskIds.has(t.taskId)) {
              db.tasks.push({
                ...t,
                assignedTo: remapUserId(t.assignedTo, plan.userIdRemap),
                createdBy: remapUserId(t.createdBy, plan.userIdRemap),
                ...(t.completedBy ? { completedBy: remapUserId(t.completedBy, plan.userIdRemap) } : {}),
              });
              importedByTable.tasks += 1;
            } else {
              skippedByTable.tasks += 1;
            }
          }

          for (const ti of normalized.data.taskInstances) {
            if (plan.importedInstanceIds.has(ti.instanceId)) {
              db.taskInstances.push({
                ...ti,
                assignedTo: remapUserId(ti.assignedTo, plan.userIdRemap),
              });
              importedByTable.taskInstances += 1;
            } else {
              skippedByTable.taskInstances += 1;
            }
          }

          for (const c of normalized.data.taskComments) {
            if (plan.importedCommentIds.has(c.commentId)) {
              db.taskComments.push({
                ...c,
                userId: remapUserId(c.userId, plan.userIdRemap),
              });
              importedByTable.taskComments += 1;
            } else {
              skippedByTable.taskComments += 1;
            }
          }

          for (const l of normalized.data.activityLogs) {
            if (plan.importedLogIds.has(l.logId)) {
              db.activityLogs.push({
                ...l,
                userId: remapUserId(l.userId, plan.userIdRemap),
              });
              importedByTable.activityLogs += 1;
            } else {
              skippedByTable.activityLogs += 1;
            }
          }

          for (const n of normalized.data.notifications) {
            if (plan.importedNotificationIds.has(n.notificationId)) {
              db.notifications.push({
                ...n,
                userId: remapUserId(n.userId, plan.userIdRemap),
              });
              importedByTable.notifications += 1;
            } else {
              skippedByTable.notifications += 1;
            }
          }
        } else {
          // REPLACE WORKSPACE DATA (isolated to current workspace; preserves acting Manager & local secrets for matching users)
          const oldSecretsByUserId = new Map<string, UserSecret>(
            db.userSecrets.map((s) => [s.userId, { ...s }])
          );
          const oldUserById = new Map<string, UserProfile>(db.users.map((u) => [u.userId, u]));
          const oldSecretsByUsername = new Map<string, string>();
          for (const s of db.userSecrets) {
            const u = oldUserById.get(s.userId);
            if (u) {
              oldSecretsByUsername.set(u.username.toLowerCase(), s.passwordHash);
            }
          }

          const actingUsernameLower = params.actingUser.username.toLowerCase();
          const replaceUserRemap = new Map<string, string>();
          const matchedActingById = normalized.data.users.find((u) => u.userId === params.actingUser.userId);
          const matchedActingByUsername = normalized.data.users.find(
            (u) => u.username.toLowerCase() === actingUsernameLower
          );

          if (!matchedActingById && matchedActingByUsername) {
            // Preserve acting Manager's userId & active session by remapping the backup's matching username to actingUser.userId
            replaceUserRemap.set(matchedActingByUsername.userId, params.actingUser.userId);
          }

          const nextDepartments = normalized.data.departments.map((d) => ({ ...d }));
          const nextCategories = normalized.data.categories.map((c) => ({ ...c }));

          const nextUsers: UserProfile[] = normalized.data.users.map((u) => {
            const resolvedId = remapUserId(u.userId, replaceUserRemap);
            if (resolvedId === params.actingUser.userId) {
              return {
                ...u,
                userId: params.actingUser.userId,
                role: 'MANAGER',
                isActive: true,
                updatedAt: now,
              };
            }
            return { ...u, userId: resolvedId };
          });

          if (!nextUsers.some((u) => u.userId === params.actingUser.userId)) {
            const validDeptId = nextDepartments.some((d) => d.departmentId === params.actingUser.departmentId)
              ? params.actingUser.departmentId
              : nextDepartments[0].departmentId;
            nextUsers.push({
              ...params.actingUser,
              role: 'MANAGER',
              departmentId: validDeptId,
              isActive: true,
              updatedAt: now,
            });
          }

          const nextUserSecrets: UserSecret[] = nextUsers.map((u) => {
            const existingById = oldSecretsByUserId.get(u.userId);
            if (existingById) return { ...existingById };
            const existingByUsernameHash = oldSecretsByUsername.get(u.username.toLowerCase());
            if (existingByUsernameHash) {
              return {
                userId: u.userId,
                passwordHash: existingByUsernameHash,
                updatedAt: now,
              };
            }
            return {
              userId: u.userId,
              passwordHash: hashPassword(crypto.randomBytes(32).toString('hex')),
              updatedAt: now,
            };
          });

          db.settings = {
            ...normalized.data.settings,
            updatedAt: now,
          };
          db.departments = nextDepartments;
          db.categories = nextCategories;
          db.users = nextUsers;
          db.userSecrets = nextUserSecrets;
          db.recurringRules = normalized.data.recurringRules.map((r) => ({
            ...r,
            assignedTo: remapUserId(r.assignedTo, replaceUserRemap),
            createdBy: remapUserId(r.createdBy, replaceUserRemap),
          }));
          db.tasks = normalized.data.tasks.map((t) => ({
            ...t,
            assignedTo: remapUserId(t.assignedTo, replaceUserRemap),
            createdBy: remapUserId(t.createdBy, replaceUserRemap),
            ...(t.completedBy ? { completedBy: remapUserId(t.completedBy, replaceUserRemap) } : {}),
          }));
          db.taskInstances = normalized.data.taskInstances.map((ti) => ({
            ...ti,
            assignedTo: remapUserId(ti.assignedTo, replaceUserRemap),
          }));
          db.taskComments = normalized.data.taskComments.map((c) => ({
            ...c,
            userId: remapUserId(c.userId, replaceUserRemap),
          }));
          db.activityLogs = normalized.data.activityLogs.map((l) => ({
            ...l,
            userId: remapUserId(l.userId, replaceUserRemap),
          }));
          db.notifications = normalized.data.notifications.map((n) => ({
            ...n,
            userId: remapUserId(n.userId, replaceUserRemap),
          }));

          importedByTable.departments = nextDepartments.length;
          importedByTable.categories = nextCategories.length;
          importedByTable.users = nextUsers.length;
          importedByTable.recurringRules = db.recurringRules.length;
          importedByTable.tasks = db.tasks.length;
          importedByTable.taskInstances = db.taskInstances.length;
          importedByTable.taskComments = db.taskComments.length;
          importedByTable.activityLogs = db.activityLogs.length;
          importedByTable.notifications = db.notifications.length;
        }

        const totalRecordsAfterRestore = verifyDatabaseStateIntegrity(db);
        const importedTotal = sumCounts(importedByTable);
        const skippedTotal = sumCounts(skippedByTable);

        // Append restore audit activity log (uses allowed ActivityAction enum value for full Neon constraint safety)
        db.activityLogs.push({
          logId: makeBackupId('log'),
          taskId: 'workspace_backup',
          taskTitle: 'Workspace Backup & Restore',
          userId: params.actingUser.userId,
          userName: params.actingUser.fullName,
          action: 'WORK_UPDATE_ADDED',
          changes: `Restored backup "${normalized.filename}" (${params.mode}): imported ${importedTotal}, skipped ${skippedTotal}, safety snapshot ${safetyBackup.safetyBackupId}.`,
          timestamp: now,
        });

        return {
          importedByTable,
          skippedByTable,
          importedTotal,
          skippedTotal,
          totalRecordsAfterRestore,
        };
      },
      storeInfo.workspaceId,
      {
        allowReplaceActivityLogs: params.mode === 'REPLACE',
        clearNonPreservedSessions: params.mode === 'REPLACE',
        preserveSessionId: params.actingSessionId,
      }
    );

    await recordWorkspaceBackupHistory({
      historyId: makeBackupId('bh'),
      operationType: params.mode === 'MERGE' ? 'RESTORE_MERGE' : 'RESTORE_REPLACE',
      restoreMode: params.mode,
      filename: normalized.filename,
      backupVersion: normalized.backupVersion,
      backupDate: normalized.backupCreatedAt,
      restoreDate: now,
      managerUserId: params.actingUser.userId,
      managerName: params.actingUser.fullName,
      importedCount: txOutcome.importedTotal,
      skippedCount: txOutcome.skippedTotal,
      status: 'SUCCESS',
      safetyBackupId: safetyBackup.safetyBackupId,
      summary: `${params.mode} restore completed (${txOutcome.importedTotal} imported, ${txOutcome.skippedTotal} skipped).`,
      createdAt: now,
    });

    return {
      success: true,
      mode: params.mode,
      filename: normalized.filename,
      backupVersion: normalized.backupVersion,
      sourceWorkspaceId: normalized.sourceWorkspaceId,
      targetWorkspaceId: storeInfo.workspaceId,
      importedCount: txOutcome.importedTotal,
      skippedCount: txOutcome.skippedTotal,
      importedByTable: txOutcome.importedByTable,
      skippedByTable: txOutcome.skippedByTable,
      safetyBackup,
      warnings: prePreview.warnings,
      restoredAt: now,
      verification: {
        verified: true,
        totalRecordsAfterRestore: txOutcome.totalRecordsAfterRestore,
      },
    };
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : 'Restore transaction failed';
    await recordWorkspaceBackupHistory({
      historyId: makeBackupId('bh'),
      operationType: params.mode === 'MERGE' ? 'RESTORE_MERGE' : 'RESTORE_REPLACE',
      restoreMode: params.mode,
      filename: normalized.filename,
      backupVersion: normalized.backupVersion,
      backupDate: normalized.backupCreatedAt,
      restoreDate: null,
      managerUserId: params.actingUser.userId,
      managerName: params.actingUser.fullName,
      importedCount: 0,
      skippedCount: 0,
      status: 'FAILED',
      safetyBackupId: safetyBackup.safetyBackupId,
      summary: `Restore rolled back safely: ${safeMsg}`,
      createdAt: new Date().toISOString(),
    }).catch(() => {});
    throw err;
  }
}
