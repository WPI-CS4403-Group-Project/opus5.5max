import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { AppContext } from './context.ts';
import { AppError, notFound } from './http/errors.ts';
import { createRequestContext, sendHtml, sendJson, type RequestContext } from './http/request.ts';
import { Router } from './http/router.ts';
import { assertSameOriginRequest, buildSecurityHeaders } from './http/security.ts';
import { resolveInside, sendFile } from './http/static.ts';
import { errorText } from './lib/logger.ts';
import { attachRealtime } from './realtime/socket.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerConversationRoutes } from './routes/conversations.ts';
import { registerFriendRoutes } from './routes/friends.ts';
import { registerProfileRoutes } from './routes/profile.ts';
import { resolveSession } from './services/sessions.ts';

const IMMUTABLE = 'public, max-age=31536000, immutable';

export function createRequestHandler(ctx: AppContext): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const router = new Router();
  registerAuthRoutes(router, ctx);
  registerProfileRoutes(router, ctx);
  registerFriendRoutes(router, ctx);
  registerConversationRoutes(router, ctx);

  const securityHeaders = Object.entries(buildSecurityHeaders(ctx.config));

  const handleApi = async (rc: RequestContext) => {
    rc.auth = resolveSession(ctx, rc.req.headers.cookie, rc.res);
    assertSameOriginRequest(rc, ctx.config);
    const match = router.resolve(rc.method, rc.path);
    if (match === null) throw notFound('Unknown API endpoint.');
    if (match === 'method_not_allowed') throw new AppError(405, 'method_not_allowed', 'Method not allowed.');
    rc.params = match.params;
    await match.handler(rc);
  };

  const serveAvatar = async (rc: RequestContext) => {
    const file = ctx.avatars.pathFor(rc.path.slice('/avatars/'.length));
    if (!file || !(await sendFile(rc, file, IMMUTABLE))) throw notFound();
  };

  const serveClient = async (rc: RequestContext) => {
    if (rc.method !== 'GET' && rc.method !== 'HEAD') throw new AppError(405, 'method_not_allowed', 'Method not allowed.');
    const root = ctx.config.clientDir;
    // Refuses traversal attempts, dotfiles and other malformed paths outright.
    const file = resolveInside(root, rc.path);
    if (!file) throw notFound();
    // Static files (hashed bundles under /assets/ never change, so they're cached forever).
    if (rc.path !== '/' && path.posix.extname(rc.path)) {
      const cache = rc.path.startsWith('/assets/') ? IMMUTABLE : 'public, max-age=3600';
      if (await sendFile(rc, file, cache)) return;
      throw notFound();
    }
    // Every other path is a client-side route: serve the app shell.
    if (await sendFile(rc, path.join(root, 'index.html'), 'no-cache')) return;
    sendHtml(
      rc.res,
      503,
      '<!doctype html><meta charset="utf-8"><title>FishMessaging</title><p>The web app hasn’t been built yet. Run <code>npm run build</code> or <code>npm run dev</code>.</p>',
    );
  };

  return async (req, res) => {
    const startedAt = performance.now();
    const rc = createRequestContext(req, res, ctx.config.trustProxyHops);
    for (const [name, value] of securityHeaders) res.setHeader(name, value);

    res.on('finish', () => {
      const fields = {
        method: rc.method,
        path: rc.path,
        status: res.statusCode,
        ms: Math.round(performance.now() - startedAt),
        ...(rc.auth ? { user: rc.auth.user.id } : {}),
      };
      if (rc.path.startsWith('/api/')) ctx.log.info('request', fields);
      else ctx.log.debug('request', fields);
    });

    try {
      if (rc.path === '/healthz') {
        ctx.db.get('SELECT 1 AS ok');
        sendJson(res, 200, { ok: true });
      } else if (rc.path.startsWith('/api/')) {
        await handleApi(rc);
      } else if (rc.path.startsWith('/avatars/')) {
        await serveAvatar(rc);
      } else {
        await serveClient(rc);
      }
    } catch (error) {
      handleError(ctx, rc, error);
    }
  };
}

function handleError(ctx: AppContext, rc: RequestContext, error: unknown): void {
  const { res } = rc;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (error instanceof AppError) {
    // An unread request body (e.g. an oversized upload) must not be parsed as the next request.
    if (error.status === 413) res.setHeader('Connection', 'close');
    sendJson(res, error.status, { error: { code: error.code, message: error.message, ...(error.fields ? { fields: error.fields } : {}) } });
    return;
  }
  ctx.log.error('Unhandled error', { method: rc.method, path: rc.path, error: errorText(error) });
  sendJson(res, 500, { error: { code: 'internal', message: 'Something went wrong on our side. Please try again.' } });
}

export function createHttpServer(ctx: AppContext): { server: http.Server; realtime: { close(): void } } {
  const handler = createRequestHandler(ctx);
  const server = http.createServer({ requestTimeout: 60_000, headersTimeout: 20_000, keepAliveTimeout: 5_000 }, (req, res) => {
    void handler(req, res);
  });
  const realtime = attachRealtime(server, ctx);
  return { server, realtime };
}
