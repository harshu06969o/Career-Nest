/**
 * ============================================================================
 * NOTIFICATION ROUTER (notification.routes.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Defines HTTP endpoints for real-time notification feed, read-state toggles,
 *   and individual dismissal.
 * - All routes are protected by `verifyToken` middleware.
 * 
 * ⚠️ ROUTE ORDERING NOTE:
 * - `PATCH /mark-all-read` MUST be declared before `PATCH /:id/read`.
 * - Otherwise, Express would match `/mark-all-read` to `/:id/read` with `req.params.id = "mark-all-read"`.
 * 
 * CONNECTS TO:
 * - Auth Middleware (`../middlewares/auth.middleware.js`): verifyToken
 * - Notification Controller (`../controllers/notification.controller.js`): Handlers
 * ============================================================================
 */

import { Router } from 'express';
import { verifyToken } from '../middlewares/auth.middleware.js';
import {
  getNotifications,
  markAsRead,
  markAllAsRead,
  deleteNotification,
} from '../controllers/notification.controller.js';

const router = Router();

// ============================================================================
// NOTIFICATION ROUTES (ALL JWT PROTECTED)
// ============================================================================

/**
 * GET /api/notifications
 * Returns latest 30 notifications and unread badge count for the logged-in user.
 */
router.get('/', verifyToken, getNotifications);

/**
 * PATCH /api/notifications/mark-all-read
 * Marks all notifications for the user as read.
 * Declared before `/:id/read` to prevent parameter collision.
 */
router.patch('/mark-all-read', verifyToken, markAllAsRead);

/**
 * PATCH /api/notifications/:id/read
 * Marks an individual notification as read.
 */
router.patch('/:id/read', verifyToken, markAsRead);

/**
 * DELETE /api/notifications/:id
 * Permanently removes a notification.
 */
router.delete('/:id', verifyToken, deleteNotification);

export default router;
