// Keeps one WebSocket open to /ws while signed in, reconnecting with backoff and
// detecting silently dropped connections (sleeping laptops, flaky mobile networks).

const PING_EVERY_MS = 25_000;
const DEAD_AFTER_MS = 70_000;
const MAX_BACKOFF_MS = 30_000;

export class RealtimeConnection {
  /**
   * @param {{
   *   onEvent: (event: import('../shared/types').ServerEvent) => void,
   *   onStatus: (status: 'online' | 'offline') => void,
   *   onReconnect: () => void,
   *   checkSession: () => Promise<boolean>,
   * }} handlers
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.ws = null;
    this.stopped = true;
    this.attempts = 0;
    this.everConnected = false;
    this.lastSeen = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.handleWake = () => {
      if (document.visibilityState === 'visible') this.reconnectNow();
    };
  }

  start() {
    this.stopped = false;
    window.addEventListener('online', this.handleWake);
    document.addEventListener('visibilitychange', this.handleWake);
    this.connect();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener('online', this.handleWake);
    document.removeEventListener('visibilitychange', this.handleWake);
    clearTimeout(this.reconnectTimer);
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close(1000, 'Signed out');
    }
  }

  /** Skip the backoff wait, e.g. when the network comes back or the tab is shown again. */
  reconnectNow() {
    if (this.stopped || this.ws) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.attempts = 0;
    this.connect();
  }

  connect() {
    if (this.stopped) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    this.ws = ws;

    ws.onmessage = (message) => {
      this.lastSeen = Date.now();
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (event.type === 'ready') {
        this.attempts = 0;
        this.handlers.onStatus('online');
        if (this.everConnected) this.handlers.onReconnect();
        this.everConnected = true;
        this.startPing();
      } else if (event.type !== 'pong') {
        this.handlers.onEvent(event);
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPing();
      if (!this.stopped) void this.scheduleReconnect();
    };
  }

  async scheduleReconnect() {
    this.handlers.onStatus('offline');
    // A closed socket can mean the session ended; don't keep knocking if so.
    const signedIn = await this.handlers.checkSession();
    if (!signedIn || this.stopped || this.ws) return;
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempts) * (0.75 + Math.random() * 0.5);
    this.attempts = Math.min(this.attempts + 1, 6);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastSeen > DEAD_AFTER_MS) {
        // Nothing heard for too long: treat the connection as dead and start over.
        this.ws = null;
        this.stopPing();
        ws.onclose = null;
        ws.close();
        void this.scheduleReconnect();
        return;
      }
      ws.send('{"type":"ping"}');
    }, PING_EVERY_MS);
  }

  stopPing() {
    clearInterval(this.pingTimer);
    this.pingTimer = null;
  }
}
