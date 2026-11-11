import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { AppContext } from '../context.ts';
import { resolveSession } from '../services/sessions.ts';
import type { RealtimeClient } from './hub.ts';

/** Shape of an incoming frame's payload in the ws library. */
type RawData = Buffer | ArrayBuffer | Buffer[];

const HEARTBEAT_MS = 30_000;
const MAX_CONNECTIONS_PER_USER = 20;

/**
 * Accepts authenticated WebSocket connections on /ws. The socket only pushes events to the
 * browser; every action (sending, editing, reading...) goes through the REST API, so the
 * same validation and permission checks apply no matter how a client connects.
 */
export function attachRealtime(server: Server, ctx: AppContext): { close(): void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024, perMessageDeflate: false, clientTracking: false });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/ws') return refuse(socket, 404, 'Not Found');

    // Browsers always send Origin on WebSocket handshakes; checking it blocks cross-site hijacking.
    const origin = req.headers.origin;
    if (!origin || !ctx.config.allowedOrigins.includes(origin)) return refuse(socket, 403, 'Forbidden');

    const auth = resolveSession(ctx, req.headers.cookie);
    if (!auth) return refuse(socket, 401, 'Unauthorized');
    if (ctx.hub.connectionCount(auth.user.id) >= MAX_CONNECTIONS_PER_USER) return refuse(socket, 429, 'Too Many Requests');

    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: RealtimeClient = { ws, userId: auth.user.id, sessionId: auth.sessionId, alive: true };
      ctx.hub.add(client);
      ws.on('pong', () => {
        client.alive = true;
      });
      ws.on('message', (data, isBinary) => {
        client.alive = true;
        if (isBinary) return;
        // Clients send {"type":"ping"} to detect dead connections from their side.
        try {
          if (JSON.parse(rawText(data))?.type === 'ping') ctx.hub.send(client, { type: 'pong' });
        } catch {
          // Ignore anything that isn't valid JSON.
        }
      });
      ws.on('close', () => ctx.hub.remove(client));
      ws.on('error', () => ctx.hub.remove(client));
      ctx.hub.send(client, { type: 'ready', userId: client.userId });
    });
  };

  server.on('upgrade', onUpgrade);

  const heartbeat = setInterval(() => {
    for (const client of ctx.hub.allClients()) {
      if (!client.alive) {
        client.ws.terminate();
        ctx.hub.remove(client);
        continue;
      }
      client.alive = false;
      client.ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    close() {
      clearInterval(heartbeat);
      server.off('upgrade', onUpgrade);
      ctx.hub.closeAll(1001, 'Server shutting down');
      wss.close();
    },
  };
}

function rawText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function refuse(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}
