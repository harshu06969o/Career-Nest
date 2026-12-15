/**
 * Tell TypeScript which fields can appear on req.user.
 * The authentication middleware supplies the actual values for each request.
 */
declare global {
  namespace Express {
    interface User {
      userId: string;
      role: 'STUDENT' | 'RECRUITER' | 'ADMIN';
      email?: string;
      isNew?: boolean;
    }
  }
}

// TypeScript allows declare global inside a module. This export makes the file one.
export {};
