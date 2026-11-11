import type { Config } from '../config.ts';
import { AppError } from './errors.ts';
import type { RequestContext } from './request.ts';

/** Header the web client adds to every state-changing request (custom-header CSRF defence). */
export const CSRF_HEADER = 'x-fm-csrf';

export function buildSecurityHeaders(config: Config): Record<string, string> {
  const socketOrigins = config.allowedOrigins.map((origin) => origin.replace(/^http/, 'ws'));
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${socketOrigins.join(' ')}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "media-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (config.cookieSecure) policy.push('upgrade-insecure-requests');

  const headers: Record<string, string> = {
    'Content-Security-Policy': policy.join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    'X-DNS-Prefetch-Control': 'off',
  };
  if (config.cookieSecure) headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return headers;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cross-site request forgery protection for the API:
 *  - session cookies are SameSite=Strict,
 *  - state-changing requests must carry a custom header (cross-site pages cannot add one
 *    without a CORS preflight, which this server never approves),
 *  - and, when the browser sends an Origin header, it must be one of ours.
 */
export function assertSameOriginRequest(rc: RequestContext, config: Config): void {
  if (SAFE_METHODS.has(rc.method)) return;
  if (rc.req.headers[CSRF_HEADER] !== '1') {
    throw new AppError(403, 'csrf_failed', 'This request was blocked for your security. Refresh the page and try again.');
  }
  const origin = rc.req.headers.origin;
  if (origin !== undefined && !config.allowedOrigins.includes(origin)) {
    throw new AppError(403, 'bad_origin', 'This request came from an unexpected website and was blocked.');
  }
}
