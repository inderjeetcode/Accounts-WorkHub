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
  // Optional Task Timeline & Deadline Tracking fields (additive, backward-compatible)
  actualStartAt?: string;
  estimatedDurationValue?: number;
  estimatedDurationUnit?: EstimatedDurationUnit;
  originalDeadlineAt?: string;
  currentDeadlineAt?: string;
}

export type EstimatedDurationUnit = 'MINUTES' | 'HOURS' | 'DAYS';

export type DeadlineStatus =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'DUE_TODAY'
  | 'DUE_SOON'
  | 'OVERDUE'
  | 'COMPLETED_ON_TIME'
  | 'COMPLETED_LATE';

export interface TaskTimelineMetrics {
  hasDeadline: boolean;
  deadlineStatus: DeadlineStatus;
  originalDeadlineAt: string | null;
  currentDeadlineAt: string | null;
  actualStartAt: string | null;
  completedAt: string | null;
  remainingMs: number | null;
  elapsedMs: number | null;
  delayMs: number | null;
  actualWorkDurationMs: number | null;
  estimatedDurationLabel: string | null;
  isDueToday: boolean;
  isDueSoon: boolean;
  isOverdue: boolean;
  isCompletedOnTime: boolean;
  isCompletedLate: boolean;
  extensionCount: number;
  hasPendingExtension: boolean;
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
  deadlineStatus?: DeadlineStatus;
  timeline?: TaskTimelineMetrics;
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
  | 'TASK_DELETED'
  | 'DEADLINE_EXTENSION_REQUESTED'
  | 'DEADLINE_EXTENSION_APPROVED'
  | 'DEADLINE_EXTENSION_REJECTED'
  | 'DEADLINE_EXTENDED_BY_MANAGER';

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

export type NotificationType =
  | 'TASK_ASSIGNED'
  | 'PRIORITY_CHANGED'
  | 'DUE_DATE_CHANGED'
  | 'TASK_OVERDUE'
  | 'TASK_CARRIED_FORWARD'
  | 'COMMENT_ADDED'
  | 'TASK_COMPLETED'
  | 'TASK_REASSIGNED'
  | 'TASK_DUE_SOON'
  | 'TASK_DUE_TOMORROW'
  | 'TASK_DUE_TODAY'
  | 'TASK_UNSTARTED_WARNING'
  | 'EXTENSION_REQUESTED'
  | 'EXTENSION_APPROVED'
  | 'EXTENSION_REJECTED'
  | 'DEADLINE_EXTENDED'
  | 'RESP_ASSIGNED'
  | 'RESP_SELF_ADDED_SUBMITTED'
  | 'RESP_PROPOSAL_APPROVED'
  | 'RESP_PROPOSAL_REJECTED'
  | 'RESP_CHANGES_REQUESTED'
  | 'RESP_CYCLE_CREATED'
  | 'RESP_DUE_SOON'
  | 'RESP_DUE_TODAY'
  | 'RESP_OVERDUE'
  | 'RESP_SUBMITTED_FOR_APPROVAL'
  | 'RESP_COMPLETION_APPROVED'
  | 'RESP_COMPLETION_REJECTED';

export interface AppNotification {
  notificationId: string;
  userId: string;
  title: string;
  message: string;
  type: NotificationType;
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
  // Optional Task Timeline & Deadline Tracking KPIs
  notStartedTasks?: number;
  dueTodayTasks?: number;
  dueSoonTasks?: number;
  completedOnTimeTasks?: number;
  completedLateTasks?: number;
  pendingExtensionRequests?: number;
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

// =============================================================================
// Task Deadline Extension Requests
// =============================================================================
export type DeadlineExtensionEntryType = 'EMPLOYEE_REQUEST' | 'MANAGER_DIRECT';
export type DeadlineExtensionStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'MANAGER_DIRECT';

export interface TaskDeadlineExtensionRequest {
  requestId: string;
  taskId: string;
  taskTitle?: string;
  requestedBy: string;
  requestedByName: string;
  entryType: DeadlineExtensionEntryType;
  previousDeadlineAt: string;
  requestedDeadlineAt: string;
  approvedDeadlineAt?: string;
  reason: string;
  status: DeadlineExtensionStatus;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewComment?: string;
  attachmentId?: string;
  attachmentFilename?: string;
  createdAt: string;
  reviewedAt?: string;
}

// =============================================================================
// Employee Responsibilities Management
// =============================================================================
export type ResponsibilityOrigin = 'MANAGER_ASSIGNED' | 'SELF_ADDED';
export type ResponsibilityApprovalStatus =
  | 'APPROVED'
  | 'PENDING_MANAGER_REVIEW'
  | 'REJECTED'
  | 'CHANGES_REQUESTED';
export type ResponsibilityFrequency =
  | 'DAILY'
  | 'WEEKLY'
  | 'MONTHLY'
  | 'QUARTERLY'
  | 'HALF_YEARLY'
  | 'YEARLY'
  | 'CUSTOM';
export type ResponsibilityMonthlyMode = 'DAY_OF_MONTH' | 'LAST_DAY';
export type ResponsibilityPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type ResponsibilityCycleStatus =
  | 'PENDING'
  | 'SUBMITTED_FOR_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'OVERDUE';
export type ProofStorageProvider = 'LOCAL_CONFINED' | 'S3_COMPATIBLE';
export type AttachmentEntityType = 'RESPONSIBILITY_SUBMISSION' | 'TASK_EXTENSION_REQUEST';

export interface ResponsibilityItem {
  responsibilityId: string;
  title: string;
  description: string;
  instructions: string;
  departmentId: string;
  categoryId: string;
  origin: ResponsibilityOrigin;
  approvalStatus: ResponsibilityApprovalStatus;
  createdBy: string;
  createdByRole: UserRole;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewComment?: string;
  frequency: ResponsibilityFrequency;
  weekdays: number[];
  monthlyMode: ResponsibilityMonthlyMode;
  monthlyDay?: number;
  customIntervalDays?: number;
  deadlineTime: string; // HH:mm in Asia/Kolkata
  isMandatory: boolean;
  proofRequired: boolean;
  priority: ResponsibilityPriority;
  effectiveFrom: string; // YYYY-MM-DD
  effectiveUntil?: string; // YYYY-MM-DD
  isActive: boolean;
  deactivatedAt?: string;
  deactivatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ResponsibilityAssignment {
  assignmentId: string;
  responsibilityId: string;
  employeeId: string;
  assignedBy: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ResponsibilityCycle {
  cycleId: string;
  responsibilityId: string;
  assignmentId: string;
  employeeId: string;
  departmentId: string;
  periodKey: string;
  periodLabel: string;
  cycleStartDate: string;
  cycleEndDate: string;
  dueDate: string;
  dueAt: string;
  isMandatory: boolean;
  proofRequired: boolean;
  status: ResponsibilityCycleStatus;
  latestSubmissionId?: string;
  latestAttachmentId?: string;
  submissionCount: number;
  submittedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectionReason?: string;
  wasOverdueBeforeDone: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ResponsibilitySubmission {
  submissionId: string;
  cycleId: string;
  responsibilityId: string;
  employeeId: string;
  attemptNumber: number;
  completionNotes: string;
  attachmentId?: string;
  status: 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  reviewedBy?: string;
  reviewedByName?: string;
  reviewComment?: string;
  submittedAt: string;
  reviewedAt?: string;
}

export interface ResponsibilityAttachment {
  attachmentId: string;
  entityType: AttachmentEntityType;
  entityId: string;
  storageProvider: ProofStorageProvider;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  sha256Hash: string;
  uploadedBy: string;
  uploadedAt: string;
}

export interface ResponsibilityAuditLog {
  auditId: string;
  responsibilityId?: string;
  cycleId?: string;
  actorUserId: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  details: string;
  occurredAt: string;
}

export interface ResponsibilityView extends ResponsibilityItem {
  departmentName: string;
  categoryName: string;
  categoryColor: string;
  createdByName: string;
  reviewedByName?: string;
  assignedEmployees: Array<{ userId: string; fullName: string; departmentId: string; isActive: boolean }>;
  pendingCyclesCount: number;
  overdueCyclesCount: number;
  approvedCyclesCount: number;
}

export interface ResponsibilityCycleView extends ResponsibilityCycle {
  responsibilityTitle: string;
  responsibilityDescription: string;
  instructions: string;
  origin: ResponsibilityOrigin;
  frequency: ResponsibilityFrequency;
  priority: ResponsibilityPriority;
  categoryName: string;
  categoryColor: string;
  departmentName: string;
  employeeName: string;
  approvedByName?: string;
  rejectedByName?: string;
  isDueToday: boolean;
  isDueSoon: boolean;
  isOverdue: boolean;
  submissions: Array<
    ResponsibilitySubmission & {
      attachment?: {
        attachmentId: string;
        originalFilename: string;
        mimeType: string;
        byteSize: number;
        uploadedAt: string;
      } | null;
    }
  >;
}

export interface ComplianceSummary {
  totalDueMandatory: number;
  approvedMandatory: number;
  rejectedMandatory: number;
  submittedMandatory: number;
  pendingMandatory: number;
  overdueMandatory: number;
  totalOptionalDue: number;
  approvedOptional: number;
  excludedFutureCycles: number;
  compliancePercent: number;
}

export interface EmployeeComplianceRow extends ComplianceSummary {
  employeeId: string;
  employeeName: string;
  departmentId: string;
  departmentName: string;
}

export interface DepartmentComplianceRow extends ComplianceSummary {
  departmentId: string;
  departmentName: string;
  employeeCount: number;
}

export interface ComplianceReportResponse {
  month: number;
  year: number;
  periodStart: string;
  periodEnd: string;
  timezone: string;
  overall: ComplianceSummary;
  byEmployee: EmployeeComplianceRow[];
  byDepartment: DepartmentComplianceRow[];
}

export interface ResponsibilityDashboardSummary {
  myResponsibilities: number;
  managerAssigned: number;
  selfAdded: number;
  pendingManagerReview: number;
  active: number;
  mandatory: number;
  optional: number;
  dueToday: number;
  dueSoon: number;
  pending: number;
  submittedForApproval: number;
  approved: number;
  rejected: number;
  overdue: number;
  compliancePercent: number;
  selfAddedReviewQueueCount: number;
  completionApprovalQueueCount: number;
}

export interface WorkHubExtendedData {
  responsibilities: ResponsibilityItem[];
  assignments: ResponsibilityAssignment[];
  cycles: ResponsibilityCycle[];
  submissions: ResponsibilitySubmission[];
  attachments: ResponsibilityAttachment[];
  auditLogs: ResponsibilityAuditLog[];
  taskExtensions: TaskDeadlineExtensionRequest[];
}


