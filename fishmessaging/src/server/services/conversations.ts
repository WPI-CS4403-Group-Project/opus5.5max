import type { ConversationSummary, Message } from '../../shared/types.ts';
import type { Database } from '../db/database.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../http/errors.ts';
import { areFriends, orderedPair } from './friends.ts';
import { findUserById, toPublicUser } from './users.ts';

export interface MessageRow {
  id: number;
  conversation_id: number;
  sender_id: number;
  body: string;
  client_id: string | null;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
}

interface ConversationRow {
  id: number;
  user_low_id: number;
  user_high_id: number;
  created_at: number;
  last_message_at: number | null;
}

export interface ReadState {
  lastReadMessageId: number;
  lastReadAt: number | null;
}

const MESSAGE_COLUMNS = 'id, conversation_id, sender_id, body, client_id, created_at, edited_at, deleted_at';

export function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    body: row.deleted_at ? '' : row.body,
    clientId: row.client_id,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    deletedAt: row.deleted_at,
  };
}

/** Throws 404 (never 403) for non-members so conversation ids can't be probed. */
function requireMembership(db: Database, userId: number, conversationId: number): { conversation: ConversationRow; otherId: number } {
  const conversation = db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', conversationId);
  if (!conversation || (conversation.user_low_id !== userId && conversation.user_high_id !== userId)) {
    throw notFound('Conversation not found.');
  }
  const otherId = conversation.user_low_id === userId ? conversation.user_high_id : conversation.user_low_id;
  return { conversation, otherId };
}

export function conversationMembers(db: Database, conversationId: number): number[] {
  const row = db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', conversationId);
  return row ? [row.user_low_id, row.user_high_id] : [];
}

/** Returns the id of the one-to-one conversation between two friends, creating it if needed. */
export function openConversation(db: Database, userId: number, otherId: number): number {
  if (userId === otherId) throw badRequest('invalid_conversation', 'You can’t start a conversation with yourself.');
  const other = findUserById(db, otherId);
  if (!other) throw notFound('That user doesn’t exist.');
  const [low, high] = orderedPair(userId, otherId);
  return db.transaction(() => {
    const existing = db.get<{ id: number }>('SELECT id FROM conversations WHERE user_low_id = ? AND user_high_id = ?', low, high);
    if (existing) return existing.id;
    if (!areFriends(db, userId, otherId)) {
      throw forbidden('not_friends', `You can only message friends. Send ${other.display_name} a friend request first.`);
    }
    const { lastInsertRowid: id } = db.run('INSERT INTO conversations (user_low_id, user_high_id, created_at) VALUES (?, ?, ?)', low, high, Date.now());
    db.run('INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?), (?, ?)', id, low, id, high);
    return id;
  });
}

// ---------------------------------------------------------------------------
// Conversation summaries (chat list rows)

interface SummaryRow {
  id: number;
  created_at: number;
  last_message_at: number | null;
  my_last_read_id: number;
  other_last_read_id: number;
  other_last_read_at: number | null;
  other_id: number;
  other_username: string;
  other_display_name: string;
  other_avatar_key: string | null;
  is_friend: number;
  unread_count: number;
  lm_id: number | null;
  lm_sender_id: number | null;
  lm_body: string | null;
  lm_client_id: string | null;
  lm_created_at: number | null;
  lm_edited_at: number | null;
  lm_deleted_at: number | null;
}

const SUMMARY_SELECT = `
  SELECT c.id, c.created_at, c.last_message_at,
    mine.last_read_message_id AS my_last_read_id,
    theirs.last_read_message_id AS other_last_read_id,
    theirs.last_read_at AS other_last_read_at,
    u.id AS other_id, u.username AS other_username, u.display_name AS other_display_name, u.avatar_key AS other_avatar_key,
    EXISTS (SELECT 1 FROM friendships f WHERE f.user_low_id = c.user_low_id AND f.user_high_id = c.user_high_id) AS is_friend,
    (SELECT COUNT(*) FROM messages m
       WHERE m.conversation_id = c.id AND m.id > mine.last_read_message_id
         AND m.sender_id <> mine.user_id AND m.deleted_at IS NULL) AS unread_count,
    lm.id AS lm_id, lm.sender_id AS lm_sender_id, lm.body AS lm_body, lm.client_id AS lm_client_id,
    lm.created_at AS lm_created_at, lm.edited_at AS lm_edited_at, lm.deleted_at AS lm_deleted_at
  FROM conversation_members mine
  JOIN conversations c ON c.id = mine.conversation_id
  JOIN conversation_members theirs ON theirs.conversation_id = c.id AND theirs.user_id <> mine.user_id
  JOIN users u ON u.id = theirs.user_id
  LEFT JOIN messages lm ON lm.id = (SELECT MAX(m2.id) FROM messages m2 WHERE m2.conversation_id = c.id)
  WHERE mine.user_id = ?`;

function toSummary(row: SummaryRow): ConversationSummary {
  return {
    id: row.id,
    otherUser: toPublicUser({ id: row.other_id, username: row.other_username, display_name: row.other_display_name, avatar_key: row.other_avatar_key }),
    isFriend: row.is_friend === 1,
    lastMessage:
      row.lm_id === null
        ? null
        : toMessage({
            id: row.lm_id,
            conversation_id: row.id,
            sender_id: row.lm_sender_id ?? 0,
            body: row.lm_body ?? '',
            client_id: row.lm_client_id,
            created_at: row.lm_created_at ?? 0,
            edited_at: row.lm_edited_at,
            deleted_at: row.lm_deleted_at,
          }),
    lastActivityAt: row.last_message_at ?? row.created_at,
    unreadCount: row.unread_count,
    myLastReadMessageId: row.my_last_read_id,
    otherLastReadMessageId: row.other_last_read_id,
    otherLastReadAt: row.other_last_read_at,
  };
}

/** Conversations that have at least one message, most recent first. */
export function listConversations(db: Database, userId: number): ConversationSummary[] {
  return db
    .all<SummaryRow>(`${SUMMARY_SELECT} AND c.last_message_at IS NOT NULL ORDER BY c.last_message_at DESC, c.id DESC LIMIT 500`, userId)
    .map(toSummary);
}

export function getConversationSummary(db: Database, userId: number, conversationId: number): ConversationSummary {
  const row = db.get<SummaryRow>(`${SUMMARY_SELECT} AND c.id = ?`, userId, conversationId);
  if (!row) throw notFound('Conversation not found.');
  return toSummary(row);
}

// ---------------------------------------------------------------------------
// Messages

export function listMessages(db: Database, userId: number, conversationId: number, before: number | null, limit: number): { messages: Message[]; hasMore: boolean } {
  requireMembership(db, userId, conversationId);
  const rows =
    before === null
      ? db.all<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?`, conversationId, limit + 1)
      : db.all<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?`, conversationId, before, limit + 1);
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore };
}

export interface SendResult {
  message: Message;
  /** False when the client retried a message the server already had (same clientId). */
  created: boolean;
  /** The sender's read position moves to their own new message. */
  read: ReadState | null;
}

export function sendMessage(db: Database, senderId: number, conversationId: number, body: string, clientId: string | null): SendResult {
  const { otherId } = requireMembership(db, senderId, conversationId);
  if (!areFriends(db, senderId, otherId)) {
    throw forbidden('not_friends', 'You can only message friends. Send a friend request to start chatting again.');
  }
  return db.transaction((): SendResult => {
    if (clientId) {
      const existing = db.get<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE sender_id = ? AND client_id = ?`, senderId, clientId);
      if (existing) {
        if (existing.conversation_id !== conversationId) throw conflict('duplicate_client_id', 'That message id has already been used.');
        return { message: toMessage(existing), created: false, read: null };
      }
    }
    const now = Date.now();
    const { lastInsertRowid: id } = db.run(
      'INSERT INTO messages (conversation_id, sender_id, body, client_id, created_at) VALUES (?, ?, ?, ?, ?)',
      conversationId,
      senderId,
      body,
      clientId,
      now,
    );
    db.run('UPDATE conversations SET last_message_at = ? WHERE id = ?', now, conversationId);
    const read = advanceReadPointer(db, conversationId, senderId, id, now);
    const message: Message = { id, conversationId, senderId, body, clientId, createdAt: now, editedAt: null, deletedAt: null };
    return { message, created: true, read };
  });
}

function requireOwnMessage(db: Database, userId: number, messageId: number): { row: MessageRow; otherId: number } {
  const row = db.get<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`, messageId);
  if (!row) throw notFound('Message not found.');
  const { otherId } = requireMembership(db, userId, row.conversation_id);
  if (row.sender_id !== userId) throw forbidden('not_your_message', 'You can only change messages you sent.');
  return { row, otherId };
}

export function editMessage(db: Database, userId: number, messageId: number, body: string): { message: Message; changed: boolean } {
  const { row, otherId } = requireOwnMessage(db, userId, messageId);
  if (row.deleted_at) throw new AppError(409, 'message_deleted', 'This message was deleted, so it can’t be edited.');
  if (!areFriends(db, userId, otherId)) throw forbidden('not_friends', 'You can only edit messages in chats with friends.');
  if (row.body === body) return { message: toMessage(row), changed: false };
  const now = Date.now();
  db.run('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?', body, now, messageId);
  return { message: toMessage({ ...row, body, edited_at: now }), changed: true };
}

/** Deletes for everyone: the text is erased and a "message deleted" placeholder remains. */
export function deleteMessage(db: Database, userId: number, messageId: number): { message: Message; changed: boolean } {
  const { row } = requireOwnMessage(db, userId, messageId);
  if (row.deleted_at) return { message: toMessage(row), changed: false };
  const now = Date.now();
  db.run("UPDATE messages SET body = '', deleted_at = ? WHERE id = ?", now, messageId);
  return { message: toMessage({ ...row, body: '', deleted_at: now }), changed: true };
}

// ---------------------------------------------------------------------------
// Read receipts

/**
 * Moves a member's read position forward (never backwards). The read time only changes
 * when the move passes a message from the *other* person, so "Read at" stays accurate.
 */
function advanceReadPointer(db: Database, conversationId: number, userId: number, messageId: number, now: number): ReadState | null {
  const member = db.get<{ last_read_message_id: number; last_read_at: number | null }>(
    'SELECT last_read_message_id, last_read_at FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
    conversationId,
    userId,
  );
  if (!member || messageId <= member.last_read_message_id) return null;
  const passedTheirs = db.get<{ found: number }>(
    'SELECT EXISTS (SELECT 1 FROM messages WHERE conversation_id = ? AND sender_id <> ? AND id > ? AND id <= ?) AS found',
    conversationId,
    userId,
    member.last_read_message_id,
    messageId,
  )!.found === 1;
  const lastReadAt = passedTheirs ? now : member.last_read_at;
  db.run(
    'UPDATE conversation_members SET last_read_message_id = ?, last_read_at = ? WHERE conversation_id = ? AND user_id = ?',
    messageId,
    lastReadAt,
    conversationId,
    userId,
  );
  return { lastReadMessageId: messageId, lastReadAt };
}

export function unreadCount(db: Database, conversationId: number, userId: number): number {
  return db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM messages m
     JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
     WHERE m.conversation_id = ? AND m.id > cm.last_read_message_id AND m.sender_id <> ? AND m.deleted_at IS NULL`,
    userId,
    conversationId,
    userId,
  )!.n;
}

export function markRead(db: Database, userId: number, conversationId: number, messageId: number): ReadState & { changed: boolean } {
  requireMembership(db, userId, conversationId);
  const exists = db.get('SELECT 1 AS ok FROM messages WHERE id = ? AND conversation_id = ?', messageId, conversationId);
  if (!exists) throw badRequest('invalid_message', 'That message isn’t part of this conversation.');
  return db.transaction(() => {
    const advanced = advanceReadPointer(db, conversationId, userId, messageId, Date.now());
    if (advanced) return { ...advanced, changed: true };
    const current = db.get<{ last_read_message_id: number; last_read_at: number | null }>(
      'SELECT last_read_message_id, last_read_at FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
      conversationId,
      userId,
    )!;
    return { lastReadMessageId: current.last_read_message_id, lastReadAt: current.last_read_at, changed: false };
  });
}
