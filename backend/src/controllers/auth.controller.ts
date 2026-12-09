/**
 * @file auth.controller.ts
 * @description Authentication Controller (Registration, Login, Google OAuth, Role Setup).
 *
 * What does this controller do?
 * Handles all user onboarding and identity verification workflows for CareerNest:
 *   1. `register`: Validates credentials, hashes passwords with bcrypt (12 rounds), creates User & Profile.
 *   2. `login`: Validates credentials using constant-time comparisons (prevents email enumeration), issues JWT.
 *   3. `googleCallback`: Receives authenticated Google profile from Passport, signs JWT, and redirects to frontend.
 *   4. `setupOAuthRole`: Provisions permanent role and profile for first-time Google sign-in users.
 */

import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Role } from '@prisma/client';
import prisma from '../config/prismaClient.js';
import redisClient from '../config/redisClient.js';

// Bcrypt work factor (cost parameter) — 12 rounds provides strong resistance to brute-force attacks
const SALT_ROUNDS = 12;

const OAUTH_CODE_TTL_SECONDS = 60;
const OAUTH_CODE_PREFIX = 'oauth:code:';

interface OAuthExchangePayload {
  token: string;
  user: {
    userId: string;
    email: string;
    role: Role;
  };
}

// Bounded in-memory fallback ONLY if Redis is temporarily unavailable during an OAuth redirect
const oauthFallbackCodes = new Map<string, { payload: string; expiresAt: number }>();

function storeOAuthFallbackCode(code: string, payload: string): void {
  const now = Date.now();
  for (const [k, entry] of oauthFallbackCodes.entries()) {
    if (entry.expiresAt <= now) {
      oauthFallbackCodes.delete(k);
    }
  }
  if (oauthFallbackCodes.size >= 500) {
    const oldestKey = oauthFallbackCodes.keys().next().value;
    if (oldestKey) oauthFallbackCodes.delete(oldestKey);
  }
  oauthFallbackCodes.set(code, {
    payload,
    expiresAt: now + OAUTH_CODE_TTL_SECONDS * 1000,
  });
}

function isPrismaUniqueError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: string }).code === 'P2002'
  );
}

/**
 * Controller: register
 * Registers a new account with email and password and creates the initial profile.
 *
 * Route: POST /api/auth/register
 * Access: Public
 */
export const register = async (req: Request, res: Response): Promise<void> => {
  const {
    email,
    password,
    role,
    adminSecret,
    firstName,
    lastName,
    college,
    cgpa,
    companyName,
    designation,
  } = req.body as {
    email?: string;
    password?: string;
    role?: string;
    adminSecret?: string;
    firstName?: string;
    lastName?: string;
    college?: string;
    cgpa?: number;
    companyName?: string;
    designation?: string;
  };

  // 1. Validate mandatory fields
  if (!email || !password || !role) {
    res.status(400).json({
      success: false,
      message: 'Please provide email, password, and role.',
    });
    return;
  }

  // 2. Validate role is one of the three allowed enum values
  const allowedRoles: Role[] = ['STUDENT', 'RECRUITER', 'ADMIN'];
  if (!allowedRoles.includes(role as Role)) {
    res.status(400).json({
      success: false,
      message: `Role must be one of: ${allowedRoles.join(', ')}.`,
    });
    return;
  }

  // 3. Security Guard: Prevent unauthorized creation of ADMIN accounts
  if (role === 'ADMIN') {
    const configuredSecret = process.env['ADMIN_SECRET'];
    if (!configuredSecret || !adminSecret || adminSecret !== configuredSecret) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Invalid Admin Secret key.',
      });
      return;
    }
  }

  try {
    const cleanEmail = email.toLowerCase().trim();

    // 4. Check if an account already exists with this email
    const existingUser = await prisma.user.findFirst({
      where: {
        email: {
          equals: cleanEmail,
          mode: 'insensitive',
        },
      },
    });

    if (existingUser) {
      res.status(409).json({
        success: false,
        message: 'An account with this email address already exists. Please log in.',
      });
      return;
    }

    // 5. Hash the plaintext password securely
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    // 6. Atomically create the base User and role profile in a single PostgreSQL transaction
    const parsedCgpa = parseFloat(String(cgpa ?? ''));
    const safeCgpa = !isNaN(parsedCgpa) && parsedCgpa >= 0 && parsedCgpa <= 10 ? parsedCgpa : 0;

    const user = await prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          email: cleanEmail,
          passwordHash,
          role: role as Role,
        },
      });

      if (role === 'STUDENT') {
        await tx.studentProfile.create({
          data: {
            userId: createdUser.id,
            firstName: typeof firstName === 'string' ? firstName.trim() : '',
            lastName: typeof lastName === 'string' ? lastName.trim() : '',
            college: typeof college === 'string' ? college.trim() : '',
            parsedSkills: [],
            cgpa: safeCgpa,
            experienceYears: 0,
          },
        });
      } else if (role === 'RECRUITER') {
        await tx.recruiterProfile.create({
          data: {
            userId: createdUser.id,
            companyName: typeof companyName === 'string' ? companyName.trim() : '',
            designation: typeof designation === 'string' ? designation.trim() : '',
          },
        });
      }

      return createdUser;
    });

    res.status(201).json({
      success: true,
      message: 'Account created successfully.',
      data: {
        userId: user.id,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    if (isPrismaUniqueError(error)) {
      res.status(409).json({
        success: false,
        message: 'An account with this email address already exists. Please log in.',
      });
      return;
    }
    console.error('[register] Unexpected error:', error);
    res.status(500).json({
      success: false,
      message: 'An unexpected server error occurred during registration.',
    });
  }
};

/**
 * Controller: login
 * Authenticates user credentials and issues a signed JSON Web Token (JWT).
 *
 * Route: POST /api/auth/login
 * Access: Public
 */
export const login = async (req: Request, res: Response): Promise<void> => {
  const { email, password } = req.body as { email?: string; password?: string };

  if (!email || !password) {
    res.status(400).json({
      success: false,
      message: 'Email and password are required.',
    });
    return;
  }

  try {
    const cleanEmail = email.toLowerCase().trim();

    // 1. Look up user by email
    const user = await prisma.user.findFirst({
      where: {
        email: {
          equals: cleanEmail,
          mode: 'insensitive',
        },
      },
    });

    // 2. Timing Attack Mitigation:
    // When an email is NOT found, we still execute `bcrypt.compare` against a dummy hash.
    // This ensures login evaluation time is constant, preventing hackers from discovering valid emails.
    const dummyHash = '$2a$12$invalidhashfortimingnormalization0000000000000000000000';
    const isPasswordValid = await bcrypt.compare(
      password,
      user?.passwordHash ?? dummyHash,
    );

    if (!user || !user.passwordHash || !isPasswordValid) {
      res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
      return;
    }

    // 3. Sign a JSON Web Token
    const secret = process.env['JWT_SECRET'];
    if (!secret) {
      console.error('CRITICAL: JWT_SECRET missing from environment variables.');
      res.status(500).json({ success: false, message: 'Internal server error.' });
      return;
    }

    const token = jwt.sign(
      { userId: user.id, role: user.role },
      secret,
      { expiresIn: process.env['JWT_EXPIRES_IN'] ?? '7d' } as jwt.SignOptions,
    );

    res.status(200).json({
      success: true,
      message: 'Login successful.',
      data: {
        token,
        user: {
          userId: user.id,
          email: user.email,
          role: user.role,
        },
      },
    });
  } catch (error) {
    console.error('[login] Error:', error);
    res.status(500).json({
      success: false,
      message: 'An unexpected server error occurred during login.',
    });
  }
};

/**
 * Controller: googleCallback
 * Executed after Google redirects back to `/api/auth/google/callback`.
 * Stores a short-lived one-time code in Redis so raw JWTs are never placed in URL query strings.
 *
 * Route: GET /api/auth/google/callback
 * Access: Public (Google OAuth redirect)
 */
export const googleCallback = async (req: Request, res: Response): Promise<void> => {
  // Passport attaches the authenticated user to req.user (configured in config/passport.ts)
  const oauthUser = req.user as {
    userId: string;
    email: string;
    role: Role;
    isNew: boolean;
  } | undefined;

  const frontendUrl = process.env['FRONTEND_URL'] ?? 'http://localhost:5173';

  if (!oauthUser) {
    res.redirect(`${frontendUrl}/auth?error=oauth_failed`);
    return;
  }

  const secret = process.env['JWT_SECRET'];
  if (!secret) {
    console.error('CRITICAL: JWT_SECRET missing from environment variables.');
    res.redirect(`${frontendUrl}/auth?error=oauth_failed`);
    return;
  }

  const token = jwt.sign(
    { userId: oauthUser.userId, role: oauthUser.role },
    secret,
    { expiresIn: process.env['JWT_EXPIRES_IN'] ?? '7d' } as jwt.SignOptions,
  );

  const exchangeCode = randomUUID();
  const payload: OAuthExchangePayload = {
    token,
    user: {
      userId: oauthUser.userId,
      email: oauthUser.email,
      role: oauthUser.role,
    },
  };
  const serialized = JSON.stringify(payload);

  try {
    await redisClient.setex(`${OAUTH_CODE_PREFIX}${exchangeCode}`, OAUTH_CODE_TTL_SECONDS, serialized);
  } catch (redisErr) {
    console.warn('[OAuth] Redis setex failed; using bounded in-memory code fallback:', redisErr);
    storeOAuthFallbackCode(exchangeCode, serialized);
  }

  const queryParams = new URLSearchParams({ code: exchangeCode });

  // If brand-new user, redirect to role selection; if returning user, land on callback
  if (oauthUser.isNew) {
    res.redirect(`${frontendUrl}/auth/setup?${queryParams.toString()}`);
  } else {
    res.redirect(`${frontendUrl}/auth/callback?${queryParams.toString()}`);
  }
};

/**
 * Controller: exchangeOAuthCode
 * Atomically exchanges a one-time OAuth handoff code for the user's JWT and profile metadata.
 *
 * Route: POST /api/auth/oauth/exchange
 * Access: Public (with single-use, 60s-TTL code)
 */
export const exchangeOAuthCode = async (req: Request, res: Response): Promise<void> => {
  const { code } = req.body as { code?: unknown };

  if (typeof code !== 'string' || !code.trim()) {
    res.status(400).json({
      success: false,
      message: 'A valid OAuth exchange code is required.',
    });
    return;
  }

  const trimmedCode = code.trim();
  const redisKey = `${OAUTH_CODE_PREFIX}${trimmedCode}`;
  let serialized: string | null = null;

  try {
    const results = await redisClient.multi().get(redisKey).del(redisKey).exec();
    const getEntry = results?.[0];
    if (getEntry && getEntry[0] === null && typeof getEntry[1] === 'string') {
      serialized = getEntry[1];
    }
  } catch (redisErr) {
    console.warn('[OAuth Exchange] Redis lookup failed; checking fallback store:', redisErr);
  }

  if (serialized === null) {
    const fallback = oauthFallbackCodes.get(trimmedCode);
    if (fallback) {
      oauthFallbackCodes.delete(trimmedCode);
      if (fallback.expiresAt > Date.now()) {
        serialized = fallback.payload;
      }
    }
  }

  if (!serialized) {
    res.status(401).json({
      success: false,
      message: 'OAuth code is invalid or expired. Please sign in with Google again.',
    });
    return;
  }

  try {
    const parsed = JSON.parse(serialized) as OAuthExchangePayload;
    res.status(200).json({
      success: true,
      data: parsed,
    });
  } catch {
    res.status(500).json({
      success: false,
      message: 'Corrupt OAuth session payload.',
    });
  }
};

/**
 * Controller: setupOAuthRole
 * Allows a new Google OAuth user to pick their permanent role (Student vs Recruiter)
 * and submit their initial profile information atomically.
 *
 * Route: POST /api/auth/setup-role
 * Access: Protected (Requires temporary JWT token)
 */
export const setupOAuthRole = async (req: Request, res: Response): Promise<void> => {
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized.' });
    return;
  }

  const { role, firstName, lastName, college, cgpa, companyName, designation } = req.body as {
    role?: string;
    firstName?: string;
    lastName?: string;
    college?: string;
    cgpa?: number;
    companyName?: string;
    designation?: string;
  };

  if (role !== 'STUDENT' && role !== 'RECRUITER') {
    res.status(400).json({ success: false, message: 'Role must be STUDENT or RECRUITER.' });
    return;
  }

  const secret = process.env['JWT_SECRET'];
  if (!secret) {
    console.error('CRITICAL: JWT_SECRET missing from environment variables.');
    res.status(500).json({ success: false, message: 'Internal server error.' });
    return;
  }

  try {
    const user = await prisma.$transaction(async (tx) => {
      // 1. Update permanent role on User model
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { role: role as Role },
      });

      // 2. Provision role-specific profile in the same transaction
      if (role === 'STUDENT') {
        const parsedCgpa = parseFloat(String(cgpa ?? ''));
        const safeCgpa = !isNaN(parsedCgpa) && parsedCgpa >= 0 && parsedCgpa <= 10 ? parsedCgpa : 0;

        await tx.studentProfile.upsert({
          where: { userId },
          update: {
            firstName: firstName?.trim() ?? '',
            lastName: lastName?.trim() ?? '',
            college: college?.trim() ?? '',
            cgpa: safeCgpa,
          },
          create: {
            userId,
            firstName: firstName?.trim() ?? '',
            lastName: lastName?.trim() ?? '',
            college: college?.trim() ?? '',
            parsedSkills: [],
            cgpa: safeCgpa,
            experienceYears: 0,
          },
        });
      } else {
        await tx.recruiterProfile.upsert({
          where: { userId },
          update: {
            companyName: companyName?.trim() ?? '',
            designation: designation?.trim() ?? '',
          },
          create: {
            userId,
            companyName: companyName?.trim() ?? '',
            designation: designation?.trim() ?? '',
          },
        });
      }

      return updatedUser;
    });

    // 3. Issue a fresh JWT with the confirmed permanent role
    const token = jwt.sign(
      { userId: user.id, role: user.role },
      secret,
      { expiresIn: process.env['JWT_EXPIRES_IN'] ?? '7d' } as jwt.SignOptions,
    );

    res.status(200).json({
      success: true,
      message: 'Profile setup complete.',
      data: {
        token,
        user: { userId: user.id, email: user.email, role: user.role },
      },
    });
  } catch (error) {
    console.error('[setupOAuthRole] Error:', error);
    res.status(500).json({ success: false, message: 'Failed to complete profile setup.' });
  }
};
