/** Chat endpoints check conversation membership in the controller. */
import { Router } from 'express';
import { verifyToken } from '../middlewares/auth.middleware.js';
import {
  getConversations,
  getConversationById,
  getMessages,
  sendMessage,
} from '../controllers/chat.controller.js';

const router = Router();

router.get('/conversations', verifyToken, getConversations);
router.get('/conversations/:conversationId', verifyToken, getConversationById);
router.get('/conversations/:conversationId/messages', verifyToken, getMessages);
router.post('/conversations/:conversationId/messages', verifyToken, sendMessage);

export default router;
