import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { Me, ServerEvent } from '../src/shared/types.ts';
import { createHttpServer } from '../src/server/app.ts';
import { loadConfig, type Config } from '../src/server/config.ts';
import { closeContext, createContext, type AppContext } from '../src/server/context.ts';

export const ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'sea-otter-42!';

export interface TestApp {
  ctx: AppContext;
  baseUrl: string;
  wsUrl: string;
  close(): Promise<void>;
}

/** Starts a fully isolated server (temporary database, random port). */
export async function startTestApp(overrides: Partial<Config> = {}): Promise<TestApp> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishmessaging-test-'));
  // A stand-in web app, so tests behave the same whether or not `npm run build` has run.
  const clientDir = path.join(dataDir, 'client');
  fs.mkdirSync(path.join(clientDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(clientDir, 'index.html'), '<!doctype html><title>FishMessaging</title><div id="root"></div>');
  fs.writeFileSync(path.join(clientDir, 'assets', 'app-TEST.js'), 'console.log("app");');
  const config = loadConfig(
    { NODE_ENV: 'test', APP_URL: ORIGIN },
    // Cheap password hashing keeps the suite fast; production uses the OWASP cost.
    { dataDir, clientDir, rateLimitEnabled: false, scrypt: { N: 1024, r: 8, p: 1 }, ...overrides },
  );
  const ctx = createContext(config);
  const { server, realtime } = createHttpServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    ctx,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    async close() {
      realtime.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeContext(ctx);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export interface ApiResponse {
  status: number;
  body: any;
  headers: Headers;
}

/** A browser-like API client that keeps its session cookie. */
export class Client {
  readonly baseUrl: string;
  cookie: string | null = null;
  user!: Me;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async request(method: string, urlPath: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResponse> {
    const allHeaders: Record<string, string> = { origin: ORIGIN, 'x-fm-csrf': '1', ...headers };
    if (this.cookie) allHeaders.cookie = this.cookie;
    let payload: string | Uint8Array | undefined;
    if (body instanceof Uint8Array) {
      payload = body;
      allHeaders['content-type'] ??= 'application/octet-stream';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      allHeaders['content-type'] ??= 'application/json';
    }
    const res = await fetch(this.baseUrl + urlPath, { method, headers: allHeaders, body: payload });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0]!;
      this.cookie = pair.endsWith('=') ? null : pair;
    }
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed, headers: res.headers };
  }

  get(urlPath: string) {
    return this.request('GET', urlPath);
  }
  post(urlPath: string, body?: unknown) {
    return this.request('POST', urlPath, body);
  }
  patch(urlPath: string, body?: unknown) {
    return this.request('PATCH', urlPath, body);
  }
  put(urlPath: string, body?: unknown, headers?: Record<string, string>) {
    return this.request('PUT', urlPath, body, headers);
  }
  delete(urlPath: string) {
    return this.request('DELETE', urlPath);
  }
}

export async function signup(app: TestApp, username: string, password = PASSWORD): Promise<Client> {
  const client = new Client(app.baseUrl);
  const res = await client.post('/api/auth/signup', { username, password });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  client.user = res.body.user;
  return client;
}

export async function makeFriends(a: Client, b: Client): Promise<void> {
  const sent = await a.post('/api/friend-requests', { userId: b.user.id });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  const accepted = await b.post(`/api/friend-requests/${sent.body.request.id}/accept`);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
}

export async function openChat(a: Client, b: Client): Promise<number> {
  const res = await a.post('/api/conversations', { userId: b.user.id });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.conversation.id;
}

export interface SocketProbe {
  ws: WebSocket;
  events: ServerEvent[];
  /** Resolves with the next event of `type` (including ones already received but not yet taken). */
  next<T extends ServerEvent['type']>(type: T, timeoutMs?: number): Promise<Extract<ServerEvent, { type: T }>>;
  closed: Promise<number>;
  close(): void;
}

export async function connect(app: TestApp, client: Client, origin = ORIGIN): Promise<SocketProbe> {
  const ws = new WebSocket(app.wsUrl, { headers: { cookie: client.cookie ?? '', origin } });
  const events: ServerEvent[] = [];
  const taken = new Set<ServerEvent>();
  const waiters: Array<() => void> = [];
  ws.on('message', (data) => {
    events.push(JSON.parse(String(data)) as ServerEvent);
    for (const wake of waiters.splice(0)) wake();
  });
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const probe: SocketProbe = {
    ws,
    events,
    closed,
    next(type, timeoutMs = 2000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for "${type}" (got: ${events.map((e) => e.type).join(', ')})`)), timeoutMs);
        const check = () => {
          const found = events.find((event) => event.type === type && !taken.has(event));
          if (found) {
            taken.add(found);
            clearTimeout(timer);
            resolve(found as never);
          } else {
            waiters.push(check);
          }
        };
        check();
      });
    },
    close: () => ws.close(),
  };
  await probe.next('ready');
  return probe;
}

/** Waits briefly and asserts that no event of `type` arrived. */
export async function expectNoEvent(probe: SocketProbe, type: ServerEvent['type'], ms = 150): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  assert.equal(probe.events.some((event) => event.type === type), false, `unexpected "${type}" event`);
}
