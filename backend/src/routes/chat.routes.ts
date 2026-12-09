/**
 * ============================================================================
 * CHAT & MESSAGING ROUTER (chat.routes.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Maps HTTP endpoints for direct recruiter-to-candidate messaging channels.
 * - All endpoints are secured by `verifyToken` JWT middleware.
 * - Enforces participant verification inside controller actions.
 * 
 * CONNECTS TO:
 * - Auth Middleware (`../middlewares/auth.middleware.js`): verifyToken
 * - Chat Controller (`../controllers/chat.controller.js`): Business handlers
 * ============================================================================
 */

import { Router } from 'express';
import { verifyToken } from '../middlewares/auth.middleware.js';
import {
  getConversations,
  getConversationById,
  getMessages,
  sendMessage,
} from '../controllers/chat.controller.js';

const router = Router();

// ============================================================================
// CONVERSATION & MESSAGE ROUTES (JWT PROTECTED)
// ============================================================================

/**
 * GET /api/chat/conversations
 * Lists all active conversations for the authenticated user, ordered by recency.
 */
router.get('/conversations', verifyToken, getConversations);

/**
 * GET /api/chat/conversations/:conversationId
 * Fetches details and metadata for a specific conversation channel.
 */
router.get('/conversations/:conversationId', verifyToken, getConversationById);

/**
 * GET /api/chat/conversations/:conversationId/messages
 * Retrieves chronological message history for a conversation.
 */
router.get('/conversations/:conversationId/messages', verifyToken, getMessages);

/**
 * POST /api/chat/conversations/:conversationId/messages
 * Sends a new message in a conversation and broadcasts it via WebSocket.
 */
router.post('/conversations/:conversationId/messages', verifyToken, sendMessage);

export default router;
