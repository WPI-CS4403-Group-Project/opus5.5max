import path from 'node:path';
import type { Config } from './config.ts';
import { openDatabase, type Database } from './db/database.ts';
import { createLogger, type Logger } from './lib/logger.ts';
import { createPasswordHasher, type PasswordHasher } from './lib/passwords.ts';
import { RateLimiter } from './lib/rateLimit.ts';
import { RealtimeHub } from './realtime/hub.ts';
import { AvatarStore } from './services/avatars.ts';

/** Everything a request handler needs, created once at start-up and passed around explicitly. */
export interface AppContext {
  config: Config;
  db: Database;
  log: Logger;
  hub: RealtimeHub;
  limiter: RateLimiter;
  passwords: PasswordHasher;
  avatars: AvatarStore;
}

export function createContext(config: Config, log: Logger = createLogger(config.logLevel, config.logFormat)): AppContext {
  return {
    config,
    db: openDatabase(path.join(config.dataDir, 'fishmessaging.db')),
    log,
    hub: new RealtimeHub(),
    limiter: new RateLimiter(config.rateLimitEnabled),
    passwords: createPasswordHasher(config.scrypt),
    avatars: new AvatarStore(path.join(config.dataDir, 'avatars')),
  };
}

export function closeContext(ctx: AppContext): void {
  ctx.limiter.stop();
  ctx.db.close();
}
