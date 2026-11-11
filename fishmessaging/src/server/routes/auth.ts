import { PASSWORD_MAX, displayNameError, passwordError, usernameError } from '../../shared/rules.ts';
import type { AppContext } from '../context.ts';
import { AppError, conflict, invalidField } from '../http/errors.ts';
import { optionalStringField, readJson, sendJson, sendNoContent, stringField } from '../http/request.ts';
import type { Router } from '../http/router.ts';
import { HOUR, MINUTE } from '../lib/rateLimit.ts';
import { clearSessionCookie, endSession, startSession } from '../services/sessions.ts';
import { findUserByUsername, insertUser, isReservedUsername, toMe } from '../services/users.ts';

const invalidCredentials = () => new AppError(401, 'invalid_credentials', 'That username and password don’t match.');

export function registerAuthRoutes(router: Router, ctx: AppContext): void {
  const { db, limiter, passwords } = ctx;

  router.get('/api/session', (rc) => {
    sendJson(rc.res, 200, { user: rc.auth ? toMe(rc.auth.user) : null });
  });

  router.post('/api/auth/signup', async (rc) => {
    limiter.enforce(rc, `signup:${rc.ip}`, 10, HOUR, 'Too many accounts created from this network. Try again later.');
    const body = await readJson(rc.req);
    const username = stringField(body, 'username', 'Username').trim();
    const password = stringField(body, 'password', 'Password');
    const displayName = (optionalStringField(body, 'displayName', 'Display name') ?? '').trim() || username;

    const usernameProblem = usernameError(username);
    if (usernameProblem) throw invalidField('username', usernameProblem);
    const passwordProblem = passwordError(password, username);
    if (passwordProblem) throw invalidField('password', passwordProblem);
    const displayNameProblem = displayNameError(displayName);
    if (displayNameProblem) throw invalidField('displayName', displayNameProblem);

    const taken = () => conflict('username_taken', 'That username is taken.', { username: 'That username is taken.' });
    if (isReservedUsername(username) || findUserByUsername(db, username)) throw taken();

    const passwordHash = await passwords.hash(password);
    let user;
    try {
      user = insertUser(db, { username, displayName, passwordHash });
    } catch (error) {
      // Two sign-ups racing for the same name: the UNIQUE index decides.
      if (String((error as { code?: string }).code ?? error).includes('CONSTRAINT')) throw taken();
      throw error;
    }
    startSession(ctx, rc.res, user.id, { ip: rc.ip, userAgent: rc.req.headers['user-agent'] });
    ctx.log.info('Account created', { userId: user.id });
    sendJson(rc.res, 201, { user: toMe(user) });
  });

  router.post('/api/auth/login', async (rc) => {
    limiter.enforce(rc, `login-ip:${rc.ip}`, 30, 15 * MINUTE, 'Too many sign-in attempts. Please wait a few minutes.');
    const body = await readJson(rc.req);
    const username = stringField(body, 'username', 'Username').trim();
    const password = stringField(body, 'password', 'Password');
    limiter.enforce(rc, `login-user:${rc.ip}:${username.toLowerCase()}`, 10, 15 * MINUTE, 'Too many sign-in attempts. Please wait a few minutes.');
    if (password.length > PASSWORD_MAX) throw invalidCredentials();

    const user = findUserByUsername(db, username);
    if (!user) {
      await passwords.verifyAgainstDummy(password);
      throw invalidCredentials();
    }
    if (!(await passwords.verify(password, user.password_hash))) throw invalidCredentials();

    startSession(ctx, rc.res, user.id, { ip: rc.ip, userAgent: rc.req.headers['user-agent'] });
    sendJson(rc.res, 200, { user: toMe(user) });
  });

  router.post('/api/auth/logout', (rc) => {
    if (rc.auth) endSession(ctx, rc.auth.sessionId);
    clearSessionCookie(ctx, rc.res);
    sendNoContent(rc.res);
  });
}
