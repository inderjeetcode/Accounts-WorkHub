import type {
  ActivityLog,
  AppNotification,
  BackupHistorySummaryResponse,
  BackupPreviewResponse,
  BackupRestoreResponse,
  Category,
  ComplianceReportResponse,
  CustomRecurrenceUnit,
  DashboardKPIs,
  Department,
  EmployeeStats,
  EstimatedDurationUnit,
  HeatmapDay,
  MonthlyRecurrenceMode,
  PerformanceChartPoint,
  RecurrenceFrequency,
  RecurrenceRuleStatus,
  RecurringRule,
  ResponsibilityAuditLog,
  ResponsibilityCycle,
  ResponsibilityCycleView,
  ResponsibilityDashboardSummary,
  ResponsibilityFrequency,
  ResponsibilityItem,
  ResponsibilityMonthlyMode,
  ResponsibilityPriority,
  ResponsibilityView,
  RestoreMode,
  TaskComment,
  TaskDeadlineExtensionRequest,
  TaskPriority,
  TaskStatus,
  TaskView,
  ThemePreference,
  UserProfile,
  UserRole,
  WorkspaceSettings,
} from '../types/workhub';

let authToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

function resolveApiBaseUrl(): string {
  const raw = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '').replace(/\/api$/i, '');
  if (!raw) return '';

  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withScheme);
    if (typeof window !== 'undefined' && window.location) {
      const currentHost = window.location.hostname.toLowerCase();
      const targetHost = parsed.hostname.toLowerCase();
      const targetIsLocal = targetHost === 'localhost' || targetHost === '127.0.0.1';
      const currentIsLocal = currentHost === 'localhost' || currentHost === '127.0.0.1';
      // Never allow an accidental localhost VITE_API_BASE_URL to break a deployed HTTPS build
      if (targetIsLocal && !currentIsLocal) {
        return '';
      }
      if (parsed.origin === window.location.origin) {
        return '';
      }
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

const API_BASE_URL = resolveApiBaseUrl();

export function buildApiUrl(path: string): string {
  const normalizedPath = (path.startsWith('/') ? path : `/${path}`).replace(/^\/api\/api(\/|$)/, '/api$1');
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

const AUTH_EXEMPT_401_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/setup-manager',
  '/api/auth/bootstrap-status',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/change-password',
]);

const REQUEST_TIMEOUT_MS = 20_000;

async function fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
  if (options.signal || typeof AbortController === 'undefined') {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function formatTransportError(err: unknown, targetPath: string): ApiError {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new ApiError(
      `Request timed out after ${REQUEST_TIMEOUT_MS / 1000}s while connecting to ${targetPath}. Please retry.`,
      504,
      'RequestTimeout'
    );
  }
  const raw = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|load failed|networkerror|network request failed|fetch/i.test(raw)) {
    const baseHint = API_BASE_URL ? ` (${API_BASE_URL}${targetPath})` : ` (${targetPath})`;
    return new ApiError(
      `Unable to reach the WorkHub API service${baseHint}. Verify network connectivity, Netlify Functions status, or cross-origin configuration, then retry.`,
      0,
      'NetworkError'
    );
  }
  return new ApiError(raw || `Unable to complete request to ${targetPath}.`, 0, 'NetworkError');
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'WorkHub');
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const normalizedPath = (path.startsWith('/') ? path : `/${path}`).replace(/^\/api\/api(\/|$)/, '/api$1');
  const targetUrl = buildApiUrl(normalizedPath);

  let res: Response;
  try {
    res = await fetchWithTimeout(targetUrl, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch (err) {
    // If another endpoint failed at transport level, probe /api/health to see if DB/backend gives a specific safe message
    if (normalizedPath !== '/api/health') {
      try {
        const healthRes = await fetchWithTimeout(buildApiUrl('/api/health'), {
          headers: { 'X-Requested-With': 'WorkHub' },
          credentials: 'include',
        });
        const healthCt = healthRes.headers.get('content-type') || '';
        if (healthCt.includes('application/json')) {
          const healthData = (await healthRes.json().catch(() => null)) as {
            error?: string;
            code?: string;
          } | null;
          if (healthData?.error) {
            throw new ApiError(healthData.error, healthRes.status, healthData.code);
          }
        }
      } catch (probeErr) {
        if (probeErr instanceof ApiError) throw probeErr;
      }
    }
    throw formatTransportError(err, normalizedPath);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    let message = `Service returned HTTP ${res.status} for ${normalizedPath}.`;
    let code: string | undefined;
    if (contentType.includes('application/json')) {
      const errData = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      if (errData?.error) message = errData.error;
      if (errData?.code) code = errData.code;
    } else if (contentType.includes('text/html')) {
      message = `API endpoint ${normalizedPath} returned HTTP ${res.status} HTML instead of JSON. Check Netlify Functions and /api/* redirects.`;
    }
    if (res.status === 401 && !AUTH_EXEMPT_401_PATHS.has(normalizedPath)) {
      unauthorizedHandler?.();
    }
    throw new ApiError(message, res.status, code);
  }

  if (contentType.includes('text/html')) {
    throw new ApiError(
      `API endpoint ${normalizedPath} returned HTML instead of JSON. Verify Netlify /api/* redirect rules.`,
      502,
      'InvalidApiResponse'
    );
  }

  return res.json() as Promise<T>;
}

export interface HealthResponse {
  status: string;
  timezone?: string;
  activeBackend?: string;
  database?: {
    ok: boolean;
    available?: boolean;
    backend?: string;
    mode?: string;
    connected?: boolean;
  };
  error?: string;
  code?: string;
}

export const api = {
  getHealth: () => request<HealthResponse>('/api/health'),

  getBootstrapStatus: () => request<{ needsSetup: boolean }>('/api/auth/bootstrap-status'),

  setupManager: (payload: {
    fullName: string;
    username: string;
    password: string;
    workspaceName?: string;
  }) =>
    request<{ user: UserProfile; token: string }>('/api/auth/setup-manager', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (username: string, password: string) =>
    request<{ user: UserProfile; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () => request<{ success: boolean }>('/api/auth/logout', { method: 'POST' }),

  me: () => request<{ user: UserProfile }>('/api/auth/me'),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ success: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  getMeta: () =>
    request<{
      departments: Department[];
      categories: Category[];
      settings: WorkspaceSettings;
      users: UserProfile[];
    }>('/api/meta'),

  updateSettings: (payload: Partial<WorkspaceSettings>) =>
    request<{ settings: WorkspaceSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updatePreferences: (payload: { themePreference?: ThemePreference; notificationsEnabled?: boolean }) =>
    request<{ user: UserProfile }>('/api/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  createCategory: (name: string, color: string) =>
    request<{ category: Category }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name, color }),
    }),

  updateCategory: (categoryId: string, payload: Partial<Category>) =>
    request<{ category: Category }>(`/api/categories/${categoryId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  createDepartment: (name: string) =>
    request<{ department: Department }>('/api/departments', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  updateDepartment: (departmentId: string, payload: Partial<Department>) =>
    request<{ department: Department }>(`/api/departments/${departmentId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getEmployees: () => request<{ employees: EmployeeStats[] }>('/api/employees'),

  createEmployee: (payload: {
    fullName: string;
    username: string;
    password: string;
    departmentId: string;
    role: UserRole;
    isActive: boolean;
  }) =>
    request<{ employee: UserProfile }>('/api/employees', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateEmployee: (
    userId: string,
    payload: Partial<{
      fullName: string;
      username: string;
      departmentId: string;
      role: UserRole;
      isActive: boolean;
    }>
  ) =>
    request<{ employee: UserProfile }>(`/api/employees/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  resetEmployeePassword: (userId: string, newPassword: string) =>
    request<{ success: boolean }>(`/api/employees/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    }),

  reassignEmployeeTasks: (userId: string, toUserId: string) =>
    request<{ reassignedCount: number }>(`/api/employees/${userId}/reassign-tasks`, {
      method: 'POST',
      body: JSON.stringify({ toUserId }),
    }),

  getEmployeeProfile: (userId: string) =>
    request<{ employee: EmployeeStats; tasks: TaskView[] }>(`/api/employees/${userId}/profile`),

  getDashboard: (params: Record<string, string | undefined>) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) qs.set(k, v);
    });
    return request<{
      kpis: DashboardKPIs;
      chart: PerformanceChartPoint[];
      heatmap: HeatmapDay[];
      recentTasks: TaskView[];
      recentActivity: ActivityLog[];
      todayDate: string;
    }>(`/api/dashboard?${qs.toString()}`);
  },

  getTasks: (params: Record<string, string | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
    });
    return request<{ tasks: TaskView[] }>(`/api/tasks?${qs.toString()}`);
  },

  createTask: (payload: {
    title: string;
    description: string;
    assignedTo: string;
    categoryId: string;
    priority: TaskPriority;
    startDate: string;
    dueDate: string;
    taskType: 'ONE_TIME' | 'RECURRING';
    frequency?: string;
    weekdays?: number[];
    monthlyDay?: number;
    monthlyMode?: MonthlyRecurrenceMode;
    monthlyWeekOrdinal?: number;
    monthlyWeekday?: number;
    customUnit?: CustomRecurrenceUnit;
    customInterval?: number;
    customIntervalDays?: number;
    endDate?: string;
    isLocked?: boolean;
    deadlineTime?: string;
    deadlineAt?: string;
    estimatedDurationValue?: number;
    estimatedDurationUnit?: EstimatedDurationUnit;
    estimatedStartTime?: string;
  }) =>
    request<{ task: TaskView; rule?: RecurringRule }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTask: (
    taskId: string,
    payload: Partial<{
      title: string;
      description: string;
      assignedTo: string;
      categoryId: string;
      priority: TaskPriority;
      startDate: string;
      dueDate: string;
      status: TaskStatus;
      isLocked: boolean;
    }>
  ) =>
    request<{ task: TaskView; nextRecurringTask: TaskView | null }>(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  bulkActionTasks: (payload: {
    taskIds: string[];
    action: 'ASSIGN' | 'PRIORITY' | 'STATUS' | 'LOCK' | 'UNLOCK';
    assignedTo?: string;
    priority?: TaskPriority;
    status?: TaskStatus;
  }) =>
    request<{ updatedCount: number }>('/api/tasks/bulk-action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteTask: (taskId: string) =>
    request<{ success: boolean }>(`/api/tasks/${taskId}`, { method: 'DELETE' }),

  getTaskDetails: (taskId: string) =>
    request<{
      task: TaskView;
      comments: TaskComment[];
      activity: ActivityLog[];
      rule: RecurringRule | null;
      extensionRequests?: TaskDeadlineExtensionRequest[];
    }>(`/api/tasks/${taskId}/details`),

  addTaskComment: (taskId: string, message: string) =>
    request<{ comment: TaskComment }>(`/api/tasks/${taskId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),

  getRecurringRules: () =>
    request<{
      rules: Array<
        RecurringRule & {
          assignedToName: string;
          createdByName: string;
          categoryName: string;
          currentOpenDueDate: string | null;
          currentCarriedForwardCount: number;
          canEdit: boolean;
        }
      >;
    }>('/api/recurring-rules'),

  createRecurringRule: (payload: {
    title: string;
    description: string;
    assignedTo: string;
    priority: TaskPriority;
    categoryId: string;
    frequency: RecurrenceFrequency;
    weekdays?: number[];
    monthlyDay?: number;
    monthlyMode?: MonthlyRecurrenceMode;
    monthlyWeekOrdinal?: number;
    monthlyWeekday?: number;
    customUnit?: CustomRecurrenceUnit;
    customInterval?: number;
    customIntervalDays?: number;
    startDate: string;
    endDate?: string;
    isLocked?: boolean;
  }) =>
    request<{ rule: RecurringRule }>('/api/recurring-rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateRecurringRule: (
    ruleId: string,
    payload: Partial<Omit<RecurringRule, 'endDate'>> & {
      endDate?: string | null;
      status?: RecurrenceRuleStatus;
    }
  ) =>
    request<{ rule: RecurringRule }>(`/api/recurring-rules/${ruleId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteRecurringRule: (ruleId: string) =>
    request<{ success: boolean; rule?: RecurringRule }>(`/api/recurring-rules/${ruleId}`, { method: 'DELETE' }),

  runRollover: (simulateDate?: string) =>
    request<{ shiftedCount: number; spawnedCount: number; overdueNotifiedCount: number }>(
      '/api/recurring-rules/run-rollover',
      {
        method: 'POST',
        body: JSON.stringify(simulateDate ? { simulateDate } : {}),
      }
    ),

  getNotifications: () =>
    request<{ notifications: AppNotification[]; unreadCount: number }>('/api/notifications'),

  markNotificationRead: (id: string) =>
    request<{ success: boolean }>(`/api/notifications/${id}/read`, { method: 'POST' }),

  markAllNotificationsRead: () =>
    request<{ success: boolean }>('/api/notifications/read-all', { method: 'POST' }),

  getMis: (params: Record<string, string | undefined>) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) qs.set(k, v);
    });
    return request<{
      kpis: DashboardKPIs;
      employees: EmployeeStats[];
      trends: {
        daily: PerformanceChartPoint[];
        weekly: PerformanceChartPoint[];
        monthly: PerformanceChartPoint[];
      };
      overdueTasks: TaskView[];
      recurringTasks: TaskView[];
      totalFilteredTasks: number;
    }>(`/api/mis?${qs.toString()}`);
  },

  getActivityLogs: () => request<{ logs: ActivityLog[] }>('/api/activity-logs'),

  downloadReport: async (params: Record<string, string | undefined>) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) qs.set(k, v);
    });
    const headers = new Headers();
    if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
    const res = await fetch(buildApiUrl(`/api/reports/export?${qs.toString()}`), {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      if (res.status === 401) unauthorizedHandler?.();
      throw new ApiError('Failed to export report.', res.status);
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match?.[1] || `workhub-report.${params.format || 'xlsx'}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  downloadBackupJson: async () => {
    const headers = new Headers();
    if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
    const res = await fetch(buildApiUrl('/api/backup/export'), {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      if (res.status === 401) unauthorizedHandler?.();
      let msg = 'Failed to export workspace backup.';
      if ((res.headers.get('content-type') || '').includes('application/json')) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        if (err?.error) msg = err.error;
      }
      throw new ApiError(msg, res.status);
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match?.[1] || 'workhub-backup.json';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  getBackupHistory: () => request<BackupHistorySummaryResponse>('/api/backup/history'),

  previewBackup: (payload: { filename: string; backup: unknown; byteSize: number }) =>
    request<BackupPreviewResponse>('/api/backup/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  restoreBackup: (payload: {
    filename: string;
    backup: unknown;
    byteSize: number;
    mode: RestoreMode;
    confirm: boolean;
    confirmReplace?: boolean;
  }) =>
    request<BackupRestoreResponse>('/api/backup/restore', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  downloadSafetyBackup: async (safetyBackupId: string) => {
    const headers = new Headers();
    if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
    const res = await fetch(buildApiUrl(`/api/backup/safety/${encodeURIComponent(safetyBackupId)}`), {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      if (res.status === 401) unauthorizedHandler?.();
      let msg = 'Failed to download safety backup.';
      if ((res.headers.get('content-type') || '').includes('application/json')) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        if (err?.error) msg = err.error;
      }
      throw new ApiError(msg, res.status);
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match?.[1] || `workhub-safety-${safetyBackupId}.json`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  // --- TASK TIMELINE & DEADLINE EXTENSIONS ---
  startWorkTask: (taskId: string) =>
    request<{ task: TaskView; alreadyStarted: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/start-work`, {
      method: 'POST',
    }),

  getTaskExtensionRequests: (taskId: string) =>
    request<{
      originalDeadlineAt: string | null;
      currentDeadlineAt: string | null;
      extensions: TaskDeadlineExtensionRequest[];
    }>(`/api/tasks/${encodeURIComponent(taskId)}/extension-requests`),

  requestDeadlineExtension: (
    taskId: string,
    payload: {
      requestedDeadlineDate: string;
      requestedDeadlineTime: string;
      reason: string;
      attachment?: { filename: string; mimeType: string; contentBase64: string };
    }
  ) =>
    request<{ extensionRequest: TaskDeadlineExtensionRequest }>(
      `/api/tasks/${encodeURIComponent(taskId)}/extension-requests`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getAllDeadlineExtensions: (status = 'ALL') =>
    request<{ requests: TaskDeadlineExtensionRequest[] }>(
      `/api/deadline-extensions?status=${encodeURIComponent(status)}`
    ),

  reviewDeadlineExtension: (
    requestId: string,
    payload: { decision: 'APPROVE' | 'REJECT'; comment?: string }
  ) =>
    request<{ extensionRequest: TaskDeadlineExtensionRequest }>(
      `/api/deadline-extensions/${encodeURIComponent(requestId)}/review`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  managerExtendTaskDeadline: (
    taskId: string,
    payload: { newDeadlineDate: string; newDeadlineTime: string; reason: string }
  ) =>
    request<{ task: TaskView; extensionEntry: TaskDeadlineExtensionRequest }>(
      `/api/tasks/${encodeURIComponent(taskId)}/extend-deadline`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  generateTaskReminders: () =>
    request<{ notificationsCreated: number }>('/api/tasks/reminders/generate', { method: 'POST' }),

  // --- EMPLOYEE RESPONSIBILITIES MANAGEMENT ---
  getResponsibilityDashboard: () =>
    request<{ summary: ResponsibilityDashboardSummary; todayDate: string }>('/api/responsibilities/dashboard'),

  getResponsibilities: (params: Record<string, string | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
    });
    return request<{ responsibilities: ResponsibilityView[] }>(`/api/responsibilities?${qs.toString()}`);
  },

  getResponsibilityReviewQueue: () =>
    request<{ proposals: ResponsibilityView[] }>('/api/responsibilities/review-queue'),

  createResponsibility: (payload: {
    title: string;
    description: string;
    instructions: string;
    departmentId: string;
    categoryId: string;
    employeeIds: string[];
    frequency: ResponsibilityFrequency;
    weekdays?: number[];
    monthlyMode?: ResponsibilityMonthlyMode;
    monthlyDay?: number;
    customIntervalDays?: number;
    deadlineTime: string;
    isMandatory: boolean;
    proofRequired: boolean;
    priority: ResponsibilityPriority;
    effectiveFrom: string;
    effectiveUntil?: string;
  }) =>
    request<{ responsibility: ResponsibilityItem }>('/api/responsibilities', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createSelfAddedResponsibility: (payload: {
    title: string;
    description: string;
    instructions: string;
    categoryId: string;
    frequency: ResponsibilityFrequency;
    weekdays?: number[];
    monthlyMode?: ResponsibilityMonthlyMode;
    monthlyDay?: number;
    customIntervalDays?: number;
    deadlineTime: string;
    isMandatory: boolean;
    proofRequired: boolean;
    priority: ResponsibilityPriority;
    effectiveFrom: string;
    effectiveUntil?: string;
  }) =>
    request<{ responsibility: ResponsibilityItem }>('/api/responsibilities/self-added', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateResponsibility: (id: string, payload: Record<string, unknown>) =>
    request<{ responsibility: ResponsibilityItem }>(`/api/responsibilities/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deactivateResponsibility: (id: string) =>
    request<{ responsibility: ResponsibilityItem }>(
      `/api/responsibilities/${encodeURIComponent(id)}/deactivate`,
      { method: 'POST' }
    ),

  reviewResponsibilityProposal: (
    id: string,
    payload: { decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES'; comment?: string }
  ) =>
    request<{ responsibility: ResponsibilityItem }>(
      `/api/responsibilities/${encodeURIComponent(id)}/review-proposal`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getResponsibilityCycles: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    });
    return request<{ cycles: ResponsibilityCycleView[]; todayDate: string }>(
      `/api/responsibilities/cycles?${qs.toString()}`
    );
  },

  getResponsibilityApprovalQueue: () =>
    request<{ cycles: ResponsibilityCycleView[] }>('/api/responsibilities/approval-queue'),

  generateResponsibilityCycles: () =>
    request<{ createdCycles: number; markedOverdue: number; notificationsCreated: number }>(
      '/api/responsibilities/cycles/generate',
      { method: 'POST' }
    ),

  submitResponsibilityCycle: (
    cycleId: string,
    payload: {
      completionNotes: string;
      proof?: { filename: string; mimeType: string; contentBase64: string };
    }
  ) =>
    request<{ cycle: ResponsibilityCycle }>(
      `/api/responsibilities/cycles/${encodeURIComponent(cycleId)}/submit`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  reviewResponsibilityCycle: (
    cycleId: string,
    payload: { decision: 'APPROVE' | 'REJECT'; comment?: string }
  ) =>
    request<{ cycle: ResponsibilityCycle }>(
      `/api/responsibilities/cycles/${encodeURIComponent(cycleId)}/review`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getResponsibilityCompliance: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    });
    return request<{ report: ComplianceReportResponse }>(
      `/api/responsibilities/compliance?${qs.toString()}`
    );
  },

  getResponsibilityAuditLogs: (responsibilityId?: string) =>
    request<{ logs: ResponsibilityAuditLog[] }>(
      `/api/responsibilities/audit-logs${responsibilityId ? `?responsibilityId=${encodeURIComponent(responsibilityId)}` : ''}`
    ),

  downloadProofAttachment: async (attachmentId: string, fallbackName = 'proof-document') => {
    const headers = new Headers();
    if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
    const res = await fetch(
      buildApiUrl(`/api/responsibilities/attachments/${encodeURIComponent(attachmentId)}/download`),
      { headers, credentials: 'include' }
    );
    if (!res.ok) {
      if (res.status === 401) unauthorizedHandler?.();
      throw new ApiError('Unable to download proof document.', res.status);
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match?.[1] || fallbackName;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
