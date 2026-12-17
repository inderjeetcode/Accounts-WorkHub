import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export const DEFAULT_WORKSPACE_ID = process.env.WORKHUB_WORKSPACE_ID?.trim() || 'workhub_default';

export class DatabaseConfigurationError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConfigurationError';
  }
}

export class DatabaseUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'DatabaseUnavailableError';
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

interface ParsedServiceAccount extends ServiceAccount {
  project_id?: string;
  private_key?: string;
  client_email?: string;
}

let warnedProjectMismatch = false;

function parseServiceAccountFromEnv(): ParsedServiceAccount {
  let rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!rawJson) {
    throw new DatabaseConfigurationError(
      'Missing FIREBASE_SERVICE_ACCOUNT_JSON environment variable. Configure Firebase Admin credentials in your server/Netlify environment.'
    );
  }

  // Strip optional surrounding single/double quotes if pasted with shell quoting
  if (
    (rawJson.startsWith("'") && rawJson.endsWith("'")) ||
    (rawJson.startsWith('"') && rawJson.endsWith('"'))
  ) {
    rawJson = rawJson.slice(1, -1).trim();
  }

  let parsed: ParsedServiceAccount;
  try {
    const firstPass = JSON.parse(rawJson) as ParsedServiceAccount | string;
    parsed = (typeof firstPass === 'string' ? JSON.parse(firstPass) : firstPass) as ParsedServiceAccount;
  } catch {
    throw new DatabaseConfigurationError(
      'FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the exact minified JSON service account credentials.'
    );
  }

  if (typeof parsed.private_key === 'string') {
    parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  }

  if (!parsed.client_email || !parsed.private_key) {
    throw new DatabaseConfigurationError(
      'FIREBASE_SERVICE_ACCOUNT_JSON is missing required client_email or private_key fields.'
    );
  }

  return parsed;
}

export function resolveFirebaseConfig(): {
  projectId: string;
  databaseId: string;
  serviceAccount: ParsedServiceAccount;
} {
  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const envDbId = process.env.FIRESTORE_DATABASE_ID?.trim() || '';
  const serviceAccount = parseServiceAccountFromEnv();

  const effectiveProjectId = serviceAccount.project_id?.trim() || envProjectId || '';
  if (!effectiveProjectId) {
    throw new DatabaseConfigurationError(
      'FIREBASE_PROJECT_ID is not set and service account JSON has no project_id.'
    );
  }

  if (envProjectId && serviceAccount.project_id && envProjectId !== serviceAccount.project_id) {
    if (!warnedProjectMismatch) {
      warnedProjectMismatch = true;
      console.warn(
        '[WorkHub Firebase] Service account project_id differs from FIREBASE_PROJECT_ID; using service account project_id.'
      );
    }
  }

  return {
    projectId: effectiveProjectId,
    databaseId: envDbId || 'default',
    serviceAccount,
  };
}

let cachedFirestore: Firestore | null = null;

export function getAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }
  const cfg = resolveFirebaseConfig();
  return initializeApp({
    credential: cert(cfg.serviceAccount),
    projectId: cfg.projectId,
  });
}

export function getAdminFirestore(): Firestore {
  if (cachedFirestore) return cachedFirestore;
  const cfg = resolveFirebaseConfig();
  const app = getAdminApp();
  const rawEnvDbId = process.env.FIRESTORE_DATABASE_ID?.trim();
  // When FIRESTORE_DATABASE_ID is omitted or targets the standard default DB, let firebase-admin resolve DEFAULT_DATABASE_ID internally
  cachedFirestore = rawEnvDbId ? getFirestore(app, rawEnvDbId) : getFirestore(app);
  return cachedFirestore;
}

export function resetAdminFirestoreForTests(): void {
  cachedFirestore = null;
}
