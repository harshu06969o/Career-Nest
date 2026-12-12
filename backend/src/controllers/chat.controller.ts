/**
 * ============================================================================
 * CHAT & REAL-TIME MESSAGING CONTROLLER (chat.controller.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Manages direct 1-on-1 messaging between Recruiters and Shortlisted Candidates.
 * - Enforces strict participant security (only the recruiter or student involved can access).
 * - Tracks unread message counts per conversation.
 * - Enforces idempotency (`tempId`/`clientMsgId` + PostgreSQL compound unique key) and
 *   atomic persistence (`ChatMessage` + `Conversation` + `Notification` inside `prisma.$transaction`)
 *   so Socket.IO broadcasts fire strictly after commit.
 * 
 * CORE ARCHITECTURAL INVARIANT:
 * - A conversation is ONLY provisioned when an application status becomes `SHORTLISTED`.
 * - Candidates cannot initiate arbitrary spam chats with recruiters.
 * - Chat rooms are named `conversation:<conversationId>` in Socket.io.
 * 
 * CONNECTS TO:
 * - Prisma Client (`../config/prismaClient.js`): PostgreSQL ORM for chat messages
 * - Socket Server (`../config/socketServer.js`): `getIO()` and `emitToUser()` for real-time delivery
 * ============================================================================
 */

import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';
import { getIO, emitToUser } from '../config/socketServer.js';
import { signCloudinaryResumeDeliveryUrl } from '../services/resumeUploadSecurity.service.js';

export interface SendMessageDeps {
  db?: typeof prisma;
  emitBroadcast?: (conversationId: string, payload: unknown) => void;
  emitUserEvent?: (userId: string, event: string, data: unknown) => void;
}

const MAX_CLIENT_MSG_ID_LENGTH = 100;

/**
 * Validates and canonicalizes the idempotency key from `tempId` / `clientMsgId`.
 * Rejects missing, null, non-string, empty/whitespace, >100-char, or conflicting values.
 */
function parseValidatedClientMsgId(
  body: Record<string, unknown>,
): { ok: true; clientMsgId: string } | { ok: false; message: string } {
  const hasTempId = Object.prototype.hasOwnProperty.call(body, 'tempId') && body['tempId'] !== undefined;
  const hasClientMsgId =
    Object.prototype.hasOwnProperty.call(body, 'clientMsgId') && body['clientMsgId'] !== undefined;

  if (!hasTempId && !hasClientMsgId) {
    return {
      ok: false,
      message: 'A valid non-empty tempId or clientMsgId string (1-100 characters) is required.',
    };
  }

  const normalizeField = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_CLIENT_MSG_ID_LENGTH) {
      return null;
    }
    return trimmed;
  };

  let normalizedTempId: string | null = null;
  let normalizedClientMsgId: string | null = null;

  if (hasTempId) {
    normalizedTempId = normalizeField(body['tempId']);
    if (!normalizedTempId) {
      return {
        ok: false,
        message: 'tempId must be a non-empty string with at most 100 characters.',
      };
    }
  }

  if (hasClientMsgId) {
    normalizedClientMsgId = normalizeField(body['clientMsgId']);
    if (!normalizedClientMsgId) {
      return {
        ok: false,
        message: 'clientMsgId must be a non-empty string with at most 100 characters.',
      };
    }
  }

  if (
    normalizedTempId !== null &&
    normalizedClientMsgId !== null &&
    normalizedTempId !== normalizedClientMsgId
  ) {
    return {
      ok: false,
      message: 'Conflicting tempId and clientMsgId values provided.',
    };
  }

  return { ok: true, clientMsgId: (normalizedTempId ?? normalizedClientMsgId)! };
}

/**
 * Safely extracts a single string parameter from Express req.params.
 */
function resolveParam(param: string | string[] | undefined): string {
  if (Array.isArray(param)) return param[0] ?? '';
  return param ?? '';
}

// ============================================================================
// 1. CONVERSATION RETRIEVAL & LISTING
// ============================================================================

/**
 * GET /api/chat/conversations
 * Retrieves all conversations belonging to the authenticated user.
 * 
 * HOW IT WORKS:
 * 1. Checks if the user is either the `recruiterId` or `studentId` on the conversation.
 * 2. Includes the related job posting title and company name or student name.
 * 3. Fetches the latest message snippet for conversation previews.
 * 4. Counts unread messages sent by the OTHER participant (`senderId != userId` and `isRead: false`).
 * 5. Orders conversations by `updatedAt` descending (most recent messages at the top).
 */
export const getConversations = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;

  try {
    const conversations = await prisma.conversation.findMany({
      where: {
        OR: [{ recruiterId: userId }, { studentId: userId }],
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        application: {
          select: {
            id: true,
            status: true,
            matchScore: true,
            job: {
              select: {
                id: true,
                title: true,
                recruiter: {
                  select: {
                    id: true,
                    email: true,
                    recruiterProfile: {
                      select: { companyName: true, designation: true },
                    },
                  },
                },
              },
            },
            student: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                college: true,
                cgpa: true,
                resumeUrl: true,
                user: {
                  select: { id: true, email: true },
                },
              },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1, // Latest message snippet for the sidebar list
        },
        _count: {
          select: {
            messages: {
              where: {
                senderId: { not: userId }, // Only count messages sent by the other party
                isRead: false,
              },
            },
          },
        },
      },
    });

    const signedConversations = conversations.map((conv) => ({
      ...conv,
      application: {
        ...conv.application,
        student: {
          ...conv.application.student,
          resumeUrl: signCloudinaryResumeDeliveryUrl(conv.application.student.resumeUrl),
        },
      },
    }));

    res.status(200).json({
      success: true,
      data: signedConversations,
    });
  } catch (error) {
    console.error('[Chat Controller] Error in getConversations:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch conversations.' });
  }
};

/**
 * GET /api/chat/conversations/:conversationId
 * Fetches a single conversation by ID with complete candidate and job context.
 * Strictly verifies the authenticated user is a participant.
 */
export const getConversationById = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const conversationId = resolveParam(req.params['conversationId']);

  if (!conversationId) {
    res.status(400).json({ success: false, message: 'conversationId parameter is required.' });
    return;
  }

  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        application: {
          select: {
            id: true,
            status: true,
            matchScore: true,
            job: {
              select: {
                id: true,
                title: true,
                recruiter: {
                  select: {
                    id: true,
                    email: true,
                    recruiterProfile: {
                      select: { companyName: true, designation: true },
                    },
                  },
                },
              },
            },
            student: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                college: true,
                cgpa: true,
                resumeUrl: true,
                user: {
                  select: { id: true, email: true },
                },
              },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        _count: {
          select: {
            messages: {
              where: {
                senderId: { not: userId },
                isRead: false,
              },
            },
          },
        },
      },
    });

    if (!conversation) {
      res.status(404).json({ success: false, message: 'Conversation not found.' });
      return;
    }

    // Security Gate: Ensure requester is either recruiter or student of this chat
    if (conversation.recruiterId !== userId && conversation.studentId !== userId) {
      res.status(403).json({
        success: false,
        message: 'Forbidden. You are not a participant in this conversation.',
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: {
        ...conversation,
        application: {
          ...conversation.application,
          student: {
            ...conversation.application.student,
            resumeUrl: signCloudinaryResumeDeliveryUrl(conversation.application.student.resumeUrl),
          },
        },
      },
    });
  } catch (error) {
    console.error('[Chat Controller] Error in getConversationById:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch conversation.' });
  }
};

/**
 * GET /api/chat/conversations/:conversationId/messages
 * Retrieves full chronological message history for a conversation.
 */
export const getMessages = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const conversationId = resolveParam(req.params['conversationId']);

  if (!conversationId) {
    res.status(400).json({ success: false, message: 'conversationId parameter is required.' });
    return;
  }

  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        recruiterId: true,
        studentId: true,
      },
    });

    if (!conversation) {
      res.status(404).json({ success: false, message: 'Conversation not found.' });
      return;
    }

    // Security check
    if (conversation.recruiterId !== userId && conversation.studentId !== userId) {
      res.status(403).json({
        success: false,
        message: 'Forbidden. You do not have permission to view messages in this conversation.',
      });
      return;
    }

    // Fetch messages sorted oldest to newest for linear chat reading
    const messages = await prisma.chatMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      include: {
        sender: {
          select: {
            id: true,
            email: true,
            role: true,
            studentProfile: { select: { firstName: true, lastName: true } },
            recruiterProfile: { select: { companyName: true, designation: true } },
          },
        },
      },
    });

    const mappedMessages = messages.map((m) => ({
      ...m,
      ...(m.clientMsgId ? { tempId: m.clientMsgId } : {}),
    }));

    res.status(200).json({
      success: true,
      data: mappedMessages,
    });
  } catch (error) {
    console.error('[Chat Controller] Error in getMessages:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch messages.' });
  }
};

// ============================================================================
// 2. MESSAGE TRANSMISSION & REAL-TIME BROADCAST
// ============================================================================

/**
 * POST /api/chat/conversations/:conversationId/messages
 * Sends a message in a conversation with strict clientMsgId idempotency.
 *
 * EXECUTION FLOW:
 * 1. Validates conversationId, message content, and non-empty tempId / clientMsgId (<=100 chars).
 * 2. Verifies participant authorization on the conversation.
 * 3. Atomically persists message + updates conversation.updatedAt + creates notification in a Prisma $transaction.
 * 4. Catches PostgreSQL P2002 outside the rolled-back transaction: returns HTTP 200 if content matches, or HTTP 409 on payload conflict.
 * 5. Emits Socket.io room broadcast (`chat:message`), `notification:new`, and `chat:unread_increment` only AFTER transaction commit.
 */
export async function handleSendMessage(
  req: Request,
  res: Response,
  deps?: SendMessageDeps,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const db = deps?.db ?? prisma;
  const { userId } = req.user;
  const conversationId = resolveParam(req.params['conversationId']);
  const rawBody: Record<string, unknown> =
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const rawContent = rawBody['content'];
  const trimmedContent = typeof rawContent === 'string' ? rawContent.trim() : '';

  if (!conversationId || !trimmedContent) {
    res.status(400).json({
      success: false,
      message: 'conversationId and content are required.',
    });
    return;
  }

  const idResult = parseValidatedClientMsgId(rawBody);
  if (!idResult.ok) {
    res.status(400).json({
      success: false,
      message: idResult.message,
    });
    return;
  }
  const safeClientMsgId = idResult.clientMsgId;

  try {
    const conversation = await db.conversation.findUnique({
      where: { id: conversationId },
      include: {
        application: {
          select: {
            job: { select: { title: true } },
          },
        },
      },
    });

    if (!conversation) {
      res.status(404).json({ success: false, message: 'Conversation not found.' });
      return;
    }

    // Security check: Sender must be a participant
    if (conversation.recruiterId !== userId && conversation.studentId !== userId) {
      res.status(403).json({
        success: false,
        message: 'Forbidden. You are not a participant in this conversation.',
      });
      return;
    }

    const senderSelect = {
      id: true,
      email: true,
      role: true,
      studentProfile: { select: { firstName: true, lastName: true } },
      recruiterProfile: { select: { companyName: true, designation: true } },
    };

    const recipientId =
      conversation.recruiterId === userId ? conversation.studentId : conversation.recruiterId;
    const senderRole = req.user.role === 'RECRUITER' ? 'Recruiter' : 'Candidate';
    const linkUrl =
      req.user.role === 'RECRUITER'
        ? `/student/dashboard?conversationId=${conversationId}`
        : `/recruiter/dashboard?conversationId=${conversationId}`;

    let message;
    let notif;

    try {
      // Persist message, bump conversation recency, and create recipient notification atomically
      // so Socket.IO broadcasts NEVER fire for partially written or rolled-back messages.
      const txResult = await db.$transaction(async (tx) => {
        const createdMessage = await tx.chatMessage.create({
          data: {
            conversationId,
            senderId: userId,
            clientMsgId: safeClientMsgId,
            content: trimmedContent,
          },
          include: {
            sender: { select: senderSelect },
          },
        });

        await tx.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
        });

        const createdNotif = await tx.notification.create({
          data: {
            userId: recipientId,
            type: 'NEW_CHAT_MESSAGE',
            title: `New message from ${senderRole}`,
            message: trimmedContent.length > 60 ? `${trimmedContent.slice(0, 57)}...` : trimmedContent,
            linkUrl,
          },
        });

        return { createdMessage, createdNotif };
      });

      message = txResult.createdMessage;
      notif = txResult.createdNotif;
    } catch (txErr: unknown) {
      const isUniqueViolation =
        typeof txErr === 'object' &&
        txErr !== null &&
        'code' in txErr &&
        (txErr as { code: string }).code === 'P2002';

      if (isUniqueViolation) {
        const existing = await db.chatMessage.findUnique({
          where: {
            conversationId_senderId_clientMsgId: {
              conversationId,
              senderId: userId,
              clientMsgId: safeClientMsgId,
            },
          },
          include: {
            sender: { select: senderSelect },
          },
        });

        if (existing) {
          if (existing.content !== trimmedContent) {
            res.status(409).json({
              success: false,
              message: 'Conflict: message ID was already used with different content.',
            });
            return;
          }

          res.status(200).json({
            success: true,
            deduplicated: true,
            data: {
              ...existing,
              tempId: existing.clientMsgId ?? safeClientMsgId,
            },
          });
          return;
        }
      }
      throw txErr;
    }

    const payload = {
      ...message,
      tempId: message.clientMsgId ?? safeClientMsgId,
    };

    // Emit Socket.IO events strictly AFTER database transaction commits
    if (deps?.emitBroadcast) {
      deps.emitBroadcast(conversationId, payload);
    } else {
      try {
        const io = getIO();
        io.to(`conversation:${conversationId}`).emit('chat:message', payload);
      } catch (ioErr) {
        console.warn('[Chat Controller] Socket broadcast skipped (server offline):', ioErr);
      }
    }

    const notifyUser = deps?.emitUserEvent ?? emitToUser;
    notifyUser(recipientId, 'notification:new', notif);
    notifyUser(recipientId, 'chat:unread_increment', { conversationId });

    res.status(201).json({
      success: true,
      data: payload,
    });
  } catch (error) {
    console.error('[Chat Controller] Error in sendMessage:', error);
    res.status(500).json({ success: false, message: 'Failed to send message.' });
  }
}

export const sendMessage = async (req: Request, res: Response): Promise<void> =>
  handleSendMessage(req, res);
