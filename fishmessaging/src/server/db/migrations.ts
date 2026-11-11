// Append new migrations to the end of this list. Never edit one that has shipped.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
      CREATE TABLE users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT    NOT NULL,
        username_key  TEXT    NOT NULL UNIQUE,  -- lower-cased username for case-insensitive lookups
        display_name  TEXT    NOT NULL,
        password_hash TEXT    NOT NULL,
        avatar_key    TEXT,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );

      -- Only a SHA-256 hash of each session token is stored.
      CREATE TABLE sessions (
        id           TEXT    PRIMARY KEY,
        user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        expires_at   INTEGER NOT NULL,
        user_agent   TEXT,
        ip           TEXT
      );
      CREATE INDEX idx_sessions_user ON sessions(user_id);
      CREATE INDEX idx_sessions_expires ON sessions(expires_at);

      -- Pending requests only: accepting creates a friendship, declining or cancelling deletes the row.
      CREATE TABLE friend_requests (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   INTEGER NOT NULL,
        CHECK (sender_id <> recipient_id),
        UNIQUE (sender_id, recipient_id)
      );
      CREATE INDEX idx_friend_requests_recipient ON friend_requests(recipient_id);

      CREATE TABLE friendships (
        user_low_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_high_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   INTEGER NOT NULL,
        PRIMARY KEY (user_low_id, user_high_id),
        CHECK (user_low_id < user_high_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_friendships_high ON friendships(user_high_id, user_low_id);

      -- Conversations are strictly one-to-one: exactly one per pair of users.
      CREATE TABLE conversations (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        user_low_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_high_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at      INTEGER NOT NULL,
        last_message_at INTEGER,
        CHECK (user_low_id < user_high_id),
        UNIQUE (user_low_id, user_high_id)
      );

      -- Per-participant read position (powers unread counts and read receipts).
      CREATE TABLE conversation_members (
        conversation_id      INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        last_read_message_id INTEGER NOT NULL DEFAULT 0,
        last_read_at         INTEGER,
        PRIMARY KEY (conversation_id, user_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_conversation_members_user ON conversation_members(user_id);

      CREATE TABLE messages (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        sender_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        body            TEXT    NOT NULL,
        client_id       TEXT,
        created_at      INTEGER NOT NULL,
        edited_at       INTEGER,
        deleted_at      INTEGER
      );
      CREATE INDEX idx_messages_conversation ON messages(conversation_id, id);
      CREATE UNIQUE INDEX idx_messages_client_id ON messages(sender_id, client_id) WHERE client_id IS NOT NULL;
    `,
  },
];
