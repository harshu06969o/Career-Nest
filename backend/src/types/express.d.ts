/**
 * @file express.d.ts
 * @description Global TypeScript Declaration Extension for Express.
 *
 * What is this file?
 * By default in Express, `req.user` does not exist or has an empty type `{}`.
 * When our authentication middleware (`verifyToken` in `auth.middleware.ts`)
 * verifies a JWT token, it attaches the authenticated user's ID and role to `req.user`:
 *   `req.user = { userId: decoded.userId, role: decoded.role };`
 *
 * This file uses TypeScript "Declaration Merging" to tell TypeScript:
 * "Whenever any file uses `req.user`, it contains `userId`, `role`, and optional `email`."
 * This eliminates the need for manual type casting in all our controllers.
 */

declare global {
  namespace Express {
    // Extend Express's built-in User interface with CareerNest session properties
    interface User {
      userId: string;                             // Authenticated user's unique CUID from PostgreSQL
      role: 'STUDENT' | 'RECRUITER' | 'ADMIN';    // User's role permissions
      email?: string;                             // Optional user email address
      isNew?: boolean;                            // Used by Google OAuth to indicate first-time login
    }
  }
}

// Export empty object to ensure TypeScript treats this file as an external module
export {};
