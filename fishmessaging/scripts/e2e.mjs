// End-to-end check in a real browser: two people sign up, become friends, chat, edit,
// delete, see read receipts and change a profile photo.
//
//   npm run build && npm run test:e2e
//
// Uses Playwright's Chromium (install once with `npx playwright install chromium`), or set
// CHROME_PATH to an installed Chrome. Pass --screenshots <dir> to save screenshots, and
// --headed to watch it run.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const screenshotDir = args.includes('--screenshots') ? path.resolve(args[args.indexOf('--screenshots') + 1]) : null;
const headed = args.includes('--headed');
const TIMEOUT = 10_000;

if (!fs.existsSync(path.join(root, 'dist/server/index.js')) || !fs.existsSync(path.join(root, 'dist/client/index.html'))) {
  console.error('Build the app first: npm run build');
  process.exit(1);
}

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

let step = 0;
function check(condition, message) {
  if (!condition) throw new Error(`Check failed: ${message}`);
  step += 1;
  console.log(`  ✓ ${message}`);
}

async function shot(page, name) {
  if (!screenshotDir) return;
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.waitForTimeout(450); // let entrance animations settle
  await page.screenshot({ path: path.join(screenshotDir, `${name}.png`) });
}

const port = await freePort();
const baseUrl = `http://localhost:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishmessaging-e2e-'));
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/server/index.js'], {
  cwd: root,
  env: { ...process.env, NODE_ENV: 'production', PORT: String(port), HOST: '127.0.0.1', APP_URL: baseUrl, DATA_DIR: dataDir, LOG_LEVEL: 'warn' },
  stdio: ['ignore', 'inherit', 'inherit'],
});

async function waitForServer() {
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${baseUrl}/healthz`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Server did not start');
}

const browser = await chromium.launch({ headless: !headed, executablePath: process.env.CHROME_PATH || undefined });
const consoleErrors = [];

async function newPerson(name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT);
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`[${name}] ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`[${name}] ${error.message}`));
  return { context, page };
}

async function signUp(page, username, displayName, password) {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Display name').fill(displayName);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('tab', { name: /Chats/ }).waitFor();
}

const bubble = (page, text) => page.locator('.bubble', { hasText: text });

try {
  await waitForServer();
  console.log(`FishMessaging e2e against ${baseUrl}`);
  const alice = await newPerson('alice');
  const bob = await newPerson('bob');

  // Accounts
  await alice.page.goto(baseUrl);
  await alice.page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await shot(alice.page, '01-sign-in');
  await alice.page.getByRole('button', { name: 'Create an account' }).click();
  await alice.page.getByLabel('Username').fill('ab');
  await alice.page.getByLabel('Password', { exact: true }).fill('password');
  await alice.page.getByRole('button', { name: 'Create account' }).click();
  check(await alice.page.getByText('Usernames need at least 3 characters.').isVisible(), 'sign-up form validates input before submitting');

  await signUp(alice.page, 'alice', 'Alice Waters', 'reef-walk-2026');
  check(await alice.page.getByRole('heading', { name: 'Welcome, Alice Waters' }).isVisible(), 'Alice created an account and is signed in');
  await signUp(bob.page, 'bob', 'Bob Marlin', 'kelp-forest-77');
  check(await bob.page.getByRole('tab', { name: /Chats/ }).isVisible(), 'Bob created an account and is signed in');

  // Search and friend request
  await alice.page.getByRole('tab', { name: /Friends/ }).click();
  await alice.page.getByLabel('Search people by username').fill('bo');
  const bobResult = alice.page.locator('.person-row', { hasText: '@bob' });
  await bobResult.waitFor();
  check(true, 'Alice found Bob by searching his username');
  await shot(alice.page, '02-search');
  await bobResult.getByRole('button', { name: 'Add friend' }).click();
  await bobResult.getByRole('button', { name: 'Cancel request' }).waitFor();
  check(true, 'Alice sent Bob a friend request');

  await bob.page.getByText('Alice Waters sent you a friend request.').waitFor();
  check(true, 'Bob was notified instantly');
  await bob.page.getByRole('tab', { name: /Friends/ }).click();
  await bob.page.locator('.person-row', { hasText: '@alice' }).getByRole('button', { name: 'Accept' }).click();
  await alice.page.getByText('Bob Marlin accepted your friend request.').waitFor();
  check(true, 'Bob accepted and Alice was notified');

  // Messaging
  await alice.page.getByLabel('Search people by username').fill('');
  await alice.page.locator('.person-row', { hasText: '@bob' }).getByRole('button', { name: 'Message' }).click();
  const aliceInput = alice.page.getByLabel('Message Bob Marlin');
  await aliceInput.fill('Hey Bob! Found a great taco place by the pier');
  await aliceInput.press('Enter');
  await aliceInput.fill('Want to grab lunch tomorrow?');
  await aliceInput.press('Enter');
  await aliceInput.fill('Thinking noon 🌮');
  await aliceInput.press('Enter');
  await bubble(alice.page, 'Thinking noon').waitFor();
  check((await alice.page.locator('.receipt').innerText()).includes('Sent'), 'Alice sees "Sent" under her latest message');

  await bob.page.getByRole('tab', { name: /Chats/ }).click();
  const row = bob.page.locator('.conversation-row', { hasText: 'Alice Waters' });
  await row.waitFor();
  check((await row.locator('.count').innerText()) === '3', 'Bob sees 3 unread messages from Alice');
  await row.click();
  await bubble(bob.page, 'Thinking noon').waitFor();
  check(true, 'Bob opened the chat and sees the messages');

  await alice.page.locator('.receipt.is-read').waitFor();
  check((await alice.page.locator('.receipt').innerText()).includes('Read'), 'Alice sees that Bob read her latest message');

  const bobInput = bob.page.getByLabel('Message Alice Waters');
  await bobInput.fill('Yes! Noon works. Meet you there?');
  await bobInput.press('Enter');
  await bubble(alice.page, 'Noon works').waitFor();
  check(true, 'Bob’s reply arrived for Alice in real time');

  // Edit
  const lunchRow = alice.page.locator('.msg-row', { hasText: 'Thinking noon' });
  await lunchRow.hover();
  await lunchRow.getByRole('button', { name: 'Edit message' }).click();
  await alice.page.getByText('Editing message').waitFor();
  const editInput = alice.page.getByLabel('Edit your message');
  await alice.page.waitForFunction(() => document.querySelector('#composer-input')?.value === 'Thinking noon 🌮', null, { timeout: TIMEOUT });
  check(true, 'editing puts the original text back in the message box');
  await editInput.fill('Thinking 12:30 instead 🌮');
  await editInput.press('Enter');
  await bubble(alice.page, 'Thinking 12:30 instead').locator('.edited-tag').waitFor();
  await bubble(bob.page, 'Thinking 12:30 instead').locator('.edited-tag').waitFor();
  check(true, 'Alice edited a message and Bob saw the change, marked "Edited"');

  // Delete
  const deleteRow = alice.page.locator('.msg-row', { hasText: 'Want to grab lunch tomorrow?' });
  await deleteRow.hover();
  await deleteRow.getByRole('button', { name: 'Delete message' }).click();
  await alice.page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await bob.page.locator('.bubble-deleted').waitFor();
  check(!(await bob.page.getByText('Want to grab lunch tomorrow?').count()), 'Alice deleted a message for both of them');
  await shot(bob.page, '03-chat-bob');

  // Profile photo
  const photo = await sharp({
    create: { width: 900, height: 700, channels: 3, background: '#f4b860' },
  })
    .composite([{ input: Buffer.from('<svg width="900" height="700"><circle cx="450" cy="300" r="190" fill="#c7643f"/><rect x="230" y="470" width="440" height="260" rx="200" fill="#0b7a75"/></svg>') }])
    .jpeg()
    .toBuffer();
  const photoPath = path.join(dataDir, 'photo.jpg');
  fs.writeFileSync(photoPath, photo);
  await alice.page.getByRole('button', { name: 'Your profile and settings' }).click();
  const chooser = alice.page.waitForEvent('filechooser');
  await alice.page.getByRole('button', { name: 'Add a photo' }).click();
  await (await chooser).setFiles(photoPath);
  await alice.page.getByRole('heading', { name: 'Position your photo' }).waitFor();
  await alice.page.locator('.cropper.is-ready').waitFor();
  await shot(alice.page, '04-crop-photo');
  await alice.page.getByRole('button', { name: 'Save photo' }).click();
  await alice.page.getByText('Profile photo updated.').waitFor();
  check(true, 'Alice uploaded and cropped a profile photo');
  await bob.page.locator('.chat-header .avatar img[src^="/avatars/"]').waitFor();
  check(true, 'Bob sees Alice’s new photo without refreshing');
  await alice.page.keyboard.press('Escape');

  // Persistence: history survives a reload
  await bob.page.reload();
  await bubble(bob.page, 'Thinking 12:30 instead').waitFor();
  check(await bob.page.locator('.bubble-deleted').isVisible(), 'chat history is saved and comes back after a reload');
  await shot(alice.page, '05-chat-alice');

  // Phone-sized screen
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const phonePage = await phone.newPage();
  phonePage.setDefaultTimeout(TIMEOUT);
  await phonePage.goto(baseUrl);
  await phonePage.getByLabel('Username').fill('bob');
  await phonePage.getByLabel('Password', { exact: true }).fill('kelp-forest-77');
  await phonePage.getByRole('button', { name: 'Sign in' }).click();
  await phonePage.locator('.conversation-row', { hasText: 'Alice Waters' }).click();
  await bubble(phonePage, 'Thinking 12:30 instead').waitFor();
  check(await phonePage.getByRole('button', { name: 'Back to chats' }).isVisible(), 'the phone layout shows one screen at a time');
  await shot(phonePage, '06-phone-chat');
  await phonePage.getByRole('button', { name: 'Back to chats' }).click();
  await phonePage.getByRole('tab', { name: /Chats/ }).waitFor();
  check(true, 'back button returns to the chat list on phones');

  check(consoleErrors.length === 0, `no errors in the browser console${consoleErrors.length ? `:\n${consoleErrors.join('\n')}` : ''}`);
  console.log(`\nAll ${step} checks passed.`);
  await browser.close();
  server.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
} catch (error) {
  console.error(`\n${error.stack ?? error}`);
  if (consoleErrors.length) console.error(`Browser console errors:\n${consoleErrors.join('\n')}`);
  if (screenshotDir) {
    for (const context of browser.contexts()) {
      for (const [index, page] of context.pages().entries()) {
        await page.screenshot({ path: path.join(screenshotDir, `failure-${browser.contexts().indexOf(context)}-${index}.png`) }).catch(() => {});
      }
    }
  }
  await browser.close();
  server.kill('SIGTERM');
  process.exitCode = 1;
}
