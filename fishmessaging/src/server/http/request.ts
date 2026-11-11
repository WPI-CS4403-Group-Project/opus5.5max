import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthInfo } from '../services/sessions.ts';
import type { UserRow } from '../services/users.ts';
import { AppError, badRequest, unauthorized } from './errors.ts';

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  /** Raw (still URL-encoded) path without the query string. */
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  ip: string;
  auth: AuthInfo | null;
}

export function createRequestContext(req: IncomingMessage, res: ServerResponse, trustProxyHops: number): RequestContext {
  const url = req.url ?? '/';
  const queryIndex = url.indexOf('?');
  return {
    req,
    res,
    method: (req.method ?? 'GET').toUpperCase(),
    path: queryIndex === -1 ? url : url.slice(0, queryIndex),
    query: new URLSearchParams(queryIndex === -1 ? '' : url.slice(queryIndex + 1)),
    params: {},
    ip: clientIp(req, trustProxyHops),
    auth: null,
  };
}

/**
 * With N trusted proxies in front of the app, the client address is the Nth entry from the
 * right of X-Forwarded-For. Entries further left can be forged by the client.
 */
export function clientIp(req: IncomingMessage, trustProxyHops: number): string {
  const direct = req.socket.remoteAddress ?? 'unknown';
  if (trustProxyHops <= 0) return direct;
  const header = req.headers['x-forwarded-for'];
  const value = Array.isArray(header) ? header.join(',') : header;
  if (!value) return direct;
  const hops = value.split(',').map((entry) => entry.trim()).filter(Boolean);
  return hops[Math.max(0, hops.length - trustProxyHops)] ?? direct;
}

export function requireUser(rc: RequestContext): UserRow {
  if (!rc.auth) throw unauthorized();
  return rc.auth.user;
}

export function idParam(value: unknown, label = 'id'): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw badRequest('invalid_input', `Invalid ${label}.`);
  return parsed;
}

export function stringField(body: Record<string, unknown>, key: string, label: string): string {
  const value = body[key];
  if (typeof value !== 'string') throw new AppError(400, 'invalid_input', `${label} is required.`, { [key]: `${label} is required.` });
  return value;
}

export function optionalStringField(body: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AppError(400, 'invalid_input', `${label} must be text.`, { [key]: `${label} must be text.` });
  return value;
}

// ---------------------------------------------------------------------------
// Request bodies

export async function readBody(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limitBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limitBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function readJson(req: IncomingMessage, limitBytes = 32 * 1024): Promise<Record<string, unknown>> {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json\b/i.test(type)) {
    throw new AppError(415, 'unsupported_media_type', 'Expected a JSON request body.');
  }
  const buffer = await readBody(req, limitBytes);
  if (buffer.length === 0) return {};
  let data: unknown;
  try {
    data = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw badRequest('invalid_json', 'The request body is not valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw badRequest('invalid_body', 'Expected a JSON object.');
  return data as Record<string, unknown>;
}

function tooLarge() {
  return new AppError(413, 'payload_too_large', 'That request is too large.');
}

// ---------------------------------------------------------------------------
// Responses

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(data));
  res.setHeader('Cache-Control', 'no-store');
  res.end(data);
}

export function sendNoContent(res: ServerResponse): void {
  res.statusCode = 204;
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

export function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(html));
  res.setHeader('Cache-Control', 'no-store');
  res.end(html);
}
