/** Scope every notification query and mutation to the signed-in user. */
import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ success: false, message });
}

function resolveParam(param: string | string[] | undefined): string {
  if (Array.isArray(param)) return param[0] ?? '';
  return param ?? '';
}

export const getNotifications = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  try {
    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
      prisma.notification.count({
        where: { userId, isRead: false },
      }),
    ]);
    res.json({
      success: true,
      data: { notifications, unreadCount },
    });
  } catch (error) {
    console.error('[Notification Controller] Error in getNotifications:', error);
    fail(res, 500, 'Failed to fetch notifications.');
  }
};

export const markAsRead = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  const id = resolveParam(req.params['id']);
  if (!id) {
    return fail(res, 400, 'Notification ID is required.');
  }
  try {
    await prisma.notification.updateMany({
      where: { id, userId },
      data: { isRead: true },
    });
    res.json({ success: true, message: 'Notification marked as read.' });
  } catch (error) {
    console.error('[Notification Controller] Error in markAsRead:', error);
    fail(res, 500, 'Failed to update notification.');
  }
};

export const markAllAsRead = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  try {
    await prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });
    res.json({ success: true, message: 'All notifications marked as read.' });
  } catch (error) {
    console.error('[Notification Controller] Error in markAllAsRead:', error);
    fail(res, 500, 'Failed to update notifications.');
  }
};

export const deleteNotification = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  const id = resolveParam(req.params['id']);
  if (!id) {
    return fail(res, 400, 'Notification ID is required.');
  }
  try {
    await prisma.notification.deleteMany({
      where: { id, userId },
    });
    res.json({ success: true, message: 'Notification deleted.' });
  } catch (error) {
    console.error('[Notification Controller] Error in deleteNotification:', error);
    fail(res, 500, 'Failed to delete notification.');
  }
};
