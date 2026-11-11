import { WebSocket } from 'ws';
import type { ServerEvent } from '../../shared/types.ts';

export interface RealtimeClient {
  ws: WebSocket;
  userId: number;
  sessionId: string;
  alive: boolean;
}

/** Drop connections whose unsent backlog grows past this (slow or stalled clients). */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/** Close code sent when a session ends (sign-out, password change, expiry). */
export const SESSION_ENDED = 4001;

/**
 * Tracks live WebSocket connections per user and fans events out to every device a
 * user has open. This in-memory hub serves a single server process; to run several
 * instances, publish events through a shared bus (e.g. Redis pub/sub) and deliver locally.
 */
export class RealtimeHub {
  private readonly byUser = new Map<number, Set<RealtimeClient>>();

  add(client: RealtimeClient): void {
    let clients = this.byUser.get(client.userId);
    if (!clients) {
      clients = new Set();
      this.byUser.set(client.userId, clients);
    }
    clients.add(client);
  }

  remove(client: RealtimeClient): void {
    const clients = this.byUser.get(client.userId);
    if (!clients) return;
    clients.delete(client);
    if (clients.size === 0) this.byUser.delete(client.userId);
  }

  connectionCount(userId: number): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  allClients(): RealtimeClient[] {
    return [...this.byUser.values()].flatMap((clients) => [...clients]);
  }

  send(client: RealtimeClient, event: ServerEvent): void {
    this.deliver(client, JSON.stringify(event));
  }

  sendToUser(userId: number, event: ServerEvent): void {
    const clients = this.byUser.get(userId);
    if (!clients) return;
    const data = JSON.stringify(event);
    for (const client of clients) this.deliver(client, data);
  }

  sendToUsers(userIds: Iterable<number>, event: ServerEvent): void {
    const data = JSON.stringify(event);
    for (const userId of new Set(userIds)) {
      const clients = this.byUser.get(userId);
      if (clients) for (const client of clients) this.deliver(client, data);
    }
  }

  closeSession(sessionId: string): void {
    for (const client of this.allClients()) {
      if (client.sessionId === sessionId) client.ws.close(SESSION_ENDED, 'Session ended');
    }
  }

  closeUserSessionsExcept(userId: number, keepSessionId: string): void {
    for (const client of [...(this.byUser.get(userId) ?? [])]) {
      if (client.sessionId !== keepSessionId) client.ws.close(SESSION_ENDED, 'Session ended');
    }
  }

  closeAll(code: number, reason: string): void {
    for (const client of this.allClients()) client.ws.close(code, reason);
  }

  private deliver(client: RealtimeClient, data: string): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      client.ws.terminate();
      this.remove(client);
      return;
    }
    client.ws.send(data);
  }
}
