/**
 * ============================================================================
 * EXPRESS APPLICATION PIPELINE (app.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Initializes the Express application instance.
 * - Configures core middleware pipeline:
 *   1. Reverse Proxy Trust (for cloud deployment environments like Render)
 *   2. HTTP Security Headers (Helmet)
 *   3. Cross-Origin Resource Sharing (CORS) with frontend whitelist
 *   4. JSON Body Parsing
 *   5. HTTP Request Logging (Morgan)
 *   6. Stateless Passport OAuth Strategy Initialization (zero server sessions)
 *   7. Split IP Rate Limiting (stricter `/api/auth` limit + general API limit)
 * - Mounts all modular API routers (`/api/auth`, `/api/student`, `/api/jobs`, etc.).
 * - Exposes `/api/health` for automated uptime monitoring and Docker health checks.
 * 
 * WHY MIDDLEWARE ORDER MATTERS:
 * Express executes middleware sequentially from top to bottom.
 * - Security headers (Helmet) and CORS MUST run before route handlers to protect every response.
 * - `express.json()` MUST parse the request body BEFORE route controllers attempt to read `req.body`.
 * - Rate limiter MUST run early to reject malicious traffic before database queries execute.
 * 
 * CONNECTS TO:
 * - Passport Config (`./config/passport.js`): OAuth Google authentication
 * - Rate Limiter (`./middlewares/rateLimiter.js`): IP request throttling
 * - All Route Modules (`./routes/*.routes.js`): Subsystem endpoint handlers
 * ============================================================================
 */

import express from 'express';
import type { Application, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import { globalRateLimiter, authRateLimiter } from './middlewares/rateLimiter.js';
import authRoutes from './routes/auth.routes.js';
import studentRoutes from './routes/student.routes.js';
import jobRoutes from './routes/job.routes.js';
import eligibilityRoutes from './routes/eligibility.routes.js';
import chatRoutes from './routes/chat.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import passport from './config/passport.js';

// Initialize Express application
const app: Application = express();

// ============================================================================
// 1. REVERSE PROXY & HOSTING CONFIGURATION
// ============================================================================

/**
 * Trust the first reverse-proxy hop (e.g., Render, Nginx, AWS CloudFront).
 * Crucial for cloud platforms: without this setting, `express-rate-limit` sees
 * the load balancer's internal IP instead of the client's real public IP,
 * leading to false-positive rate limit blocks across all users.
 */
app.set('trust proxy', 1);

// ============================================================================
// 2. SECURITY HEADERS & CORS
// ============================================================================

/**
 * Helmet sets security-related HTTP response headers:
 * - HSTS (Strict-Transport-Security) forces HTTPS
 * - X-Frame-Options prevents clickjacking attacks
 * - X-Content-Type-Options prevents MIME sniffing
 */
app.use(helmet());

/**
 * Allowed frontend origins for Cross-Origin Resource Sharing (CORS).
 * Allows local development (Vite on :5173) and production frontend URL.
 */
const allowedOrigins = [
  'http://localhost:5173',
  process.env['FRONTEND_URL'] ?? '',
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g., mobile apps, Postman, curl, or server-to-server health checks)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`CORS Error: Origin ${origin} not permitted.`));
    },
    credentials: true, // Allow cookies and authorization headers across origins
  })
);

// ============================================================================
// 3. PARSING & REQUEST LOGGING
// ============================================================================

// Parse incoming requests with application/json payloads
app.use(express.json());

// Log incoming HTTP requests in development format (METHOD URL STATUS RESPONSE_TIME)
app.use(morgan('dev'));

// ============================================================================
// 4. STATELESS PASSPORT INITIALIZATION
// ============================================================================

app.use(passport.initialize());

// ============================================================================
// 5. GLOBAL RATE LIMITING
// ============================================================================

// Protects all API endpoints from abusive traffic (default: 1000 reqs / 15 mins per IP; override via RATE_LIMIT_MAX)
app.use(globalRateLimiter);

// ============================================================================
// 6. SYSTEM HEALTH CHECK
// ============================================================================

/**
 * GET /api/health
 * Lightweight health check endpoint for monitoring uptime, Docker containers, and load balancers.
 */
app.get('/api/health', (_req: Request, res: Response) => {
  res.status(200).json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
    message: 'CareerNest Backend API is healthy and operational.' 
  });
});

// ============================================================================
// 7. MOUNT MODULAR API ROUTERS
// ============================================================================

// Mount tighter brute-force rate limit (default: 30 reqs / 15 mins) on authentication endpoints
app.use('/api/auth', authRateLimiter, authRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/eligibility', eligibilityRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/notifications', notificationRoutes);

export default app;
