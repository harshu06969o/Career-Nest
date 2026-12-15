/** Authentication has a stricter per-IP limit than the rest of the API. */
import rateLimit from 'express-rate-limit';

function createIpRateLimiter(rawLimit: string | undefined, fallback: number, message: string) {
  const limit = Number(rawLimit);
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : fallback,
    skip: () => process.env['NODE_ENV'] === 'test' || process.env['DISABLE_RATE_LIMIT'] === 'true',
    message: { success: false, message },
    standardHeaders: true,
    legacyHeaders: false,
  });
}

export const authRateLimiter = createIpRateLimiter(
  process.env['AUTH_RATE_LIMIT_MAX'],
  30,
  'Too many authentication attempts from this IP. Please try again after 15 minutes.',
);

export const globalRateLimiter = createIpRateLimiter(
  process.env['RATE_LIMIT_MAX'],
  1000,
  'Too many requests from this IP address. Please try again after 15 minutes.',
);
