import fs from 'node:fs';
import path from 'node:path';
import { createHttpServer } from './app.ts';
import { loadConfig, PROJECT_ROOT } from './config.ts';
import { closeContext, createContext } from './context.ts';
import { createLogger, errorText } from './lib/logger.ts';
import { purgeExpiredSessions } from './services/sessions.ts';

// Optional .env file next to package.json. Real environment variables take precedence.
try {
  process.loadEnvFile(path.join(PROJECT_ROOT, '.env'));
} catch {
  // No .env file; that's fine.
}

const config = loadConfig();
const log = createLogger(config.logLevel, config.logFormat);
const ctx = createContext(config, log);
const { server, realtime } = createHttpServer(ctx);

server.on('error', (error) => {
  log.error('Server failed to start', { error: errorText(error) });
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  log.info(`FishMessaging is running at ${config.appUrl}`, { env: config.env, host: config.host, port: config.port, dataDir: config.dataDir });
  if (!fs.existsSync(path.join(config.clientDir, 'index.html'))) {
    log.warn('The web app has not been built yet. Run "npm run build" (or use "npm run dev").');
  }
});

const sweeper = setInterval(() => {
  const purged = purgeExpiredSessions(ctx);
  if (purged > 0) log.info('Removed expired sessions', { count: purged });
}, 15 * 60_000);
sweeper.unref();

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log.info(`Received ${signal}; shutting down`);
  clearInterval(sweeper);
  realtime.close();
  server.close(() => {
    closeContext(ctx);
    log.info('Stopped');
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => {
    server.closeAllConnections();
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (error) => log.error('Unhandled promise rejection', { error: errorText(error) }));
