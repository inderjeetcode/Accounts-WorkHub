import serverless from 'serverless-http';
import { applyCorsHeaders, createApp, initializeWorkspaceAtColdStart } from '../../server/app.ts';
import { DatabaseConfigurationError, DatabaseUnavailableError } from '../../server/errors.ts';

const app = createApp();

const serverlessHandler = serverless(app, {
  binary: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream',
  ],
});

let initPromise: Promise<void> | null = null;

export function resetNetlifyInitForTests(): void {
  initPromise = null;
}

async function ensureInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await initializeWorkspaceAtColdStart();
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
}

function normalizeApiPath(rawPath: string): string {
  let p = rawPath.trim() || '/';
  if (p === '/.netlify/functions/api' || p.startsWith('/.netlify/functions/api/')) {
    p = `/api${p.slice('/.netlify/functions/api'.length)}`;
  } else if (!p.startsWith('/api/') && p !== '/api') {
    p = p.startsWith('/') ? `/api${p}` : `/api/${p}`;
  }
  p = p.replace(/^\/api\/api(\/|$)/, '/api$1');
  return p;
}

function normalizeEventPath(event: unknown): unknown {
  if (!event || typeof event !== 'object') return event;
  const ev = event as Record<string, unknown>;

  let rawUrlPathname: string | undefined;
  if (typeof ev.rawUrl === 'string' && ev.rawUrl.trim()) {
    try {
      rawUrlPathname = new URL(ev.rawUrl).pathname;
    } catch {
      rawUrlPathname = undefined;
    }
  }

  const pickBest = (candidate: unknown): string | undefined => {
    if (typeof candidate !== 'string' || !candidate.trim()) {
      return rawUrlPathname ? normalizeApiPath(rawUrlPathname) : undefined;
    }
    const normalized = normalizeApiPath(candidate);
    if (normalized === '/api' && rawUrlPathname) {
      const fromUrl = normalizeApiPath(rawUrlPathname);
      if (fromUrl !== '/api') return fromUrl;
    }
    return normalized;
  };

  const nextPath = pickBest(ev.path);
  const nextRawPath = typeof ev.rawPath === 'string' ? pickBest(ev.rawPath) : undefined;
  const nextRequestPath = typeof ev.requestPath === 'string' ? pickBest(ev.requestPath) : undefined;

  if (
    (nextPath === undefined || nextPath === ev.path) &&
    (nextRawPath === undefined || nextRawPath === ev.rawPath) &&
    (nextRequestPath === undefined || nextRequestPath === ev.requestPath)
  ) {
    return event;
  }

  return {
    ...ev,
    ...(nextPath !== undefined ? { path: nextPath } : {}),
    ...(nextRawPath !== undefined ? { rawPath: nextRawPath } : {}),
    ...(nextRequestPath !== undefined ? { requestPath: nextRequestPath } : {}),
  };
}

function getHeaderCaseInsensitive(
  headers: Record<string, unknown> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && typeof v === 'string') {
      return v;
    }
  }
  return undefined;
}

export const handler = async (event: unknown, context: unknown) => {
  if (context && typeof context === 'object' && 'callbackWaitsForEmptyEventLoop' in context) {
    (context as { callbackWaitsForEmptyEventLoop: boolean }).callbackWaitsForEmptyEventLoop = false;
  }

  const ev = (event && typeof event === 'object' ? event : {}) as {
    httpMethod?: string;
    headers?: Record<string, unknown>;
  };
  const origin = getHeaderCaseInsensitive(ev.headers, 'origin');

  // Always answer CORS preflight immediately without blocking on DB cold-start initialization
  if (typeof ev.httpMethod === 'string' && ev.httpMethod.toUpperCase() === 'OPTIONS') {
    const corsHeaders: Record<string, string> = {};
    applyCorsHeaders(origin, (k, v) => {
      corsHeaders[k] = v;
    });
    return {
      statusCode: 204,
      headers: corsHeaders,
      body: '',
    };
  }

  try {
    await ensureInitialized();
  } catch (err) {
    if (err instanceof DatabaseConfigurationError || err instanceof DatabaseUnavailableError) {
      const errorHeaders: Record<string, string> = { 'content-type': 'application/json' };
      applyCorsHeaders(origin, (k, v) => {
        errorHeaders[k] = v;
      });
      return {
        statusCode: 503,
        headers: errorHeaders,
        body: JSON.stringify({
          status: 'degraded',
          activeBackend: 'postgres',
          database: {
            ok: false,
            available: false,
            backend: 'postgres',
            connected: false,
          },
          error: err.message,
          code: err.name,
        }),
      };
    }
    throw err;
  }

  const normalizedEvent = normalizeEventPath(event);
  return serverlessHandler(
    normalizedEvent as Parameters<typeof serverlessHandler>[0],
    context as Parameters<typeof serverlessHandler>[1]
  );
};
