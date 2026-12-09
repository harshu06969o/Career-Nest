/**
 * ============================================================================
 * IN-APP NOTIFICATION CONTROLLER (notification.controller.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Powers the Notification Bell component in the frontend header.
 * - Manages notification fetching, read-state transitions, and deletions.
 * - Retrieves unread badge counts concurrently with the notification list.
 * 
 * SECURITY PATTERN (Cross-User Protection via SQL Scoping):
 * - All queries and mutations include `userId: req.user.userId`.
 * - For example, `prisma.notification.updateMany({ where: { id, userId } })`
 *   guarantees that even if an attacker guesses another user's notification ID,
 *   PostgreSQL simply affects 0 rows, completely eliminating IDOR vulnerabilities.
 * 
 * CONNECTS TO:
 * - Prisma Client (`../config/prismaClient.js`): PostgreSQL queries
 * ============================================================================
 */

import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';

/**
 * Safely extracts a single string parameter from Express req.params.
 */
function resolveParam(param: string | string[] | undefined): string {
  if (Array.isArray(param)) return param[0] ?? '';
  return param ?? '';
}

// ============================================================================
// NOTIFICATION CONTROLLER ACTIONS
// ============================================================================

/**
 * GET /api/notifications
 * Retrieves the latest 30 notifications and total unread count for the logged-in user.
 * Executes both queries concurrently using `Promise.all` for sub-5ms latency.
 */
export const getNotifications = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;

  try {
    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 30, // Limit to 30 most recent notifications for snappy dropdown rendering
      }),
      prisma.notification.count({
        where: { userId, isRead: false },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        notifications,
        unreadCount,
      },
    });
  } catch (error) {
    console.error('[Notification Controller] Error in getNotifications:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch notifications.' });
  }
};

/**
 * PATCH /api/notifications/:id/read
 * Marks a single notification as read (`isRead: true`).
 */
export const markAsRead = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const id = resolveParam(req.params['id']);

  if (!id) {
    res.status(400).json({ success: false, message: 'Notification ID is required.' });
    return;
  }

  try {
    // updateMany with { id, userId } ensures only the owner can modify the notification
    await prisma.notification.updateMany({
      where: { id, userId },
      data: { isRead: true },
    });

    res.status(200).json({ 
      success: true, 
      message: 'Notification marked as read.' 
    });
  } catch (error) {
    console.error('[Notification Controller] Error in markAsRead:', error);
    res.status(500).json({ success: false, message: 'Failed to update notification.' });
  }
};

/**
 * PATCH /api/notifications/mark-all-read
 * Marks all unread notifications for the authenticated user as read in a single batch operation.
 */
export const markAllAsRead = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;

  try {
    await prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });

    res.status(200).json({ 
      success: true, 
      message: 'All notifications marked as read.' 
    });
  } catch (error) {
    console.error('[Notification Controller] Error in markAllAsRead:', error);
    res.status(500).json({ success: false, message: 'Failed to update notifications.' });
  }
};

/**
 * DELETE /api/notifications/:id
 * Permanently deletes a notification from the database.
 */
export const deleteNotification = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const id = resolveParam(req.params['id']);

  if (!id) {
    res.status(400).json({ success: false, message: 'Notification ID is required.' });
    return;
  }

  try {
    await prisma.notification.deleteMany({
      where: { id, userId },
    });

    res.status(200).json({ 
      success: true, 
      message: 'Notification deleted.' 
    });
  } catch (error) {
    console.error('[Notification Controller] Error in deleteNotification:', error);
    res.status(500).json({ success: false, message: 'Failed to delete notification.' });
  }
};
