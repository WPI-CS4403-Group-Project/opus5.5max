// Types shared by the server and the web client. This file describes the public API.

export interface PublicUser {
  id: number;
  username: string;
  displayName: string;
  /** Relative URL of the profile picture, or null when the user has none. */
  avatarUrl: string | null;
}

export interface Me extends PublicUser {
  createdAt: number;
}

export interface Friend extends PublicUser {
  friendsSince: number;
}

export type Relationship = 'none' | 'friend' | 'incoming' | 'outgoing';

export interface SearchResult extends PublicUser {
  relationship: Relationship;
  /** Pending friend request between the two users, if any. */
  requestId: number | null;
}

export interface FriendRequest {
  id: number;
  direction: 'incoming' | 'outgoing';
  /** The other person (sender for incoming requests, recipient for outgoing ones). */
  user: PublicUser;
  createdAt: number;
}

export interface Message {
  id: number;
  conversationId: number;
  senderId: number;
  /** Empty string once the message has been deleted. */
  body: string;
  /** Idempotency key chosen by the sending client. */
  clientId: string | null;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
}

export interface ConversationSummary {
  id: number;
  otherUser: PublicUser;
  /** Messages can only be sent while the two users are friends. */
  isFriend: boolean;
  lastMessage: Message | null;
  lastActivityAt: number;
  unreadCount: number;
  myLastReadMessageId: number;
  otherLastReadMessageId: number;
  otherLastReadAt: number | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string> };
}

/** Events pushed to signed-in clients over the WebSocket at /ws. */
export type ServerEvent =
  | { type: 'ready'; userId: number }
  | { type: 'pong' }
  | { type: 'message.created'; message: Message }
  | { type: 'message.updated'; message: Message }
  | { type: 'message.deleted'; message: Message }
  | {
      type: 'conversation.read';
      conversationId: number;
      userId: number;
      lastReadMessageId: number;
      lastReadAt: number | null;
      /** Only included for the reader's own devices. */
      unreadCount?: number;
    }
  | { type: 'friend_request.created'; request: FriendRequest }
  | { type: 'friend_request.deleted'; requestId: number }
  | { type: 'friendship.created'; friend: Friend; actorId: number }
  | { type: 'friendship.deleted'; userId: number }
  | { type: 'user.updated'; user: PublicUser };
