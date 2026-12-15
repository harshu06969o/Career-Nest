/** Password login remains available when Google OAuth has no credentials. */
import { Router, type RequestHandler } from 'express';
import passport, { isGoogleOAuthConfigured } from '../config/passport.js';
import { register, login, googleCallback, exchangeOAuthCode, setupOAuthRole } from '../controllers/auth.controller.js';
import { verifyToken } from '../middlewares/auth.middleware.js';

const router = Router();
const requireGoogle: RequestHandler = (_req, res, next) => {
  if (isGoogleOAuthConfigured) return next();
  res.status(503).json({ success: false, message: 'Google OAuth SSO is not configured on this server.' });
};

router.post('/register', register);
router.post('/login', login);
router.get('/google', requireGoogle, passport.authenticate('google', {
  scope: ['profile', 'email'],
  session: false,
}));
router.get('/google/callback', requireGoogle,
  passport.authenticate('google', { session: false, failureRedirect: '/auth?error=oauth_failed' }),
  googleCallback,
);
router.post('/oauth/exchange', exchangeOAuthCode);
router.post('/setup-role', verifyToken, setupOAuthRole);

export default router;
