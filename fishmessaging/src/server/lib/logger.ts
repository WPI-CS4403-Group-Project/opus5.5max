import type { LogLevel } from '../config.ts';

type Level = Exclude<LogLevel, 'silent'>;
type Fields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: Fields): void;
  info(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export function createLogger(level: LogLevel, format: 'pretty' | 'json' = 'pretty'): Logger {
  const write = (lvl: Level, message: string, fields?: Fields) => {
    if (ORDER[lvl] < ORDER[level]) return;
    const stream = lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout;
    if (format === 'json') {
      stream.write(`${JSON.stringify({ time: new Date().toISOString(), level: lvl, msg: message, ...fields })}\n`);
    } else {
      const time = new Date().toISOString().slice(11, 19);
      const extra = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : '';
      stream.write(`${time} ${lvl.toUpperCase().padEnd(5)} ${message}${extra}\n`);
    }
  };
  return {
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}

export function errorText(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
