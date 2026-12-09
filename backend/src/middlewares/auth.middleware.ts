/**
 * @file auth.middleware.ts
 * @description Authentication & Role-Based Access Control (RBAC) Middlewares.
 *
 * What is an Express Middleware?
 * A middleware function runs in the middle of the request pipeline—AFTER the request
 * arrives from the client, but BEFORE it reaches the controller handler.
 * If validation passes, the middleware calls `next()` to hand off control.
 * If validation fails, it immediately sends an HTTP error response (e.g. 401 or 403),
 * blocking unauthorized requests from touching the controller or database.
 *
 * Key Functions Exported:
 *   1. verifyToken: Verifies the JWT Bearer token and attaches `req.user`.
 *   2. requireRole: Enforces role permissions (e.g. only 'STUDENT' or only 'RECRUITER').
 */

import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '@prisma/client';

/**
 * Shape of data encoded inside our JSON Web Token (JWT).
 * Keeping this payload minimal (just userId and role) keeps tokens compact
 * and ensures sensitive credentials (like password hashes) are never exposed.
 */
interface DecodedTokenPayload {
  userId: string;
  role: Role;
  iat?: number; // Issued-at timestamp (added automatically by jwt.sign)
  exp?: number; // Expiration timestamp (added automatically by jwt.sign)
}

/**
 * Middleware: verifyToken
 * Validates the JWT token sent in the `Authorization: Bearer <token>` HTTP header.
 *
 * Flow:
 *   1. Check if the Authorization header exists and begins with "Bearer ".
 *   2. Extract the token string after the space.
 *   3. Cryptographically verify the token against process.env.JWT_SECRET.
 *   4. On success: Attach { userId, role } to `req.user` and call next().
 *   5. On failure: Return 401 Unauthorized immediately.
 */
export const verifyToken = (req: Request, res: Response, next: NextFunction): void => {
  const authHeader = req.headers.authorization;

  // 1. Guard against missing or non-Bearer authorization header
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      message: 'Access denied. No authentication token provided.',
    });
    return;
  }

  // 2. Extract token from header string "Bearer <token>"
  const tokenParts = authHeader.split(' ');
  const token = tokenParts[1];

  if (!token) {
    res.status(401).json({
      success: false,
      message: 'Access denied. Malformed authorization header.',
    });
    return;
  }

  // 3. Ensure the server has a JWT secret configured
  const secret = process.env['JWT_SECRET'];
  if (!secret) {
    console.error('CRITICAL SERVER CONFIGURATION ERROR: JWT_SECRET environment variable is missing.');
    res.status(500).json({
      success: false,
      message: 'Internal server configuration error.',
    });
    return;
  }

  // 4. Verify token cryptographic signature
  try {
    const decoded = jwt.verify(token, secret) as DecodedTokenPayload;

    // Attach decoded user identity to Express Request object for downstream controllers
    req.user = {
      userId: decoded.userId,
      role: decoded.role,
    };

    // Proceed to the next middleware or controller in the route chain
    next();
  } catch (error) {
    // Catches TokenExpiredError, JsonWebTokenError, etc.
    res.status(401).json({
      success: false,
      message: 'Invalid or expired authentication token. Please log in again.',
    });
  }
};

/**
 * Higher-Order Middleware Factory: requireRole
 * Restricts an endpoint to users with specific roles.
 *
 * Usage example:
 *   router.post('/jobs', verifyToken, requireRole(['RECRUITER', 'ADMIN']), createJob);
 *
 * NOTE: Always place requireRole AFTER verifyToken in the route middleware list,
 * because requireRole depends on `req.user` having been populated by verifyToken.
 */
export const requireRole = (allowedRoles: Role[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Defensive check: verifyToken should have already set req.user
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized. Please log in first.',
      });
      return;
    }

    // Check if the user's role is in the allowedRoles list
    const userRole = req.user.role as Role;
    if (!allowedRoles.includes(userRole)) {
      res.status(403).json({
        success: false,
        message: `Forbidden. This action requires one of the following roles: ${allowedRoles.join(', ')}.`,
      });
      return;
    }

    // Role is valid — proceed to handler
    next();
  };
};
