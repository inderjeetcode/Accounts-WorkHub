import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  UserSecret,
  WorkspaceSettings,
} from '../src/types/workhub.ts';
import { DEFAULT_TIMEZONE } from '../server/dateUtils.ts';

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

export function createInitialDatabaseState(): DatabaseState {
  const now = new Date().toISOString();
  return {
    users: [],
    userSecrets: [],
    departments: DEFAULT_DEPARTMENTS.map((d) => ({
      departmentId: d.id,
      name: d.name,
      isActive: true,
      createdAt: now,
    })),
    categories: DEFAULT_CATEGORIES.map((c) => ({
      categoryId: c.id,
      name: c.name,
      color: c.color,
      isActive: true,
      createdAt: now,
    })),
    recurringRules: [],
    tasks: [],
    taskInstances: [],
    taskComments: [],
    activityLogs: [],
    notifications: [],
    settings: {
      workspaceName: 'Accounts WorkHub',
      timezone: DEFAULT_TIMEZONE,
      defaultTheme: 'light',
      autoRolloverEnabled: true,
      updatedAt: now,
    },
  };
}

let writeQueue: Promise<void> = Promise.resolve();

export function getDataFilePath(): string {
  if (process.env.WORKHUB_DATA_PATH) {
    return path.resolve(process.env.WORKHUB_DATA_PATH);
  }
  if (process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return path.join(os.tmpdir(), 'accounts-workhub', 'workhub-db.json');
  }
  return path.resolve(process.cwd(), '.data', 'workhub-db.json');
}

function ensureDirExists(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function readDb(): DatabaseState {
  const filePath = getDataFilePath();
  if (!fs.existsSync(filePath)) {
    const initial = createInitialDatabaseState();
    writeDbSync(initial);
    return initial;
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  if (!raw.trim()) {
    const initial = createInitialDatabaseState();
    writeDbSync(initial);
    return initial;
  }
  const parsed = JSON.parse(raw) as Partial<DatabaseState>;
  const base = createInitialDatabaseState();
  return {
    users: Array.isArray(parsed.users) ? parsed.users : [],
    userSecrets: Array.isArray(parsed.userSecrets) ? parsed.userSecrets : [],
    departments: Array.isArray(parsed.departments) && parsed.departments.length > 0 ? parsed.departments : base.departments,
    categories: Array.isArray(parsed.categories) && parsed.categories.length > 0 ? parsed.categories : base.categories,
    recurringRules: Array.isArray(parsed.recurringRules) ? parsed.recurringRules : [],
    tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    taskInstances: Array.isArray(parsed.taskInstances) ? parsed.taskInstances : [],
    taskComments: Array.isArray(parsed.taskComments) ? parsed.taskComments : [],
    activityLogs: Array.isArray(parsed.activityLogs) ? parsed.activityLogs : [],
    notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
    settings: parsed.settings ?? base.settings,
  };
}

function writeDbSync(state: DatabaseState): void {
  const filePath = getDataFilePath();
  ensureDirExists(filePath);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

export async function mutateDb<T>(mutator: (db: DatabaseState) => T | Promise<T>): Promise<T> {
  let result!: T;
  const next = writeQueue.then(async () => {
    const db = readDb();
    result = await mutator(db);
    writeDbSync(db);
  });
  writeQueue = next.catch(() => {});
  await next;
  return result;
}
