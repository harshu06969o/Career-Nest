/**
 * @file rateLimiter.ts
 * @description IP-Based Request Rate Limiting Middlewares (Split Auth vs. General API).
 *
 * Separates strict brute-force protection on authentication routes from higher-throughput
 * general API traffic, and supports controlled bypass in automated test environments.
 */

import rateLimit from 'express-rate-limit';

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const isRateLimitBypassed = (): boolean =>
  process.env['NODE_ENV'] === 'test' || process.env['DISABLE_RATE_LIMIT'] === 'true';

/**
 * Strict limiter for authentication endpoints (`/api/auth/login`, `/api/auth/register`).
 */
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parsePositiveInt(process.env['AUTH_RATE_LIMIT_MAX'], 30),
  skip: isRateLimitBypassed,
  message: {
    success: false,
    message: 'Too many authentication attempts from this IP. Please try again after 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * General API rate limiter across all endpoints.
 */
export const globalRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parsePositiveInt(process.env['RATE_LIMIT_MAX'], 1000),
  skip: isRateLimitBypassed,
  message: {
    success: false,
    message: 'Too many requests from this IP address. Please try again after 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});
