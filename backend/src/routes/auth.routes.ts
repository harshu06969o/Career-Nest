/**
 * ============================================================================
 * AUTHENTICATION ROUTER (auth.routes.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Maps incoming HTTP requests (URLs and methods like POST, GET) to the
 *   appropriate authentication controller functions.
 * - Handles both standard email/password authentication (Register & Login)
 *   and third-party Google OAuth 2.0 single sign-on flows.
 * 
 * ARCHITECTURAL FLOW:
 * 1. Client sends request to `/api/auth/<endpoint>`
 * 2. Express router matches the path and HTTP method (POST, GET)
 * 3. Any middleware listed runs first (e.g., passport.authenticate or verifyToken)
 * 4. The matched controller function handles the request and sends a JSON response
 * 
 * CONNECTS TO:
 * - Express: Web framework router instance
 * - Passport: Google OAuth strategy orchestration
 * - Auth Controller (`../controllers/auth.controller.js`): Handler business logic
 * - Auth Middleware (`../middlewares/auth.middleware.js`): Token verification for role setup
 * ============================================================================
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import passport from 'passport';
import { isGoogleOAuthConfigured } from '../config/passport.js';
import { 
  register, 
  login, 
  googleCallback, 
  exchangeOAuthCode,
  setupOAuthRole 
} from '../controllers/auth.controller.js';
import { verifyToken } from '../middlewares/auth.middleware.js';

// Initialize a new Express router instance for auth endpoints
const router = Router();

// ============================================================================
// 1. STANDARD EMAIL & PASSWORD ROUTES
// ============================================================================

/**
 * POST /api/auth/register
 * Creates a brand-new user account (Student or Recruiter) with a hashed password
 * and initializes their corresponding database profile.
 */
router.post('/register', register);

/**
 * POST /api/auth/login
 * Validates user credentials (email + password) and issues a signed JWT token.
 */
router.post('/login', login);

// ============================================================================
// 2. GOOGLE OAUTH 2.0 SINGLE SIGN-ON ROUTES
// ============================================================================

const requireGoogleOAuthConfigured = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (!isGoogleOAuthConfigured) {
    res.status(503).json({
      success: false,
      message: 'Google OAuth SSO is not configured on this server.',
    });
    return;
  }
  next();
};

/**
 * GET /api/auth/google
 * STEP 1 of OAuth Flow:
 * - User clicks "Sign in with Google" on the frontend.
 * - The browser is directed to this endpoint.
 * - Passport redirects the browser to Google's consent screen.
 * - Scopes requested: 'profile' (name, avatar) and 'email' (verified email address).
 */
router.get(
  '/google',
  requireGoogleOAuthConfigured,
  passport.authenticate('google', { 
    scope: ['profile', 'email'], 
    session: false // Using stateless JWTs instead of server sessions
  })
);

/**
 * GET /api/auth/google/callback
 * STEP 2 of OAuth Flow:
 * - After the user accepts permissions on Google, Google redirects the browser here.
 * - Passport exchanges the authorization code for user profile details.
 * - If authentication fails: Redirects to frontend login page with error query param.
 * - If authentication succeeds: Passes control to `googleCallback` controller,
 *   which issues a JWT and redirects back to the frontend with the token.
 */
router.get(
  '/google/callback',
  requireGoogleOAuthConfigured,
  passport.authenticate('google', { 
    session: false, 
    failureRedirect: '/auth?error=oauth_failed' 
  }),
  googleCallback
);

// ============================================================================
// 3. OAUTH POST-LOGIN ONBOARDING
// ============================================================================

/**
 * POST /api/auth/oauth/exchange
 * Exchanges a short-lived one-time code for the signed JWT & user payload
 * so JWTs are never exposed in redirect URLs.
 */
router.post('/oauth/exchange', exchangeOAuthCode);

/**
 * POST /api/auth/setup-role
 * - When a user signs up via Google for the first time, Google doesn't tell us
 *   whether they are a STUDENT or RECRUITER.
 * - The frontend detects `isNew: true` from the token and redirects them to `/auth/setup`.
 * - The user chooses their role, and the frontend calls this protected endpoint.
 * - Middleware `verifyToken` ensures only authenticated users can pick a role.
 */
router.post('/setup-role', verifyToken, setupOAuthRole);

export default router;
