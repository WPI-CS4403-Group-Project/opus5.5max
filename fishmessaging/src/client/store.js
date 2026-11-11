// Application state and actions. Components read slices with useStore(selector) and call
// the exported actions; server events from the WebSocket are folded in by handleServerEvent.

import { useSyncExternalStore } from 'react';
import { api, ApiError, setUnauthorizedHandler } from './api.js';
import { isNarrowScreen } from './lib/hooks.js';
import { newClientId } from './lib/ids.js';
import { RealtimeConnection } from './realtime.js';

/** @typedef {import('../shared/types').Me} Me */
/** @typedef {import('../shared/types').Message} Message */
/** @typedef {import('../shared/types').ConversationSummary} ConversationSummary */
/** @typedef {import('../shared/types').ServerEvent} ServerEvent */

/**
 * @typedef {{ clientId: string, body: string, createdAt: number, status: 'sending' | 'failed' }} PendingMessage
 * @typedef {{ messages: Message[], pending: PendingMessage[], hasMore: boolean, loading: boolean, loadingOlder: boolean, loaded: boolean }} ChatState
 */

const createInitialState = () => ({
  /** 'booting' | 'unreachable' | 'signedOut' | 'signedIn' */
  phase: 'booting',
  /** @type {Me | null} */
  me: null,
  /** 'connecting' | 'online' | 'offline' */
  connection: 'connecting',
  /** @type {Record<number, ConversationSummary>} */
  conversations: {},
  conversationsLoaded: false,
  /** @type {Record<number, import('../shared/types').Friend>} */
  friends: {},
  friendsLoaded: false,
  /** @type {import('../shared/types').FriendRequest[]} */
  incoming: [],
  /** @type {import('../shared/types').FriendRequest[]} */
  outgoing: [],
  /** @type {Record<number, ChatState>} */
  chats: {},
  /** @type {number | null} */
  activeConversationId: null,
  /** 'chats' | 'friends' */
  tab: 'chats',
  /** 'settings' | 'newChat' | null */
  dialog: null,
  toasts: [],
});

let state = createInitialState();
const listeners = new Set();

export const getState = () => state;

function setState(update) {
  const patch = typeof update === 'function' ? update(state) : update;
  if (!patch) return;
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Selectors must return existing references or primitives (never new objects). */
export function useStore(selector) {
  return useSyncExternalStore(subscribe, () => selector(state));
}

export const selectUnreadTotal = (s) => {
  let total = 0;
  for (const conversation of Object.values(s.conversations)) total += conversation.unreadCount;
  return total;
};

// ---------------------------------------------------------------------------
// Routing: /chat/:id opens a conversation, / shows the lists.

function conversationIdFromUrl() {
  const match = /^\/chat\/(\d+)\/?$/.exec(window.location.pathname);
  return match ? Number(match[1]) : null;
}

function navigate(path, replace = false) {
  if (window.location.pathname !== path) window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
  setState({ activeConversationId: conversationIdFromUrl() });
}

export const showConversation = (id) => navigate(`/chat/${id}`);
export const closeConversation = () => navigate('/');

window.addEventListener('popstate', () => setState({ activeConversationId: conversationIdFromUrl() }));

// ---------------------------------------------------------------------------
// Session lifecycle

let realtime = null;
let booting = null;

export function boot() {
  booting ??= (async () => {
    setUnauthorizedHandler(() => {
      if (state.phase === 'signedIn') signedOutLocally('You’ve been signed out. Sign in again to keep chatting.');
    });
    await loadSession();
  })();
  return booting;
}

async function loadSession() {
  setState({ phase: 'booting' });
  try {
    const { user } = await api.session();
    if (user) await enterApp(user);
    else setState({ phase: 'signedOut' });
  } catch {
    setState({ phase: 'unreachable' });
  }
}

export const retryConnection = () => loadSession();

/** @param {Me} user */
export async function enterApp(user) {
  realtime?.stop();
  setState({ ...createInitialState(), phase: 'signedIn', me: user, activeConversationId: conversationIdFromUrl(), toasts: state.toasts });
  realtime = new RealtimeConnection({
    onEvent: handleServerEvent,
    onStatus: (connection) => setState({ connection }),
    onReconnect: () => void resync(),
    checkSession: async () => {
      try {
        const { user: current } = await api.session();
        if (!current) {
          signedOutLocally('You’ve been signed out. Sign in again to keep chatting.');
          return false;
        }
        return true;
      } catch {
        return true; // Network trouble: keep trying.
      }
    },
  });
  realtime.start();
  await loadLists();
}

export async function signOut() {
  try {
    await api.logout();
  } catch {
    // Signing out locally is what matters to the person.
  }
  signedOutLocally();
}

function signedOutLocally(message) {
  realtime?.stop();
  realtime = null;
  drafts.clear();
  if (window.location.pathname !== '/') window.history.replaceState(null, '', '/');
  setState({ ...createInitialState(), phase: 'signedOut' });
  if (message) toast(message, { kind: 'info' });
}

const byId = (items) => Object.fromEntries(items.map((item) => [item.id, item]));

async function loadLists() {
  try {
    const [{ conversations }, { friends }, requests] = await Promise.all([api.conversations(), api.friends(), api.friendRequests()]);
    setState((s) => {
      // Keep a conversation that is open but has no messages yet (the server only lists active chats).
      const open = s.activeConversationId && s.conversations[s.activeConversationId];
      return {
        conversations: { ...(open ? { [open.id]: open } : {}), ...byId(conversations) },
        conversationsLoaded: true,
        friends: byId(friends),
        friendsLoaded: true,
        incoming: requests.incoming,
        outgoing: requests.outgoing,
      };
    });
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) notifyError(error);
  }
}

/** After a reconnect: reload the lists and the open chat, which may have missed events. */
async function resync() {
  await loadLists();
  const active = state.activeConversationId;
  setState((s) => ({ chats: active && s.chats[active] ? { [active]: { ...s.chats[active], loaded: false, loading: false } } : {} }));
  if (active) await loadChat(active, { refresh: true });
}

// ---------------------------------------------------------------------------
// Conversations and messages

const emptyChat = () => ({ messages: [], pending: [], hasMore: false, loading: false, loadingOlder: false, loaded: false });

function updateChat(conversationId, update) {
  setState((s) => ({ chats: { ...s.chats, [conversationId]: update(s.chats[conversationId] ?? emptyChat()) } }));
}

function patchConversation(conversationId, update) {
  setState((s) => {
    const conversation = s.conversations[conversationId];
    return conversation ? { conversations: { ...s.conversations, [conversationId]: update(conversation) } } : null;
  });
}

function mapConversations(conversations, update) {
  return Object.fromEntries(Object.entries(conversations).map(([id, conversation]) => [id, update(conversation)]));
}

function upsertConversation(conversation) {
  setState((s) => ({ conversations: { ...s.conversations, [conversation.id]: conversation } }));
}

const version = (message) => Math.max(message.createdAt, message.editedAt ?? 0, message.deletedAt ?? 0);

/** Union by id; the most recently changed copy of a message wins. Sorted oldest first. */
function mergeMessages(...lists) {
  const merged = new Map();
  for (const list of lists) {
    for (const message of list) {
      const current = merged.get(message.id);
      if (!current || version(message) >= version(current)) merged.set(message.id, message);
    }
  }
  return [...merged.values()].sort((a, b) => a.id - b.id);
}

const refreshing = new Set();
async function refreshConversation(conversationId) {
  if (refreshing.has(conversationId)) return;
  refreshing.add(conversationId);
  try {
    upsertConversation((await api.conversation(conversationId)).conversation);
  } catch {
    // The next full reload will catch up.
  } finally {
    refreshing.delete(conversationId);
  }
}

/** Loads a conversation's summary if it isn't known yet (e.g. opening /chat/42 directly). */
export async function ensureConversation(conversationId) {
  if (state.conversations[conversationId]) return;
  upsertConversation((await api.conversation(conversationId)).conversation);
}

export async function loadChat(conversationId, { refresh = false } = {}) {
  const existing = state.chats[conversationId];
  if (existing && (existing.loading || (existing.loaded && !refresh))) return;
  updateChat(conversationId, (chat) => ({ ...chat, loading: true }));
  try {
    const page = await api.messages(conversationId);
    const newestLoaded = page.messages.at(-1)?.id ?? 0;
    updateChat(conversationId, (chat) => ({
      ...chat,
      // Keep messages that arrived over the socket while this page was loading.
      messages: refresh ? mergeMessages(page.messages, chat.messages.filter((m) => m.id > newestLoaded)) : mergeMessages(chat.messages, page.messages),
      hasMore: page.hasMore,
      loading: false,
      loaded: true,
    }));
  } catch (error) {
    updateChat(conversationId, (chat) => ({ ...chat, loading: false }));
    notifyError(error);
  }
}

export async function loadOlder(conversationId) {
  const chat = state.chats[conversationId];
  const oldest = chat?.messages[0]?.id;
  if (!chat || !chat.loaded || !chat.hasMore || chat.loadingOlder || !oldest) return;
  updateChat(conversationId, (c) => ({ ...c, loadingOlder: true }));
  try {
    const page = await api.messages(conversationId, oldest);
    updateChat(conversationId, (c) => ({ ...c, messages: mergeMessages(page.messages, c.messages), hasMore: page.hasMore, loadingOlder: false }));
  } catch (error) {
    updateChat(conversationId, (c) => ({ ...c, loadingOlder: false }));
    notifyError(error);
  }
}

/** Folds a new or changed message into the chat and the conversation list. */
function applyMessage(message) {
  const meId = state.me?.id;
  setState((s) => {
    const patch = {};
    const conversation = s.conversations[message.conversationId];
    if (conversation) {
      const latest = conversation.lastMessage;
      const isNewest = !latest || message.id >= latest.id;
      const isNew = !latest || message.id > latest.id;
      const countsAsUnread = isNew && message.senderId !== meId && !message.deletedAt && message.id > conversation.myLastReadMessageId;
      patch.conversations = {
        ...s.conversations,
        [conversation.id]: {
          ...conversation,
          lastMessage: isNewest ? message : latest,
          lastActivityAt: isNew ? Math.max(conversation.lastActivityAt, message.createdAt) : conversation.lastActivityAt,
          unreadCount: conversation.unreadCount + (countsAsUnread ? 1 : 0),
        },
      };
    }
    const chat = s.chats[message.conversationId];
    if (chat) {
      patch.chats = {
        ...s.chats,
        [message.conversationId]: {
          ...chat,
          messages: mergeMessages(chat.messages, [message]),
          pending: message.clientId ? chat.pending.filter((p) => p.clientId !== message.clientId) : chat.pending,
        },
      };
    }
    return patch;
  });
  if (!state.conversations[message.conversationId]) void refreshConversation(message.conversationId);
}

/** Drafts survive switching between chats. */
export const drafts = new Map();

export function sendMessage(conversationId, body) {
  /** @type {PendingMessage} */
  const pending = { clientId: newClientId(), body, createdAt: Date.now(), status: 'sending' };
  updateChat(conversationId, (chat) => ({ ...chat, pending: [...chat.pending, pending] }));
  void deliver(conversationId, pending);
}

async function deliver(conversationId, pending) {
  try {
    const { message } = await api.sendMessage(conversationId, pending.body, pending.clientId);
    applyMessage(message);
  } catch (error) {
    updateChat(conversationId, (chat) => ({
      ...chat,
      pending: chat.pending.map((p) => (p.clientId === pending.clientId ? { ...p, status: 'failed' } : p)),
    }));
    if (error instanceof ApiError && error.code === 'not_friends') patchConversation(conversationId, (c) => ({ ...c, isFriend: false }));
    else if (error instanceof ApiError && error.status !== 0 && error.status !== 401) notifyError(error);
  }
}

export function retryMessage(conversationId, clientId) {
  const pending = state.chats[conversationId]?.pending.find((p) => p.clientId === clientId);
  if (!pending) return;
  const retry = { ...pending, status: 'sending' };
  updateChat(conversationId, (chat) => ({ ...chat, pending: chat.pending.map((p) => (p.clientId === clientId ? retry : p)) }));
  // Same clientId, so the server never stores it twice.
  void deliver(conversationId, retry);
}

export function discardMessage(conversationId, clientId) {
  updateChat(conversationId, (chat) => ({ ...chat, pending: chat.pending.filter((p) => p.clientId !== clientId) }));
}

/** @param {Message} message */
export async function editMessage(message, body) {
  applyMessage((await api.editMessage(message.id, body)).message);
}

/** @param {Message} message */
export async function deleteMessage(message) {
  const { message: deleted } = await api.deleteMessage(message.id);
  applyMessage(deleted);
}

const readInFlight = new Map();

/** Marks everything up to `messageId` as read (the server only ever moves this forward). */
export async function markRead(conversationId, messageId) {
  const conversation = state.conversations[conversationId];
  if (!conversation || messageId <= conversation.myLastReadMessageId) return;
  if ((readInFlight.get(conversationId) ?? 0) >= messageId) return;
  readInFlight.set(conversationId, messageId);
  try {
    const result = await api.markRead(conversationId, messageId);
    patchConversation(conversationId, (c) => ({
      ...c,
      myLastReadMessageId: Math.max(c.myLastReadMessageId, result.lastReadMessageId),
      unreadCount: result.unreadCount,
    }));
  } catch {
    // Tried again the next time the chat is on screen.
  } finally {
    if (readInFlight.get(conversationId) === messageId) readInFlight.delete(conversationId);
  }
}

// ---------------------------------------------------------------------------
// Friends

function addFriend(friend) {
  setState((s) => ({
    friends: { ...s.friends, [friend.id]: friend },
    incoming: s.incoming.filter((r) => r.user.id !== friend.id),
    outgoing: s.outgoing.filter((r) => r.user.id !== friend.id),
    conversations: mapConversations(s.conversations, (c) => (c.otherUser.id === friend.id ? { ...c, isFriend: true } : c)),
  }));
}

function dropFriend(userId) {
  setState((s) => {
    const friends = { ...s.friends };
    delete friends[userId];
    return { friends, conversations: mapConversations(s.conversations, (c) => (c.otherUser.id === userId ? { ...c, isFriend: false } : c)) };
  });
}

function removeRequest(requestId) {
  setState((s) => ({
    incoming: s.incoming.filter((r) => r.id !== requestId),
    outgoing: s.outgoing.filter((r) => r.id !== requestId),
    // A "sent you a friend request" toast is stale once the request is answered.
    toasts: s.toasts.filter((t) => t.tag !== `request-${requestId}`),
  }));
}

export async function sendFriendRequest(userId) {
  const result = await api.sendFriendRequest(userId);
  if (result.status === 'accepted') {
    addFriend(result.friend);
    toast(`You and ${result.friend.displayName} are now friends.`, { kind: 'success' });
  } else {
    setState((s) => ({ outgoing: [result.request, ...s.outgoing.filter((r) => r.id !== result.request.id)] }));
  }
}

export async function acceptRequest(request) {
  const { friend } = await api.acceptFriendRequest(request.id);
  removeRequest(request.id);
  addFriend(friend);
}

export async function declineRequest(request) {
  await api.declineFriendRequest(request.id);
  removeRequest(request.id);
}

export async function cancelRequest(request) {
  await api.cancelFriendRequest(request.id);
  removeRequest(request.id);
}

export async function removeFriend(userId) {
  await api.removeFriend(userId);
  dropFriend(userId);
}

/** Opens the chat with a friend, creating the conversation the first time. */
export async function startChatWith(userId) {
  const existing = Object.values(state.conversations).find((c) => c.otherUser.id === userId);
  if (existing) {
    setState({ tab: 'chats' });
    showConversation(existing.id);
    return;
  }
  const { conversation } = await api.openConversation(userId);
  upsertConversation(conversation);
  setState({ tab: 'chats' });
  showConversation(conversation.id);
}

// ---------------------------------------------------------------------------
// Profile

function applyUserUpdate(user) {
  setState((s) => ({
    me: s.me && s.me.id === user.id ? { ...s.me, ...user } : s.me,
    friends: s.friends[user.id] ? { ...s.friends, [user.id]: { ...s.friends[user.id], ...user } } : s.friends,
    incoming: s.incoming.map((r) => (r.user.id === user.id ? { ...r, user } : r)),
    outgoing: s.outgoing.map((r) => (r.user.id === user.id ? { ...r, user } : r)),
    conversations: mapConversations(s.conversations, (c) => (c.otherUser.id === user.id ? { ...c, otherUser: user } : c)),
  }));
}

export async function updateDisplayName(displayName) {
  setState({ me: (await api.updateProfile(displayName)).user });
}

export async function uploadAvatar(image) {
  setState({ me: (await api.uploadAvatar(image)).user });
}

export async function removeAvatar() {
  setState({ me: (await api.removeAvatar()).user });
}

export const changePassword = (currentPassword, newPassword) => api.changePassword(currentPassword, newPassword);

// ---------------------------------------------------------------------------
// Live updates from the server

/** @param {ServerEvent} event */
export function handleServerEvent(event) {
  const meId = state.me?.id;
  switch (event.type) {
    case 'message.created':
    case 'message.updated':
      applyMessage(event.message);
      break;
    case 'message.deleted': {
      const conversation = state.conversations[event.message.conversationId];
      const wasUnread = conversation && event.message.senderId !== meId && event.message.id > conversation.myLastReadMessageId;
      if (wasUnread) patchConversation(conversation.id, (c) => ({ ...c, unreadCount: Math.max(0, c.unreadCount - 1) }));
      applyMessage(event.message);
      break;
    }
    case 'conversation.read':
      patchConversation(event.conversationId, (c) => {
        if (event.userId === meId) {
          return { ...c, myLastReadMessageId: Math.max(c.myLastReadMessageId, event.lastReadMessageId), unreadCount: event.unreadCount ?? c.unreadCount };
        }
        if (event.lastReadMessageId < c.otherLastReadMessageId) return c;
        return { ...c, otherLastReadMessageId: event.lastReadMessageId, otherLastReadAt: event.lastReadAt };
      });
      break;
    case 'friend_request.created': {
      const { request } = event;
      const list = request.direction === 'incoming' ? 'incoming' : 'outgoing';
      setState((s) => ({ [list]: [request, ...s[list].filter((r) => r.id !== request.id)] }));
      if (request.direction === 'incoming') {
        toast(`${request.user.displayName} sent you a friend request.`, { action: { label: 'View', run: showFriendsTab }, tag: `request-${request.id}` });
      }
      break;
    }
    case 'friend_request.deleted':
      removeRequest(event.requestId);
      break;
    case 'friendship.created':
      addFriend(event.friend);
      if (event.actorId !== meId) {
        toast(`${event.friend.displayName} accepted your friend request.`, {
          kind: 'success',
          action: { label: 'Message', run: () => void startChatWith(event.friend.id).catch(notifyError) },
        });
      }
      break;
    case 'friendship.deleted':
      dropFriend(event.userId);
      break;
    case 'user.updated':
      applyUserUpdate(event.user);
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// UI state

export const setTab = (tab) => setState({ tab });

export function showFriendsTab() {
  setState({ tab: 'friends' });
  if (isNarrowScreen()) closeConversation();
}

export const openDialog = (dialog) => setState({ dialog });
export const closeDialog = () => setState({ dialog: null });

let toastId = 0;

export function toast(text, { kind = 'info', action, tag, durationMs = 6000 } = {}) {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, kind, action, tag }] }));
  setTimeout(() => dismissToast(id), durationMs);
}

export function dismissToast(id) {
  setState((s) => (s.toasts.some((t) => t.id === id) ? { toasts: s.toasts.filter((t) => t.id !== id) } : null));
}

export function notifyError(error) {
  toast(error instanceof ApiError ? error.message : 'Something went wrong. Please try again.', { kind: 'error' });
}
