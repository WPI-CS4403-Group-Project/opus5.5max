import path from 'node:path';

export type Env = 'development' | 'production' | 'test';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export interface Config {
  env: Env;
  host: string;
  port: number;
  /** Public URL people use to reach the app, e.g. https://chat.example.com */
  appUrl: string;
  /** Origins allowed to make authenticated requests and open WebSockets. */
  allowedOrigins: string[];
  /** Where the SQLite database and uploaded profile pictures are stored. */
  dataDir: string;
  /** Built web client (output of `npm run build`). */
  clientDir: string;
  /** Number of reverse proxies in front of the app whose X-Forwarded-For entries are trusted. */
  trustProxyHops: number;
  cookieSecure: boolean;
  sessionTtlMs: number;
  logLevel: LogLevel;
  logFormat: 'pretty' | 'json';
  rateLimitEnabled: boolean;
  scrypt: ScryptParams;
}

/** Repository root, whether running from src/server (dev) or dist/server (production). */
export const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');

const LOG_LEVELS: readonly string[] = ['debug', 'info', 'warn', 'error', 'silent'];

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const mode: Env = env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development';
  const port = integer(env.PORT, 3000, 'PORT');
  const appUrl = (env.APP_URL?.trim() || `http://localhost:${port}`).replace(/\/+$/, '');
  const appOrigin = origin(appUrl, 'APP_URL');
  const extraOrigins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => origin(value, 'ALLOWED_ORIGINS'));

  const defaultLevel: LogLevel = mode === 'test' ? 'silent' : mode === 'production' ? 'info' : 'debug';
  const logLevel = LOG_LEVELS.includes(env.LOG_LEVEL ?? '') ? (env.LOG_LEVEL as LogLevel) : defaultLevel;
  const logFormat = env.LOG_FORMAT === 'json' || (env.LOG_FORMAT !== 'pretty' && mode === 'production') ? 'json' : 'pretty';

  const config: Config = {
    env: mode,
    host: env.HOST?.trim() || '0.0.0.0',
    port,
    appUrl,
    allowedOrigins: [...new Set([appOrigin, ...extraOrigins])],
    dataDir: path.resolve(PROJECT_ROOT, env.DATA_DIR?.trim() || 'data'),
    clientDir: path.resolve(PROJECT_ROOT, env.CLIENT_DIR?.trim() || 'dist/client'),
    trustProxyHops: integer(env.TRUST_PROXY, 0, 'TRUST_PROXY'),
    cookieSecure: appUrl.startsWith('https://'),
    sessionTtlMs: integer(env.SESSION_TTL_DAYS, 30, 'SESSION_TTL_DAYS') * 86_400_000,
    logLevel,
    logFormat,
    rateLimitEnabled: env.RATE_LIMIT !== 'off',
    // OWASP-recommended scrypt cost (32 MiB of memory per hash).
    scrypt: { N: 2 ** 15, r: 8, p: 3 },
  };
  return { ...config, ...overrides };
}

function integer(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative integer (got "${value}").`);
  return parsed;
}

function origin(url: string, name: string): string {
  try {
    return new URL(url).origin;
  } catch {
    throw new Error(`${name} contains an invalid URL: "${url}".`);
  }
}
