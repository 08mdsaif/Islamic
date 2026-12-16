import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_COOKIE = 'ip_admin_session';
const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;
const sessionSecret = process.env.SESSION_SECRET || randomBytes(32).toString('hex');

function sign(payload) {
  return createHmac('sha256', sessionSecret).update(payload).digest('base64url');
}

function createSessionToken() {
  const payload = Buffer.from(
    JSON.stringify({ expiresAt: Date.now() + SESSION_DURATION_MS })
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function isValidSession(token) {
  if (typeof token !== 'string') return false;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return false;

  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;

  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number.isFinite(session.expiresAt) && session.expiresAt > Date.now();
  } catch {
    return false;
  }
}

function cookieSecurityOptions() {
  const crossOriginDeployment = process.env.FRONTEND_URL
    && process.env.BACKEND_URL
    && new URL(process.env.FRONTEND_URL).origin !== new URL(process.env.BACKEND_URL).origin;

  return {
    httpOnly: true,
    sameSite: process.env.NODE_ENV === 'production' && crossOriginDeployment ? 'none' : 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/api'
  };
}

function secureCookieOptions() {
  return {
    ...cookieSecurityOptions(),
    maxAge: SESSION_DURATION_MS
  };
}

export function verifyAccessCode(input) {
  const configuredCode = process.env.ADMIN_ACCESS_CODE;
  if (!configuredCode || typeof input !== 'string') return false;

  const expected = Buffer.from(configuredCode);
  const actual = Buffer.from(input);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function issueAdminSession(res) {
  res.cookie(SESSION_COOKIE, createSessionToken(), secureCookieOptions());
}

export function clearAdminSession(res) {
  res.clearCookie(SESSION_COOKIE, cookieSecurityOptions());
}

export function hasAdminSession(req) {
  return isValidSession(req.cookies?.[SESSION_COOKIE]);
}

export function requireAdminSession(req, res, next) {
  if (!hasAdminSession(req)) {
    return res.status(401).json({ error: 'Admin sign-in is required.' });
  }
  next();
}
