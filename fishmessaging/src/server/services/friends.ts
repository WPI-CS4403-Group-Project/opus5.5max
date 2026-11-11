import type { Friend, FriendRequest } from '../../shared/types.ts';
import type { Database } from '../db/database.ts';
import { AppError, badRequest, conflict, notFound } from '../http/errors.ts';
import { findUserById, toPublicUser, type UserRow } from './users.ts';

export interface FriendRequestRow {
  id: number;
  sender_id: number;
  recipient_id: number;
  created_at: number;
}

const MAX_PENDING_OUTGOING = 200;

export function orderedPair(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

export function areFriends(db: Database, a: number, b: number): boolean {
  const [low, high] = orderedPair(a, b);
  return db.get('SELECT 1 AS ok FROM friendships WHERE user_low_id = ? AND user_high_id = ?', low, high) !== undefined;
}

export function toFriend(user: UserRow, since: number): Friend {
  return { ...toPublicUser(user), friendsSince: since };
}

interface FriendRow {
  id: number;
  username: string;
  display_name: string;
  avatar_key: string | null;
  since: number;
}

export function listFriends(db: Database, userId: number): Friend[] {
  return db
    .all<FriendRow>(
      `SELECT u.id, u.username, u.display_name, u.avatar_key, f.created_at AS since
       FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.user_low_id = ?1 THEN f.user_high_id ELSE f.user_low_id END
       WHERE f.user_low_id = ?1 OR f.user_high_id = ?1
       ORDER BY u.display_name COLLATE NOCASE, u.username_key`,
      userId,
    )
    .map((row) => ({ ...toPublicUser(row), friendsSince: row.since }));
}

/** Describes a request from the point of view of one of its two participants. */
export function describeRequest(db: Database, request: FriendRequestRow, viewerId: number): FriendRequest {
  const incoming = request.recipient_id === viewerId;
  const other = findUserById(db, incoming ? request.sender_id : request.recipient_id)!;
  return { id: request.id, direction: incoming ? 'incoming' : 'outgoing', user: toPublicUser(other), createdAt: request.created_at };
}

export function listFriendRequests(db: Database, userId: number): { incoming: FriendRequest[]; outgoing: FriendRequest[] } {
  const rows = db.all<FriendRequestRow & { username: string; display_name: string; avatar_key: string | null; other_id: number }>(
    `SELECT r.id, r.sender_id, r.recipient_id, r.created_at, u.id AS other_id, u.username, u.display_name, u.avatar_key
     FROM friend_requests r
     JOIN users u ON u.id = CASE WHEN r.sender_id = ?1 THEN r.recipient_id ELSE r.sender_id END
     WHERE r.sender_id = ?1 OR r.recipient_id = ?1
     ORDER BY r.created_at DESC, r.id DESC`,
    userId,
  );
  const incoming: FriendRequest[] = [];
  const outgoing: FriendRequest[] = [];
  for (const row of rows) {
    const user = toPublicUser({ id: row.other_id, username: row.username, display_name: row.display_name, avatar_key: row.avatar_key });
    const isIncoming = row.recipient_id === userId;
    (isIncoming ? incoming : outgoing).push({ id: row.id, direction: isIncoming ? 'incoming' : 'outgoing', user, createdAt: row.created_at });
  }
  return { incoming, outgoing };
}

export type SendRequestResult =
  | { kind: 'requested'; request: FriendRequestRow }
  | { kind: 'already_requested'; request: FriendRequestRow }
  /** The other person had already asked us, so the two are now friends. */
  | { kind: 'accepted'; request: FriendRequestRow; since: number };

export function sendFriendRequest(db: Database, senderId: number, recipientId: number): SendRequestResult {
  if (senderId === recipientId) throw badRequest('invalid_request', 'You can’t send a friend request to yourself.');
  const recipient = findUserById(db, recipientId);
  if (!recipient) throw notFound('That user doesn’t exist.');

  return db.transaction((): SendRequestResult => {
    if (areFriends(db, senderId, recipientId)) {
      throw conflict('already_friends', `You’re already friends with ${recipient.display_name}.`);
    }
    const existing = db.get<FriendRequestRow>('SELECT * FROM friend_requests WHERE sender_id = ? AND recipient_id = ?', senderId, recipientId);
    if (existing) return { kind: 'already_requested', request: existing };

    const reverse = db.get<FriendRequestRow>('SELECT * FROM friend_requests WHERE sender_id = ? AND recipient_id = ?', recipientId, senderId);
    if (reverse) return { kind: 'accepted', request: reverse, since: completeRequest(db, reverse) };

    const pending = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM friend_requests WHERE sender_id = ?', senderId)!.n;
    if (pending >= MAX_PENDING_OUTGOING) {
      throw new AppError(429, 'too_many_pending', 'You have a lot of unanswered friend requests. Cancel a few before sending more.');
    }
    const now = Date.now();
    const { lastInsertRowid } = db.run('INSERT INTO friend_requests (sender_id, recipient_id, created_at) VALUES (?, ?, ?)', senderId, recipientId, now);
    return { kind: 'requested', request: { id: lastInsertRowid, sender_id: senderId, recipient_id: recipientId, created_at: now } };
  });
}

/** Turns a pending request into a friendship. Returns when the friendship started. */
function completeRequest(db: Database, request: FriendRequestRow): number {
  const [low, high] = orderedPair(request.sender_id, request.recipient_id);
  const now = Date.now();
  db.run('INSERT OR IGNORE INTO friendships (user_low_id, user_high_id, created_at) VALUES (?, ?, ?)', low, high, now);
  db.run('DELETE FROM friend_requests WHERE id = ?', request.id);
  return now;
}

export function acceptFriendRequest(db: Database, userId: number, requestId: number): { request: FriendRequestRow; since: number } {
  return db.transaction(() => {
    const request = db.get<FriendRequestRow>('SELECT * FROM friend_requests WHERE id = ?', requestId);
    if (!request || request.recipient_id !== userId) throw notFound('That friend request no longer exists.');
    return { request, since: completeRequest(db, request) };
  });
}

export function declineFriendRequest(db: Database, userId: number, requestId: number): FriendRequestRow {
  const request = db.get<FriendRequestRow>('SELECT * FROM friend_requests WHERE id = ?', requestId);
  if (!request || request.recipient_id !== userId) throw notFound('That friend request no longer exists.');
  db.run('DELETE FROM friend_requests WHERE id = ?', requestId);
  return request;
}

export function cancelFriendRequest(db: Database, userId: number, requestId: number): FriendRequestRow {
  const request = db.get<FriendRequestRow>('SELECT * FROM friend_requests WHERE id = ?', requestId);
  if (!request || request.sender_id !== userId) throw notFound('That friend request no longer exists.');
  db.run('DELETE FROM friend_requests WHERE id = ?', requestId);
  return request;
}

export function removeFriend(db: Database, userId: number, friendId: number): void {
  const [low, high] = orderedPair(userId, friendId);
  const { changes } = db.run('DELETE FROM friendships WHERE user_low_id = ? AND user_high_id = ?', low, high);
  if (changes === 0) throw notFound('You aren’t friends with that user.');
}
