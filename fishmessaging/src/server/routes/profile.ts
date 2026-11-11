import { AVATAR_MAX_BYTES, AVATAR_TYPES, displayNameError, passwordError } from '../../shared/rules.ts';
import type { AppContext } from '../context.ts';
import { AppError, invalidField } from '../http/errors.ts';
import { readBody, readJson, requireUser, sendJson, sendNoContent, stringField } from '../http/request.ts';
import type { Router } from '../http/router.ts';
import { HOUR, MINUTE } from '../lib/rateLimit.ts';
import { endOtherSessions } from '../services/sessions.ts';
import { profileAudience, toMe, toPublicUser, updateUser, type UserRow } from '../services/users.ts';

export function registerProfileRoutes(router: Router, ctx: AppContext): void {
  const { db, limiter, passwords, avatars, hub } = ctx;

  /** Tells everyone who can see this person (including their other devices) about the change. */
  const announce = (user: UserRow) => {
    hub.sendToUsers(profileAudience(db, user.id), { type: 'user.updated', user: toPublicUser(user) });
  };

  router.patch('/api/me', async (rc) => {
    const me = requireUser(rc);
    limiter.enforce(rc, `profile:${me.id}`, 30, HOUR);
    const body = await readJson(rc.req);
    const displayName = stringField(body, 'displayName', 'Display name').trim();
    const problem = displayNameError(displayName);
    if (problem) throw invalidField('displayName', problem);
    const updated = updateUser(db, me.id, { displayName });
    announce(updated);
    sendJson(rc.res, 200, { user: toMe(updated) });
  });

  router.post('/api/me/password', async (rc) => {
    const me = requireUser(rc);
    limiter.enforce(rc, `password:${me.id}`, 10, 15 * MINUTE, 'Too many attempts. Please wait a few minutes.');
    const body = await readJson(rc.req);
    const currentPassword = stringField(body, 'currentPassword', 'Current password');
    const newPassword = stringField(body, 'newPassword', 'New password');
    if (!(await passwords.verify(currentPassword, me.password_hash))) {
      throw new AppError(400, 'invalid_password', 'Your current password is incorrect.', { currentPassword: 'Your current password is incorrect.' });
    }
    const problem = passwordError(newPassword, me.username);
    if (problem) throw invalidField('newPassword', problem);
    updateUser(db, me.id, { passwordHash: await passwords.hash(newPassword) });
    endOtherSessions(ctx, me.id, rc.auth!.sessionId);
    ctx.log.info('Password changed; other sessions signed out', { userId: me.id });
    sendNoContent(rc.res);
  });

  // The image is sent as the raw request body (e.g. Content-Type: image/jpeg).
  router.put('/api/me/avatar', async (rc) => {
    const me = requireUser(rc);
    limiter.enforce(rc, `avatar:${me.id}`, 20, HOUR, 'You’ve changed your photo a lot recently. Try again later.');
    const type = (rc.req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!AVATAR_TYPES.includes(type)) {
      throw new AppError(415, 'unsupported_image', 'Profile pictures must be JPG, PNG, WebP, GIF or AVIF images.');
    }
    const upload = await readBody(rc.req, AVATAR_MAX_BYTES).catch((error: unknown) => {
      if (error instanceof AppError && error.status === 413) {
        throw new AppError(413, 'file_too_large', `Profile pictures can be at most ${AVATAR_MAX_BYTES / 1024 / 1024} MB.`);
      }
      throw error;
    });
    if (upload.length === 0) throw new AppError(400, 'missing_file', 'Choose an image to upload.');
    const image = await avatars.process(upload);
    const key = await avatars.save(me.id, image);
    const updated = updateUser(db, me.id, { avatarKey: key });
    await avatars.remove(me.avatar_key);
    announce(updated);
    sendJson(rc.res, 200, { user: toMe(updated) });
  });

  router.delete('/api/me/avatar', async (rc) => {
    const me = requireUser(rc);
    const updated = updateUser(db, me.id, { avatarKey: null });
    await avatars.remove(me.avatar_key);
    announce(updated);
    sendJson(rc.res, 200, { user: toMe(updated) });
  });
}
