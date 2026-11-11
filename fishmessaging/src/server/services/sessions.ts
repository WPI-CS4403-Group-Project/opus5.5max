import { createHash, randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { AppContext } from '../context.ts';
import { parseCookies, serializeCookie } from '../http/cookies.ts';
import type { UserRow } from './users.ts';

export interface AuthInfo {
  sessionId: string;
  user: UserRow;
}

/** Sessions are extended (sliding expiry) at most once a day to avoid a write per request. */
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;

export function sessionCookieName(ctx: AppContext): string {
  // The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only and Path=/.
  return ctx.config.cookieSecure ? '__Host-fm_session' : 'fm_session';
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function setSessionCookie(ctx: AppContext, res: ServerResponse, token: string): void {
  res.setHeader('Set-Cookie', serializeCookie(sessionCookieName(ctx), token, { maxAgeSeconds: ctx.config.sessionTtlMs / 1000, secure: ctx.config.cookieSecure }));
}

export function clearSessionCookie(ctx: AppContext, res: ServerResponse): void {
  res.setHeader('Set-Cookie', serializeCookie(sessionCookieName(ctx), '', { maxAgeSeconds: 0, secure: ctx.config.cookieSecure }));
}

export function startSession(ctx: AppContext, res: ServerResponse, userId: number, meta: { ip: string; userAgent: string | undefined }): string {
  const token = randomBytes(32).toString('base64url');
  const id = hashToken(token);
  const now = Date.now();
  ctx.db.run(
    'INSERT INTO sessions (id, user_id, created_at, last_used_at, expires_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    userId,
    now,
    now,
    now + ctx.config.sessionTtlMs,
    meta.userAgent?.slice(0, 256) ?? null,
    meta.ip,
  );
  setSessionCookie(ctx, res, token);
  return id;
}

/** Looks up the session for a Cookie header. Pass `res` to let a refreshed session re-issue its cookie. */
export function resolveSession(ctx: AppContext, cookieHeader: string | undefined, res?: ServerResponse): AuthInfo | null {
  const token = parseCookies(cookieHeader)[sessionCookieName(ctx)];
  if (!token || token.length > 128) return null;
  const id = hashToken(token);
  const now = Date.now();
  const row = ctx.db.get<UserRow & { session_id: string; session_last_used_at: number }>(
    `SELECT u.*, s.id AS session_id, s.last_used_at AS session_last_used_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`,
    id,
    now,
  );
  if (!row) return null;
  if (now - row.session_last_used_at > REFRESH_AFTER_MS) {
    ctx.db.run('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?', now, now + ctx.config.sessionTtlMs, id);
    if (res) setSessionCookie(ctx, res, token);
  }
  const { session_id: sessionId, session_last_used_at: _lastUsed, ...user } = row;
  return { sessionId, user };
}

export function endSession(ctx: AppContext, sessionId: string): void {
  ctx.db.run('DELETE FROM sessions WHERE id = ?', sessionId);
  ctx.hub.closeSession(sessionId);
}

/** Signs out every other device, e.g. after a password change. */
export function endOtherSessions(ctx: AppContext, userId: number, keepSessionId: string): void {
  ctx.db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', userId, keepSessionId);
  ctx.hub.closeUserSessionsExcept(userId, keepSessionId);
}

export function purgeExpiredSessions(ctx: AppContext): number {
  const now = Date.now();
  const expired = ctx.db.all<{ id: string }>('SELECT id FROM sessions WHERE expires_at <= ?', now);
  if (expired.length === 0) return 0;
  ctx.db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
  for (const { id } of expired) ctx.hub.closeSession(id);
  return expired.length;
}
