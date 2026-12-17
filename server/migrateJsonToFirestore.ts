import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_WORKSPACE_ID,
  EXPECTED_FIREBASE_PROJECT_ID,
  getAdminFirestore,
  resolveFirebaseConfig,
} from './firebaseAdmin.ts';
import type { DatabaseState } from './store.ts';

interface MigrationSummary {
  filePath: string;
  exists: boolean;
  counts: Record<string, number>;
}

export function inspectLocalJsonDatabase(
  filePath = path.resolve(process.cwd(), '.data', 'workhub-db.json')
): { summary: MigrationSummary; data: Partial<DatabaseState> | null } {
  if (!fs.existsSync(filePath)) {
    return {
      summary: { filePath, exists: false, counts: {} },
      data: null,
    };
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  if (!raw.trim()) {
    return {
      summary: { filePath, exists: true, counts: {} },
      data: null,
    };
  }
  const parsed = JSON.parse(raw) as Partial<DatabaseState>;
  const counts: Record<string, number> = {
    users: Array.isArray(parsed.users) ? parsed.users.length : 0,
    userSecrets: Array.isArray(parsed.userSecrets) ? parsed.userSecrets.length : 0,
    departments: Array.isArray(parsed.departments) ? parsed.departments.length : 0,
    categories: Array.isArray(parsed.categories) ? parsed.categories.length : 0,
    recurringRules: Array.isArray(parsed.recurringRules) ? parsed.recurringRules.length : 0,
    tasks: Array.isArray(parsed.tasks) ? parsed.tasks.length : 0,
    taskInstances: Array.isArray(parsed.taskInstances) ? parsed.taskInstances.length : 0,
    taskComments: Array.isArray(parsed.taskComments) ? parsed.taskComments.length : 0,
    activityLogs: Array.isArray(parsed.activityLogs) ? parsed.activityLogs.length : 0,
    notifications: Array.isArray(parsed.notifications) ? parsed.notifications.length : 0,
    settings: parsed.settings ? 1 : 0,
  };
  return {
    summary: { filePath, exists: true, counts },
    data: parsed,
  };
}

/**
 * Safely migrates missing records from local workhub-db.json into Firestore
 * WITHOUT overwriting any existing Firestore document (uses docRef.create / skip-if-exists).
 */
export async function migrateLocalJsonToFirestore(options: {
  filePath?: string;
  workspaceId?: string;
  dryRun?: boolean;
}): Promise<{
  summary: MigrationSummary;
  createdCounts: Record<string, number>;
  skippedExistingCounts: Record<string, number>;
}> {
  const workspaceId = options.workspaceId || DEFAULT_WORKSPACE_ID;
  const { summary, data } = inspectLocalJsonDatabase(options.filePath);
  const createdCounts: Record<string, number> = {};
  const skippedExistingCounts: Record<string, number> = {};

  if (!data) {
    return { summary, createdCounts, skippedExistingCounts };
  }

  const cfg = resolveFirebaseConfig();
  if (cfg.projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new Error(`Refusing migration to unexpected project ${cfg.projectId}`);
  }
  const db = getAdminFirestore();

  const writeIfMissing = async (col: string, id: string, payload: Record<string, unknown>) => {
    const cleanPayload: Record<string, unknown> = { workspaceId };
    for (const [k, v] of Object.entries(payload)) {
      if (v !== undefined) cleanPayload[k] = v;
    }
    const ref = db.collection(col).doc(id);
    const snap = await ref.get();
    if (snap.exists) {
      skippedExistingCounts[col] = (skippedExistingCounts[col] || 0) + 1;
      return;
    }
    if (!options.dryRun) {
      await ref.create(cleanPayload);
    }
    createdCounts[col] = (createdCounts[col] || 0) + 1;
  };

  for (const u of data.users ?? []) await writeIfMissing('users', u.userId, u as unknown as Record<string, unknown>);
  for (const s of data.userSecrets ?? []) await writeIfMissing('userSecrets', s.userId, s as unknown as Record<string, unknown>);
  for (const d of data.departments ?? []) await writeIfMissing('departments', d.departmentId, d as unknown as Record<string, unknown>);
  for (const c of data.categories ?? []) await writeIfMissing('categories', c.categoryId, c as unknown as Record<string, unknown>);
  for (const r of data.recurringRules ?? []) await writeIfMissing('recurringRules', r.ruleId, r as unknown as Record<string, unknown>);
  for (const t of data.tasks ?? []) await writeIfMissing('tasks', t.taskId, t as unknown as Record<string, unknown>);
  for (const i of data.taskInstances ?? []) await writeIfMissing('taskInstances', i.instanceId, i as unknown as Record<string, unknown>);
  for (const cm of data.taskComments ?? []) await writeIfMissing('taskComments', cm.commentId, cm as unknown as Record<string, unknown>);
  for (const l of data.activityLogs ?? []) await writeIfMissing('activityLogs', l.logId, l as unknown as Record<string, unknown>);
  for (const n of data.notifications ?? []) await writeIfMissing('notifications', n.notificationId, n as unknown as Record<string, unknown>);
  if (data.settings) {
    await writeIfMissing('settings', workspaceId, data.settings as unknown as Record<string, unknown>);
  }

  return { summary, createdCounts, skippedExistingCounts };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const apply = process.argv.includes('--apply');
  const { summary } = inspectLocalJsonDatabase();
  console.log('Local JSON Inspection:', JSON.stringify(summary, null, 2));
  if (!apply) {
    console.log('Preview only. Pass --apply (with FIREBASE_PROJECT_ID and FIREBASE_SERVICE_ACCOUNT_JSON set) to safely migrate missing docs without overwriting existing Firestore records.');
  } else {
    migrateLocalJsonToFirestore({ dryRun: false })
      .then((res) => {
        console.log('Migration complete:', JSON.stringify(res, null, 2));
        process.exit(0);
      })
      .catch((err) => {
        console.error('Migration failed:', err);
        process.exit(1);
      });
  }
}
