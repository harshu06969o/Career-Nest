/**
 * @file passport.ts
 * @description Google OAuth 2.0 Authentication Strategy (Passport.js).
 *
 * What is OAuth 2.0?
 * OAuth 2.0 allows users to sign in with their Google account without giving
 * CareerNest their Google password. Google verifies their identity and returns
 * their profile information (name, email, unique Google ID).
 *
 * The Complete OAuth Handshake Lifecycle:
 *   1. User clicks "Continue with Google" on the frontend -> hits `GET /api/auth/google`.
 *   2. Passport redirects user's browser to the Google Consent Screen.
 *   3. User approves -> Google redirects browser back to `GET /api/auth/google/callback` with an authorization code.
 *   4. Passport exchanges the code for user profile data; this verify callback fires.
 *   5. Database Logic:
 *      - Step A: Returning Google user found by `googleId` -> Pass through.
 *      - Step B: Existing user found by `email` -> Link Google account by saving `googleId`.
 *      - Step C: Brand-new user -> Create initial User record with `isNew: true` so the frontend directs them to `/auth/setup` to choose their role.
 *   6. Controller issues a JWT token and redirects user to the frontend dashboard.
 */

import 'dotenv/config';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import prisma from './prismaClient.js';

const googleClientId = process.env['GOOGLE_CLIENT_ID']?.trim() ?? '';
const googleClientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim() ?? '';

export const isGoogleOAuthConfigured = Boolean(googleClientId && googleClientSecret);

if (isGoogleOAuthConfigured) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: googleClientId,
        clientSecret: googleClientSecret,
        // Authorized redirect URI matching Google Cloud Console credentials
        callbackURL: `${process.env['BACKEND_URL'] ?? ''}/api/auth/google/callback`,
      },
      async (_accessToken, _refreshToken, profile, done) => {
      try {
        const googleId = profile.id;
        const email = profile.emails?.[0]?.value;

        if (!email) {
          return done(new Error('No email address returned from Google profile.'), undefined);
        }

        const normalizedEmail = email.toLowerCase().trim();

        // ── Step 1: Check if user previously logged in via this Google account ─
        let user = await prisma.user.findFirst({
          where: { googleId },
        });

        if (user) {
          // Returning user: Pass through to controller
          return done(null, {
            userId: user.id,
            email: user.email,
            role: user.role,
            isNew: false,
          });
        }

        // ── Step 2: Account Linking by Email ───────────────────────────────────
        // If the user previously registered with email/password using the same email,
        // we securely link the Google account by updating their googleId field.
        user = await prisma.user.findFirst({
          where: {
            email: { equals: normalizedEmail, mode: 'insensitive' },
          },
        });

        if (user) {
          user = await prisma.user.update({
            where: { id: user.id },
            data: { googleId },
          });

          return done(null, {
            userId: user.id,
            email: user.email,
            role: user.role,
            isNew: false,
          });
        }

        // ── Step 3: Brand-New User Registration ───────────────────────────────
        // Create the base User record. We do not create StudentProfile or RecruiterProfile yet
        // because the user must first choose their role on the frontend `/auth/setup` page.
        const newUser = await prisma.user.create({
          data: {
            email: normalizedEmail,
            googleId,
            passwordHash: null,     // OAuth accounts have no password
            role: 'STUDENT',        // Temporary default — finalized at /auth/setup
          },
        });

        return done(null, {
          userId: newUser.id,
          email: newUser.email,
          role: newUser.role,
          isNew: true, // Signals frontend to show role selection screen
        });
      } catch (err) {
        return done(err as Error, undefined);
      }
    },
    ),
  );
} else {
  console.warn(
    '[Passport] GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET is missing — Google OAuth SSO is disabled.',
  );
}

// Passport requires serialize/deserialize hooks even when using stateless JWT tokens.
// These stubs fulfill Passport's internal requirements without using database sessions.
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user as Express.User));

export default passport;
