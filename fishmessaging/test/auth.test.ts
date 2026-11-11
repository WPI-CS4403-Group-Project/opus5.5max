import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client, PASSWORD, signup, startTestApp, type TestApp } from './helpers.ts';

describe('accounts and sessions', () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp();
  });
  after(() => app.close());

  test('creating an account signs you in', async () => {
    const client = new Client(app.baseUrl);
    const res = await client.post('/api/auth/signup', { username: 'Marlin', password: PASSWORD, displayName: '  Marlin the Clownfish ' });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.username, 'Marlin');
    assert.equal(res.body.user.displayName, 'Marlin the Clownfish');
    assert.equal(res.body.user.avatarUrl, null);

    const cookie = res.headers.get('set-cookie')!;
    assert.match(cookie, /^fm_session=[\w-]{40,};/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);

    const session = await client.get('/api/session');
    assert.equal(session.status, 200);
    assert.equal(session.body.user.username, 'Marlin');
  });

  test('display name defaults to the username', async () => {
    const client = await signup(app, 'dory');
    assert.equal(client.user.displayName, 'dory');
  });

  test('usernames are unique regardless of case', async () => {
    await signup(app, 'Bruce');
    const res = await new Client(app.baseUrl).post('/api/auth/signup', { username: 'bRUCE', password: PASSWORD });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'username_taken');
    assert.ok(res.body.error.fields.username);
  });

  test('reserved names cannot be registered', async () => {
    for (const username of ['admin', 'Support', 'fish_messaging', 'FishMessagingTeam']) {
      const res = await new Client(app.baseUrl).post('/api/auth/signup', { username, password: PASSWORD });
      assert.equal(res.status, 409, username);
    }
  });

  test('rejects invalid usernames with a field error', async () => {
    for (const username of ['ab', 'a'.repeat(21), 'has space', '.dot', 'dot.', 'two..dots', 'emoji🐟', 'semi;colon']) {
      const res = await new Client(app.baseUrl).post('/api/auth/signup', { username, password: PASSWORD });
      assert.equal(res.status, 400, username);
      assert.equal(res.body.error.code, 'invalid_input');
      assert.ok(res.body.error.fields.username, username);
    }
  });

  test('rejects weak passwords', async () => {
    const cases = [
      { username: 'gill1', password: 'short' },
      { username: 'gill2', password: 'password123' },
      { username: 'reefshark', password: 'ReefShark' },
      { username: 'gill4', password: 'aaaaaaaaaaaa' },
      { username: 'gill5', password: 'x'.repeat(129) },
      { username: 'GillGill', password: 'gillgill' },
    ];
    for (const { username, password } of cases) {
      const res = await new Client(app.baseUrl).post('/api/auth/signup', { username, password });
      assert.equal(res.status, 400, `${username}/${password}`);
      assert.ok(res.body.error.fields.password, `${username}/${password}`);
    }
  });

  test('rejects display names with invisible or control characters', async () => {
    const res = await new Client(app.baseUrl).post('/api/auth/signup', { username: 'sneaky', password: PASSWORD, displayName: 'Ad‮min' });
    assert.equal(res.status, 400);
    assert.ok(res.body.error.fields.displayName);
  });

  test('stores only a salted scrypt hash of the password', async () => {
    const client = await signup(app, 'Crush');
    const row = app.ctx.db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', client.user.id)!;
    assert.match(row.password_hash, /^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$/);
    assert.ok(!row.password_hash.includes(PASSWORD));
  });

  test('stores only a hash of the session token', async () => {
    const client = await signup(app, 'Squirt');
    const token = client.cookie!.split('=')[1]!;
    const stored = app.ctx.db.all<{ id: string }>('SELECT id FROM sessions WHERE user_id = ?', client.user.id);
    assert.equal(stored.length, 1);
    assert.notEqual(stored[0]!.id, token);
    assert.match(stored[0]!.id, /^[0-9a-f]{64}$/);
  });

  test('sign in with the right password, case-insensitive username', async () => {
    await signup(app, 'Gill');
    const client = new Client(app.baseUrl);
    const res = await client.post('/api/auth/login', { username: 'gill', password: PASSWORD });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.username, 'Gill');
    assert.equal((await client.get('/api/session')).body.user.username, 'Gill');
  });

  test('wrong password and unknown user give the same answer', async () => {
    await signup(app, 'Peach');
    const wrong = await new Client(app.baseUrl).post('/api/auth/login', { username: 'Peach', password: 'not-the-password' });
    const unknown = await new Client(app.baseUrl).post('/api/auth/login', { username: 'nobody_here', password: PASSWORD });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.error.code, 'invalid_credentials');
    assert.deepEqual(wrong.body, unknown.body);
  });

  test('signing out ends the session for good', async () => {
    const client = await signup(app, 'Bloat');
    const stolenCookie = client.cookie;
    const res = await client.post('/api/auth/logout');
    assert.equal(res.status, 204);
    assert.equal(client.cookie, null);
    assert.equal((await client.get('/api/session')).body.user, null);

    const replay = new Client(app.baseUrl);
    replay.cookie = stolenCookie;
    assert.equal((await replay.get('/api/session')).body.user, null);
    assert.equal((await replay.get('/api/friends')).status, 401);
  });

  test('protected endpoints require a session', async () => {
    const anonymous = new Client(app.baseUrl);
    for (const path of ['/api/friends', '/api/friend-requests', '/api/conversations', '/api/users/search?q=a']) {
      const res = await anonymous.get(path);
      assert.equal(res.status, 401, path);
      assert.equal(res.body.error.code, 'unauthorized');
    }
  });
});
