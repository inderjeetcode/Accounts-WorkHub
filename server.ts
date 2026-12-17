import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApp, ensureBootstrapManagerFromEnv } from './server/app.ts';
import { runRecurrenceRollover } from './server/recurrence.ts';
import { mutateDb } from './server/store.ts';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  try {
    await ensureBootstrapManagerFromEnv();
    await mutateDb((db) => {
      if (db.settings.autoRolloverEnabled) {
        runRecurrenceRollover(db);
      }
    });
  } catch (err) {
    console.warn(
      '[WorkHub Server] Startup database initialization deferred:',
      err instanceof Error ? err.message : err
    );
  }

  // Periodic server-side rollover scheduler (idempotent, runs every 60s)
  const rolloverTimer = setInterval(() => {
    mutateDb((db) => {
      if (db.settings.autoRolloverEnabled) {
        runRecurrenceRollover(db);
      }
    }).catch((err) => {
      if (err instanceof Error && err.name === 'DatabaseConfigurationError') {
        return;
      }
      console.error('Rollover scheduler error:', err);
    });
  }, 60_000);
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
