import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client, ORIGIN, PASSWORD, signup, startTestApp, type TestApp } from './helpers.ts';

describe('security', () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp();
  });
  after(() => app.close());

  test('state-changing requests without the CSRF header are refused', async () => {
    const me = await signup(app, 'csrf_target');
    const res = await fetch(`${app.baseUrl}/api/me`, {
      method: 'PATCH',
      headers: { cookie: me.cookie!, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'pwned' }),
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'csrf_failed');
  });

  test('requests from other websites are refused', async () => {
    const me = await signup(app, 'origin_target');
    const res = await me.request('PATCH', '/api/me', { displayName: 'pwned' }, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'bad_origin');
    assert.equal((await me.get('/api/session')).body.user.displayName, 'origin_target');
  });

  test('form-encoded bodies are refused (JSON only)', async () => {
    const me = await signup(app, 'form_target');
    const res = await me.request('POST', '/api/friend-requests', undefined, { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(res.status, 415);
  });

  test('malformed and oversized JSON is handled cleanly', async () => {
    const me = await signup(app, 'json_target');
    const malformed = await fetch(`${app.baseUrl}/api/me`, {
      method: 'PATCH',
      headers: { cookie: me.cookie!, origin: ORIGIN, 'x-fm-csrf': '1', 'content-type': 'application/json' },
      body: '{"displayName":',
    });
    assert.equal(malformed.status, 400);
    assert.equal(((await malformed.json()) as { error: { code: string } }).error.code, 'invalid_json');

    const big = await me.patch('/api/me', { displayName: 'x'.repeat(40 * 1024) });
    assert.equal(big.status, 413);
  });

  test('security headers are set on every response', async () => {
    for (const path of ['/api/session', '/healthz', '/']) {
      const res = await fetch(app.baseUrl + path);
      const csp = res.headers.get('content-security-policy') ?? '';
      assert.match(csp, /default-src 'self'/, path);
      assert.match(csp, /frame-ancestors 'none'/, path);
      assert.match(csp, /object-src 'none'/, path);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(res.headers.get('x-frame-options'), 'DENY', path);
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer', path);
    }
  });

  test('API responses are never cached', async () => {
    const res = await fetch(`${app.baseUrl}/api/session`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('unknown API routes and methods return JSON errors', async () => {
    const me = await signup(app, 'explorer');
    const missing = await me.get('/api/nope');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'not_found');
    const method = await me.request('PUT', '/api/friends');
    assert.equal(method.status, 405);
  });

  test('static file paths cannot escape the web root', async () => {
    const probes = [
      '/..%2f..%2fpackage.json',
      '/%2e%2e/%2e%2e/package.json',
      '/.env',
      '/.git/config',
      '/assets/..%2f..%2f..%2fpackage.json',
      '/assets/%2e%2e%5c%2e%2e%5cpackage.json',
      '/fishmessaging.db',
    ];
    for (const probe of probes) {
      const res = await fetch(app.baseUrl + probe);
      assert.equal(res.status, 404, probe);
      assert.ok(!(await res.text()).includes('"name": "fishmessaging"'), probe);
    }
  });

  test('the web app and its assets are served, with app routes falling back to it', async () => {
    const shell = await fetch(`${app.baseUrl}/chat/123`);
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /<div id="root">/);
    assert.equal(shell.headers.get('cache-control'), 'no-cache');
    const asset = await fetch(`${app.baseUrl}/assets/app-TEST.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
    assert.equal((await fetch(`${app.baseUrl}/assets/missing.js`)).status, 404);
  });
});

describe('rate limiting', () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp({ rateLimitEnabled: true });
  });
  after(() => app.close());

  test('repeated failed sign-ins are slowed down', async () => {
    await signup(app, 'target_user');
    const attacker = new Client(app.baseUrl);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      statuses.push((await attacker.post('/api/auth/login', { username: 'target_user', password: `guess-${i}-xyz` })).status);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
    const limited = await attacker.post('/api/auth/login', { username: 'target_user', password: PASSWORD });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, 'rate_limited');
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
  });

  test('message bursts are limited', async () => {
    const a = await signup(app, 'spammer');
    const b = await signup(app, 'spam_victim');
    const request = await a.post('/api/friend-requests', { userId: b.user.id });
    await b.post(`/api/friend-requests/${request.body.request.id}/accept`);
    const id = (await a.post('/api/conversations', { userId: b.user.id })).body.conversation.id;
    const statuses: number[] = [];
    for (let i = 0; i < 22; i += 1) statuses.push((await a.post(`/api/conversations/${id}/messages`, { body: `spam ${i}` })).status);
    assert.equal(statuses.filter((s) => s === 201).length, 20);
    assert.equal(statuses.at(-1), 429);
  });
});
