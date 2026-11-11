import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { makeFriends, signup, startTestApp, type Client, type TestApp } from './helpers.ts';

describe('search and friend requests', () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp();
  });
  after(() => app.close());

  test('search finds people by username, best matches first', async () => {
    const me = await signup(app, 'searcher');
    for (const name of ['coral_reef', 'Coral', 'my.coral', 'kelp']) await signup(app, name);
    const res = await me.get('/api/users/search?q=CORAL');
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.results.map((r: { username: string }) => r.username),
      ['Coral', 'coral_reef', 'my.coral'],
    );
    const at = await me.get('/api/users/search?q=%40kelp');
    assert.deepEqual(at.body.results.map((r: { username: string }) => r.username), ['kelp']);
    assert.deepEqual((await me.get('/api/users/search?q=')).body.results, []);
  });

  test('search never returns yourself', async () => {
    const me = await signup(app, 'narcissus');
    const res = await me.get('/api/users/search?q=narcissus');
    assert.deepEqual(res.body.results, []);
  });

  test('search treats wildcard characters literally', async () => {
    const me = await signup(app, 'wild_one');
    await signup(app, 'a_b');
    await signup(app, 'axb');
    const res = await me.get('/api/users/search?q=a_');
    assert.deepEqual(res.body.results.map((r: { username: string }) => r.username), ['a_b']);
    const percent = await me.get(`/api/users/search?q=${encodeURIComponent('%')}`);
    assert.deepEqual(percent.body.results, []);
    const injection = await me.get(`/api/users/search?q=${encodeURIComponent("' OR 1=1 --")}`);
    assert.equal(injection.status, 200);
    assert.deepEqual(injection.body.results, []);
  });

  test('a request can be sent, seen by both people, and accepted', async () => {
    const anemone = await signup(app, 'anemone');
    const urchin = await signup(app, 'urchin');

    const sent = await anemone.post('/api/friend-requests', { userId: urchin.user.id });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.status, 'pending');
    assert.equal(sent.body.request.direction, 'outgoing');
    assert.equal(sent.body.request.user.username, 'urchin');

    const mine = (await anemone.get('/api/friend-requests')).body;
    const theirs = (await urchin.get('/api/friend-requests')).body;
    assert.equal(mine.outgoing.length, 1);
    assert.equal(mine.incoming.length, 0);
    assert.equal(theirs.incoming.length, 1);
    assert.equal(theirs.incoming[0].user.username, 'anemone');

    // Search reflects the relationship from each side.
    const seenByAnemone = (await anemone.get('/api/users/search?q=urchin')).body.results[0];
    assert.equal(seenByAnemone.relationship, 'outgoing');
    assert.equal(seenByAnemone.requestId, sent.body.request.id);
    assert.equal((await urchin.get('/api/users/search?q=anemone')).body.results[0].relationship, 'incoming');

    // Sending again is harmless.
    const again = await anemone.post('/api/friend-requests', { userId: urchin.user.id });
    assert.equal(again.status, 200);
    assert.equal(again.body.request.id, sent.body.request.id);

    const accepted = await urchin.post(`/api/friend-requests/${sent.body.request.id}/accept`);
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.friend.username, 'anemone');

    assert.deepEqual((await anemone.get('/api/friends')).body.friends.map((f: { username: string }) => f.username), ['urchin']);
    assert.deepEqual((await urchin.get('/api/friends')).body.friends.map((f: { username: string }) => f.username), ['anemone']);
    assert.equal((await anemone.get('/api/friend-requests')).body.outgoing.length, 0);
    assert.equal((await anemone.get('/api/users/search?q=urchin')).body.results[0].relationship, 'friend');

    const duplicate = await anemone.post('/api/friend-requests', { userId: urchin.user.id });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.code, 'already_friends');
  });

  test('two people asking each other become friends straight away', async () => {
    const a = await signup(app, 'mutual_a');
    const b = await signup(app, 'mutual_b');
    await a.post('/api/friend-requests', { userId: b.user.id });
    const res = await b.post('/api/friend-requests', { userId: a.user.id });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'accepted');
    assert.equal(res.body.friend.username, 'mutual_a');
    assert.equal((await a.get('/api/friends')).body.friends.length, 1);
    assert.equal((await a.get('/api/friend-requests')).body.outgoing.length, 0);
  });

  test('requests can be declined by the recipient or cancelled by the sender', async () => {
    const sender = await signup(app, 'shy_sender');
    const recipient = await signup(app, 'busy_recipient');

    const first = (await sender.post('/api/friend-requests', { userId: recipient.user.id })).body.request.id;
    assert.equal((await sender.post(`/api/friend-requests/${first}/accept`)).status, 404, 'sender cannot accept');
    assert.equal((await sender.post(`/api/friend-requests/${first}/decline`)).status, 404, 'sender cannot decline');
    assert.equal((await recipient.delete(`/api/friend-requests/${first}`)).status, 404, 'recipient cannot cancel');
    assert.equal((await recipient.post(`/api/friend-requests/${first}/decline`)).status, 204);
    assert.equal((await sender.get('/api/friend-requests')).body.outgoing.length, 0);
    assert.equal((await recipient.get('/api/friends')).body.friends.length, 0);

    const second = (await sender.post('/api/friend-requests', { userId: recipient.user.id })).body.request.id;
    assert.equal((await sender.delete(`/api/friend-requests/${second}`)).status, 204);
    assert.equal((await recipient.get('/api/friend-requests')).body.incoming.length, 0);
    assert.equal((await recipient.post(`/api/friend-requests/${second}/accept`)).status, 404);
  });

  test('strangers cannot touch other people’s requests', async () => {
    const a = await signup(app, 'req_a');
    const b = await signup(app, 'req_b');
    const stranger = await signup(app, 'req_stranger');
    const id = (await a.post('/api/friend-requests', { userId: b.user.id })).body.request.id;
    assert.equal((await stranger.post(`/api/friend-requests/${id}/accept`)).status, 404);
    assert.equal((await stranger.delete(`/api/friend-requests/${id}`)).status, 404);
  });

  test('invalid requests are refused', async () => {
    const me: Client = await signup(app, 'loner');
    assert.equal((await me.post('/api/friend-requests', { userId: me.user.id })).status, 400);
    assert.equal((await me.post('/api/friend-requests', { userId: 999_999 })).status, 404);
    assert.equal((await me.post('/api/friend-requests', { userId: 'abc' })).status, 400);
    assert.equal((await me.post('/api/friend-requests', {})).status, 400);
  });

  test('friends can be removed by either person', async () => {
    const a = await signup(app, 'ex_a');
    const b = await signup(app, 'ex_b');
    await makeFriends(a, b);
    assert.equal((await b.delete(`/api/friends/${a.user.id}`)).status, 204);
    assert.equal((await a.get('/api/friends')).body.friends.length, 0);
    assert.equal((await b.delete(`/api/friends/${a.user.id}`)).status, 404);
  });
});
