import serverless from 'serverless-http';
import { createApp, ensureBootstrapManagerFromEnv } from '../../server/app.ts';
import { runRecurrenceRollover } from '../../server/recurrence.ts';
import { mutateDb } from '../../server/store.ts';

const app = createApp();

const serverlessHandler = serverless(app, {
  binary: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream',
  ],
});

let initPromise: Promise<void> | null = null;

async function ensureInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await ensureBootstrapManagerFromEnv();
      await mutateDb((db) => {
        if (db.settings.autoRolloverEnabled) {
          runRecurrenceRollover(db);
        }
      });
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
}

function normalizeEventPath(event: unknown): unknown {
  if (!event || typeof event !== 'object') return event;
  const ev = event as Record<string, unknown>;
  if (typeof ev.path !== 'string') return event;

  let p = ev.path;
  if (p === '/.netlify/functions/api' || p.startsWith('/.netlify/functions/api/')) {
    p = `/api${p.slice('/.netlify/functions/api'.length)}`;
  } else if (!p.startsWith('/api/') && p !== '/api') {
    p = p.startsWith('/') ? `/api${p}` : `/api/${p}`;
  }
  p = p.replace(/^\/api\/api(\/|$)/, '/api$1');

  if (p === ev.path) return event;
  return { ...ev, path: p };
}

export const handler = async (event: unknown, context: unknown) => {
  await ensureInitialized();
  const normalizedEvent = normalizeEventPath(event);
  return serverlessHandler(
    normalizedEvent as Parameters<typeof serverlessHandler>[0],
    context as Parameters<typeof serverlessHandler>[1]
  );
};
