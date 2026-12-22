import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import {
  type SessionRecord,
  createSessionRecord,
  deleteSessionRecord,
  getSessionRecord,
  getUserRecordById,
} from './store.ts';
import type { UserProfile } from '../src/types/workhub.ts';

const SESSION_COOKIE_NAME = 'workhub_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const BCRYPT_ROUNDS = 10;

let warnedMissingSessionSecret = false;

function getConfiguredSessionSecret(): string | null {
  const secret = process.env.SESSION_SECRET?.trim();
  if (secret && secret.length >= 16) {
    return secret;
  }
  if (process.env.NETLIFY && !warnedMissingSessionSecret) {
    warnedMissingSessionSecret = true;
    console.warn(
      '[WorkHub Auth] SESSION_SECRET is missing or under 16 chars; relying on persistent PostgreSQL session verification.'
    );
  }
  return null;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function signTokenParts(sessionId: string, secretVerifier: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${sessionId}.${secretVerifier}`)
    .digest('base64url');
}

function safeEqualText(aText: string, bText: string): boolean {
  const a = Buffer.from(aText, 'utf8');
  const b = Buffer.from(bText, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  sessionId?: string;
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, BCRYPT_ROUNDS);
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash);
}

/**
 * Creates a persistent PostgreSQL session with an unpredictable 256-bit verifier.
 * Uses SESSION_SECRET HMAC binding when configured and never falls back to a
 * per-instance random signing key across serverless containers.
 */
export async function createSession(user: UserProfile): Promise<string> {
  const sessionId = `ses_${crypto.randomBytes(16).toString('hex')}`;
  const secretVerifier = crypto.randomBytes(32).toString('base64url');
  const nowMs = Date.now();
  const expiresAtMs = nowMs + SESSION_TTL_SECONDS * 1000;

  await createSessionRecord({
    sessionId,
    userId: user.userId,
    role: user.role,
    tokenHash: sha256Hex(secretVerifier),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
  });

  const secret = getConfiguredSessionSecret();
  if (secret) {
    const mac = signTokenParts(sessionId, secretVerifier, secret);
    return `${sessionId}.${secretVerifier}.${mac}`;
  }
  return `${sessionId}.${secretVerifier}`;
}

export async function verifySessionToken(
  token: string
): Promise<{ session: SessionRecord; userId: string } | null> {
  const parts = token.split('.');
  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }
  const [sessionId, secretVerifier, mac] = parts;
  if (!/^ses_[a-f0-9]{32}$/.test(sessionId) || !secretVerifier || secretVerifier.length < 32) {
    return null;
  }

  const configuredSecret = getConfiguredSessionSecret();
  if (configuredSecret) {
    if (!mac) return null;
    const expectedMac = signTokenParts(sessionId, secretVerifier, configuredSecret);
    if (!safeEqualText(mac, expectedMac)) return null;
  } else if (mac) {
    return null;
  }

  // Propagates DatabaseConfigurationError / DatabaseUnavailableError so DB outages return 503, never 401
  const session = await getSessionRecord(sessionId);
  if (!session) return null;

  if (Date.now() > session.expiresAtMs) {
    deleteSessionRecord(sessionId).catch(() => {});
    return null;
  }

  const expectedHash = sha256Hex(secretVerifier);
  if (!safeEqualText(expectedHash, session.tokenHash)) {
    return null;
  }

  return { session, userId: session.userId };
}

export async function revokeSessionToken(token: string): Promise<void> {
  const verified = await verifySessionToken(token);
  if (verified?.session.sessionId) {
    await deleteSessionRecord(verified.session.sessionId);
  }
}

function isRequestHttps(req: Request): boolean {
  const protoHeader = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim();
  return Boolean(
    req.secure ||
      protoHeader === 'https' ||
      process.env.NETLIFY ||
      process.env.URL?.startsWith('https://') ||
      process.env.APP_URL?.startsWith('https://') ||
      process.env.NODE_ENV === 'production'
  );
}

function shouldUseCrossSiteIframeCookie(req: Request, isHttps: boolean): boolean {
  if (!isHttps || process.env.NETLIFY) return false;
  const host = ((req.headers['x-forwarded-host'] as string) || req.headers.host || '').toLowerCase();
  const fetchDest = (req.headers['sec-fetch-dest'] as string | undefined)?.toLowerCase();
  const fetchSite = (req.headers['sec-fetch-site'] as string | undefined)?.toLowerCase();
  return host.endsWith('.run.app') || fetchDest === 'iframe' || fetchSite === 'cross-site';
}

function buildCookieHeader(req: Request, value: string, maxAgeSeconds: number): string {
  const isHttps = isRequestHttps(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  if (shouldUseCrossSiteIframeCookie(req, isHttps)) {
    parts.push('SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  res.setHeader('Set-Cookie', buildCookieHeader(req, token, SESSION_TTL_SECONDS));
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.setHeader('Set-Cookie', buildCookieHeader(req, '', 0));
}

export function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  if (cookies && cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  const rawCookieHeader = req.headers.cookie;
  if (typeof rawCookieHeader === 'string') {
    for (const pair of rawCookieHeader.split(';')) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) continue;
      const key = pair.slice(0, eqIdx).trim();
      if (key === SESSION_COOKIE_NAME) {
        try {
          return decodeURIComponent(pair.slice(eqIdx + 1).trim());
        } catch {
          return pair.slice(eqIdx + 1).trim();
        }
      }
    }
  }
  return null;
}

// Sliding window login rate limiter (by IP + username)
const loginAttempts = new Map<string, number[]>();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 12;

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const timestamps = (loginAttempts.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  loginAttempts.set(key, timestamps);
  if (timestamps.length >= MAX_FAILED_ATTEMPTS) {
    const oldest = timestamps[0];
    const retryAfterSec = Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000);
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true };
}

export function recordFailedLogin(key: string): void {
  const now = Date.now();
  const timestamps = (loginAttempts.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  timestamps.push(now);
  loginAttempts.set(key, timestamps);
}

export function clearLoginRateLimit(key: string): void {
  loginAttempts.delete(key);
}

export function verifyCsrfForCookieMutations(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  // Bearer token requests in memory are immune to CSRF
  if (req.headers.authorization?.startsWith('Bearer ')) {
    next();
    return;
  }
  // Server-to-server scheduled trigger uses x-scheduler-secret (fail-closed inside route handler).
  // Mounted under app.use('/api', ...), so req.path is '/responsibilities/cycles/generate-scheduled'.
  const requestPathname = (req.originalUrl || req.url || '').split('?')[0];
  if (requestPathname === '/api/responsibilities/cycles/generate-scheduled') {
    next();
    return;
  }
  // Require custom header or same-origin host check for cookie-authenticated mutations
  const requestedWith = req.headers['x-requested-with'];
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  if (requestedWith === 'XMLHttpRequest' || requestedWith === 'WorkHub') {
    next();
    return;
  }
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }
  res.status(403).json({ error: 'CSRF validation failed for state-changing request.' });
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const token = extractTokenFromRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    const verified = await verifySessionToken(token);
    if (!verified) {
      res.status(401).json({ error: 'Session expired or invalid.' });
      return;
    }
    const user = await getUserRecordById(verified.userId);
    if (!user) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }
    if (!user.isActive) {
      res.status(403).json({ error: 'Account is deactivated. Contact your Manager.' });
      return;
    }
    req.user = user;
    req.sessionId = verified.session.sessionId;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireManager(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.user.role !== 'MANAGER') {
    res.status(403).json({ error: 'Manager access required.' });
    return;
  }
  next();
}
