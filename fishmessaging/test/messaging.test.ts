import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { MESSAGE_MAX } from '../src/shared/rules.ts';
import { makeFriends, openChat, signup, startTestApp, type Client, type TestApp } from './helpers.ts';

describe('messaging', () => {
  let app: TestApp;
  let counter = 0;
  before(async () => {
    app = await startTestApp();
  });
  after(() => app.close());

  async function pair(): Promise<[Client, Client, number]> {
    counter += 1;
    const a = await signup(app, `alice${counter}`);
    const b = await signup(app, `bob${counter}`);
    await makeFriends(a, b);
    return [a, b, await openChat(a, b)];
  }

  const send = (client: Client, conversationId: number, body: string, clientId?: string) =>
    client.post(`/api/conversations/${conversationId}/messages`, { body, ...(clientId ? { clientId } : {}) });

  test('only friends can start a conversation', async () => {
    const a = await signup(app, 'stranger_a');
    const b = await signup(app, 'stranger_b');
    const res = await a.post('/api/conversations', { userId: b.user.id });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'not_friends');
    assert.equal((await a.post('/api/conversations', { userId: a.user.id })).status, 400);
  });

  test('each pair of people has exactly one conversation', async () => {
    const [a, b, id] = await pair();
    assert.equal(await openChat(a, b), id);
    assert.equal(await openChat(b, a), id);
    const members = app.ctx.db.all('SELECT user_id FROM conversation_members WHERE conversation_id = ?', id);
    assert.equal(members.length, 2);
  });

  test('messages are delivered, saved and listed in order', async () => {
    const [a, b, id] = await pair();
    const first = await send(a, id, '  Just keep swimming  ');
    assert.equal(first.status, 201);
    assert.equal(first.body.message.body, 'Just keep swimming');
    assert.equal(first.body.message.senderId, a.user.id);
    await send(b, id, 'P. Sherman,\r\n42 Wallaby Way');

    const history = await b.get(`/api/conversations/${id}/messages`);
    assert.equal(history.status, 200);
    assert.deepEqual(history.body.messages.map((m: { body: string }) => m.body), ['Just keep swimming', 'P. Sherman,\n42 Wallaby Way']);
    assert.equal(history.body.hasMore, false);

    const list = (await b.get('/api/conversations')).body.conversations;
    assert.equal(list.length, 1);
    assert.equal(list[0].otherUser.username, a.user.username);
    assert.equal(list[0].lastMessage.body, 'P. Sherman,\n42 Wallaby Way');
    assert.equal(list[0].isFriend, true);
  });

  test('empty and oversized messages are rejected', async () => {
    const [a, , id] = await pair();
    assert.equal((await send(a, id, '   \n  ')).status, 400);
    const tooLong = await send(a, id, 'x'.repeat(MESSAGE_MAX + 1));
    assert.equal(tooLong.status, 400);
    assert.ok(tooLong.body.error.fields.body);
    assert.equal((await send(a, id, 'x'.repeat(MESSAGE_MAX))).status, 201);
  });

  test('retrying with the same client id never creates a duplicate', async () => {
    const [a, , id] = await pair();
    const first = await send(a, id, 'hello once', 'c0ffee-0001-retry');
    const retry = await send(a, id, 'hello once', 'c0ffee-0001-retry');
    assert.equal(first.status, 201);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.message.id, first.body.message.id);
    assert.equal((await a.get(`/api/conversations/${id}/messages`)).body.messages.length, 1);
    assert.equal((await send(a, id, 'bad id', 'no')).status, 400);
  });

  test('history is paginated with a cursor', async () => {
    const [a, b, id] = await pair();
    for (let i = 1; i <= 120; i += 1) {
      const res = await send(i % 2 ? a : b, id, `message ${i}`);
      assert.equal(res.status, 201);
    }
    const page1 = (await a.get(`/api/conversations/${id}/messages`)).body;
    assert.equal(page1.messages.length, 50);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.messages.at(-1).body, 'message 120');
    assert.equal(page1.messages[0].body, 'message 71');

    const page2 = (await a.get(`/api/conversations/${id}/messages?before=${page1.messages[0].id}`)).body;
    assert.equal(page2.messages.length, 50);
    assert.equal(page2.messages[0].body, 'message 21');

    const page3 = (await a.get(`/api/conversations/${id}/messages?before=${page2.messages[0].id}&limit=100`)).body;
    assert.equal(page3.messages.length, 20);
    assert.equal(page3.hasMore, false);
    assert.equal(page3.messages[0].body, 'message 1');
  });

  test('people outside a conversation cannot see or post to it', async () => {
    const [, , id] = await pair();
    const outsider = await signup(app, 'outsider');
    assert.equal((await outsider.get(`/api/conversations/${id}`)).status, 404);
    assert.equal((await outsider.get(`/api/conversations/${id}/messages`)).status, 404);
    assert.equal((await send(outsider, id, 'let me in')).status, 404);
  });

  test('senders can edit their messages; others cannot', async () => {
    const [a, b, id] = await pair();
    const original = (await send(a, id, 'See you at the drop-off')).body.message;
    const edited = await a.patch(`/api/messages/${original.id}`, { body: 'See you at the drop-off at 5!' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.message.body, 'See you at the drop-off at 5!');
    assert.ok(edited.body.message.editedAt >= original.createdAt);

    const seenByB = (await b.get(`/api/conversations/${id}/messages`)).body.messages[0];
    assert.equal(seenByB.body, 'See you at the drop-off at 5!');
    assert.ok(seenByB.editedAt);

    const forbidden = await b.patch(`/api/messages/${original.id}`, { body: 'hijacked' });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error.code, 'not_your_message');
    assert.equal((await a.patch(`/api/messages/${original.id}`, { body: '' })).status, 400);

    const outsider = await signup(app, 'edit_outsider');
    assert.equal((await outsider.patch(`/api/messages/${original.id}`, { body: 'x' })).status, 404);
  });

  test('senders can delete their messages for everyone', async () => {
    const [a, b, id] = await pair();
    const message = (await send(a, id, 'oops, wrong chat')).body.message;
    assert.equal((await b.delete(`/api/messages/${message.id}`)).status, 403);

    const deleted = await a.delete(`/api/messages/${message.id}`);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.message.body, '');
    assert.ok(deleted.body.message.deletedAt);

    const seenByB = (await b.get(`/api/conversations/${id}/messages`)).body.messages[0];
    assert.equal(seenByB.body, '');
    assert.ok(seenByB.deletedAt);
    const stored = app.ctx.db.get<{ body: string }>('SELECT body FROM messages WHERE id = ?', message.id)!;
    assert.equal(stored.body, '', 'the text is erased from the database');

    assert.equal((await a.patch(`/api/messages/${message.id}`, { body: 'undo' })).status, 409);
    assert.equal((await a.delete(`/api/messages/${message.id}`)).status, 200, 'deleting twice is harmless');
  });

  test('read receipts: the sender sees when their latest message was read', async () => {
    const [a, b, id] = await pair();
    const m1 = (await send(a, id, 'are you there?')).body.message;
    const m2 = (await send(a, id, 'hello??')).body.message;

    let bView = (await b.get(`/api/conversations/${id}`)).body.conversation;
    assert.equal(bView.unreadCount, 2);
    let aView = (await a.get(`/api/conversations/${id}`)).body.conversation;
    assert.equal(aView.otherLastReadMessageId, 0);
    assert.equal(aView.otherLastReadAt, null);
    assert.equal(aView.unreadCount, 0, 'your own messages are never unread');

    const partial = await b.post(`/api/conversations/${id}/read`, { messageId: m1.id });
    assert.equal(partial.status, 200);
    assert.equal(partial.body.unreadCount, 1);

    const read = await b.post(`/api/conversations/${id}/read`, { messageId: m2.id });
    assert.equal(read.body.lastReadMessageId, m2.id);
    assert.equal(read.body.unreadCount, 0);

    aView = (await a.get(`/api/conversations/${id}`)).body.conversation;
    assert.equal(aView.otherLastReadMessageId, m2.id);
    assert.ok(aView.otherLastReadAt >= m2.createdAt);

    // The read position never moves backwards.
    const back = await b.post(`/api/conversations/${id}/read`, { messageId: m1.id });
    assert.equal(back.body.lastReadMessageId, m2.id);
    bView = (await b.get(`/api/conversations/${id}`)).body.conversation;
    assert.equal(bView.myLastReadMessageId, m2.id);
  });

  test('replying counts as reading', async () => {
    const [a, b, id] = await pair();
    const question = (await send(a, id, 'lunch?')).body.message;
    await send(b, id, 'yes!');
    const aView = (await a.get(`/api/conversations/${id}`)).body.conversation;
    assert.ok(aView.otherLastReadMessageId > question.id);
    assert.ok(aView.otherLastReadAt);
    assert.equal(aView.unreadCount, 1);
  });

  test('read markers must point into the conversation', async () => {
    const [a, , id] = await pair();
    const [, , otherId] = await pair();
    const elsewhere = app.ctx.db.get<{ id: number }>('SELECT MAX(id) AS id FROM messages')!;
    await send(a, id, 'hi');
    const res = await a.post(`/api/conversations/${id}/read`, { messageId: elsewhere.id ?? 999_999 });
    assert.equal(res.status, 400);
    assert.notEqual(id, otherId);
  });

  test('deleted messages stop counting as unread', async () => {
    const [a, b, id] = await pair();
    const message = (await send(a, id, 'regret')).body.message;
    assert.equal((await b.get(`/api/conversations/${id}`)).body.conversation.unreadCount, 1);
    await a.delete(`/api/messages/${message.id}`);
    assert.equal((await b.get(`/api/conversations/${id}`)).body.conversation.unreadCount, 0);
  });

  test('history survives unfriending, but new messages need a friendship', async () => {
    const [a, b, id] = await pair();
    const mine = (await send(a, id, 'remember this')).body.message;
    await b.delete(`/api/friends/${a.user.id}`);

    const history = await a.get(`/api/conversations/${id}/messages`);
    assert.equal(history.status, 200);
    assert.equal(history.body.messages[0].body, 'remember this');
    assert.equal((await a.get(`/api/conversations/${id}`)).body.conversation.isFriend, false);

    const blocked = await send(a, id, 'hello?');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'not_friends');
    assert.equal((await a.patch(`/api/messages/${mine.id}`, { body: 'changed' })).status, 403);
    assert.equal((await a.delete(`/api/messages/${mine.id}`)).status, 200, 'you can always delete your own words');

    // Becoming friends again re-opens the same conversation.
    await makeFriends(a, b);
    assert.equal(await openChat(a, b), id);
    assert.equal((await send(a, id, 'we’re back')).status, 201);
  });
});
