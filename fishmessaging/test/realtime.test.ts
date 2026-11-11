import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import sharp from 'sharp';
import { WebSocket } from 'ws';
import { connect, expectNoEvent, makeFriends, openChat, ORIGIN, signup, startTestApp, type TestApp } from './helpers.ts';

function handshakeStatus(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('open', () => {
      ws.close();
      resolve(101);
    });
    ws.on('error', () => resolve(-1));
  });
}

describe('real-time updates', () => {
  let app: TestApp;
  let counter = 0;
  before(async () => {
    app = await startTestApp();
  });
  after(() => app.close());

  const users = async () => {
    counter += 1;
    return [await signup(app, `rt_a${counter}`), await signup(app, `rt_b${counter}`)] as const;
  };

  test('connections need a valid session and our origin', async () => {
    const [a] = await users();
    assert.equal(await handshakeStatus(app.wsUrl, { origin: ORIGIN }), 401);
    assert.equal(await handshakeStatus(app.wsUrl, { origin: ORIGIN, cookie: 'fm_session=forged' }), 401);
    assert.equal(await handshakeStatus(app.wsUrl, { origin: 'https://evil.example', cookie: a.cookie! }), 403);
    assert.equal(await handshakeStatus(app.wsUrl, { cookie: a.cookie! }), 403);
    assert.equal(await handshakeStatus(app.wsUrl, { origin: ORIGIN, cookie: a.cookie! }), 101);
  });

  test('friend requests and acceptances arrive instantly', async () => {
    const [a, b] = await users();
    const aSocket = await connect(app, a);
    const bSocket = await connect(app, b);

    const sent = await a.post('/api/friend-requests', { userId: b.user.id });
    const incoming = await bSocket.next('friend_request.created');
    assert.equal(incoming.request.direction, 'incoming');
    assert.equal(incoming.request.user.id, a.user.id);
    const echo = await aSocket.next('friend_request.created');
    assert.equal(echo.request.direction, 'outgoing');

    await b.post(`/api/friend-requests/${sent.body.request.id}/accept`);
    const forA = await aSocket.next('friendship.created');
    assert.equal(forA.friend.id, b.user.id);
    assert.equal(forA.actorId, b.user.id);
    assert.equal((await bSocket.next('friendship.created')).friend.id, a.user.id);
    assert.equal((await aSocket.next('friend_request.deleted')).requestId, sent.body.request.id);

    await a.delete(`/api/friends/${b.user.id}`);
    assert.equal((await bSocket.next('friendship.deleted')).userId, a.user.id);
    aSocket.close();
    bSocket.close();
  });

  test('messages, edits, deletions and read receipts are pushed to both people', async () => {
    const [a, b] = await users();
    await makeFriends(a, b);
    const id = await openChat(a, b);
    const aPhone = await connect(app, a);
    const aLaptop = await connect(app, a);
    const bSocket = await connect(app, b);

    const sent = (await a.post(`/api/conversations/${id}/messages`, { body: 'Fish are friends', clientId: 'rt-client-0001' })).body.message;
    const received = await bSocket.next('message.created');
    assert.equal(received.message.id, sent.id);
    assert.equal(received.message.body, 'Fish are friends');
    assert.equal((await aPhone.next('message.created')).message.clientId, 'rt-client-0001', 'every device of the sender is updated');
    await aLaptop.next('message.created');

    // Sending moves the sender's own read position; both people hear about it.
    const senderRead = await aPhone.next('conversation.read');
    assert.equal(senderRead.userId, a.user.id);
    assert.equal(senderRead.unreadCount, 0);
    const senderReadSeenByB = await bSocket.next('conversation.read');
    assert.equal(senderReadSeenByB.userId, a.user.id);
    assert.equal(senderReadSeenByB.unreadCount, undefined);

    await a.patch(`/api/messages/${sent.id}`, { body: 'Fish are friends, not food' });
    assert.equal((await bSocket.next('message.updated')).message.body, 'Fish are friends, not food');

    await b.post(`/api/conversations/${id}/read`, { messageId: sent.id });
    const receipt = await aPhone.next('conversation.read');
    assert.equal(receipt.userId, b.user.id);
    assert.equal(receipt.lastReadMessageId, sent.id);
    assert.ok(receipt.lastReadAt);
    assert.equal(receipt.unreadCount, undefined, 'the other person’s unread count is private');
    const own = await bSocket.next('conversation.read');
    assert.equal(own.unreadCount, 0);

    await a.delete(`/api/messages/${sent.id}`);
    const deleted = await bSocket.next('message.deleted');
    assert.equal(deleted.message.body, '');
    assert.ok(deleted.message.deletedAt);

    aPhone.close();
    aLaptop.close();
    bSocket.close();
  });

  test('outsiders receive nothing', async () => {
    const [a, b] = await users();
    const [outsider] = await users();
    await makeFriends(a, b);
    const id = await openChat(a, b);
    const spy = await connect(app, outsider);
    await a.post(`/api/conversations/${id}/messages`, { body: 'private' });
    await expectNoEvent(spy, 'message.created');
    spy.close();
  });

  test('profile changes reach friends', async () => {
    const [a, b] = await users();
    await makeFriends(a, b);
    const bSocket = await connect(app, b);
    await a.patch('/api/me', { displayName: 'Captain A' });
    assert.equal((await bSocket.next('user.updated')).user.displayName, 'Captain A');
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#123456' } }).png().toBuffer();
    await a.put('/api/me/avatar', png, { 'content-type': 'image/png' });
    assert.match((await bSocket.next('user.updated')).user.avatarUrl ?? '', /^\/avatars\//);
    bSocket.close();
  });

  test('signing out closes that device’s live connection', async () => {
    const [a] = await users();
    const socket = await connect(app, a);
    await a.post('/api/auth/logout');
    assert.equal(await socket.closed, 4001);
  });

  test('application-level ping gets a pong', async () => {
    const [a] = await users();
    const socket = await connect(app, a);
    socket.ws.send(JSON.stringify({ type: 'ping' }));
    await socket.next('pong');
    socket.close();
  });
});
