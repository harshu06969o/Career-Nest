/** Google identifies the user. CareerNest stores the role and issues its own JWT. */
import 'dotenv/config';
import passport from 'passport';
import { Strategy as GoogleStrategy, type Profile } from 'passport-google-oauth20';
import prisma from './prismaClient.js';

const clientID = process.env['GOOGLE_CLIENT_ID']?.trim() ?? '';
const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim() ?? '';
export const isGoogleOAuthConfigured = Boolean(clientID && clientSecret);

async function findOrCreateGoogleUser(profile: Profile): Promise<Express.User> {
  const googleId = profile.id;
  const email = profile.emails?.[0]?.value?.toLowerCase().trim();
  if (!email) throw new Error('No email address returned from Google profile.');

  const returning = await prisma.user.findFirst({ where: { googleId } });
  if (returning) {
    return { userId: returning.id, email: returning.email, role: returning.role, isNew: false };
  }

  // Link an existing email login so the user keeps their profile and role.
  const existing = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
  });
  if (existing) {
    const user = await prisma.user.update({ where: { id: existing.id }, data: { googleId } });
    return { userId: user.id, email: user.email, role: user.role, isNew: false };
  }

  // A new user chooses their final role on the setup page.
  const user = await prisma.user.create({
    data: { email, googleId, passwordHash: null, role: 'STUDENT' },
  });
  return { userId: user.id, email: user.email, role: user.role, isNew: true };
}

// Other login methods must work even when Google credentials are missing.
if (isGoogleOAuthConfigured) {
  const callbackURL = `${process.env['BACKEND_URL'] ?? ''}/api/auth/google/callback`;
  passport.use(new GoogleStrategy(
    { clientID, clientSecret, callbackURL },
    async (_accessToken, _refreshToken, profile, done) => {
      try {
        done(null, await findOrCreateGoogleUser(profile));
      } catch (error) {
        done(error);
      }
    },
  ));
} else {
  console.warn('[Passport] Google OAuth disabled. Missing client ID or secret.');
}

export default passport;
