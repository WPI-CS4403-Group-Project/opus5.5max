import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import sharp from 'sharp';
import { AVATAR_MAX_BYTES } from '../src/shared/rules.ts';
import { Client, PASSWORD, signup, startTestApp, type TestApp } from './helpers.ts';

/** A JPEG with EXIF metadata (including a fake GPS-style comment) to prove it gets stripped. */
async function photo(width = 800, height = 600): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 20, g: 160, b: 200 } } })
    .jpeg()
    .withExif({ IFD0: { ImageDescription: 'secret-location-51.5N', Copyright: 'tester' } })
    .toBuffer();
}

describe('profiles and profile pictures', () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp();
  });
  after(() => app.close());

  test('display names can be changed and are validated', async () => {
    const me = await signup(app, 'flounder');
    const res = await me.patch('/api/me', { displayName: '  Flo 🐠 ' });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.displayName, 'Flo 🐠');
    assert.equal((await me.patch('/api/me', { displayName: '   ' })).status, 400);
    assert.equal((await me.patch('/api/me', { displayName: 'x'.repeat(41) })).status, 400);
    assert.equal((await me.patch('/api/me', { displayName: 'tab\tname' })).status, 400);
  });

  test('uploading a photo stores a clean, square WebP', async () => {
    const me = await signup(app, 'pearl');
    const res = await me.put('/api/me/avatar', await photo(), { 'content-type': 'image/jpeg' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const url: string = res.body.user.avatarUrl;
    assert.match(url, /^\/avatars\/\d+-[0-9a-f]{24}\.webp$/);

    const image = await fetch(app.baseUrl + url);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/webp');
    assert.match(image.headers.get('cache-control')!, /immutable/);
    const bytes = Buffer.from(await image.arrayBuffer());
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 384);
    assert.equal(meta.height, 384);
    assert.equal(meta.exif, undefined, 'EXIF metadata must be stripped');
    assert.ok(!bytes.includes('secret-location'), 'no metadata text survives');

    assert.equal((await me.get('/api/session')).body.user.avatarUrl, url);
  });

  test('replacing or removing a photo deletes the old file', async () => {
    const me = await signup(app, 'sheldon');
    const first: string = (await me.put('/api/me/avatar', await photo(), { 'content-type': 'image/jpeg' })).body.user.avatarUrl;
    const png = await sharp({ create: { width: 300, height: 500, channels: 4, background: '#ff7a59' } }).png().toBuffer();
    const second: string = (await me.put('/api/me/avatar', png, { 'content-type': 'image/png' })).body.user.avatarUrl;
    assert.notEqual(first, second);
    const avatarDir = app.ctx.avatars.dir;
    assert.equal(fs.existsSync(path.join(avatarDir, path.basename(first))), false);
    assert.equal(fs.existsSync(path.join(avatarDir, path.basename(second))), true);
    assert.equal((await fetch(app.baseUrl + first)).status, 404);

    const removed = await me.delete('/api/me/avatar');
    assert.equal(removed.status, 200);
    assert.equal(removed.body.user.avatarUrl, null);
    assert.equal(fs.existsSync(path.join(avatarDir, path.basename(second))), false);
  });

  test('rejects files that are not images, wrong types and huge uploads', async () => {
    const me = await signup(app, 'tad');
    const fake = await me.put('/api/me/avatar', Buffer.from('<script>alert(1)</script>'), { 'content-type': 'image/png' });
    assert.equal(fake.status, 415);
    assert.equal(fake.body.error.code, 'unsupported_image');

    const svg = await me.put('/api/me/avatar', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { 'content-type': 'image/svg+xml' });
    assert.equal(svg.status, 415);

    const empty = await me.put('/api/me/avatar', Buffer.alloc(0), { 'content-type': 'image/jpeg' });
    assert.equal(empty.status, 400);

    const huge = await me.put('/api/me/avatar', Buffer.alloc(AVATAR_MAX_BYTES + 1, 1), { 'content-type': 'image/jpeg' });
    assert.equal(huge.status, 413);
    assert.equal(huge.body.error.code, 'file_too_large');
    assert.equal((await me.get('/api/session')).body.user.avatarUrl, null);
  });

  test('avatar URLs cannot be used to read other files', async () => {
    for (const probe of ['/avatars/../fishmessaging.db', '/avatars/%2e%2e%2ffishmessaging.db', '/avatars/1-abc.webp', '/avatars/']) {
      const res = await fetch(app.baseUrl + probe);
      assert.equal(res.status, 404, probe);
    }
  });

  test('changing your password signs out your other devices', async () => {
    const laptop = await signup(app, 'nigel');
    const phone = new Client(app.baseUrl);
    await phone.post('/api/auth/login', { username: 'nigel', password: PASSWORD });
    assert.ok((await phone.get('/api/session')).body.user);

    const wrong = await laptop.post('/api/me/password', { currentPassword: 'nope-nope-nope', newPassword: 'pelican-harbour-7' });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.error.fields.currentPassword);
    const weak = await laptop.post('/api/me/password', { currentPassword: PASSWORD, newPassword: 'password1' });
    assert.equal(weak.status, 400);
    assert.ok(weak.body.error.fields.newPassword);

    assert.equal((await laptop.post('/api/me/password', { currentPassword: PASSWORD, newPassword: 'pelican-harbour-7' })).status, 204);
    assert.ok((await laptop.get('/api/session')).body.user, 'this device stays signed in');
    assert.equal((await phone.get('/api/session')).body.user, null, 'other devices are signed out');

    assert.equal((await new Client(app.baseUrl).post('/api/auth/login', { username: 'nigel', password: PASSWORD })).status, 401);
    assert.equal((await new Client(app.baseUrl).post('/api/auth/login', { username: 'nigel', password: 'pelican-harbour-7' })).status, 200);
  });
});
