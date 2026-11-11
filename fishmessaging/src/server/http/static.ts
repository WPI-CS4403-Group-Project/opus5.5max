import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { RequestContext } from './request.ts';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.map', '.webmanifest', '.txt', '.svg']);
const ENCODINGS: ReadonlyArray<readonly [string, string]> = [
  ['br', '.br'],
  ['gzip', '.gz'],
];

/**
 * Resolves a URL path inside `root`, refusing traversal, NUL bytes and dotfiles.
 * Returns null when the path is not acceptable.
 */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const normalized = path.posix.normalize(`/${decoded}`);
  if (normalized.split('/').some((segment) => segment.startsWith('.'))) return null;
  const full = path.resolve(root, `.${normalized}`);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

/**
 * Streams a file with caching headers, serving a pre-compressed .br/.gz sibling when the
 * client accepts it. Returns false when the file does not exist.
 */
export async function sendFile(rc: RequestContext, filePath: string, cacheControl: string): Promise<boolean> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const { res, req } = rc;
  const ext = path.extname(filePath).toLowerCase();
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  res.setHeader('Content-Type', CONTENT_TYPES[ext] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', stat.mtime.toUTCString());

  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    res.end();
    return true;
  }

  let servePath = filePath;
  let size = stat.size;
  if (COMPRESSIBLE.has(ext)) {
    res.setHeader('Vary', 'Accept-Encoding');
    const accepted = String(req.headers['accept-encoding'] ?? '');
    for (const [encoding, suffix] of ENCODINGS) {
      if (!new RegExp(`\\b${encoding}\\b`).test(accepted)) continue;
      try {
        const compressed = await fs.promises.stat(filePath + suffix);
        servePath = filePath + suffix;
        size = compressed.size;
        res.setHeader('Content-Encoding', encoding);
        break;
      } catch {
        // No pre-compressed variant for this encoding.
      }
    }
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', size);
  if (rc.method === 'HEAD') {
    res.end();
    return true;
  }
  try {
    await pipeline(fs.createReadStream(servePath), res);
  } catch {
    // The client went away mid-transfer; nothing else to do.
  }
  return true;
}
