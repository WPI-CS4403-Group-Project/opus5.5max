# FishMessaging

![FishMessaging on desktop](docs/screenshot.png)

Real-time, one-to-one messaging between friends. People create an account, find each other by
username, become friends, and chat. Messages can be edited or deleted after sending, senders can
see when their latest message has been read, and everyone can upload a profile picture.

## Features

| Requirement | How FishMessaging handles it |
| --- | --- |
| Create an account | Sign up with a username and password. Passwords are hashed with scrypt; sessions use HttpOnly cookies. |
| Message friends only | The server refuses to start a chat, send or edit unless the two people are friends. |
| Friend requests | Send, accept, decline or cancel. If two people request each other, they become friends right away. Friends can be removed. |
| Search by username | Case-insensitive; exact matches first, then usernames that start with the search, then the rest. |
| Message logs are saved | Every message is stored in the database. History loads as you scroll up and is kept even if two people stop being friends. |
| One person at a time | Every conversation is strictly between two people (no group chats), and the app shows one conversation at a time. |
| Edit and delete | Senders can edit (marked "Edited") or delete for everyone (the text is erased; a "Message deleted" placeholder stays). |
| Read status | Your most recent message shows "Sent", or "Read 3:42 PM" with your friend's photo once they've seen it. |
| Profile pictures | Pick a photo on any device and crop it in the browser. The server re-encodes it, which strips location data and other metadata. |

Also included: instant updates on every open device, unread counts, a phone-friendly layout,
dark mode, and keyboard shortcuts (Enter sends, Shift+Enter adds a line, Up arrow edits your
last message, Esc cancels an edit).scm-history-item:c%3A%5CUsers%5CJustin%5CDesktop%5CAi%20built%20security%20websites%5Cfishmessaging?%7B%22repositoryId%22%3A%22scm0%22%2C%22historyItemId%22%3A%222e9064cf069092ff42aad97bbf96f40454c1035d%22%2C%22historyItemDisplayId%22%3A%222e9064c%22%7D

## Run it

You need **Node.js 22.18 or newer** (Node 24 LTS recommended).

```bash
npm install
npm run build
npm start
```

Then open http://localhost:3000. Data is stored in `./data`.

For development, `npm run dev` rebuilds the web app and restarts the server whenever you save a
file (refresh the browser to see client changes).

### Configuration

Copy `.env.example` to `.env`, or set environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_URL` | `http://localhost:3000` | The address people use. Use `https://…` in production; this also enables Secure cookies and HSTS. Requests from any other site origin are refused. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Where the server listens. |
| `DATA_DIR` | `./data` | Database and profile photos. Back this folder up. |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the app, so rate limits see real client IPs. |
| `ALLOWED_ORIGINS` | (empty) | Extra origins allowed to call the API, comma-separated. |
| `SESSION_TTL_DAYS` | `30` | How long an unused session stays signed in. |
| `LOG_LEVEL` / `LOG_FORMAT` | `info` / `json` in production | Logging. |
| `RATE_LIMIT` | `on` | Set to `off` only for local load tests. |

If you open the app from another device on your network (for example `http://192.168.1.20:3000`
on a phone), set `APP_URL` to that address, because the server only accepts requests from
`APP_URL`.

## Deploy

**Docker**

```bash
docker compose up -d --build
```

Data lives in the `fishmessaging-data` volume (mounted at `/data`). Set `APP_URL` in
`docker-compose.yml` to your public address.

**Behind HTTPS** (recommended for production): put Caddy, nginx or your platform's load
balancer in front, set `APP_URL=https://your-domain` and `TRUST_PROXY=1`, and make sure
WebSocket upgrades on `/ws` are forwarded. For nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Caddy needs only `your-domain { reverse_proxy 127.0.0.1:3000 }`.

**Backups:** everything is in `DATA_DIR`: `fishmessaging.db` (SQLite, WAL mode) and the
`avatars/` folder. Use `sqlite3 data/fishmessaging.db ".backup backup.db"` for a consistent
snapshot, or [Litestream](https://litestream.io) for continuous off-site backups.

## Tests

```bash
npm run typecheck   # TypeScript checks for the server, shared code and tests
npm test            # 60 tests: accounts, friends, messaging, read receipts, uploads, security, real-time
npm run build && npm run test:e2e   # two people using the real app in a browser
```

The browser test uses Playwright. Install its browser once with `npx playwright install chromium`
(or set `CHROME_PATH` to an installed Chrome). Add `--screenshots <folder>` to save screenshots.

## How it's built

- **Server:** Node.js and TypeScript using Node's built-in HTTP server and SQLite
  (`node:sqlite`). Only two runtime dependencies: `ws` for WebSockets and `sharp` for images.
- **Web app:** React 19, bundled with esbuild. Plain CSS with light and dark themes.
- **Real time:** every action goes through the REST API, so the same checks apply to every
  client. A WebSocket at `/ws` only pushes events to the browser, and reconnects automatically.

```
src/
  shared/      types and validation rules used by both server and web app
  server/
    index.ts   start-up and graceful shutdown
    app.ts     request handling, static files, error responses
    http/      router, request helpers, cookies, security headers, CSRF checks
    db/        SQLite wrapper and migrations
    services/  users, sessions, friends, conversations and messages, avatars
    routes/    REST endpoints
    realtime/  WebSocket server and per-user event hub
  client/      React web app (components, store, API client, styles)
test/          API, security and real-time tests (node --test)
scripts/       build, dev and browser-test scripts
```

### API

All endpoints are under `/api` and use JSON. Requests that change data must send the header
`X-FM-CSRF: 1`.

| Method and path | Does |
| --- | --- |
| `GET /session` | Who is signed in (`user` or `null`) |
| `POST /auth/signup`, `POST /auth/login`, `POST /auth/logout` | Accounts and sessions |
| `PATCH /me`, `POST /me/password` | Change display name or password (signs out other devices) |
| `PUT /me/avatar` (raw image body), `DELETE /me/avatar` | Profile picture |
| `GET /users/search?q=` | Find people by username |
| `GET /friends`, `DELETE /friends/:userId` | List or remove friends |
| `GET /friend-requests`, `POST /friend-requests` | List or send requests |
| `POST /friend-requests/:id/accept`, `POST /friend-requests/:id/decline`, `DELETE /friend-requests/:id` | Answer or cancel |
| `GET /conversations`, `POST /conversations`, `GET /conversations/:id` | Chat list, open a chat with a friend |
| `GET /conversations/:id/messages?before=` | History, newest 50 first, older pages with `before` |
| `POST /conversations/:id/messages` | Send (an optional `clientId` makes retries safe) |
| `POST /conversations/:id/read` | Mark messages as read |
| `PATCH /messages/:id`, `DELETE /messages/:id` | Edit or delete your own message |

WebSocket events: `message.created`, `message.updated`, `message.deleted`,
`conversation.read`, `friend_request.created`, `friend_request.deleted`,
`friendship.created`, `friendship.deleted`, `user.updated`. Types are in
`src/shared/types.ts`.

## Security

- Passwords: scrypt with OWASP-recommended cost; checks against common passwords; sign-in
  takes the same time whether or not the username exists.
- Sessions: random 256-bit tokens, only their SHA-256 hash is stored; cookies are HttpOnly,
  SameSite=Strict, and Secure with the `__Host-` prefix over HTTPS. Changing your password
  signs out your other devices; signing out closes that device's live connection.
- Cross-site protection: custom-header CSRF check, Origin check on API calls and WebSockets,
  JSON-only request bodies.
- Strict Content-Security-Policy and security headers on every response.
- Rate limits on sign-up, sign-in, messages, friend requests, search and uploads.
- Every message action checks membership, ownership and friendship on the server.
  Conversations you're not part of return "not found".
- Uploads: size and type limits; every image is decoded and re-encoded to WebP.
- Usernames reserve staff-like names; display names reject invisible and
  direction-changing characters used for impersonation.

## Before a public launch

This is a complete, working product, but a commercial launch usually also needs:

- Email or phone verification and password reset (needs an email/SMS provider).
- Account deletion and data export (required by GDPR/CCPA and app stores).
- Blocking and reporting, plus moderation tools.
- Terms of Service and a Privacy Policy.
- Push notifications for people who aren't in the app.
- Monitoring, alerts and off-site backups.
- More than one server: this version runs on one machine, which handles a lot with SQLite.
  To scale out, move to PostgreSQL (all SQL lives in `src/server/services/` behind
  `src/server/db/database.ts`) and use Redis for the real-time hub and rate limiter (both
  are small, self-contained classes).

## Licenses

The FishMessaging code is proprietary (`"license": "UNLICENSED"`). The Poppins font is used
under the SIL Open Font License (`src/client/fonts/OFL.txt`). Dependencies keep their own
licenses (MIT, Apache-2.0 and similar).
