/** Personal notification inbox. */
import { Router } from 'express';
import { verifyToken } from '../middlewares/auth.middleware.js';
import {
  getNotifications,
  markAsRead,
  markAllAsRead,
  deleteNotification,
} from '../controllers/notification.controller.js';

const router = Router();

router.get('/', verifyToken, getNotifications);
router.patch('/mark-all-read', verifyToken, markAllAsRead);
router.patch('/:id/read', verifyToken, markAsRead);
router.delete('/:id', verifyToken, deleteNotification);

export default router;
