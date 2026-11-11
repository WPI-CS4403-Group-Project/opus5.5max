import { AppError } from '../http/errors.ts';
import type { RequestContext } from '../http/request.ts';

interface Window {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window, in-memory rate limiter. Good for a single server; when running several
 * instances, move the counters to a shared store such as Redis.
 */
export class RateLimiter {
  readonly enabled: boolean;
  private readonly windows = new Map<string, Window>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(enabled: boolean) {
    this.enabled = enabled;
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  /** Records a hit and returns 0 when allowed, or the milliseconds until the window resets. */
  hit(key: string, limit: number, windowMs: number): number {
    if (!this.enabled) return 0;
    const now = Date.now();
    let window = this.windows.get(key);
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, window);
    }
    window.count += 1;
    return window.count > limit ? window.resetAt - now : 0;
  }

  /** Throws a 429 with a Retry-After header when the limit is exceeded. */
  enforce(rc: RequestContext, key: string, limit: number, windowMs: number, message?: string): void {
    const retryMs = this.hit(key, limit, windowMs);
    if (retryMs > 0) {
      rc.res.setHeader('Retry-After', String(Math.ceil(retryMs / 1000)));
      throw new AppError(429, 'rate_limited', message ?? 'You’re going a little fast. Please wait a moment and try again.');
    }
  }

  stop(): void {
    clearInterval(this.sweeper);
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, window] of this.windows) if (window.resetAt <= now) this.windows.delete(key);
  }
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
