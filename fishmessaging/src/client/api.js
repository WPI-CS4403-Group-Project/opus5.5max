// Thin client for the FishMessaging REST API. Every state-changing request carries the
// X-FM-CSRF header the server requires.

/** @typedef {import('../shared/types').Me} Me */
/** @typedef {import('../shared/types').Friend} Friend */
/** @typedef {import('../shared/types').FriendRequest} FriendRequest */
/** @typedef {import('../shared/types').Message} Message */
/** @typedef {import('../shared/types').ConversationSummary} ConversationSummary */
/** @typedef {import('../shared/types').SearchResult} SearchResult */

export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string, string>} [fields]
   */
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

let onUnauthorized = () => {};

/** Called when the server says the session is gone (expired, signed out elsewhere). */
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

async function request(method, url, body, contentType) {
  const headers = { Accept: 'application/json' };
  let payload;
  if (body instanceof Blob) {
    payload = body;
    headers['Content-Type'] = contentType ?? body.type ?? 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  if (method !== 'GET') headers['X-FM-CSRF'] = '1';

  let response;
  try {
    response = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network', 'Can’t reach FishMessaging. Check your connection and try again.');
  }
  if (response.status === 204) return undefined;

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON (e.g. a proxy error page).
  }
  if (!response.ok) {
    const error = data?.error;
    const apiError = new ApiError(response.status, error?.code ?? 'error', error?.message ?? `Something went wrong (error ${response.status}).`, error?.fields);
    if (response.status === 401 && apiError.code === 'unauthorized') onUnauthorized();
    throw apiError;
  }
  return data;
}

const get = (url) => request('GET', url);
const post = (url, body) => request('POST', url, body);

export const api = {
  /** @returns {Promise<{ user: Me | null }>} */
  session: () => get('/api/session'),
  /** @returns {Promise<{ user: Me }>} */
  signup: (input) => post('/api/auth/signup', input),
  /** @returns {Promise<{ user: Me }>} */
  login: (input) => post('/api/auth/login', input),
  logout: () => post('/api/auth/logout'),

  /** @returns {Promise<{ user: Me }>} */
  updateProfile: (displayName) => request('PATCH', '/api/me', { displayName }),
  changePassword: (currentPassword, newPassword) => post('/api/me/password', { currentPassword, newPassword }),
  /** @param {Blob} image @returns {Promise<{ user: Me }>} */
  uploadAvatar: (image) => request('PUT', '/api/me/avatar', image, image.type || 'image/jpeg'),
  /** @returns {Promise<{ user: Me }>} */
  removeAvatar: () => request('DELETE', '/api/me/avatar'),

  /** @returns {Promise<{ results: SearchResult[] }>} */
  searchUsers: (query) => get(`/api/users/search?q=${encodeURIComponent(query)}`),
  /** @returns {Promise<{ friends: Friend[] }>} */
  friends: () => get('/api/friends'),
  removeFriend: (userId) => request('DELETE', `/api/friends/${userId}`),
  /** @returns {Promise<{ incoming: FriendRequest[], outgoing: FriendRequest[] }>} */
  friendRequests: () => get('/api/friend-requests'),
  /** @returns {Promise<{ status: 'pending', request: FriendRequest } | { status: 'accepted', friend: Friend }>} */
  sendFriendRequest: (userId) => post('/api/friend-requests', { userId }),
  /** @returns {Promise<{ friend: Friend }>} */
  acceptFriendRequest: (id) => post(`/api/friend-requests/${id}/accept`),
  declineFriendRequest: (id) => post(`/api/friend-requests/${id}/decline`),
  cancelFriendRequest: (id) => request('DELETE', `/api/friend-requests/${id}`),

  /** @returns {Promise<{ conversations: ConversationSummary[] }>} */
  conversations: () => get('/api/conversations'),
  /** @returns {Promise<{ conversation: ConversationSummary }>} */
  conversation: (id) => get(`/api/conversations/${id}`),
  /** @returns {Promise<{ conversation: ConversationSummary }>} */
  openConversation: (userId) => post('/api/conversations', { userId }),
  /** @returns {Promise<{ messages: Message[], hasMore: boolean }>} */
  messages: (conversationId, before) => get(`/api/conversations/${conversationId}/messages${before ? `?before=${before}` : ''}`),
  /** @returns {Promise<{ message: Message }>} */
  sendMessage: (conversationId, body, clientId) => post(`/api/conversations/${conversationId}/messages`, { body, clientId }),
  /** @returns {Promise<{ lastReadMessageId: number, lastReadAt: number | null, unreadCount: number }>} */
  markRead: (conversationId, messageId) => post(`/api/conversations/${conversationId}/read`, { messageId }),
  /** @returns {Promise<{ message: Message }>} */
  editMessage: (messageId, body) => request('PATCH', `/api/messages/${messageId}`, { body }),
  /** @returns {Promise<{ message: Message }>} */
  deleteMessage: (messageId) => request('DELETE', `/api/messages/${messageId}`),
};
