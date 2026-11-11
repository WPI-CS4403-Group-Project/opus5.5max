import type { Me, PublicUser, Relationship, SearchResult } from '../../shared/types.ts';
import type { Database } from '../db/database.ts';

export interface UserRow {
  id: number;
  username: string;
  username_key: string;
  display_name: string;
  password_hash: string;
  avatar_key: string | null;
  created_at: number;
  updated_at: number;
}

type PublicColumns = Pick<UserRow, 'id' | 'username' | 'display_name' | 'avatar_key'>;

export function toPublicUser(row: PublicColumns): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarUrl: row.avatar_key ? `/avatars/${row.avatar_key}` : null,
  };
}

export function toMe(row: UserRow): Me {
  return { ...toPublicUser(row), createdAt: row.created_at };
}

export function findUserById(db: Database, id: number): UserRow | undefined {
  return db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
}

export function findUserByUsername(db: Database, username: string): UserRow | undefined {
  return db.get<UserRow>('SELECT * FROM users WHERE username_key = ?', username.toLowerCase());
}

// Names that could be used to impersonate the service or its staff.
const RESERVED = new Set([
  'admin', 'administrator', 'root', 'system', 'sysadmin', 'support', 'help', 'helpdesk', 'staff', 'team',
  'moderator', 'mod', 'mods', 'official', 'security', 'safety', 'trust', 'abuse', 'billing', 'noreply',
  'api', 'www', 'mail', 'null', 'undefined', 'anonymous', 'me', 'you', 'everyone', 'settings', 'login',
  'signup', 'logout', 'fish', 'fishmessaging', 'fishmessage', 'fishmsg',
]);

export function isReservedUsername(username: string): boolean {
  const key = username.toLowerCase().replace(/[._]/g, '');
  return RESERVED.has(key) || key.startsWith('fishmessaging');
}

export function insertUser(db: Database, input: { username: string; displayName: string; passwordHash: string }): UserRow {
  const now = Date.now();
  const { lastInsertRowid } = db.run(
    'INSERT INTO users (username, username_key, display_name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    input.username,
    input.username.toLowerCase(),
    input.displayName,
    input.passwordHash,
    now,
    now,
  );
  return findUserById(db, lastInsertRowid)!;
}

export function updateUser(db: Database, id: number, changes: { displayName?: string; passwordHash?: string; avatarKey?: string | null }): UserRow {
  const now = Date.now();
  if (changes.displayName !== undefined) db.run('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?', changes.displayName, now, id);
  if (changes.passwordHash !== undefined) db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', changes.passwordHash, now, id);
  if (changes.avatarKey !== undefined) db.run('UPDATE users SET avatar_key = ?, updated_at = ? WHERE id = ?', changes.avatarKey, now, id);
  return findUserById(db, id)!;
}

interface SearchRow extends PublicColumns {
  is_friend: number;
  outgoing_id: number | null;
  incoming_id: number | null;
}

/** Case-insensitive username search. Exact matches first, then prefix matches, then the rest. */
export function searchUsers(db: Database, viewerId: number, query: string, limit = 20): SearchResult[] {
  const key = query.toLowerCase();
  const escaped = key.replace(/[\\%_]/g, (char) => `\\${char}`);
  const rows = db.all<SearchRow>(
    `SELECT u.id, u.username, u.display_name, u.avatar_key,
       EXISTS (SELECT 1 FROM friendships f WHERE f.user_low_id = min(u.id, ?1) AND f.user_high_id = max(u.id, ?1)) AS is_friend,
       (SELECT r.id FROM friend_requests r WHERE r.sender_id = ?1 AND r.recipient_id = u.id) AS outgoing_id,
       (SELECT r.id FROM friend_requests r WHERE r.sender_id = u.id AND r.recipient_id = ?1) AS incoming_id
     FROM users u
     WHERE u.id <> ?1 AND u.username_key LIKE ?4 ESCAPE '\\'
     ORDER BY CASE WHEN u.username_key = ?2 THEN 0 WHEN u.username_key LIKE ?3 ESCAPE '\\' THEN 1 ELSE 2 END,
              length(u.username_key), u.username_key
     LIMIT ?5`,
    viewerId,
    key,
    `${escaped}%`,
    `%${escaped}%`,
    limit,
  );
  return rows.map((row) => {
    const relationship: Relationship = row.is_friend
      ? 'friend'
      : row.incoming_id !== null
        ? 'incoming'
        : row.outgoing_id !== null
          ? 'outgoing'
          : 'none';
    return { ...toPublicUser(row), relationship, requestId: row.incoming_id ?? row.outgoing_id ?? null };
  });
}

/** Everyone who can currently see this user's profile: themselves, friends, chat partners and pending requests. */
export function profileAudience(db: Database, userId: number): number[] {
  const rows = db.all<{ id: number }>(
    `SELECT user_high_id AS id FROM friendships WHERE user_low_id = ?1
     UNION SELECT user_low_id FROM friendships WHERE user_high_id = ?1
     UNION SELECT other.user_id FROM conversation_members mine
       JOIN conversation_members other ON other.conversation_id = mine.conversation_id AND other.user_id <> mine.user_id
       WHERE mine.user_id = ?1
     UNION SELECT recipient_id FROM friend_requests WHERE sender_id = ?1
     UNION SELECT sender_id FROM friend_requests WHERE recipient_id = ?1`,
    userId,
  );
  return [userId, ...rows.map((row) => row.id)];
}
