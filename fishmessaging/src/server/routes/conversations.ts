import { messageBodyError, normalizeMessageBody } from '../../shared/rules.ts';
import type { AppContext } from '../context.ts';
import { badRequest, invalidField } from '../http/errors.ts';
import { idParam, readJson, requireUser, sendJson, stringField, type RequestContext } from '../http/request.ts';
import type { Router } from '../http/router.ts';
import { MINUTE, SECOND } from '../lib/rateLimit.ts';
import {
  conversationMembers,
  deleteMessage,
  editMessage,
  getConversationSummary,
  listConversations,
  listMessages,
  markRead,
  openConversation,
  sendMessage,
  unreadCount,
  type ReadState,
} from '../services/conversations.ts';

const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function messageBody(body: Record<string, unknown>): string {
  const text = normalizeMessageBody(stringField(body, 'body', 'Message'));
  const problem = messageBodyError(text);
  if (problem) throw invalidField('body', problem);
  return text;
}

export function registerConversationRoutes(router: Router, ctx: AppContext): void {
  const { db, hub, limiter } = ctx;

  /** The reader's devices get their new unread count; the other person gets the read receipt. */
  const announceRead = (conversationId: number, readerId: number, state: ReadState) => {
    for (const userId of conversationMembers(db, conversationId)) {
      hub.sendToUser(userId, {
        type: 'conversation.read',
        conversationId,
        userId: readerId,
        lastReadMessageId: state.lastReadMessageId,
        lastReadAt: state.lastReadAt,
        ...(userId === readerId ? { unreadCount: unreadCount(db, conversationId, readerId) } : {}),
      });
    }
  };

  const limitWrites = (rc: RequestContext, userId: number) => limiter.enforce(rc, `message-write:${userId}`, 60, MINUTE);

  router.get('/api/conversations', (rc) => {
    const me = requireUser(rc);
    sendJson(rc.res, 200, { conversations: listConversations(db, me.id) });
  });

  // Opens (or creates) the one-to-one conversation with a friend.
  router.post('/api/conversations', async (rc) => {
    const me = requireUser(rc);
    const body = await readJson(rc.req);
    const conversationId = openConversation(db, me.id, idParam(body.userId, 'user id'));
    sendJson(rc.res, 200, { conversation: getConversationSummary(db, me.id, conversationId) });
  });

  router.get('/api/conversations/:id', (rc) => {
    const me = requireUser(rc);
    sendJson(rc.res, 200, { conversation: getConversationSummary(db, me.id, idParam(rc.params.id)) });
  });

  router.get('/api/conversations/:id/messages', (rc) => {
    const me = requireUser(rc);
    const before = rc.query.get('before');
    const limitParam = Number(rc.query.get('limit') ?? 50);
    const limit = Number.isInteger(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 50;
    const page = listMessages(db, me.id, idParam(rc.params.id), before ? idParam(before, 'cursor') : null, limit);
    sendJson(rc.res, 200, page);
  });

  router.post('/api/conversations/:id/messages', async (rc) => {
    const me = requireUser(rc);
    limiter.enforce(rc, `message-burst:${me.id}`, 20, 10 * SECOND);
    limiter.enforce(rc, `message-minute:${me.id}`, 120, MINUTE);
    const conversationId = idParam(rc.params.id);
    const body = await readJson(rc.req);
    const text = messageBody(body);
    const clientId = body.clientId === undefined || body.clientId === null ? null : String(body.clientId);
    if (clientId !== null && !CLIENT_ID_PATTERN.test(clientId)) throw badRequest('invalid_input', 'Invalid client message id.');

    const result = sendMessage(db, me.id, conversationId, text, clientId);
    if (result.created) {
      hub.sendToUsers(conversationMembers(db, conversationId), { type: 'message.created', message: result.message });
      if (result.read) announceRead(conversationId, me.id, result.read);
    }
    sendJson(rc.res, result.created ? 201 : 200, { message: result.message });
  });

  router.post('/api/conversations/:id/read', async (rc) => {
    const me = requireUser(rc);
    limiter.enforce(rc, `read:${me.id}`, 300, MINUTE);
    const conversationId = idParam(rc.params.id);
    const body = await readJson(rc.req);
    const state = markRead(db, me.id, conversationId, idParam(body.messageId, 'message id'));
    if (state.changed) announceRead(conversationId, me.id, state);
    sendJson(rc.res, 200, {
      lastReadMessageId: state.lastReadMessageId,
      lastReadAt: state.lastReadAt,
      unreadCount: unreadCount(db, conversationId, me.id),
    });
  });

  router.patch('/api/messages/:id', async (rc) => {
    const me = requireUser(rc);
    limitWrites(rc, me.id);
    const body = await readJson(rc.req);
    const { message, changed } = editMessage(db, me.id, idParam(rc.params.id), messageBody(body));
    if (changed) hub.sendToUsers(conversationMembers(db, message.conversationId), { type: 'message.updated', message });
    sendJson(rc.res, 200, { message });
  });

  router.delete('/api/messages/:id', (rc) => {
    const me = requireUser(rc);
    limitWrites(rc, me.id);
    const { message, changed } = deleteMessage(db, me.id, idParam(rc.params.id));
    if (changed) hub.sendToUsers(conversationMembers(db, message.conversationId), { type: 'message.deleted', message });
    sendJson(rc.res, 200, { message });
  });
}
