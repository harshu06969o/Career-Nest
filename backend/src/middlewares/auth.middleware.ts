/** Verify the bearer token before checking which roles can use a route. */
import type { RequestHandler, Response } from 'express';
import type { Role } from '@prisma/client';
import jwt from 'jsonwebtoken';

function rejectRequest(res: Response, status: number, message: string) {
  res.status(status).json({ success: false, message });
}

export const verifyToken: RequestHandler = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return rejectRequest(res, 401, 'Access denied. No authentication token provided.');
  }

  const token = header.split(' ')[1];
  if (!token) {
    return rejectRequest(res, 401, 'Access denied. Malformed authorization header.');
  }

  const secret = process.env['JWT_SECRET'];
  if (!secret) {
    console.error('[Auth] JWT_SECRET is missing.');
    return rejectRequest(res, 500, 'Internal server configuration error.');
  }

  try {
    const { userId, role } = jwt.verify(token, secret) as Express.User;
    // Later handlers use this verified identity instead of trusting a user ID in the request body.
    req.user = { userId, role };
  } catch {
    return rejectRequest(res, 401, 'Invalid or expired authentication token. Please log in again.');
  }
  // Continue to the next function listed on this route.
  next();
};

export function requireRole(allowedRoles: Role[]): RequestHandler {
  return (req, res, next) => {
    if (!req.user) {
      return rejectRequest(res, 401, 'Unauthorized. Please log in first.');
    }
    if (!allowedRoles.includes(req.user.role)) {
      return rejectRequest(res, 403, `Forbidden. This action requires one of the following roles: ${allowedRoles.join(', ')}.`);
    }
    next();
  };
}
