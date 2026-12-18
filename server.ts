import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApp, ensureBootstrapManagerFromEnv } from './server/app.ts';
import { DEFAULT_TIMEZONE, getTodayInTimezone } from './server/dateUtils.ts';
import { runRecurrenceRollover } from './server/recurrence.ts';
import {
  createInMemoryFirestoreDriver,
  isQuotaExceededError,
  mutateDb,
  setStoreDriverForTests,
} from './server/store.ts';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const configuredBackend = process.env.DB_BACKEND?.trim().toLowerCase();
  const hasPostgresConfig =
    (configuredBackend === 'postgres' || configuredBackend === 'neon') &&
    Boolean(process.env.DATABASE_URL?.trim());
  const hasFirebaseConfig = Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim());

  if (!hasPostgresConfig && !hasFirebaseConfig) {
    console.warn(
      '[WorkHub Server] No database credentials configured — using in-memory store (data resets on restart).'
    );
    setStoreDriverForTests(createInMemoryFirestoreDriver());
  }

  let lastAutoRolloverDate: string | null = null;

  try {
    await ensureBootstrapManagerFromEnv();
    const today = await mutateDb((db) => {
      if (db.settings.autoRolloverEnabled) {
        runRecurrenceRollover(db);
      }
      return getTodayInTimezone(db.settings.timezone || DEFAULT_TIMEZONE);
    });
    lastAutoRolloverDate = today;
  } catch (err) {
    console.warn(
      '[WorkHub Server] Startup database initialization deferred:',
      err instanceof Error ? err.message : err
    );
  }

  // Run rollover only when the calendar day changes (zero Firestore reads between day transitions)
  const rolloverTimer = setInterval(() => {
    const todayEstimate = getTodayInTimezone(DEFAULT_TIMEZONE);
    if (lastAutoRolloverDate === todayEstimate) {
      return;
    }
    mutateDb((db) => {
      if (db.settings.autoRolloverEnabled) {
        runRecurrenceRollover(db);
      }
      return getTodayInTimezone(db.settings.timezone || DEFAULT_TIMEZONE);
    })
      .then((rolledDate) => {
        lastAutoRolloverDate = rolledDate;
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'DatabaseConfigurationError') {
          return;
        }
        if (isQuotaExceededError(err) || (err instanceof Error && /quota exceeded/i.test(err.message))) {
          return;
        }
        console.error('Rollover scheduler error:', err);
      });
  }, 5 * 60_000);
  rolloverTimer.unref();

  const app = createApp();

  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Accounts WorkHub server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Accounts WorkHub server:', err);
  process.exit(1);
});
