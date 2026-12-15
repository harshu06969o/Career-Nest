/**
 * @file rateLimiter.ts
 * @description IP-Based Request Rate Limiting Middlewares (Split Auth vs. General API).
 *
 * Separates strict brute-force protection on authentication routes from higher-throughput
 * general API traffic, and supports controlled bypass in automated test environments.
 */

import rateLimit from 'express-rate-limit';

const WINDOW_15_MIN_MS = 15 * 60 * 1000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const isRateLimitBypassed = (): boolean =>
  process.env['NODE_ENV'] === 'test' || process.env['DISABLE_RATE_LIMIT'] === 'true';

/**
 * Factory that builds an IP-scoped Express rate limiter with shared 15-minute window defaults.
 */
function createIpRateLimiter(maxRequests: number, errorMessage: string) {
  return rateLimit({
    windowMs: WINDOW_15_MIN_MS,
    max: maxRequests,
    skip: isRateLimitBypassed,
    message: {
      success: false,
      message: errorMessage,
    },
    standardHeaders: true,
    legacyHeaders: false,
  });
}

/**
 * Strict limiter for authentication endpoints (`/api/auth/*`) to block password brute-forcing.
 */
export const authRateLimiter = createIpRateLimiter(
  parsePositiveInt(process.env['AUTH_RATE_LIMIT_MAX'], 30),
  'Too many authentication attempts from this IP. Please try again after 15 minutes.',
);

/**
 * General API rate limiter applied across all routes.
 */
export const globalRateLimiter = createIpRateLimiter(
  parsePositiveInt(process.env['RATE_LIMIT_MAX'], 1000),
  'Too many requests from this IP address. Please try again after 15 minutes.',
);
