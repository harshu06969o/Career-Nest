/** Conversations are private to their two participants. A retry must never publish a second message. */
import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';
import { getIO, emitToUser } from '../config/socketServer.js';
import { signCloudinaryResumeDeliveryUrl } from '../services/resumeUploadSecurity.service.js';

const recruiter = { select: { companyName: true, designation: true } } as const;
const sender = {
  select: {
    id: true, email: true, role: true,
    studentProfile: { select: { firstName: true, lastName: true } },
    recruiterProfile: recruiter,
  },
} as const;

const application = {
  select: {
    id: true, status: true, matchScore: true,
    job: {
      select: {
        id: true, title: true,
        recruiter: { select: { id: true, email: true, recruiterProfile: recruiter } },
      },
    },
    student: {
      select: {
        id: true, firstName: true, lastName: true, college: true, cgpa: true, resumeUrl: true,
        user: { select: { id: true, email: true } },
      },
    },
  },
} as const;

function conversationPreview(userId: string) {
  return {
    application,
    messages: { orderBy: { createdAt: 'desc' }, take: 1 },
    _count: { select: { messages: { where: { senderId: { not: userId }, isRead: false } } } },
  } satisfies Prisma.ConversationInclude;
}

type Preview = Prisma.ConversationGetPayload<{ include: ReturnType<typeof conversationPreview> }>;

function withSignedResume(conversation: Preview) {
  const { application } = conversation;
  const { student } = application;
  return {
    ...conversation,
    application: {
      ...application,
      student: { ...student, resumeUrl: signCloudinaryResumeDeliveryUrl(student.resumeUrl) },
    },
  };
}

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ success: false, message });
}

function getConversationId(req: Request) {
  const id = req.params['conversationId'];
  return Array.isArray(id) ? id[0] : id;
}

function isParticipant(conversation: { recruiterId: string; studentId: string }, userId: string) {
  return conversation.recruiterId === userId || conversation.studentId === userId;
}

export async function getConversations(req: Request, res: Response) {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  try {
    const conversations = await prisma.conversation.findMany({
      where: { OR: [{ recruiterId: userId }, { studentId: userId }] },
      orderBy: { updatedAt: 'desc' },
      include: conversationPreview(userId),
    });
    res.json({ success: true, data: conversations.map(withSignedResume) });
  } catch (error) {
    console.error('[getConversations]', error);
    fail(res, 500, 'Failed to fetch conversations.');
  }
}

export async function getConversationById(req: Request, res: Response) {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  const id = getConversationId(req);
  if (!id) return fail(res, 400, 'conversationId parameter is required.');

  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id },
      include: conversationPreview(userId),
    });
    if (!conversation) return fail(res, 404, 'Conversation not found.');
    if (!isParticipant(conversation, userId)) {
      return fail(res, 403, 'Forbidden. You are not a participant in this conversation.');
    }
    res.json({ success: true, data: withSignedResume(conversation) });
  } catch (error) {
    console.error('[getConversationById]', error);
    fail(res, 500, 'Failed to fetch conversation.');
  }
}

export async function getMessages(req: Request, res: Response) {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const conversationId = getConversationId(req);
  if (!conversationId) return fail(res, 400, 'conversationId parameter is required.');

  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { recruiterId: true, studentId: true },
    });
    if (!conversation) return fail(res, 404, 'Conversation not found.');
    if (!isParticipant(conversation, req.user.userId)) {
      return fail(res, 403, 'Forbidden. You do not have permission to view messages in this conversation.');
    }

    const messages = await prisma.chatMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      include: { sender },
    });
    const data = messages.map(message =>
      message.clientMsgId ? { ...message, tempId: message.clientMsgId } : message,
    );
    res.json({ success: true, data });
  } catch (error) {
    console.error('[getMessages]', error);
    fail(res, 500, 'Failed to fetch messages.');
  }
}

// Both field names are supported, but they must identify the same optimistic message.
function parseMessageId(body: Record<string, unknown>): { id: string } | { error: string } {
  let id = '';
  for (const field of ['tempId', 'clientMsgId']) {
    const value = body[field];
    if (!Object.hasOwn(body, field) || value === undefined) continue;
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!normalized || normalized.length > 100) {
      return { error: `${field} must be a non-empty string with at most 100 characters.` };
    }
    if (id && id !== normalized) return { error: 'Conflicting tempId and clientMsgId values provided.' };
    id = normalized;
  }
  if (!id) return { error: 'A valid non-empty tempId or clientMsgId string (1-100 characters) is required.' };
  return { id };
}

function broadcast(conversationId: string, payload: unknown) {
  getIO().to(`conversation:${conversationId}`).emit('chat:message', payload);
}

export interface SendMessageDeps {
  db?: typeof prisma;
  emitBroadcast?: typeof broadcast;
  emitUserEvent?: typeof emitToUser;
}

export async function handleSendMessage(req: Request, res: Response, deps: SendMessageDeps = {}): Promise<void> {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId, role } = req.user;
  const conversationId = getConversationId(req);
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!conversationId || !content) return fail(res, 400, 'conversationId and content are required.');

  const parsed = parseMessageId(req.body);
  if ('error' in parsed) return fail(res, 400, parsed.error);
  const key = { conversationId, senderId: userId, clientMsgId: parsed.id };
  const db = deps.db ?? prisma;

  try {
    const conversation = await db.conversation.findUnique({
      where: { id: conversationId },
      select: { recruiterId: true, studentId: true },
    });
    if (!conversation) return fail(res, 404, 'Conversation not found.');
    if (!isParticipant(conversation, userId)) {
      return fail(res, 403, 'Forbidden. You are not a participant in this conversation.');
    }

    const recipientId = userId === conversation.recruiterId ? conversation.studentId : conversation.recruiterId;
    const senderRole = role === 'RECRUITER' ? 'Recruiter' : 'Candidate';
    const dashboard = role === 'RECRUITER' ? 'student' : 'recruiter';

    let saved;
    try {
      saved = await db.$transaction(async tx => {
        const message = await tx.chatMessage.create({ data: { ...key, content }, include: { sender } });
        await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
        const notification = await tx.notification.create({
          data: {
            userId: recipientId,
            type: 'NEW_CHAT_MESSAGE',
            title: `New message from ${senderRole}`,
            message: content.length > 60 ? `${content.slice(0, 57)}...` : content,
            linkUrl: `/${dashboard}/dashboard?conversationId=${conversationId}`,
          },
        });
        return { message, notification };
      });
    } catch (error) {
      // The unique index decides which concurrent request wins. Only identical retries succeed.
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2002') throw error;
      const existing = await db.chatMessage.findUnique({
        where: { conversationId_senderId_clientMsgId: key },
        include: { sender },
      });
      if (!existing) throw error;
      if (existing.content !== content) {
        return fail(res, 409, 'Conflict: message ID was already used with different content.');
      }
      res.json({ success: true, deduplicated: true, data: { ...existing, tempId: parsed.id } });
      return;
    }

    // Only a committed message can appear in the room or increment unread counts.
    const payload = { ...saved.message, tempId: parsed.id };
    const sendToRoom = deps.emitBroadcast ?? broadcast;
    const notify = deps.emitUserEvent ?? emitToUser;
    try {
      sendToRoom(conversationId, payload);
    } catch (error) {
      console.warn('[sendMessage] Room broadcast unavailable.', error);
    }
    notify(recipientId, 'notification:new', saved.notification);
    notify(recipientId, 'chat:unread_increment', { conversationId });
    res.status(201).json({ success: true, data: payload });
  } catch (error) {
    console.error('[sendMessage]', error);
    fail(res, 500, 'Failed to send message.');
  }
}

export const sendMessage = (req: Request, res: Response) => handleSendMessage(req, res);
