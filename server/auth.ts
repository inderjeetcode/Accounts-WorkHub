import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import { readDb } from './store.ts';
import type { UserProfile, UserRole } from '../src/types/workhub.ts';

const SESSION_COOKIE_NAME = 'workhub_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const BCRYPT_ROUNDS = 10;

// In-memory runtime secret fallback when SESSION_SECRET env var is unset
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
let warnedMissingSessionSecret = false;
const revokedTokens = new Set<string>();

function getSigningSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 16) {
    return secret;
  }
  if (process.env.NETLIFY && !warnedMissingSessionSecret) {
    warnedMissingSessionSecret = true;
    console.warn(
      '[WorkHub Auth] SESSION_SECRET is missing or under 16 chars; sessions will invalidate on serverless cold starts.'
    );
  }
  return EPHEMERAL_SECRET;
}

export interface SessionPayload {
  jti: string;
  userId: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  sessionJti?: string;
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, BCRYPT_ROUNDS);
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash);
}

export function signSessionToken(user: UserProfile): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    jti: crypto.randomUUID(),
    userId: user.userId,
    role: user.role,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSigningSecret())
      .update(encoded)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionPayload;
    if (!payload.userId || !payload.jti || !payload.exp) return null;
    if (revokedTokens.has(payload.jti)) return null;
    if (Math.floor(Date.now() / 1000) > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string): void {
  const payload = verifySessionToken(token);
  if (payload?.jti) {
    revokedTokens.add(payload.jti);
  }
}

export function setSessionCookie(res: Response, token: string): void {
  const isHttps = Boolean(
    process.env.NETLIFY ||
      process.env.URL?.startsWith('https://') ||
      process.env.APP_URL?.startsWith('https://') ||
      process.env.NODE_ENV === 'production'
  );
  if (isHttps) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; SameSite=Lax`
    );
  }
}

export function clearSessionCookie(res: Response): void {
  const isHttps = Boolean(
    process.env.NETLIFY ||
      process.env.URL?.startsWith('https://') ||
      process.env.APP_URL?.startsWith('https://') ||
      process.env.NODE_ENV === 'production'
  );
  if (isHttps) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`
    );
  }
}

export function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  if (cookies && cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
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
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid.' });
    return;
  }
  try {
    const db = await readDb();
    const user = db.users.find((u) => u.userId === payload.userId);
    if (!user) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }
    if (!user.isActive) {
      res.status(403).json({ error: 'Account is deactivated. Contact your Manager.' });
      return;
    }
    req.user = user;
    req.sessionJti = payload.jti;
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
