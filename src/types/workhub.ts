export type UserRole = 'MANAGER' | 'TEAM_MEMBER';
export type TaskPriority = 'URGENT' | 'HIGH' | 'MEDIUM' | 'LOW';
export type TaskStatus = 'TO_DO' | 'IN_PROGRESS' | 'COMPLETED';
export type TaskFrequency = 'ONE_TIME' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM';
export type RecurrenceFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM';
export type MonthlyRecurrenceMode = 'DAY_OF_MONTH' | 'WEEKDAY_PATTERN';
export type CustomRecurrenceUnit = 'DAYS' | 'WEEKS' | 'MONTHS';
export type RecurrenceRuleStatus = 'ACTIVE' | 'PAUSED' | 'CANCELLED';
export type ThemePreference = 'light' | 'dark';

export interface UserProfile {
  userId: string;
  fullName: string;
  username: string;
  role: UserRole;
  departmentId: string;
  isActive: boolean;
  themePreference?: ThemePreference;
  notificationsEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserSecret {
  userId: string;
  passwordHash: string;
  updatedAt: string;
}

export interface Department {
  departmentId: string;
  name: string;
  isActive: boolean;
  createdAt: string;
}

export interface Category {
  categoryId: string;
  name: string;
  color: string;
  isActive: boolean;
  createdAt: string;
}

export interface RecurringRule {
  ruleId: string;
  title: string;
  description: string;
  assignedTo: string;
  createdBy: string;
  frequency: RecurrenceFrequency;
  weekdays: number[]; // 0=Sun..6=Sat
  monthlyDay?: number; // 1..31 (DAY_OF_MONTH mode)
  monthlyMode?: MonthlyRecurrenceMode; // default 'DAY_OF_MONTH'
  monthlyWeekOrdinal?: number; // 1=First, 2=Second, 3=Third, 4=Fourth, -1=Last
  monthlyWeekday?: number; // 0=Sun..6=Sat (WEEKDAY_PATTERN mode)
  customIntervalDays?: number; // Backward-compatible interval in days (1..365)
  customUnit?: CustomRecurrenceUnit; // default 'DAYS'
  customInterval?: number; // >= 1 in customUnit (1..365)
  startDate: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  priority: TaskPriority;
  categoryId: string;
  isLocked: boolean;
  isActive: boolean;
  status?: RecurrenceRuleStatus; // 'ACTIVE' | 'PAUSED' | 'CANCELLED' (backward-compatible with isActive)
  createdAt: string;
  updatedAt: string;
}

export interface TaskItem {
  taskId: string;
  title: string;
  description: string;
  assignedTo: string;
  createdBy: string;
  categoryId: string;
  priority: TaskPriority;
  status: TaskStatus;
  isRecurring: boolean;
  recurringRuleId?: string;
  instanceId?: string;
  frequency: TaskFrequency;
  isLocked: boolean;
  startDate: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD (shifts on carry-forward)
  originalDueDate: string; // YYYY-MM-DD (preserved original schedule)
  carriedForwardCount: number;
  lastRolledOverDate?: string;
  completedAt?: string;
  completedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskView extends TaskItem {
  assignedToName: string;
  createdByName: string;
  categoryName: string;
  categoryColor: string;
  departmentId: string;
  departmentName: string;
  isOverdue: boolean;
  isCarriedForward: boolean;
  commentsCount: number;
}

export interface TaskInstance {
  instanceId: string;
  recurringRuleId: string;
  taskId: string;
  scheduledDate: string;
  currentDueDate: string;
  originalDueDate: string;
  assignedTo: string;
  status: TaskStatus;
  carriedForwardCount: number;
  lastRolledOverDate?: string;
  completedAt?: string;
  createdAt: string;
}

export interface TaskComment {
  commentId: string;
  taskId: string;
  instanceId?: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  message: string;
  createdAt: string;
}

export type ActivityAction =
  | 'TASK_CREATED'
  | 'TASK_ASSIGNED'
  | 'TASK_EDITED'
  | 'PRIORITY_CHANGED'
  | 'EMPLOYEE_REASSIGNED'
  | 'TASK_LOCKED'
  | 'TASK_UNLOCKED'
  | 'TASK_STARTED'
  | 'WORK_UPDATE_ADDED'
  | 'TASK_CARRIED_FORWARD'
  | 'TASK_COMPLETED'
  | 'TASK_REOPENED'
  | 'TASK_RESCHEDULED'
  | 'TASK_DELETED';

export interface ActivityLog {
  logId: string;
  taskId: string;
  taskTitle?: string;
  instanceId?: string;
  userId: string;
  userName: string;
  action: ActivityAction;
  changes: string;
  timestamp: string;
}

export interface AppNotification {
  notificationId: string;
  userId: string;
  title: string;
  message: string;
  type:
    | 'TASK_ASSIGNED'
    | 'PRIORITY_CHANGED'
    | 'DUE_DATE_CHANGED'
    | 'TASK_OVERDUE'
    | 'TASK_CARRIED_FORWARD'
    | 'COMMENT_ADDED'
    | 'TASK_COMPLETED'
    | 'TASK_REASSIGNED';
  taskId?: string;
  isRead: boolean;
  createdAt: string;
}

export interface WorkspaceSettings {
  workspaceName: string;
  timezone: string;
  defaultTheme: ThemePreference;
  autoRolloverEnabled: boolean;
  updatedAt: string;
}

export interface EmployeeStats extends UserProfile {
  departmentName: string;
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
  inProgressTasks: number;
  overdueTasks: number;
  onTimeCompleted: number;
  carriedForwardTasks: number;
  completionRate: number;
  onTimeRate: number;
  avgCompletionHours: number;
}

export interface DashboardKPIs {
  totalTasks: number;
  completedTasks: number;
  overdueTasks: number;
  upcomingTasks: number;
  inProgressTasks: number;
  pendingTasks: number;
  todaysTasks: number;
  todaysCompleted: number;
  carriedForwardTasks: number;
  activeEmployees: number;
  completionRate: number;
  onTimeRate: number;
}

export interface PerformanceChartPoint {
  label: string;
  dateKey: string;
  assigned: number;
  completed: number;
  pending: number;
}

export interface HeatmapDay {
  date: string;
  completedCount: number;
  totalCount: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export type RestoreMode = 'MERGE' | 'REPLACE';

export type BackupOperationType = 'EXPORT' | 'SAFETY_BACKUP' | 'RESTORE_MERGE' | 'RESTORE_REPLACE';

export type BackupStatus = 'SUCCESS' | 'FAILED' | 'ABORTED';

export interface BackupCounts {
  users: number;
  departments: number;
  categories: number;
  recurringRules: number;
  tasks: number;
  taskInstances: number;
  taskComments: number;
  activityLogs: number;
  notifications: number;
}

export interface BackupPayloadData {
  settings: WorkspaceSettings;
  departments: Department[];
  categories: Category[];
  users: UserProfile[];
  recurringRules: RecurringRule[];
  tasks: TaskItem[];
  taskInstances: TaskInstance[];
  taskComments: TaskComment[];
  activityLogs: ActivityLog[];
  notifications: AppNotification[];
}

export interface WorkHubBackupDocument {
  backupVersion?: string;
  schemaVersion?: number;
  exportedAt: string;
  projectId?: string;
  databaseId?: string;
  workspaceId?: string;
  counts?: Partial<BackupCounts>;
  data: BackupPayloadData;
}

export interface BackupPreviewResponse {
  valid: boolean;
  filename: string;
  backupVersion: string;
  schemaVersion: number;
  backupCreatedAt: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  totalRecords: number;
  counts: BackupCounts;
  mergeEstimate: {
    toImport: BackupCounts;
    toSkip: BackupCounts;
    totalToImport: number;
    totalToSkip: number;
  };
  warnings: string[];
  conflicts: string[];
  canMerge: boolean;
  canReplace: boolean;
}

export interface SafetyBackupSummary {
  safetyBackupId: string;
  createdBy: string;
  createdByName: string;
  reason: string;
  counts: BackupCounts;
  byteSize: number;
  createdAt: string;
}

export interface BackupHistoryRecord {
  historyId: string;
  operationType: BackupOperationType;
  restoreMode?: RestoreMode | null;
  filename: string;
  backupVersion?: string | null;
  backupDate?: string | null;
  restoreDate?: string | null;
  managerUserId: string;
  managerName: string;
  importedCount: number;
  skippedCount: number;
  status: BackupStatus;
  safetyBackupId?: string | null;
  summary: string;
  createdAt: string;
  hasSafetySnapshot?: boolean;
}

export interface BackupHistorySummaryResponse {
  history: BackupHistoryRecord[];
  lastBackupDate: string | null;
  lastRestoreDate: string | null;
  safetyBackups: SafetyBackupSummary[];
}

export interface BackupRestoreResponse {
  success: boolean;
  mode: RestoreMode;
  filename: string;
  backupVersion: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  importedCount: number;
  skippedCount: number;
  importedByTable: BackupCounts;
  skippedByTable: BackupCounts;
  safetyBackup: SafetyBackupSummary;
  warnings: string[];
  restoredAt: string;
  verification: {
    verified: boolean;
    totalRecordsAfterRestore: number;
  };
}

