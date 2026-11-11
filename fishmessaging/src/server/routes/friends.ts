import { SEARCH_MAX } from '../../shared/rules.ts';
import type { AppContext } from '../context.ts';
import { badRequest } from '../http/errors.ts';
import { idParam, readJson, requireUser, sendJson, sendNoContent } from '../http/request.ts';
import type { Router } from '../http/router.ts';
import { HOUR, MINUTE } from '../lib/rateLimit.ts';
import {
  acceptFriendRequest,
  cancelFriendRequest,
  declineFriendRequest,
  describeRequest,
  listFriendRequests,
  listFriends,
  removeFriend,
  sendFriendRequest,
  toFriend,
  type FriendRequestRow,
} from '../services/friends.ts';
import { findUserById, searchUsers } from '../services/users.ts';

export function registerFriendRoutes(router: Router, ctx: AppContext): void {
  const { db, hub, limiter } = ctx;

  /** Both people become friends: tell each of them about the other. */
  const announceFriendship = (request: FriendRequestRow, since: number, actorId: number) => {
    const sender = findUserById(db, request.sender_id)!;
    const recipient = findUserById(db, request.recipient_id)!;
    hub.sendToUsers([sender.id, recipient.id], { type: 'friend_request.deleted', requestId: request.id });
    hub.sendToUser(sender.id, { type: 'friendship.created', friend: toFriend(recipient, since), actorId });
    hub.sendToUser(recipient.id, { type: 'friendship.created', friend: toFriend(sender, since), actorId });
  };

  router.get('/api/users/search', (rc) => {
    const me = requireUser(rc);
    limiter.enforce(rc, `search:${me.id}`, 90, MINUTE);
    const query = (rc.query.get('q') ?? '').trim().replace(/^@/, '');
    if (query.length > SEARCH_MAX) throw badRequest('invalid_input', `Searches can be at most ${SEARCH_MAX} characters.`);
    sendJson(rc.res, 200, { results: query ? searchUsers(db, me.id, query) : [] });
  });

  router.get('/api/friends', (rc) => {
    const me = requireUser(rc);
    sendJson(rc.res, 200, { friends: listFriends(db, me.id) });
  });

  router.delete('/api/friends/:userId', (rc) => {
    const me = requireUser(rc);
    const friendId = idParam(rc.params.userId, 'user id');
    removeFriend(db, me.id, friendId);
    hub.sendToUser(me.id, { type: 'friendship.deleted', userId: friendId });
    hub.sendToUser(friendId, { type: 'friendship.deleted', userId: me.id });
    sendNoContent(rc.res);
  });

  router.get('/api/friend-requests', (rc) => {
    const me = requireUser(rc);
    sendJson(rc.res, 200, listFriendRequests(db, me.id));
  });

  router.post('/api/friend-requests', async (rc) => {
    const me = requireUser(rc);
    limiter.enforce(rc, `friend-request:${me.id}`, 60, HOUR, 'You’ve sent a lot of friend requests. Try again later.');
    const body = await readJson(rc.req);
    const recipientId = idParam(body.userId, 'user id');
    const result = sendFriendRequest(db, me.id, recipientId);

    if (result.kind === 'accepted') {
      announceFriendship(result.request, result.since, me.id);
      sendJson(rc.res, 200, { status: 'accepted', friend: toFriend(findUserById(db, recipientId)!, result.since) });
      return;
    }
    if (result.kind === 'requested') {
      hub.sendToUser(recipientId, { type: 'friend_request.created', request: describeRequest(db, result.request, recipientId) });
      hub.sendToUser(me.id, { type: 'friend_request.created', request: describeRequest(db, result.request, me.id) });
    }
    sendJson(rc.res, result.kind === 'requested' ? 201 : 200, { status: 'pending', request: describeRequest(db, result.request, me.id) });
  });

  router.post('/api/friend-requests/:id/accept', (rc) => {
    const me = requireUser(rc);
    const { request, since } = acceptFriendRequest(db, me.id, idParam(rc.params.id));
    announceFriendship(request, since, me.id);
    sendJson(rc.res, 200, { friend: toFriend(findUserById(db, request.sender_id)!, since) });
  });

  router.post('/api/friend-requests/:id/decline', (rc) => {
    const me = requireUser(rc);
    const request = declineFriendRequest(db, me.id, idParam(rc.params.id));
    hub.sendToUsers([request.sender_id, request.recipient_id], { type: 'friend_request.deleted', requestId: request.id });
    sendNoContent(rc.res);
  });

  router.delete('/api/friend-requests/:id', (rc) => {
    const me = requireUser(rc);
    const request = cancelFriendRequest(db, me.id, idParam(rc.params.id));
    hub.sendToUsers([request.sender_id, request.recipient_id], { type: 'friend_request.deleted', requestId: request.id });
    sendNoContent(rc.res);
  });
}
