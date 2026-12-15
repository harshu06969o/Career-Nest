/** Password and Google sign-in both issue the same JWT and public user fields. */
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Prisma, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../config/prismaClient.js';
import redisClient from '../config/redisClient.js';

const SALT_ROUNDS = 12;
// A valid cost-12 hash keeps missing accounts on the same bcrypt path as incorrect passwords.
const DUMMY_HASH = '$2b$12$l.kyu5ZgsS5x63LNDT5W6uCl5yy/iyw4mfnYMa1hB5/E9cZObwqWm';
const EMAIL_TAKEN = 'An account with this email address already exists. Please log in.';
const OAUTH_CODE_TTL_SECONDS = 60;
const OAUTH_CODE_PREFIX = 'oauth:code:';
const fallbackCodes = new Map<string, { payload: string; expiresAt: number }>();

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ success: false, message });
}

function accountByEmail(email: string) {
  return prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
}

function session(userId: string, email: string, role: Role, secret: string) {
  const token = jwt.sign({ userId, role }, secret, {
    expiresIn: process.env['JWT_EXPIRES_IN'] ?? '7d',
  } as jwt.SignOptions);
  return { token, user: { userId, email, role } };
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function studentFields(body: Record<string, unknown>) {
  const cgpa = Number.parseFloat(String(body.cgpa));
  return {
    firstName: text(body.firstName),
    lastName: text(body.lastName),
    college: text(body.college),
    cgpa: cgpa >= 0 && cgpa <= 10 ? cgpa : 0,
  };
}

function recruiterFields(body: Record<string, unknown>) {
  return { companyName: text(body.companyName), designation: text(body.designation) };
}

export async function register(req: Request, res: Response) {
  const { email, password, role, adminSecret } = req.body ?? {};
  const cleanEmail = text(email).toLowerCase();
  if (!cleanEmail || typeof password !== 'string' || !password || !role) {
    return fail(res, 400, 'Please provide email, password, and role.');
  }
  if (role !== 'STUDENT' && role !== 'RECRUITER' && role !== 'ADMIN') {
    return fail(res, 400, 'Role must be one of: STUDENT, RECRUITER, ADMIN.');
  }
  if (role === 'ADMIN' && (!process.env['ADMIN_SECRET'] || adminSecret !== process.env['ADMIN_SECRET'])) {
    return fail(res, 403, 'Forbidden: Invalid Admin Secret key.');
  }

  try {
    if (await accountByEmail(cleanEmail)) return fail(res, 409, EMAIL_TAKEN);
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const data: Prisma.UserCreateInput = { email: cleanEmail, passwordHash, role };
    if (role === 'STUDENT') {
      data.studentProfile = { create: { ...studentFields(req.body), parsedSkills: [], experienceYears: 0 } };
    }
    if (role === 'RECRUITER') data.recruiterProfile = { create: recruiterFields(req.body) };

    const user = await prisma.user.create({ data });
    res.status(201).json({
      success: true,
      message: 'Account created successfully.',
      data: { userId: user.id, email: user.email, role: user.role },
    });
  } catch (error) {
    // Two simultaneous registrations can both pass the first lookup.
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return fail(res, 409, EMAIL_TAKEN);
    }
    console.error('[register]', error);
    fail(res, 500, 'An unexpected server error occurred during registration.');
  }
}

export async function login(req: Request, res: Response) {
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || !email || typeof password !== 'string' || !password) {
    return fail(res, 400, 'Email and password are required.');
  }
  try {
    const user = await accountByEmail(email.toLowerCase().trim());
    const matches = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user?.passwordHash || !matches) return fail(res, 401, 'Invalid email or password.');

    const secret = process.env['JWT_SECRET'];
    if (!secret) return fail(res, 500, 'Internal server error.');
    const data = session(user.id, user.email, user.role, secret);
    res.json({ success: true, message: 'Login successful.', data });
  } catch (error) {
    console.error('[login]', error);
    fail(res, 500, 'An unexpected server error occurred during login.');
  }
}

// The browser receives a short-lived code so the JWT stays out of the redirect URL.
async function storeExchangeCode(payload: string) {
  const code = randomUUID();
  try {
    await redisClient.setex(OAUTH_CODE_PREFIX + code, OAUTH_CODE_TTL_SECONDS, payload);
    return code;
  } catch {
    console.warn('[OAuth] Redis unavailable. Storing a one-time code in this process.');
  }

  const now = Date.now();
  for (const [key, entry] of fallbackCodes) {
    if (entry.expiresAt <= now) fallbackCodes.delete(key);
  }
  const oldest = fallbackCodes.keys().next().value;
  if (fallbackCodes.size >= 500 && oldest) fallbackCodes.delete(oldest);

  // A timed-out Redis write might still complete. Never issue the same code from both stores.
  const fallbackCode = randomUUID();
  fallbackCodes.set(fallbackCode, { payload, expiresAt: now + OAUTH_CODE_TTL_SECONDS * 1000 });
  return fallbackCode;
}

export async function googleCallback(req: Request, res: Response) {
  const user = req.user;
  const frontend = process.env['FRONTEND_URL'] ?? 'http://localhost:5173';
  const secret = process.env['JWT_SECRET'];
  if (!user?.email || !secret) return res.redirect(`${frontend}/auth?error=oauth_failed`);

  const payload = session(user.userId, user.email, user.role, secret);
  const code = await storeExchangeCode(JSON.stringify(payload));
  const page = user.isNew ? 'setup' : 'callback';
  res.redirect(`${frontend}/auth/${page}?${new URLSearchParams({ code })}`);
}

async function consumeExchangeCode(code: string) {
  const local = fallbackCodes.get(code);
  if (local) {
    fallbackCodes.delete(code);
    return local.expiresAt > Date.now() ? local.payload : null;
  }

  // GET and DEL must run atomically so concurrent exchanges cannot both succeed.
  const key = OAUTH_CODE_PREFIX + code;
  try {
    const result = await redisClient.multi().get(key).del(key).exec();
    const read = result?.[0];
    const removed = result?.[1];
    if (read?.[0] === null && typeof read[1] === 'string' && removed?.[0] === null && removed[1] === 1) {
      return read[1];
    }
  } catch {
    console.warn('[OAuth] Could not consume exchange code.');
  }
  return null;
}

export async function exchangeOAuthCode(req: Request, res: Response) {
  const code = text(req.body?.code);
  if (!code) return fail(res, 400, 'A valid OAuth exchange code is required.');
  const payload = await consumeExchangeCode(code);
  if (!payload) return fail(res, 401, 'OAuth code is invalid or expired. Please sign in with Google again.');
  try {
    res.json({ success: true, data: JSON.parse(payload) });
  } catch {
    fail(res, 500, 'Corrupt OAuth session payload.');
  }
}

export async function setupOAuthRole(req: Request, res: Response) {
  const userId = req.user?.userId;
  if (!userId) return fail(res, 401, 'Unauthorized.');
  const role = req.body?.role;
  if (role !== 'STUDENT' && role !== 'RECRUITER') {
    return fail(res, 400, 'Role must be STUDENT or RECRUITER.');
  }
  const secret = process.env['JWT_SECRET'];
  if (!secret) return fail(res, 500, 'Internal server error.');

  // Leave verified resume skills and experience intact when updating an existing student.
  const data: Prisma.UserUpdateInput = { role };
  if (role === 'STUDENT') {
    const update = studentFields(req.body);
    const create = { ...update, parsedSkills: [], experienceYears: 0 };
    data.studentProfile = { upsert: { update, create } };
  } else {
    const fields = recruiterFields(req.body);
    data.recruiterProfile = { upsert: { update: fields, create: fields } };
  }

  try {
    const user = await prisma.user.update({ where: { id: userId }, data });
    res.json({
      success: true,
      message: 'Profile setup complete.',
      data: session(user.id, user.email, user.role, secret),
    });
  } catch (error) {
    console.error('[setupOAuthRole]', error);
    fail(res, 500, 'Failed to complete profile setup.');
  }
}
