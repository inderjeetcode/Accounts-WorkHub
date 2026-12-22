import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import {
  type AuthenticatedRequest,
  checkLoginRateLimit,
  clearLoginRateLimit,
  clearSessionCookie,
  createSession,
  extractTokenFromRequest,
  hashPassword,
  recordFailedLogin,
  requireAuth,
  requireManager,
  revokeSessionToken,
  setSessionCookie,
  verifyCsrfForCookieMutations,
  verifyPassword,
} from './auth.ts';
import { DEFAULT_TIMEZONE, getTodayInTimezone, isValidDateString } from './dateUtils.ts';
import { DatabaseConfigurationError, DatabaseUnavailableError } from './errors.ts';
import {
  computeDashboardKPIs,
  computeEmployeePerformance,
  computePerformanceChart,
  computeProductivityHeatmap,
  enrichTasks,
  filterTasksForQuery,
  generateReportBuffer,
  resolveDatePreset,
} from './mis.ts';
import { checkNeonConnectivityDiagnostic, ensureFreshPostgresSchema } from './postgres.ts';
import {
  appendActivityLog,
  appendNotification,
  getFirstScheduledDate,
  runRecurrenceRollover,
  scheduleNextAfterCompletion,
  spawnOccurrenceForRule,
} from './recurrence.ts';
import {
  BackupValidationError,
  MAX_BACKUP_FILE_BYTES,
  buildBackupDocument,
  executeWorkspaceRestore,
  previewWorkspaceBackup,
  recordExportHistoryEntry,
} from './backup.ts';
import {
  type DatabaseState,
  checkDatabaseHealth,
  ensureWorkspaceDefaults,
  getActiveStoreInfo,
  getSettingsRecord,
  getUserSecretById,
  getWorkspaceSafetyBackup,
  listWorkspaceBackupHistory,
  listWorkspaceNotifications,
  listWorkspaceUsers,
  mutateDb,
  readDb,
  readExtendedDb,
  readMetadataState,
} from './store.ts';
import { registerExtendedRoutes } from './extendedRoutes.ts';
import {
  computeDeadlineFromDuration,
  isValidTimeHHMM,
  localDateTimeToISO,
} from './taskTimeline.ts';
import type {
  CustomRecurrenceUnit,
  EstimatedDurationUnit,
  MonthlyRecurrenceMode,
  RecurrenceFrequency,
  RecurrenceRuleStatus,
  RecurringRule,
  RestoreMode,
  TaskFrequency,
  TaskItem,
  TaskPriority,
  TaskStatus,
  UserProfile,
  UserRole,
} from '../src/types/workhub.ts';

function asyncHandler(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

const VALID_PRIORITIES: TaskPriority[] = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'];
const VALID_STATUSES: TaskStatus[] = ['TO_DO', 'IN_PROGRESS', 'COMPLETED'];
const VALID_FREQUENCIES: TaskFrequency[] = ['ONE_TIME', 'DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM'];
const VALID_RECUR_FREQUENCIES: RecurrenceFrequency[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM'];
const VALID_MONTHLY_MODES: MonthlyRecurrenceMode[] = ['DAY_OF_MONTH', 'WEEKDAY_PATTERN'];
const VALID_CUSTOM_UNITS: CustomRecurrenceUnit[] = ['DAYS', 'WEEKS', 'MONTHS'];
const VALID_RULE_STATUSES: RecurrenceRuleStatus[] = ['ACTIVE', 'PAUSED', 'CANCELLED'];
const VALID_ORDINALS = [1, 2, 3, 4, -1];

interface NormalizedRecurrenceSchedule {
  frequency: RecurrenceFrequency;
  weekdays: number[];
  monthlyDay?: number;
  monthlyMode?: MonthlyRecurrenceMode;
  monthlyWeekOrdinal?: number;
  monthlyWeekday?: number;
  customUnit?: CustomRecurrenceUnit;
  customInterval?: number;
  customIntervalDays?: number;
  startDate: string;
  endDate?: string;
}

function normalizeWeekdaysInput(raw: unknown): number[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const cleaned: number[] = [];
  for (const item of raw) {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 0 || n > 6) return null;
    if (!cleaned.includes(n)) cleaned.push(n);
  }
  return cleaned.sort((a, b) => a - b);
}

function weekdayOfYmd(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function parseAndValidateRecurrenceSchedule(
  body: Record<string, unknown>,
  startDateFallback?: string,
  existing?: RecurringRule
): { ok: true; schedule: NormalizedRecurrenceSchedule } | { ok: false; error: string } {
  const rawFreq = body.frequency !== undefined ? String(body.frequency) : existing?.frequency;
  if (!rawFreq || !VALID_RECUR_FREQUENCIES.includes(rawFreq as RecurrenceFrequency)) {
    return { ok: false, error: 'Frequency must be DAILY, WEEKLY, MONTHLY, or CUSTOM.' };
  }
  const frequency = rawFreq as RecurrenceFrequency;

  const startDate =
    body.startDate !== undefined
      ? String(body.startDate)
      : existing?.startDate ?? startDateFallback ?? '';
  if (!isValidDateString(startDate)) {
    return { ok: false, error: 'A valid start date (YYYY-MM-DD) is required.' };
  }

  let endDate: string | undefined;
  if (body.endDate === '' || body.endDate === null) {
    endDate = undefined;
  } else if (body.endDate !== undefined) {
    const candidate = String(body.endDate);
    if (!isValidDateString(candidate)) {
      return { ok: false, error: 'End date must be a valid YYYY-MM-DD date.' };
    }
    endDate = candidate;
  } else {
    endDate = existing?.endDate;
  }

  if (endDate && endDate < startDate) {
    return { ok: false, error: 'End date must be on or after start date.' };
  }

  let weekdays: number[] = [];
  if (body.weekdays !== undefined) {
    const parsed = normalizeWeekdaysInput(body.weekdays);
    if (parsed === null) {
      return { ok: false, error: 'Weekdays must be an array of integers between 0 (Sun) and 6 (Sat).' };
    }
    weekdays = parsed;
  } else if (existing?.weekdays) {
    weekdays = [...existing.weekdays];
  }

  let monthlyMode: MonthlyRecurrenceMode | undefined;
  let monthlyDay: number | undefined;
  let monthlyWeekOrdinal: number | undefined;
  let monthlyWeekday: number | undefined;
  let customUnit: CustomRecurrenceUnit | undefined;
  let customInterval: number | undefined;
  let customIntervalDays: number | undefined;

  if (frequency === 'WEEKLY') {
    if (weekdays.length === 0) {
      weekdays = [weekdayOfYmd(startDate)];
    }
  } else if (frequency === 'MONTHLY') {
    weekdays = [];
    const rawMode =
      body.monthlyMode !== undefined
        ? String(body.monthlyMode)
        : existing?.frequency === 'MONTHLY' && existing.monthlyMode
          ? existing.monthlyMode
          : 'DAY_OF_MONTH';
    if (!VALID_MONTHLY_MODES.includes(rawMode as MonthlyRecurrenceMode)) {
      return { ok: false, error: 'Monthly mode must be DAY_OF_MONTH or WEEKDAY_PATTERN.' };
    }
    monthlyMode = rawMode as MonthlyRecurrenceMode;

    if (monthlyMode === 'WEEKDAY_PATTERN') {
      const ord =
        body.monthlyWeekOrdinal !== undefined && body.monthlyWeekOrdinal !== null
          ? Number(body.monthlyWeekOrdinal)
          : existing?.monthlyWeekOrdinal;
      const wd =
        body.monthlyWeekday !== undefined && body.monthlyWeekday !== null
          ? Number(body.monthlyWeekday)
          : existing?.monthlyWeekday;
      if (ord === undefined || !VALID_ORDINALS.includes(ord)) {
        return { ok: false, error: 'Monthly weekday pattern requires ordinal: 1 (First), 2 (Second), 3 (Third), 4 (Fourth), or -1 (Last).' };
      }
      if (wd === undefined || !Number.isInteger(wd) || wd < 0 || wd > 6) {
        return { ok: false, error: 'Monthly weekday pattern requires a weekday between 0 (Sun) and 6 (Sat).' };
      }
      monthlyWeekOrdinal = ord;
      monthlyWeekday = wd;
    } else {
      const rawDay =
        body.monthlyDay !== undefined && body.monthlyDay !== null && body.monthlyDay !== ''
          ? Number(body.monthlyDay)
          : existing?.monthlyDay ?? Number(startDate.slice(8, 10));
      if (!Number.isInteger(rawDay) || rawDay < 1 || rawDay > 31) {
        return { ok: false, error: 'Monthly day must be an integer between 1 and 31.' };
      }
      monthlyDay = rawDay;
    }
  } else if (frequency === 'CUSTOM') {
    const rawUnit =
      body.customUnit !== undefined
        ? String(body.customUnit)
        : existing?.frequency === 'CUSTOM' && existing.customUnit
          ? existing.customUnit
          : 'DAYS';
    if (!VALID_CUSTOM_UNITS.includes(rawUnit as CustomRecurrenceUnit)) {
      return { ok: false, error: 'Custom recurrence unit must be DAYS, WEEKS, or MONTHS.' };
    }
    customUnit = rawUnit as CustomRecurrenceUnit;

    const rawInterval =
      body.customInterval !== undefined && body.customInterval !== null && body.customInterval !== ''
        ? Number(body.customInterval)
        : body.customIntervalDays !== undefined && body.customIntervalDays !== null && body.customIntervalDays !== ''
          ? Number(body.customIntervalDays)
          : existing?.customInterval ?? existing?.customIntervalDays ?? 1;
    if (!Number.isInteger(rawInterval) || rawInterval < 1 || rawInterval > 365) {
      return { ok: false, error: 'Custom repeat interval must be an integer between 1 and 365.' };
    }
    customInterval = rawInterval;

    if (customUnit === 'DAYS') {
      weekdays = [];
      customIntervalDays = customInterval;
    } else if (customUnit === 'WEEKS') {
      customIntervalDays = Math.min(365, customInterval * 7);
      // Keep weekdays empty if not provided so single-weekday weekly intervals remain backward compatible
      // with un-migrated 18-column databases; if provided, use exact multi-weekday selection.
    } else {
      // MONTHS
      weekdays = [];
      const rawMode =
        body.monthlyMode !== undefined
          ? String(body.monthlyMode)
          : existing?.frequency === 'CUSTOM' && existing.customUnit === 'MONTHS' && existing.monthlyMode
            ? existing.monthlyMode
            : 'DAY_OF_MONTH';
      if (!VALID_MONTHLY_MODES.includes(rawMode as MonthlyRecurrenceMode)) {
        return { ok: false, error: 'Monthly mode must be DAY_OF_MONTH or WEEKDAY_PATTERN.' };
      }
      monthlyMode = rawMode as MonthlyRecurrenceMode;

      if (monthlyMode === 'WEEKDAY_PATTERN') {
        const ord =
          body.monthlyWeekOrdinal !== undefined && body.monthlyWeekOrdinal !== null
            ? Number(body.monthlyWeekOrdinal)
            : existing?.monthlyWeekOrdinal;
        const wd =
          body.monthlyWeekday !== undefined && body.monthlyWeekday !== null
            ? Number(body.monthlyWeekday)
            : existing?.monthlyWeekday;
        if (ord === undefined || !VALID_ORDINALS.includes(ord)) {
          return { ok: false, error: 'Monthly weekday pattern requires ordinal: 1 (First), 2 (Second), 3 (Third), 4 (Fourth), or -1 (Last).' };
        }
        if (wd === undefined || !Number.isInteger(wd) || wd < 0 || wd > 6) {
          return { ok: false, error: 'Monthly weekday pattern requires a weekday between 0 (Sun) and 6 (Sat).' };
        }
        monthlyWeekOrdinal = ord;
        monthlyWeekday = wd;
      } else {
        const rawDay =
          body.monthlyDay !== undefined && body.monthlyDay !== null && body.monthlyDay !== ''
            ? Number(body.monthlyDay)
            : existing?.monthlyDay ?? Number(startDate.slice(8, 10));
        if (!Number.isInteger(rawDay) || rawDay < 1 || rawDay > 31) {
          return { ok: false, error: 'Monthly day must be an integer between 1 and 31.' };
        }
        monthlyDay = rawDay;
      }
    }
  } else {
    // DAILY
    weekdays = [];
  }

  return {
    ok: true,
    schedule: {
      frequency,
      weekdays,
      monthlyDay,
      monthlyMode,
      monthlyWeekOrdinal,
      monthlyWeekday,
      customUnit,
      customInterval,
      customIntervalDays,
      startDate,
      endDate,
    },
  };
}

function readBootstrapEnvConfig():
  | { configured: false }
  | { configured: true; fullName: string; username: string; password: string } {
  const rawUser = process.env.BOOTSTRAP_MANAGER_USERNAME?.trim() ?? '';
  const rawPass = process.env.BOOTSTRAP_MANAGER_PASSWORD ?? '';
  const rawName = process.env.BOOTSTRAP_MANAGER_NAME?.trim() || 'Accounts Manager';

  if (!rawUser && !rawPass) {
    return { configured: false };
  }
  if (!rawUser || !/^[a-zA-Z0-9_.-]{3,50}$/.test(rawUser)) {
    throw new DatabaseConfigurationError(
      'Invalid BOOTSTRAP_MANAGER_USERNAME configuration (must be 3-50 alphanumeric/._- chars).'
    );
  }
  if (!rawPass || rawPass.length < 8) {
    throw new DatabaseConfigurationError(
      'Invalid BOOTSTRAP_MANAGER_PASSWORD configuration (must be at least 8 characters).'
    );
  }
  return {
    configured: true,
    fullName: rawName.slice(0, 120),
    username: rawUser.toLowerCase(),
    password: rawPass,
  };
}

/**
 * Idempotently creates the initial Manager inside an existing transactional state if
 * BOOTSTRAP_MANAGER_* env vars are configured and no Manager exists yet.
 * Never overwrites an existing Manager and always hashes the password with bcrypt.
 */
export function bootstrapManagerInState(db: DatabaseState): boolean {
  const cfg = readBootstrapEnvConfig();
  if (!cfg.configured) return false;

  const hasManager = db.users.some((u) => u.role === 'MANAGER');
  if (hasManager) return false;

  const existingByUsername = db.users.some((u) => u.username.toLowerCase() === cfg.username);
  if (existingByUsername) return false;

  const now = new Date().toISOString();
  const userId = makeId('usr');
  const deptId = db.departments[0]?.departmentId ?? 'dept_accounts';
  db.users.push({
    userId,
    fullName: cfg.fullName,
    username: cfg.username,
    role: 'MANAGER',
    departmentId: deptId,
    isActive: true,
    themePreference: 'light',
    notificationsEnabled: true,
    createdAt: now,
    updatedAt: now,
  });
  db.userSecrets.push({
    userId,
    passwordHash: hashPassword(cfg.password),
    updatedAt: now,
  });
  return true;
}

export async function ensureBootstrapManagerFromEnv(): Promise<void> {
  const cfg = readBootstrapEnvConfig();
  if (!cfg.configured) return;

  await mutateDb((db) => {
    bootstrapManagerInState(db);
  });
}

export async function initializeWorkspaceAtColdStart(): Promise<{ todayDate: string }> {
  if (getActiveStoreInfo().mode === 'postgres') {
    await ensureFreshPostgresSchema();
  }
  const todayDate = await mutateDb((db) => {
    bootstrapManagerInState(db);
    if (db.settings.autoRolloverEnabled) {
      runRecurrenceRollover(db);
    }
    return getTodayInTimezone(db.settings.timezone || DEFAULT_TIMEZONE);
  });
  return { todayDate };
}

export function isAllowedCorsOrigin(origin: string | undefined): origin is string {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === 'accountsworkhub.netlify.app' ||
      host.endsWith('.netlify.app') ||
      host.endsWith('.run.app')
    ) {
      return true;
    }
    const configuredOrigins = [process.env.URL, process.env.DEPLOY_PRIME_URL, process.env.APP_URL]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => {
        try {
          return new URL(v.trim()).hostname.toLowerCase();
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    return configuredOrigins.includes(host);
  } catch {
    return false;
  }
}

export function applyCorsHeaders(
  origin: string | undefined,
  setHeader: (name: string, value: string) => void
): boolean {
  if (!isAllowedCorsOrigin(origin)) return false;
  setHeader('Access-Control-Allow-Origin', origin);
  setHeader('Vary', 'Origin');
  setHeader('Access-Control-Allow-Credentials', 'true');
  setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  setHeader('Access-Control-Max-Age', '600');
  return true;
}

export function createApp(): Express {
  const app = express();
  app.set('trust proxy', 1);

  // Normalize Netlify Functions rewrite prefix (/.netlify/functions/api/* -> /api/*) and prevent duplicate /api/api/*
  app.use((req, _res, next) => {
    if (req.url === '/.netlify/functions/api' || req.url.startsWith('/.netlify/functions/api/')) {
      const rest = req.url.slice('/.netlify/functions/api'.length);
      req.url = `/api${rest}`;
    } else if (req.url.startsWith('/.netlify/functions/api?')) {
      req.url = `/api${req.url.slice('/.netlify/functions/api'.length)}`;
    }
    if (req.url === '/api/api' || req.url.startsWith('/api/api/') || req.url.startsWith('/api/api?')) {
      req.url = req.url.slice('/api'.length);
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    applyCorsHeaders(origin, (name, val) => res.setHeader(name, val));
    if (req.method.toUpperCase() === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const standardJsonParser = express.json({ limit: '1mb' });
  const backupJsonParser = express.json({ limit: '12mb' });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/backup/')) {
      backupJsonParser(req, res, next);
      return;
    }
    standardJsonParser(req, res, next);
  });
  app.use(cookieParser());
  app.use('/api', verifyCsrfForCookieMutations);

  // Healthcheck (verifies active Neon PostgreSQL connectivity without exposing credentials)
  app.get(
    '/api/health',
    asyncHandler(async (_req, res) => {
      const dbHealth = await checkDatabaseHealth();
      const backend = dbHealth.mode === 'postgres' ? 'postgres' : dbHealth.mode;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        status: 'ok',
        timezone: DEFAULT_TIMEZONE,
        activeBackend: backend,
        workspaceId: dbHealth.workspaceId,
        checkedAt: new Date().toISOString(),
        database: {
          ok: dbHealth.ok,
          available: dbHealth.ok,
          backend,
          mode: dbHealth.mode,
          connected: true,
          databaseName: dbHealth.databaseId,
        },
      });
    })
  );

  // Read-only Neon PostgreSQL connectivity diagnostic (Manager-only)
  app.get(
    '/api/admin/neon-connectivity',
    requireAuth,
    requireManager,
    asyncHandler(async (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const storeInfo = getActiveStoreInfo();
      const diagnostic = await checkNeonConnectivityDiagnostic();
      res.status(diagnostic.ok ? 200 : 503).json({
        status: diagnostic.ok ? 'connected' : 'failed',
        ok: diagnostic.ok,
        temporaryEndpoint: true,
        activeProductionBackend: storeInfo.mode === 'postgres' ? 'postgres' : storeInfo.mode,
        pooledConnectionAcquired: diagnostic.pooledConnectionAcquired,
        selectOneOk: diagnostic.selectOneOk,
        databaseName: diagnostic.databaseName,
        serverVersion: diagnostic.serverVersion,
        latencyMs: diagnostic.latencyMs,
        checkedAt: diagnostic.checkedAt,
        ...(diagnostic.error ? { error: diagnostic.error } : {}),
      });
    })
  );

  // --- AUTHENTICATION & BOOTSTRAP ---
  app.get(
    '/api/auth/bootstrap-status',
    asyncHandler(async (_req, res) => {
      await ensureWorkspaceDefaults();
      const users = await listWorkspaceUsers();
      const hasManager = users.some((u) => u.role === 'MANAGER');
      res.json({ needsSetup: !hasManager });
    })
  );

  app.post('/api/auth/setup-manager', asyncHandler(async (req, res) => {
    const { fullName, username, password, workspaceName } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      fullName.trim().length < 2 ||
      typeof username !== 'string' ||
      !/^[a-zA-Z0-9_.-]{3,50}$/.test(username.trim()) ||
      typeof password !== 'string' ||
      password.length < 8
    ) {
      res.status(400).json({
        error: 'Provide a valid full name, username (3-50 alphanumeric/._- chars), and password (min 8 chars).',
      });
      return;
    }

    const result = await mutateDb((db) => {
      const hasManager = db.users.some((u) => u.role === 'MANAGER');
      if (hasManager) {
        return { error: 'Manager account already exists. Public signup is disabled.', status: 403 as const };
      }

      const now = new Date().toISOString();
      const userId = makeId('usr');
      const deptId = db.departments[0]?.departmentId ?? 'dept_accounts';
      const manager: UserProfile = {
        userId,
        fullName: fullName.trim().slice(0, 120),
        username: username.trim().toLowerCase(),
        role: 'MANAGER',
        departmentId: deptId,
        isActive: true,
        themePreference: 'light',
        notificationsEnabled: true,
        createdAt: now,
        updatedAt: now,
      };
      db.users.push(manager);
      db.userSecrets.push({
        userId,
        passwordHash: hashPassword(password),
        updatedAt: now,
      });

      if (typeof workspaceName === 'string' && workspaceName.trim().length >= 2) {
        db.settings.workspaceName = workspaceName.trim().slice(0, 120);
        db.settings.updatedAt = now;
      }

      return { user: manager, status: 201 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const token = await createSession(result.user);
    setSessionCookie(req, res, token);
    res.status(201).json({ user: result.user, token });
  }));

  app.post('/api/auth/login', asyncHandler(async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const normUser = username.trim().toLowerCase();
    const rateKey = `${req.ip || 'unknown'}:${normUser}`;
    const rate = checkLoginRateLimit(rateKey);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many failed login attempts. Try again in ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    const users = await listWorkspaceUsers();
    const user = users.find((u) => u.username.toLowerCase() === normUser);
    if (!user) {
      recordFailedLogin(rateKey);
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (!user.isActive) {
      res.status(403).json({ error: 'This account has been deactivated. Contact your Manager.' });
      return;
    }

    const secret = await getUserSecretById(user.userId);
    if (!secret || !verifyPassword(password, secret.passwordHash)) {
      recordFailedLogin(rateKey);
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    clearLoginRateLimit(rateKey);
    const previousToken = extractTokenFromRequest(req);
    if (previousToken) {
      await revokeSessionToken(previousToken).catch(() => {});
    }
    const token = await createSession(user);
    setSessionCookie(req, res, token);
    res.json({ user, token });
  }));

  app.post('/api/auth/logout', asyncHandler(async (req, res) => {
    const token = extractTokenFromRequest(req);
    if (token) await revokeSessionToken(token);
    clearSessionCookie(req, res);
    res.json({ success: true });
  }));

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  app.post('/api/auth/change-password', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 8) {
      res.status(400).json({ error: 'Current password and new password (min 8 chars) are required.' });
      return;
    }

    const result = await mutateDb((db) => {
      const secret = db.userSecrets.find((s) => s.userId === req.user!.userId);
      if (!secret || !verifyPassword(currentPassword, secret.passwordHash)) {
        return { error: 'Current password is incorrect.', status: 400 as const };
      }
      secret.passwordHash = hashPassword(newPassword);
      secret.updatedAt = new Date().toISOString();
      return { success: true, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ success: true });
  }));

  // --- WORKSPACE METADATA (DEPARTMENTS, CATEGORIES, SETTINGS) ---
  app.get('/api/meta', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const meta = await readMetadataState();
    const isMgr = req.user!.role === 'MANAGER';
    res.json({
      departments: isMgr ? meta.departments : meta.departments.filter((d) => d.isActive),
      categories: isMgr ? meta.categories : meta.categories.filter((c) => c.isActive),
      settings: meta.settings,
      users: isMgr
        ? meta.users
        : meta.users
            .filter((u) => u.userId === req.user!.userId)
            .map((u) => ({ ...u })),
    });
  }));

  app.patch('/api/settings', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { workspaceName, timezone, defaultTheme, autoRolloverEnabled } = req.body ?? {};
    const updated = await mutateDb((db) => {
      if (typeof workspaceName === 'string' && workspaceName.trim()) {
        db.settings.workspaceName = workspaceName.trim().slice(0, 120);
      }
      if (typeof timezone === 'string' && timezone.trim()) {
        db.settings.timezone = timezone.trim().slice(0, 64);
      }
      if (defaultTheme === 'light' || defaultTheme === 'dark') {
        db.settings.defaultTheme = defaultTheme;
      }
      if (typeof autoRolloverEnabled === 'boolean') {
        db.settings.autoRolloverEnabled = autoRolloverEnabled;
      }
      db.settings.updatedAt = new Date().toISOString();
      return db.settings;
    });
    res.json({ settings: updated });
  }));

  app.patch('/api/preferences', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { themePreference, notificationsEnabled } = req.body ?? {};
    const updated = await mutateDb((db) => {
      const user = db.users.find((u) => u.userId === req.user!.userId);
      if (!user) return null;
      if (themePreference === 'light' || themePreference === 'dark') {
        user.themePreference = themePreference;
      }
      if (typeof notificationsEnabled === 'boolean') {
        user.notificationsEnabled = notificationsEnabled;
      }
      user.updatedAt = new Date().toISOString();
      return user;
    });
    res.json({ user: updated });
  }));

  app.post('/api/categories', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { name, color } = req.body ?? {};
    if (typeof name !== 'string' || name.trim().length < 1) {
      res.status(400).json({ error: 'Category name is required.' });
      return;
    }
    const category = await mutateDb((db) => {
      const cat = {
        categoryId: makeId('cat'),
        name: name.trim().slice(0, 100),
        color: typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#6652ED',
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      db.categories.push(cat);
      return cat;
    });
    res.status(201).json({ category });
  }));

  app.patch('/api/categories/:categoryId', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { name, color, isActive } = req.body ?? {};
    const updated = await mutateDb((db) => {
      const cat = db.categories.find((c) => c.categoryId === req.params.categoryId);
      if (!cat) return null;
      if (typeof name === 'string' && name.trim()) cat.name = name.trim().slice(0, 100);
      if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) cat.color = color;
      if (typeof isActive === 'boolean') cat.isActive = isActive;
      return cat;
    });
    if (!updated) {
      res.status(404).json({ error: 'Category not found.' });
      return;
    }
    res.json({ category: updated });
  }));

  app.post('/api/departments', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { name } = req.body ?? {};
    if (typeof name !== 'string' || name.trim().length < 1) {
      res.status(400).json({ error: 'Department name is required.' });
      return;
    }
    const department = await mutateDb((db) => {
      const dept = {
        departmentId: makeId('dept'),
        name: name.trim().slice(0, 100),
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      db.departments.push(dept);
      return dept;
    });
    res.status(201).json({ department });
  }));

  app.patch('/api/departments/:departmentId', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { name, isActive } = req.body ?? {};
    const updated = await mutateDb((db) => {
      const dept = db.departments.find((d) => d.departmentId === req.params.departmentId);
      if (!dept) return null;
      if (typeof name === 'string' && name.trim()) dept.name = name.trim().slice(0, 100);
      if (typeof isActive === 'boolean') dept.isActive = isActive;
      return dept;
    });
    if (!updated) {
      res.status(404).json({ error: 'Department not found.' });
      return;
    }
    res.json({ department: updated });
  }));

  // --- EMPLOYEE MANAGEMENT (MANAGER ONLY) ---
  app.get('/api/employees', requireAuth, requireManager, asyncHandler(async (_req, res) => {
    const db = await readDb();
    const enriched = enrichTasks(db, db.tasks, db.settings.timezone);
    const employees = computeEmployeePerformance(db, enriched, db.settings.timezone);
    res.json({ employees });
  }));

  app.post('/api/employees', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { fullName, username, password, departmentId, role, isActive } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      fullName.trim().length < 2 ||
      typeof username !== 'string' ||
      !/^[a-zA-Z0-9_.-]{3,50}$/.test(username.trim()) ||
      typeof password !== 'string' ||
      password.length < 6
    ) {
      res.status(400).json({
        error: 'Valid full name, unique username (3-50 chars), and password (min 6 chars) are required.',
      });
      return;
    }

    const chosenRole: UserRole = role === 'MANAGER' ? 'MANAGER' : 'TEAM_MEMBER';
    const normUsername = username.trim().toLowerCase();

    const result = await mutateDb((db) => {
      if (db.users.some((u) => u.username.toLowerCase() === normUsername)) {
        return { error: 'Username already exists. Choose a unique username.', status: 409 as const };
      }
      const validDept = db.departments.find((d) => d.departmentId === departmentId)
        ? departmentId
        : (db.departments[0]?.departmentId ?? 'dept_accounts');

      const now = new Date().toISOString();
      const userId = makeId('usr');
      const user: UserProfile = {
        userId,
        fullName: fullName.trim().slice(0, 120),
        username: normUsername,
        role: chosenRole,
        departmentId: validDept,
        isActive: typeof isActive === 'boolean' ? isActive : true,
        themePreference: 'light',
        notificationsEnabled: true,
        createdAt: now,
        updatedAt: now,
      };
      db.users.push(user);
      db.userSecrets.push({
        userId,
        passwordHash: hashPassword(password),
        updatedAt: now,
      });
      return { user, status: 201 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ employee: result.user });
  }));

  app.patch('/api/employees/:userId', requireAuth, requireManager, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { fullName, username, departmentId, role, isActive } = req.body ?? {};
    const targetId = req.params.userId;

    const result = await mutateDb((db) => {
      const user = db.users.find((u) => u.userId === targetId);
      if (!user) return { error: 'Employee not found.', status: 404 as const };

      if (typeof username === 'string' && username.trim()) {
        const norm = username.trim().toLowerCase();
        if (!/^[a-zA-Z0-9_.-]{3,50}$/.test(norm)) {
          return { error: 'Invalid username format.', status: 400 as const };
        }
        if (db.users.some((u) => u.userId !== targetId && u.username.toLowerCase() === norm)) {
          return { error: 'Username already taken.', status: 409 as const };
        }
        user.username = norm;
      }
      if (typeof fullName === 'string' && fullName.trim()) {
        user.fullName = fullName.trim().slice(0, 120);
      }
      if (typeof departmentId === 'string' && db.departments.some((d) => d.departmentId === departmentId)) {
        user.departmentId = departmentId;
      }
      if (role === 'MANAGER' || role === 'TEAM_MEMBER') {
        if (targetId === req.user!.userId && role !== 'MANAGER') {
          return { error: 'You cannot downgrade your own Manager role.', status: 400 as const };
        }
        user.role = role;
      }
      if (typeof isActive === 'boolean') {
        if (targetId === req.user!.userId && !isActive) {
          return { error: 'You cannot deactivate your own account.', status: 400 as const };
        }
        user.isActive = isActive;
      }
      user.updatedAt = new Date().toISOString();
      return { user, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ employee: result.user });
  }));

  app.post('/api/employees/:userId/reset-password', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { newPassword } = req.body ?? {};
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }
    const result = await mutateDb((db) => {
      const user = db.users.find((u) => u.userId === req.params.userId);
      if (!user) return { error: 'Employee not found.', status: 404 as const };
      const secret = db.userSecrets.find((s) => s.userId === user.userId);
      const now = new Date().toISOString();
      if (secret) {
        secret.passwordHash = hashPassword(newPassword);
        secret.updatedAt = now;
      } else {
        db.userSecrets.push({ userId: user.userId, passwordHash: hashPassword(newPassword), updatedAt: now });
      }
      return { success: true, status: 200 as const };
    });
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ success: true });
  }));

  app.post('/api/employees/:userId/reassign-tasks', requireAuth, requireManager, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const fromUserId = req.params.userId;
    const { toUserId } = req.body ?? {};
    if (typeof toUserId !== 'string' || !toUserId) {
      res.status(400).json({ error: 'Target employee (toUserId) is required.' });
      return;
    }

    const result = await mutateDb((db) => {
      const targetUser = db.users.find((u) => u.userId === toUserId && u.isActive);
      const fromUser = db.users.find((u) => u.userId === fromUserId);
      if (!fromUser || !targetUser) {
        return { error: 'Source or active target employee not found.', status: 404 as const };
      }

      const now = new Date().toISOString();
      let count = 0;

      for (const task of db.tasks) {
        if (task.assignedTo === fromUserId && task.status !== 'COMPLETED') {
          task.assignedTo = toUserId;
          task.updatedAt = now;
          const inst = db.taskInstances.find((i) => i.taskId === task.taskId);
          if (inst) inst.assignedTo = toUserId;

          appendActivityLog(db, {
            taskId: task.taskId,
            taskTitle: task.title,
            instanceId: task.instanceId,
            userId: req.user!.userId,
            userName: req.user!.fullName,
            action: 'EMPLOYEE_REASSIGNED',
            changes: `Reassigned from ${fromUser.fullName} to ${targetUser.fullName}`,
            timestamp: now,
          });
          appendNotification(db, {
            userId: toUserId,
            title: 'Task Reassigned to You',
            message: `"${task.title}" was reassigned to you by ${req.user!.fullName}.`,
            type: 'TASK_REASSIGNED',
            taskId: task.taskId,
            createdAt: now,
          });
          count += 1;
        }
      }

      for (const rule of db.recurringRules) {
        if (rule.assignedTo === fromUserId && rule.isActive) {
          rule.assignedTo = toUserId;
          rule.updatedAt = now;
        }
      }

      return { reassignedCount: count, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ reassignedCount: result.reassignedCount });
  }));

  app.get('/api/employees/:userId/profile', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const db = await readDb();
    const enriched = enrichTasks(db, db.tasks, db.settings.timezone);
    const stats = computeEmployeePerformance(db, enriched, db.settings.timezone).find(
      (e) => e.userId === req.params.userId
    );
    if (!stats) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }
    const tasks = enriched.filter((t) => t.assignedTo === req.params.userId);
    res.json({ employee: stats, tasks });
  }));

  // --- RECURRING RULES & ROLLOVER ---
  app.get('/api/recurring-rules', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = await readDb();
    const isMgr = req.user!.role === 'MANAGER';
    const userMap = new Map(db.users.map((u) => [u.userId, u.fullName]));
    const catMap = new Map(db.categories.map((c) => [c.categoryId, c.name]));

    const rules = db.recurringRules
      .filter((r) => isMgr || r.assignedTo === req.user!.userId || r.createdBy === req.user!.userId)
      .map((r) => {
        const openInst = db.taskInstances.find(
          (i) => i.recurringRuleId === r.ruleId && i.status !== 'COMPLETED'
        );
        const status: RecurrenceRuleStatus =
          r.status === 'CANCELLED' ? 'CANCELLED' : r.status === 'PAUSED' || !r.isActive ? 'PAUSED' : 'ACTIVE';
        return {
          ...r,
          status,
          assignedToName: userMap.get(r.assignedTo) ?? 'Unknown',
          createdByName: userMap.get(r.createdBy) ?? 'Unknown',
          categoryName: catMap.get(r.categoryId) ?? 'General Accounts',
          currentOpenDueDate: openInst?.currentDueDate ?? null,
          currentCarriedForwardCount: openInst?.carriedForwardCount ?? 0,
          canEdit: isMgr || r.createdBy === req.user!.userId,
        };
      });

    res.json({ rules });
  }));

  app.post('/api/recurring-rules', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isMgr = req.user!.role === 'MANAGER';
    const { title, description, assignedTo, priority, categoryId, isLocked } = body;

    if (typeof title !== 'string' || title.trim().length < 1 || !VALID_PRIORITIES.includes(priority as TaskPriority)) {
      res.status(400).json({ error: 'Valid task title and priority are required.' });
      return;
    }

    if (!isMgr && isLocked === true) {
      res.status(403).json({ error: 'Only Managers can lock recurring task templates.' });
      return;
    }
    if (!isMgr && typeof assignedTo === 'string' && assignedTo.trim() && assignedTo !== req.user!.userId) {
      res.status(403).json({ error: 'Employees can only create recurring tasks assigned to themselves.' });
      return;
    }

    const parsedSchedule = parseAndValidateRecurrenceSchedule(body);
    if (!parsedSchedule.ok) {
      res.status(400).json({ error: parsedSchedule.error });
      return;
    }
    const targetAssignedTo = isMgr && typeof assignedTo === 'string' && assignedTo.trim()
      ? assignedTo.trim()
      : req.user!.userId;

    const result = await mutateDb((db) => {
      const assignee = db.users.find((u) => u.userId === targetAssignedTo && u.isActive);
      if (!assignee) return { error: 'Assigned employee not found or inactive.', status: 404 as const };

      const validCategory =
        typeof categoryId === 'string' && db.categories.find((c) => c.categoryId === categoryId)
          ? categoryId
          : (db.categories[0]?.categoryId ?? 'cat_general');

      const now = new Date().toISOString();
      const s = parsedSchedule.schedule;
      const rule: RecurringRule = {
        ruleId: makeId('rul'),
        title: title.trim().slice(0, 200),
        description: typeof description === 'string' ? description.trim().slice(0, 2000) : '',
        assignedTo: targetAssignedTo,
        // Always derive createdBy from the authenticated session; never trust client input.
        createdBy: req.user!.userId,
        frequency: s.frequency,
        weekdays: s.weekdays,
        monthlyDay: s.monthlyDay,
        monthlyMode: s.monthlyMode,
        monthlyWeekOrdinal: s.monthlyWeekOrdinal,
        monthlyWeekday: s.monthlyWeekday,
        customUnit: s.customUnit,
        customInterval: s.customInterval,
        customIntervalDays: s.customIntervalDays,
        startDate: s.startDate,
        endDate: s.endDate,
        priority: priority as TaskPriority,
        categoryId: validCategory,
        isLocked: isMgr ? Boolean(isLocked) : false,
        isActive: true,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      };

      db.recurringRules.push(rule);

      const firstDate = getFirstScheduledDate(rule);
      if (firstDate) {
        spawnOccurrenceForRule(db, rule, firstDate, now);
      }

      // Immediately run rollover in case startDate was set in the past
      runRecurrenceRollover(db);

      return { rule, status: 201 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ rule: result.rule });
  }));

  app.patch('/api/recurring-rules/:ruleId', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isMgr = req.user!.role === 'MANAGER';

    const result = await mutateDb((db) => {
      const rule = db.recurringRules.find((r) => r.ruleId === req.params.ruleId);
      if (!rule) return { error: 'Recurring rule not found.', status: 404 as const };

      if (!isMgr && rule.createdBy !== req.user!.userId) {
        return {
          error: 'You can only edit, pause, resume, or cancel recurring rules you personally created.',
          status: 403 as const,
        };
      }

      if (!isMgr) {
        if (body.assignedTo !== undefined && body.assignedTo !== rule.assignedTo) {
          return { error: 'Only Managers can reassign recurring tasks to another member.', status: 403 as const };
        }
        if (body.isLocked !== undefined && Boolean(body.isLocked) !== rule.isLocked) {
          return { error: 'Only Managers can lock or unlock recurring tasks.', status: 403 as const };
        }
      }

      const scheduleKeys = [
        'frequency',
        'weekdays',
        'monthlyDay',
        'monthlyMode',
        'monthlyWeekOrdinal',
        'monthlyWeekday',
        'customUnit',
        'customInterval',
        'customIntervalDays',
        'startDate',
        'endDate',
      ];
      const touchesSchedule = scheduleKeys.some((k) => k in body);
      if (touchesSchedule) {
        const parsed = parseAndValidateRecurrenceSchedule(body, rule.startDate, rule);
        if (!parsed.ok) {
          return { error: parsed.error, status: 400 as const };
        }
        const s = parsed.schedule;
        rule.frequency = s.frequency;
        rule.weekdays = s.weekdays;
        rule.monthlyDay = s.monthlyDay;
        rule.monthlyMode = s.monthlyMode;
        rule.monthlyWeekOrdinal = s.monthlyWeekOrdinal;
        rule.monthlyWeekday = s.monthlyWeekday;
        rule.customUnit = s.customUnit;
        rule.customInterval = s.customInterval;
        rule.customIntervalDays = s.customIntervalDays;
        rule.startDate = s.startDate;
        rule.endDate = s.endDate;
      }

      if (typeof body.title === 'string' && body.title.trim()) {
        rule.title = body.title.trim().slice(0, 200);
      }
      if (typeof body.description === 'string') {
        rule.description = body.description.trim().slice(0, 2000);
      }
      if (isMgr && typeof body.assignedTo === 'string' && body.assignedTo !== rule.assignedTo) {
        const targetUser = db.users.find((u) => u.userId === body.assignedTo && u.isActive);
        if (!targetUser) return { error: 'Assigned employee not found or inactive.', status: 404 as const };
        rule.assignedTo = targetUser.userId;
      }
      if (body.priority !== undefined && VALID_PRIORITIES.includes(body.priority as TaskPriority)) {
        rule.priority = body.priority as TaskPriority;
      }
      if (typeof body.categoryId === 'string' && db.categories.some((c) => c.categoryId === body.categoryId)) {
        rule.categoryId = body.categoryId;
      }
      if (isMgr && typeof body.isLocked === 'boolean') {
        rule.isLocked = body.isLocked;
      }

      // Handle explicit status transitions (ACTIVE / PAUSED / CANCELLED) synchronized with isActive
      if (body.status !== undefined) {
        if (!VALID_RULE_STATUSES.includes(body.status as RecurrenceRuleStatus)) {
          return { error: 'Status must be ACTIVE, PAUSED, or CANCELLED.', status: 400 as const };
        }
        rule.status = body.status as RecurrenceRuleStatus;
        rule.isActive = rule.status === 'ACTIVE';
      } else if (typeof body.isActive === 'boolean') {
        rule.isActive = body.isActive;
        rule.status = body.isActive ? 'ACTIVE' : 'PAUSED';
      }

      // Never mutate rule.createdBy on edit.
      const now = new Date().toISOString();
      rule.updatedAt = now;

      // Sync open (non-completed) task metadata in place without duplicating instances.
      for (const t of db.tasks) {
        if (t.recurringRuleId === rule.ruleId && t.status !== 'COMPLETED') {
          t.title = rule.title;
          t.description = rule.description;
          t.assignedTo = rule.assignedTo;
          t.priority = rule.priority;
          t.categoryId = rule.categoryId;
          t.frequency = rule.frequency;
          t.isLocked = rule.isLocked;
          t.updatedAt = now;
          const inst = db.taskInstances.find((i) => i.taskId === t.taskId);
          if (inst) inst.assignedTo = rule.assignedTo;
        }
      }
      return { rule, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ rule: result.rule });
  }));

  app.delete('/api/recurring-rules/:ruleId', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const isMgr = req.user!.role === 'MANAGER';
    const result = await mutateDb((db) => {
      const rule = db.recurringRules.find((r) => r.ruleId === req.params.ruleId);
      if (!rule) return { error: 'Recurring rule not found.', status: 404 as const };
      if (!isMgr && rule.createdBy !== req.user!.userId) {
        return {
          error: 'You can only cancel recurring rules you personally created.',
          status: 403 as const,
        };
      }
      rule.isActive = false;
      rule.status = 'CANCELLED';
      rule.updatedAt = new Date().toISOString();
      return { success: true, rule, status: 200 as const };
    });
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ success: true, rule: result.rule });
  }));

  app.post('/api/recurring-rules/run-rollover', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const { simulateDate } = req.body ?? {};
    const targetDate = isValidDateString(simulateDate) ? simulateDate : undefined;
    const stats = await mutateDb((db) => runRecurrenceRollover(db, targetDate));
    res.json(stats);
  }));

  // --- TASKS ---
  app.get('/api/tasks', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const isMgr = req.user!.role === 'MANAGER';
    const rawTasks = isMgr
      ? db.tasks
      : db.tasks.filter((t) => t.assignedTo === req.user!.userId || t.createdBy === req.user!.userId);

    const enriched = enrichTasks(db, rawTasks, db.settings.timezone, { extensions: ext.taskExtensions });

    const preset = typeof req.query.dateRange === 'string' ? req.query.dateRange : undefined;
    const customStart = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const customEnd = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
    const resolvedRange = resolveDatePreset(preset, customStart, customEnd, db.settings.timezone);

    const filtered = filterTasksForQuery(enriched, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      assignedTo: isMgr && typeof req.query.assignedTo === 'string' ? req.query.assignedTo : undefined,
      departmentId: typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined,
      priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      frequency: typeof req.query.frequency === 'string' ? req.query.frequency : undefined,
      taskType: typeof req.query.taskType === 'string' ? req.query.taskType : undefined,
      overdueOnly: req.query.overdueOnly === 'true',
      carriedForwardOnly: req.query.carriedForwardOnly === 'true',
      startDate: resolvedRange.start,
      endDate: resolvedRange.end,
      tab: typeof req.query.tab === 'string' ? req.query.tab : undefined,
      viewerUserId: req.user!.userId,
      tz: db.settings.timezone,
    });

    const limitNum = req.query.limit ? Math.min(500, Math.max(1, Number(req.query.limit) || 0)) : 0;
    const offsetNum = req.query.offset ? Math.max(0, Number(req.query.offset) || 0) : 0;
    const tasksPage = limitNum > 0 ? filtered.slice(offsetNum, offsetNum + limitNum) : filtered;

    res.json({
      tasks: tasksPage,
      total: filtered.length,
      hasMore: limitNum > 0 ? offsetNum + limitNum < filtered.length : false,
    });
  }));

  app.post('/api/tasks', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const {
      title,
      description,
      assignedTo,
      categoryId,
      priority,
      startDate,
      dueDate,
      taskType,
      frequency,
      isLocked,
    } = body;

    const isMgr = req.user!.role === 'MANAGER';
    const settings = await getSettingsRecord();
    const today = getTodayInTimezone(settings.timezone);
    const effectiveStart = isValidDateString(startDate) ? startDate : today;
    const effectiveDue = isValidDateString(dueDate) ? dueDate : effectiveStart;

    if (typeof title !== 'string' || title.trim().length < 1) {
      res.status(400).json({ error: 'Task title is required.' });
      return;
    }
    if (!VALID_PRIORITIES.includes(priority as TaskPriority)) {
      res.status(400).json({ error: 'Valid priority (URGENT, HIGH, MEDIUM, LOW) is required.' });
      return;
    }

    const isRecurringRequest = taskType === 'RECURRING' || (Boolean(frequency) && frequency !== 'ONE_TIME');
    if (!isMgr && isLocked === true) {
      res.status(403).json({ error: 'Only Managers can lock tasks.' });
      return;
    }

    let parsedSchedule: NormalizedRecurrenceSchedule | null = null;
    if (isRecurringRequest) {
      const normalized = parseAndValidateRecurrenceSchedule(
        {
          ...body,
          frequency:
            typeof frequency === 'string' && VALID_FREQUENCIES.includes(frequency as TaskFrequency) && frequency !== 'ONE_TIME'
              ? frequency
              : 'DAILY',
          startDate: effectiveStart,
        },
        effectiveStart
      );
      if (!normalized.ok) {
        res.status(400).json({ error: normalized.error });
        return;
      }
      parsedSchedule = normalized.schedule;
    }

    const targetAssignedTo = isMgr && typeof assignedTo === 'string' && assignedTo ? assignedTo : req.user!.userId;

    const result = await mutateDb((db) => {
      const assignee = db.users.find((u) => u.userId === targetAssignedTo && u.isActive);
      if (!assignee) return { error: 'Assigned employee not found or inactive.', status: 404 as const };

      const validCategory =
        typeof categoryId === 'string' && db.categories.find((c) => c.categoryId === categoryId)
          ? categoryId
          : (db.categories[0]?.categoryId ?? 'cat_general');
      const now = new Date().toISOString();

      if (isRecurringRequest && parsedSchedule) {
        const s = parsedSchedule;
        const rule: RecurringRule = {
          ruleId: makeId('rul'),
          title: title.trim().slice(0, 200),
          description: typeof description === 'string' ? description.trim().slice(0, 2000) : '',
          assignedTo: targetAssignedTo,
          // Always set createdBy from authenticated server session.
          createdBy: req.user!.userId,
          frequency: s.frequency,
          weekdays: s.weekdays,
          monthlyDay: s.monthlyDay,
          monthlyMode: s.monthlyMode,
          monthlyWeekOrdinal: s.monthlyWeekOrdinal,
          monthlyWeekday: s.monthlyWeekday,
          customUnit: s.customUnit,
          customInterval: s.customInterval,
          customIntervalDays: s.customIntervalDays,
          startDate: s.startDate,
          endDate: s.endDate,
          priority: priority as TaskPriority,
          categoryId: validCategory,
          isLocked: isMgr ? Boolean(isLocked) : false,
          isActive: true,
          status: 'ACTIVE',
          createdAt: now,
          updatedAt: now,
        };
        db.recurringRules.push(rule);
        const firstDate = getFirstScheduledDate(rule);
        const spawned = firstDate ? spawnOccurrenceForRule(db, rule, firstDate, now) : null;
        runRecurrenceRollover(db);
        const createdTask = spawned?.task ?? db.tasks.find((t) => t.recurringRuleId === rule.ruleId);
        const view = createdTask ? enrichTasks(db, [createdTask], db.settings.timezone)[0] : null;
        return { view, rule, status: 201 as const };
      }

      const taskId = makeId('tsk');
      const tz = db.settings.timezone || DEFAULT_TIMEZONE;
      let estimatedDurationValue: number | undefined;
      let estimatedDurationUnit: EstimatedDurationUnit | undefined;
      const rawDurVal = Number(body.estimatedDurationValue);
      const rawDurUnit = String(body.estimatedDurationUnit || '').toUpperCase();
      if (
        Number.isFinite(rawDurVal) &&
        rawDurVal > 0 &&
        (rawDurUnit === 'MINUTES' || rawDurUnit === 'HOURS' || rawDurUnit === 'DAYS')
      ) {
        estimatedDurationValue = Math.min(525600, Math.round(rawDurVal));
        estimatedDurationUnit = rawDurUnit as EstimatedDurationUnit;
      }

      let resolvedDeadlineAt: string | undefined;
      if (typeof body.deadlineAt === 'string' && !Number.isNaN(Date.parse(body.deadlineAt))) {
        resolvedDeadlineAt = new Date(Date.parse(body.deadlineAt)).toISOString();
      } else if (isValidTimeHHMM(body.deadlineTime)) {
        resolvedDeadlineAt = localDateTimeToISO(effectiveDue, String(body.deadlineTime), tz);
      } else if (estimatedDurationValue && estimatedDurationUnit) {
        resolvedDeadlineAt = computeDeadlineFromDuration({
          startDate: effectiveStart,
          startTime: isValidTimeHHMM(body.estimatedStartTime) ? String(body.estimatedStartTime) : '09:00',
          durationValue: estimatedDurationValue,
          durationUnit: estimatedDurationUnit,
          tz,
        });
      }

      const finalDueDate = resolvedDeadlineAt
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date(resolvedDeadlineAt))
        : effectiveDue;

      const task: TaskItem = {
        taskId,
        title: title.trim().slice(0, 200),
        description: typeof description === 'string' ? description.trim().slice(0, 2000) : '',
        assignedTo: targetAssignedTo,
        createdBy: req.user!.userId,
        categoryId: validCategory,
        priority: priority as TaskPriority,
        status: 'TO_DO',
        isRecurring: false,
        frequency: 'ONE_TIME',
        isLocked: isMgr ? Boolean(isLocked) : false,
        startDate: effectiveStart,
        dueDate: finalDueDate,
        originalDueDate: finalDueDate,
        carriedForwardCount: 0,
        estimatedDurationValue,
        estimatedDurationUnit,
        originalDeadlineAt: resolvedDeadlineAt,
        currentDeadlineAt: resolvedDeadlineAt,
        createdAt: now,
        updatedAt: now,
      };
      db.tasks.push(task);

      appendActivityLog(db, {
        taskId,
        taskTitle: task.title,
        userId: req.user!.userId,
        userName: req.user!.fullName,
        action: 'TASK_CREATED',
        changes: `Created one-time task due ${effectiveDue} assigned to ${assignee.fullName}`,
        timestamp: now,
      });

      if (targetAssignedTo !== req.user!.userId) {
        appendNotification(db, {
          userId: targetAssignedTo,
          title: 'New Task Assigned',
          message: `${req.user!.fullName} assigned "${task.title}" (Due ${effectiveDue}).`,
          type: 'TASK_ASSIGNED',
          taskId,
          createdAt: now,
        });
      }

      const view = enrichTasks(db, [task], db.settings.timezone)[0];
      return { view, status: 201 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.status(201).json({ task: result.view, rule: 'rule' in result ? result.rule : undefined });
  }));

  app.patch('/api/tasks/:taskId', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const taskId = req.params.taskId;
    const isMgr = req.user!.role === 'MANAGER';
    const body = req.body ?? {};

    const result = await mutateDb((db) => {
      const task = db.tasks.find((t) => t.taskId === taskId);
      if (!task) return { error: 'Task not found.', status: 404 as const };

      if (!isMgr && task.assignedTo !== req.user!.userId && task.createdBy !== req.user!.userId) {
        return { error: 'You do not have permission to access this task.', status: 403 as const };
      }

      // Enforce locked-task restrictions for non-managers
      const restrictedFields = ['title', 'description', 'priority', 'dueDate', 'startDate', 'assignedTo', 'categoryId', 'isLocked', 'frequency'];
      if (!isMgr && task.isLocked) {
        const attemptedRestricted = restrictedFields.some(
          (field) => body[field] !== undefined && body[field] !== (task as unknown as Record<string, unknown>)[field]
        );
        if (attemptedRestricted) {
          return {
            error: 'This task is locked by your Manager. You may only update its progress status or add remarks.',
            status: 403 as const,
          };
        }
      }

      // Employees cannot reassign tasks, lock/unlock tasks, or directly mutate protected deadline/timeline fields
      if (!isMgr) {
        if (body.assignedTo !== undefined && body.assignedTo !== task.assignedTo) {
          return { error: 'Only Managers can reassign tasks.', status: 403 as const };
        }
        if (body.isLocked !== undefined && body.isLocked !== task.isLocked) {
          return { error: 'Only Managers can lock or unlock tasks.', status: 403 as const };
        }
        const protectedTimelineFields = ['originalDeadlineAt', 'currentDeadlineAt', 'actualStartAt'];
        const tamperedTimeline = protectedTimelineFields.some(
          (f) => body[f] !== undefined && body[f] !== (task as unknown as Record<string, unknown>)[f]
        );
        if (tamperedTimeline) {
          return {
            error: 'Use Start Work or Request Deadline Extension to update task timeline and deadlines.',
            status: 403 as const,
          };
        }
        if (task.createdBy !== req.user!.userId && !task.isLocked) {
          // Manager-assigned unlocked task: employee can update status, or only creator can edit personal details
          const nonStatusEdit = ['title', 'description', 'priority', 'dueDate', 'startDate', 'categoryId'].some(
            (f) => body[f] !== undefined && body[f] !== (task as unknown as Record<string, unknown>)[f]
          );
          if (nonStatusEdit) {
            return { error: 'You can only edit details of tasks you created yourself.', status: 403 as const };
          }
        }
      }

      const now = new Date().toISOString();
      const prevStatus = task.status;
      const prevPriority = task.priority;
      const prevDueDate = task.dueDate;
      const prevAssignee = task.assignedTo;
      const prevLocked = task.isLocked;

      if (typeof body.title === 'string' && body.title.trim() && body.title.trim() !== task.title) {
        const oldTitle = task.title;
        task.title = body.title.trim().slice(0, 200);
        appendActivityLog(db, {
          taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: req.user!.userId,
          userName: req.user!.fullName,
          action: 'TASK_EDITED',
          changes: `Title updated from "${oldTitle}" to "${task.title}"`,
          timestamp: now,
        });
      }

      if (typeof body.description === 'string' && body.description.trim() !== task.description) {
        task.description = body.description.trim().slice(0, 2000);
        appendActivityLog(db, {
          taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: req.user!.userId,
          userName: req.user!.fullName,
          action: 'TASK_EDITED',
          changes: 'Updated task instructions/description',
          timestamp: now,
        });
      }

      if (typeof body.categoryId === 'string' && db.categories.some((c) => c.categoryId === body.categoryId)) {
        task.categoryId = body.categoryId;
      }

      if (VALID_PRIORITIES.includes(body.priority) && body.priority !== prevPriority) {
        task.priority = body.priority;
        appendActivityLog(db, {
          taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: req.user!.userId,
          userName: req.user!.fullName,
          action: 'PRIORITY_CHANGED',
          changes: `Priority changed from ${prevPriority} to ${task.priority}`,
          timestamp: now,
        });
        appendNotification(db, {
          userId: task.assignedTo,
          title: 'Task Priority Changed',
          message: `"${task.title}" priority changed from ${prevPriority} to ${task.priority}.`,
          type: 'PRIORITY_CHANGED',
          taskId,
          createdAt: now,
        });
      }

      if (isMgr && typeof body.assignedTo === 'string' && body.assignedTo !== prevAssignee) {
        const newEmp = db.users.find((u) => u.userId === body.assignedTo && u.isActive);
        if (!newEmp) return { error: 'Target employee not found or inactive.', status: 404 as const };
        const oldEmp = db.users.find((u) => u.userId === prevAssignee);
        task.assignedTo = newEmp.userId;
        const inst = db.taskInstances.find((i) => i.taskId === taskId);
        if (inst) inst.assignedTo = newEmp.userId;

        appendActivityLog(db, {
          taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: req.user!.userId,
          userName: req.user!.fullName,
          action: 'EMPLOYEE_REASSIGNED',
          changes: `Reassigned from ${oldEmp?.fullName ?? prevAssignee} to ${newEmp.fullName}`,
          timestamp: now,
        });
        appendNotification(db, {
          userId: newEmp.userId,
          title: 'Task Reassigned to You',
          message: `${req.user!.fullName} assigned "${task.title}" to you.`,
          type: 'TASK_REASSIGNED',
          taskId,
          createdAt: now,
        });
      }

      if (isValidDateString(body.startDate)) {
        task.startDate = body.startDate;
      }

      if (isValidDateString(body.dueDate) && body.dueDate !== prevDueDate) {
        task.dueDate = body.dueDate;
        const inst = db.taskInstances.find((i) => i.taskId === taskId);
        if (inst) inst.currentDueDate = body.dueDate;

        appendActivityLog(db, {
          taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: req.user!.userId,
          userName: req.user!.fullName,
          action: 'TASK_RESCHEDULED',
          changes: `Due date rescheduled from ${prevDueDate} to ${body.dueDate}`,
          timestamp: now,
        });
        appendNotification(db, {
          userId: task.assignedTo,
          title: 'Task Due Date Updated',
          message: `"${task.title}" due date changed from ${prevDueDate} to ${body.dueDate}.`,
          type: 'DUE_DATE_CHANGED',
          taskId,
          createdAt: now,
        });
      }

      if (isMgr && typeof body.isLocked === 'boolean' && body.isLocked !== prevLocked) {
        task.isLocked = body.isLocked;
        appendActivityLog(db, {
          taskId,
          taskTitle: task.title,
          instanceId: task.instanceId,
          userId: req.user!.userId,
          userName: req.user!.fullName,
          action: body.isLocked ? 'TASK_LOCKED' : 'TASK_UNLOCKED',
          changes: body.isLocked ? 'Task locked by Manager' : 'Task unlocked by Manager',
          timestamp: now,
        });
      }

      let nextSpawnedTask: TaskItem | null = null;

      if (VALID_STATUSES.includes(body.status) && body.status !== prevStatus) {
        if (!isMgr && prevStatus === 'COMPLETED') {
          return { error: 'Completed tasks can only be reopened by a Manager.', status: 403 as const };
        }
        task.status = body.status;

        const inst = db.taskInstances.find((i) => i.taskId === taskId);
        if (inst) {
          inst.status = body.status;
        }

        if (body.status === 'IN_PROGRESS') {
          if (!task.actualStartAt) {
            task.actualStartAt = now;
          }
          appendActivityLog(db, {
            taskId,
            taskTitle: task.title,
            instanceId: task.instanceId,
            userId: req.user!.userId,
            userName: req.user!.fullName,
            action: prevStatus === 'COMPLETED' ? 'TASK_REOPENED' : 'TASK_STARTED',
            changes: prevStatus === 'COMPLETED' ? 'Task reopened to In Progress' : 'Marked task In Progress',
            timestamp: now,
          });
          if (prevStatus === 'COMPLETED') {
            task.completedAt = undefined;
            task.completedBy = undefined;
            if (inst) inst.completedAt = undefined;
          }
        } else if (body.status === 'COMPLETED') {
          task.completedAt = now;
          task.completedBy = req.user!.userId;
          if (inst) inst.completedAt = now;

          appendActivityLog(db, {
            taskId,
            taskTitle: task.title,
            instanceId: task.instanceId,
            userId: req.user!.userId,
            userName: req.user!.fullName,
            action: 'TASK_COMPLETED',
            changes: `Completed by ${req.user!.fullName} (Due: ${task.dueDate}, Original: ${task.originalDueDate})`,
            timestamp: now,
          });

          // Notify managers when an employee completes a task
          if (req.user!.role === 'TEAM_MEMBER') {
            for (const mgr of db.users.filter((u) => u.role === 'MANAGER' && u.isActive)) {
              appendNotification(db, {
                userId: mgr.userId,
                title: 'Task Completed',
                message: `${req.user!.fullName} completed "${task.title}".`,
                type: 'TASK_COMPLETED',
                taskId,
                createdAt: now,
              });
            }
          }

          // Trigger next occurrence in recurring rule
          nextSpawnedTask = scheduleNextAfterCompletion(db, task);
        } else if (body.status === 'TO_DO' && prevStatus === 'COMPLETED') {
          task.completedAt = undefined;
          task.completedBy = undefined;
          if (inst) inst.completedAt = undefined;
          appendActivityLog(db, {
            taskId,
            taskTitle: task.title,
            instanceId: task.instanceId,
            userId: req.user!.userId,
            userName: req.user!.fullName,
            action: 'TASK_REOPENED',
            changes: 'Task reopened to To Do by Manager',
            timestamp: now,
          });
        }
      }

      task.updatedAt = now;
      const enriched = enrichTasks(db, [task], db.settings.timezone)[0];
      const nextView = nextSpawnedTask
        ? enrichTasks(db, [nextSpawnedTask], db.settings.timezone)[0]
        : null;
      return { enriched, nextView, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json({ task: result.enriched, nextRecurringTask: result.nextView });
  }));

  app.post('/api/tasks/bulk-action', requireAuth, requireManager, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { taskIds, action, assignedTo, priority, status } = req.body ?? {};
    if (!Array.isArray(taskIds) || taskIds.length === 0) {
      res.status(400).json({ error: 'Select at least one task.' });
      return;
    }

    const count = await mutateDb((db) => {
      let affected = 0;
      const now = new Date().toISOString();
      for (const id of taskIds) {
        const task = db.tasks.find((t) => t.taskId === id);
        if (!task) continue;
        const inst = db.taskInstances.find((i) => i.taskId === task.taskId);
        let mutated = false;

        if (
          action === 'ASSIGN' &&
          typeof assignedTo === 'string' &&
          db.users.some((u) => u.userId === assignedTo && u.isActive)
        ) {
          task.assignedTo = assignedTo;
          if (inst) inst.assignedTo = assignedTo;
          affected += 1;
          mutated = true;
        } else if (action === 'PRIORITY' && VALID_PRIORITIES.includes(priority)) {
          task.priority = priority;
          affected += 1;
          mutated = true;
        } else if (action === 'STATUS' && VALID_STATUSES.includes(status)) {
          const prevStatus = task.status;
          task.status = status;
          if (inst) inst.status = status;
          if (status === 'COMPLETED') {
            task.completedAt = now;
            task.completedBy = req.user!.userId;
            if (inst) inst.completedAt = now;
            if (prevStatus !== 'COMPLETED') {
              scheduleNextAfterCompletion(db, task);
            }
          } else if (prevStatus === 'COMPLETED') {
            task.completedAt = undefined;
            task.completedBy = undefined;
            if (inst) inst.completedAt = undefined;
          }
          affected += 1;
          mutated = true;
        } else if (action === 'LOCK') {
          task.isLocked = true;
          affected += 1;
          mutated = true;
        } else if (action === 'UNLOCK') {
          task.isLocked = false;
          affected += 1;
          mutated = true;
        }

        if (mutated) {
          task.updatedAt = now;
        }
      }
      return affected;
    });

    res.json({ updatedCount: count });
  }));

  app.delete('/api/tasks/:taskId', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const taskId = req.params.taskId;
    const isMgr = req.user!.role === 'MANAGER';

    const result = await mutateDb((db) => {
      const idx = db.tasks.findIndex((t) => t.taskId === taskId);
      if (idx === -1) return { error: 'Task not found.', status: 404 as const };
      const task = db.tasks[idx];

      if (!isMgr) {
        if (task.isLocked || task.isRecurring || task.createdBy !== req.user!.userId) {
          return {
            error: 'Employees can only delete personal unlocked one-time tasks they created.',
            status: 403 as const,
          };
        }
      }

      db.tasks.splice(idx, 1);
      if (task.instanceId) {
        db.taskInstances = db.taskInstances.filter((i) => i.instanceId !== task.instanceId);
      }

      appendActivityLog(db, {
        taskId: task.taskId,
        taskTitle: task.title,
        instanceId: task.instanceId,
        userId: req.user!.userId,
        userName: req.user!.fullName,
        action: 'TASK_DELETED',
        changes: `Task "${task.title}" deleted by ${req.user!.fullName}`,
      });

      return { success: true, status: 200 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ success: true });
  }));

  app.get('/api/tasks/:taskId/details', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const task = db.tasks.find((t) => t.taskId === req.params.taskId);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (req.user!.role !== 'MANAGER' && task.assignedTo !== req.user!.userId && task.createdBy !== req.user!.userId) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const extensionRequests = ext.taskExtensions
      .filter((e) => e.taskId === task.taskId)
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
    const enriched = enrichTasks(db, [task], db.settings.timezone, { extensions: extensionRequests })[0];
    const comments = db.taskComments
      .filter((c) => c.taskId === task.taskId)
      .sort((a, b) => (a.createdAt > b.createdAt ? 1 : -1));
    const activity = db.activityLogs
      .filter((l) => l.taskId === task.taskId)
      .sort((a, b) => (a.timestamp > b.timestamp ? -1 : 1));
    const rule = task.recurringRuleId
      ? db.recurringRules.find((r) => r.ruleId === task.recurringRuleId) ?? null
      : null;

    res.json({ task: enriched, comments, activity, rule, extensionRequests });
  }));

  app.post('/api/tasks/:taskId/comments', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { message } = req.body ?? {};
    if (typeof message !== 'string' || message.trim().length < 1) {
      res.status(400).json({ error: 'Comment message is required.' });
      return;
    }

    const result = await mutateDb((db) => {
      const task = db.tasks.find((t) => t.taskId === req.params.taskId);
      if (!task) return { error: 'Task not found.', status: 404 as const };
      if (req.user!.role !== 'MANAGER' && task.assignedTo !== req.user!.userId && task.createdBy !== req.user!.userId) {
        return { error: 'Access denied.', status: 403 as const };
      }

      const now = new Date().toISOString();
      const comment = {
        commentId: makeId('cmt'),
        taskId: task.taskId,
        instanceId: task.instanceId,
        userId: req.user!.userId,
        userName: req.user!.fullName,
        userRole: req.user!.role,
        message: message.trim().slice(0, 2000),
        createdAt: now,
      };
      db.taskComments.push(comment);

      appendActivityLog(db, {
        taskId: task.taskId,
        taskTitle: task.title,
        instanceId: task.instanceId,
        userId: req.user!.userId,
        userName: req.user!.fullName,
        action: 'WORK_UPDATE_ADDED',
        changes: comment.message.slice(0, 140),
        timestamp: now,
      });

      if (req.user!.role === 'MANAGER' && task.assignedTo !== req.user!.userId) {
        appendNotification(db, {
          userId: task.assignedTo,
          title: 'Manager Commented',
          message: `${req.user!.fullName} commented on "${task.title}": ${comment.message.slice(0, 80)}`,
          type: 'COMMENT_ADDED',
          taskId: task.taskId,
          createdAt: now,
        });
      } else if (req.user!.role === 'TEAM_MEMBER') {
        for (const mgr of db.users.filter((u) => u.role === 'MANAGER' && u.isActive)) {
          appendNotification(db, {
            userId: mgr.userId,
            title: 'Work Update Added',
            message: `${req.user!.fullName} posted an update on "${task.title}".`,
            type: 'COMMENT_ADDED',
            taskId: task.taskId,
            createdAt: now,
          });
        }
      }

      return { comment, status: 201 as const };
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ comment: result.comment });
  }));

  // --- NOTIFICATIONS ---
  app.get('/api/notifications', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const list = await listWorkspaceNotifications(req.user!.userId);
    const unreadCount = list.filter((n) => !n.isRead).length;
    res.json({ notifications: list, unreadCount });
  }));

  app.post('/api/notifications/:notificationId/read', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    await mutateDb((db) => {
      const notif = db.notifications.find(
        (n) => n.notificationId === req.params.notificationId && n.userId === req.user!.userId
      );
      if (notif) notif.isRead = true;
    });
    res.json({ success: true });
  }));

  app.post('/api/notifications/read-all', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    await mutateDb((db) => {
      for (const n of db.notifications) {
        if (n.userId === req.user!.userId) n.isRead = true;
      }
    });
    res.json({ success: true });
  }));

  // --- DASHBOARD, MIS, REPORTS & WORKSPACE BACKUP ---
  app.get('/api/dashboard', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const [db, ext] = await Promise.all([readDb(), readExtendedDb()]);
    const isMgr = req.user!.role === 'MANAGER';
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;

    const rawTasks = isMgr
      ? db.tasks
      : db.tasks.filter((t) => t.assignedTo === req.user!.userId || t.createdBy === req.user!.userId);
    const enrichedAll = enrichTasks(db, rawTasks, tz, { extensions: ext.taskExtensions });

    const preset = typeof req.query.dateRange === 'string' ? req.query.dateRange : undefined;
    const customStart = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const customEnd = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
    const resolved = resolveDatePreset(preset, customStart, customEnd, tz);

    const scoped = filterTasksForQuery(enrichedAll, {
      startDate: resolved.start,
      endDate: resolved.end,
      tz,
    });

    const granularity =
      req.query.granularity === 'weekly' || req.query.granularity === 'monthly'
        ? req.query.granularity
        : 'daily';
    const heatmapMonth = typeof req.query.heatmapMonth === 'string' ? req.query.heatmapMonth : undefined;

    const recentActivity = db.activityLogs
      .filter((l) => isMgr || rawTasks.some((t) => t.taskId === l.taskId))
      .sort((a, b) => (a.timestamp > b.timestamp ? -1 : 1))
      .slice(0, 15);

    res.json({
      kpis: computeDashboardKPIs(db, scoped, tz),
      chart: computePerformanceChart(enrichedAll, granularity, tz),
      heatmap: computeProductivityHeatmap(enrichedAll, heatmapMonth, tz),
      recentTasks: scoped.slice(0, 8),
      recentActivity,
      todayDate: getTodayInTimezone(tz),
    });
  }));

  app.get('/api/mis', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = await readDb();
    const isMgr = req.user!.role === 'MANAGER';
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;

    const rawTasks = isMgr
      ? db.tasks
      : db.tasks.filter((t) => t.assignedTo === req.user!.userId || t.createdBy === req.user!.userId);
    const enriched = enrichTasks(db, rawTasks, tz);

    const preset = typeof req.query.dateRange === 'string' ? req.query.dateRange : undefined;
    const customStart = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const customEnd = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
    const resolved = resolveDatePreset(preset, customStart, customEnd, tz);

    const filtered = filterTasksForQuery(enriched, {
      assignedTo: isMgr && typeof req.query.assignedTo === 'string' ? req.query.assignedTo : undefined,
      departmentId: typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined,
      priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      taskType: typeof req.query.taskType === 'string' ? req.query.taskType : undefined,
      startDate: resolved.start,
      endDate: resolved.end,
      tz,
    });

    const employees = isMgr
      ? computeEmployeePerformance(db, filtered, tz)
      : computeEmployeePerformance(db, filtered, tz).filter((e) => e.userId === req.user!.userId);

    const kpis = computeDashboardKPIs(db, filtered, tz);
    const trends = {
      daily: computePerformanceChart(filtered, 'daily', tz),
      weekly: computePerformanceChart(filtered, 'weekly', tz),
      monthly: computePerformanceChart(filtered, 'monthly', tz),
    };

    const overdueBreakdown = filtered.filter((t) => t.isOverdue);
    const recurringTasks = filtered.filter((t) => t.isRecurring);

    res.json({
      kpis,
      employees,
      trends,
      overdueTasks: overdueBreakdown,
      recurringTasks,
      totalFilteredTasks: filtered.length,
    });
  }));

  app.get('/api/reports/export', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;
    const reportType = typeof req.query.reportType === 'string' ? req.query.reportType : 'daily';
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';

    const enriched = enrichTasks(db, db.tasks, tz);
    const preset = typeof req.query.dateRange === 'string' ? req.query.dateRange : undefined;
    const customStart = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const customEnd = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;

    let effectivePreset = preset;
    if (!effectivePreset && (reportType === 'daily' || reportType === 'weekly' || reportType === 'monthly')) {
      effectivePreset = reportType === 'daily' ? 'today' : reportType === 'weekly' ? 'this_week' : 'this_month';
    }
    const resolved = resolveDatePreset(effectivePreset, customStart, customEnd, tz);

    let filtered = filterTasksForQuery(enriched, {
      assignedTo: typeof req.query.assignedTo === 'string' ? req.query.assignedTo : undefined,
      departmentId: typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined,
      priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      taskType: typeof req.query.taskType === 'string' ? req.query.taskType : undefined,
      startDate: resolved.start,
      endDate: resolved.end,
      tz,
    });

    if (reportType === 'pending') {
      filtered = filtered.filter((t) => t.status !== 'COMPLETED');
    } else if (reportType === 'overdue') {
      filtered = filtered.filter((t) => t.isOverdue);
    } else if (reportType === 'recurring') {
      filtered = filtered.filter((t) => t.isRecurring);
    }

    const employees = computeEmployeePerformance(db, filtered, tz);
    const { buffer, contentType, filename } = generateReportBuffer({
      reportType,
      format,
      tasks: filtered,
      employees,
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }));

  // Manager-only full workspace JSON backup export (excludes userSecrets password hashes)
  app.get('/api/backup/export', requireAuth, requireManager, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = await readDb();
    const storeInfo = getActiveStoreInfo();
    const today = getTodayInTimezone(db.settings.timezone || DEFAULT_TIMEZONE);
    const filename = `workhub-backup-${today}.json`;
    const backup = buildBackupDocument(db, storeInfo);
    const json = JSON.stringify(backup, null, 2);

    try {
      await recordExportHistoryEntry({
        actingUser: req.user!,
        filename,
        counts: backup.counts as NonNullable<typeof backup.counts> & {
          users: number;
          departments: number;
          categories: number;
          recurringRules: number;
          tasks: number;
          taskInstances: number;
          taskComments: number;
          activityLogs: number;
          notifications: number;
        },
        exportedAt: backup.exportedAt,
      });
    } catch (historyErr) {
      console.warn('[WorkHub Backup] Could not record export history entry:', historyErr);
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(json);
  }));

  // Manager-only backup & restore history
  app.get('/api/backup/history', requireAuth, requireManager, asyncHandler(async (_req, res) => {
    const { history, safetyBackups } = await listWorkspaceBackupHistory(50);
    const lastBackupEntry = history.find(
      (h) => h.status === 'SUCCESS' && (h.operationType === 'EXPORT' || h.operationType === 'SAFETY_BACKUP')
    );
    const lastRestoreEntry = history.find(
      (h) =>
        h.status === 'SUCCESS' &&
        (h.operationType === 'RESTORE_MERGE' || h.operationType === 'RESTORE_REPLACE')
    );
    res.json({
      history,
      lastBackupDate: lastBackupEntry ? lastBackupEntry.backupDate || lastBackupEntry.createdAt : null,
      lastRestoreDate: lastRestoreEntry ? lastRestoreEntry.restoreDate || lastRestoreEntry.createdAt : null,
      safetyBackups,
    });
  }));

  // Manager-only download of a stored safety backup snapshot
  app.get('/api/backup/safety/:safetyBackupId', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const safetyBackupId = String(req.params.safetyBackupId || '').trim();
    if (!safetyBackupId) {
      res.status(400).json({ error: 'Invalid safety backup ID.' });
      return;
    }
    const found = await getWorkspaceSafetyBackup(safetyBackupId);
    if (!found) {
      res.status(404).json({ error: 'Safety backup snapshot not found or expired from bounded retention.' });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="workhub-safety-${safetyBackupId}.json"`);
    res.send(found.payloadJson);
  }));

  // Manager-only read-only backup validation & preview
  app.post('/api/backup/preview', requireAuth, requireManager, asyncHandler(async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('backup' in body)) {
      res.status(400).json({ error: 'Request must include a "backup" payload.' });
      return;
    }
    const { filename, backup, byteSize } = body as {
      filename?: string;
      backup: unknown;
      byteSize?: number;
    };
    const currentDb = await readDb();
    const storeInfo = getActiveStoreInfo();
    const preview = previewWorkspaceBackup(backup, currentDb, storeInfo.workspaceId, {
      filename,
      byteSize: typeof byteSize === 'number' ? byteSize : undefined,
    });
    res.json(preview);
  }));

  // Manager-only transactional workspace restore (Merge or Replace with automatic pre-restore safety backup)
  app.post('/api/backup/restore', requireAuth, requireManager, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('backup' in body)) {
      res.status(400).json({ error: 'Request must include a "backup" payload and restore mode.' });
      return;
    }
    const { filename, backup, byteSize, mode, confirm, confirmReplace } = body as {
      filename?: string;
      backup: unknown;
      byteSize?: number;
      mode: RestoreMode;
      confirm?: boolean;
      confirmReplace?: boolean;
    };

    const result = await executeWorkspaceRestore({
      rawPayload: backup,
      mode,
      confirm: Boolean(confirm),
      confirmReplace: Boolean(confirmReplace),
      filename,
      byteSize: typeof byteSize === 'number' ? byteSize : undefined,
      actingUser: req.user!,
      actingSessionId: req.sessionId,
    });

    res.json(result);
  }));

  app.get('/api/activity-logs', requireAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const db = await readDb();
    const isMgr = req.user!.role === 'MANAGER';
    const permittedTaskIds = new Set(
      db.tasks
        .filter((t) => isMgr || t.assignedTo === req.user!.userId || t.createdBy === req.user!.userId)
        .map((t) => t.taskId)
    );
    const allLogs = db.activityLogs
      .filter((l) => isMgr || permittedTaskIds.has(l.taskId))
      .sort((a, b) => (a.timestamp > b.timestamp ? -1 : 1));
    const limitNum = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const offsetNum = Math.max(0, Number(req.query.offset) || 0);
    const logs = allLogs.slice(offsetNum, offsetNum + limitNum);
    res.json({ logs, total: allLogs.length, hasMore: offsetNum + limitNum < allLogs.length });
  }));

  // Register Employee Responsibilities Management & Task Deadline Extension routes
  registerExtendedRoutes(app, { requireAuth, requireManager });

  app.use('/api', (req, res) => {
    const targetPath = (req.originalUrl || req.url || req.path).split('?')[0];
    res.status(404).json({
      error: `API route not found: ${req.method} ${targetPath}.`,
      code: 'ApiRouteNotFound',
      method: req.method,
      path: targetPath,
    });
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof BackupValidationError) {
      res.status(err.statusCode).json({ error: err.message, code: err.name });
      return;
    }
    const bodyErr = err as { type?: string; status?: number } | null;
    if (bodyErr && bodyErr.type === 'entity.too.large') {
      res.status(413).json({
        error: `Uploaded payload exceeds the maximum allowed ${Math.round(MAX_BACKUP_FILE_BYTES / (1024 * 1024))} MB limit.`,
        code: 'PayloadTooLargeError',
      });
      return;
    }
    if (bodyErr && bodyErr.type === 'entity.parse.failed') {
      res.status(400).json({
        error: 'Malformed or corrupted JSON payload.',
        code: 'MalformedJsonError',
      });
      return;
    }
    if (err instanceof DatabaseConfigurationError || err instanceof DatabaseUnavailableError) {
      if (err instanceof DatabaseConfigurationError) {
        console.warn('[WorkHub API] Database configuration required:', err.message);
      } else {
        console.error('[WorkHub API] Database error:', err.message);
      }
      const isHealth = req.path === '/health' || req.path === '/api/health';
      res.status(503).json({
        ...(isHealth
          ? {
              status: 'degraded',
              activeBackend: 'postgres',
              database: {
                ok: false,
                available: false,
                backend: 'postgres',
                connected: false,
              },
            }
          : {}),
        error: err.message,
        code: err.name,
      });
      return;
    }
    console.error('[WorkHub API] Unexpected error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
