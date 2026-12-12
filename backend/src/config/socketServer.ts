/**
 * @file socketServer.ts
 * @description Real-Time WebSocket Gateway powered by Socket.io.
 *
 * Security & Scalability Design:
 *   1. Handshake JWT Verification (`io.use`): Rejects unauthenticated sockets pre-connection.
 *   2. Participant Authorization on Rooms: `chat:join` verifies conversation membership in
 *      PostgreSQL before joining `conversation:<id>`, matching REST 403 enforcement.
 *      `chat:typing` and `chat:mark_read` require active room membership or verified access.
 *   3. Peer-Scoped Presence (`presence:<userId>`): Clients subscribe only to peers returned via
 *      `presence:query`, avoiding O(N^2) global broadcast storms at 2,000+ connections.
 *   4. Low-Latency Transport: `perMessageDeflate: false` eliminates per-frame zlib CPU overhead.
 */

import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import prisma from './prismaClient.js';

let io: SocketIOServer | null = null;

/**
 * Tracks all active socket connection IDs for each user.
 * Key: userId, Value: Set of active socket IDs.
 */
const userSockets = new Map<string, Set<string>>();

// Reject non-alphanumeric IDs (such as colons `:` or spaces) to prevent Socket.IO room-prefix injection
const SAFE_ENTITY_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidEntityId(id: string | undefined): id is string {
  return typeof id === 'string' && SAFE_ENTITY_ID_REGEX.test(id);
}

export interface SocketServerOptions {
  /** Optional verifier override for isolated load/security benchmarks without live DB traffic. */
  authorizeConversation?: (conversationId: string, userId: string) => Promise<boolean>;
  /** Optional presence verifier override for isolated tests without live DB traffic. */
  authorizePresenceTargets?: (requesterId: string, targetIds: string[]) => Promise<Set<string>>;
}

async function defaultAuthorizeConversation(conversationId: string, userId: string): Promise<boolean> {
  const conv = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      OR: [{ recruiterId: userId }, { studentId: userId }],
    },
    select: { id: true },
  });
  return conv !== null;
}

async function defaultAuthorizePresenceTargets(
  requesterId: string,
  targetIds: string[],
): Promise<Set<string>> {
  const allowed = new Set<string>();
  const otherIds = targetIds.filter((id) => id !== requesterId);
  if (targetIds.includes(requesterId)) {
    allowed.add(requesterId);
  }
  if (otherIds.length === 0) {
    return allowed;
  }

  const conversations = await prisma.conversation.findMany({
    where: {
      OR: [
        { recruiterId: requesterId, studentId: { in: otherIds } },
        { studentId: requesterId, recruiterId: { in: otherIds } },
      ],
    },
    select: { recruiterId: true, studentId: true },
  });

  for (const conv of conversations) {
    if (conv.recruiterId === requesterId) allowed.add(conv.studentId);
    if (conv.studentId === requesterId) allowed.add(conv.recruiterId);
  }
  return allowed;
}

/**
 * Checks whether a given user is currently online (has at least 1 active socket connection).
 */
export function isUserOnline(userId: string): boolean {
  const socketSet = userSockets.get(userId);
  return socketSet !== undefined && socketSet.size > 0;
}

/**
 * Returns an online status dictionary for an array of user IDs.
 */
export function getOnlineUsers(userIds: string[]): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const id of userIds) {
    result[id] = isUserOnline(id);
  }
  return result;
}

/**
 * Initializes the Socket.io server and attaches it to the existing Node.js HTTP server.
 */
export function initSocketServer(
  httpServer: HttpServer,
  options?: SocketServerOptions,
): SocketIOServer {
  userSockets.clear();
  const authorizeConversation = options?.authorizeConversation ?? defaultAuthorizeConversation;
  const authorizePresenceTargets = options?.authorizePresenceTargets ?? defaultAuthorizePresenceTargets;

  const allowedOrigins = [
    process.env['FRONTEND_URL'],
    process.env['CLIENT_URL'],
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'https://career-nest-sand.vercel.app',
  ].filter(Boolean) as string[];

  io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin) || origin.endsWith('.vercel.app')) {
          return callback(null, true);
        }
        if (process.env['NODE_ENV'] !== 'production') {
          return callback(null, true);
        }
        callback(new Error(`CORS origin not allowed: ${origin}`));
      },
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    // Disable per-frame zlib compression so fan-out across 2,000+ sockets stays low-CPU and low-latency
    perMessageDeflate: false,
  });

  // ── Authentication Middleware: Verify JWT before connection is established ──
  io.use((socket: Socket, next) => {
    const authHeader = socket.handshake.headers['authorization'];
    const tokenFromAuth = socket.handshake.auth['token'] as string | undefined;

    let token = tokenFromAuth;
    if (!token && authHeader) {
      token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
    }

    if (!token) {
      return next(new Error('Authentication failed: Missing token.'));
    }

    const secret = process.env['JWT_SECRET'];
    if (!secret) {
      return next(new Error('Server configuration error: Missing JWT_SECRET.'));
    }

    try {
      const payload = jwt.verify(token, secret) as { userId: string };
      (socket as Socket & { userId: string }).userId = payload.userId;
      next();
    } catch {
      next(new Error('Authentication failed: Invalid or expired token.'));
    }
  });

  // ── Connection Event ────────────────────────────────────────────────────────
  io.on('connection', (socket) => {
    const userId = (socket as Socket & { userId: string }).userId;

    // 1. Join private notification room
    socket.join(`user:${userId}`);

    // 2. Register socket ID in presence map & notify subscribed peers only on state transitions (0 -> 1 offline-to-online)
    const wasOffline = !userSockets.has(userId) || (userSockets.get(userId)?.size ?? 0) === 0;

    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    userSockets.get(userId)!.add(socket.id);

    if (wasOffline) {
      io?.to(`presence:${userId}`).emit('presence:update', { userId, isOnline: true });
    }

    // ── Event: Join conversation room (Strict Participant Authorization) ──────
    socket.on(
      'chat:join',
      async (
        data: { conversationId?: string },
        callback?: (ack: { ok: boolean; error?: string }) => void,
      ) => {
        const conversationId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
        if (!conversationId || !isValidEntityId(conversationId)) {
          callback?.({ ok: false, error: 'Invalid conversationId' });
          return;
        }

        try {
          const isParticipant = await authorizeConversation(conversationId, userId);
          if (!isParticipant) {
            socket.emit('chat:error', {
              conversationId,
              status: 403,
              message: 'Forbidden. You are not a participant in this conversation.',
            });
            callback?.({ ok: false, error: 'Forbidden' });
            return;
          }

          await socket.join(`conversation:${conversationId}`);
          callback?.({ ok: true });
        } catch (err) {
          console.error('[Socket.io] chat:join authorization error:', err);
          callback?.({ ok: false, error: 'Authorization check failed' });
        }
      },
    );

    // ── Event: Leave a conversation room ──────────────────────────────────────
    socket.on('chat:leave', (data: { conversationId?: string }) => {
      const conversationId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
      if (isValidEntityId(conversationId)) {
        void socket.leave(`conversation:${conversationId}`);
      }
    });

    // ── Event: Typing Indicator Relay (Room Membership Required) ──────────────
    socket.on('chat:typing', (data: { conversationId?: string; isTyping: boolean }) => {
      const conversationId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
      if (!isValidEntityId(conversationId)) return;

      const roomName = `conversation:${conversationId}`;
      if (!socket.rooms.has(roomName)) return;

      socket.to(roomName).emit('chat:peer_typing', {
        conversationId,
        userId,
        isTyping: Boolean(data.isTyping),
      });
    });

    // ── Event: Read Receipt Synchronization (Participant Verified) ────────────
    socket.on(
      'chat:mark_read',
      async (
        data: { conversationId?: string },
        callback?: (ack: { ok: boolean; error?: string }) => void,
      ) => {
        const conversationId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
        if (!isValidEntityId(conversationId)) {
          callback?.({ ok: false, error: 'Invalid conversationId' });
          return;
        }

        try {
          const roomName = `conversation:${conversationId}`;
          if (!socket.rooms.has(roomName)) {
            const allowed = await authorizeConversation(conversationId, userId);
            if (!allowed) {
              socket.emit('chat:error', {
                conversationId,
                status: 403,
                message: 'Forbidden. You are not a participant in this conversation.',
              });
              callback?.({ ok: false, error: 'Forbidden' });
              return;
            }
          }

          const readTimestamp = new Date();
          const result = await prisma.chatMessage.updateMany({
            where: {
              conversationId,
              senderId: { not: userId },
              isRead: false,
            },
            data: {
              isRead: true,
              readAt: readTimestamp,
            },
          });

          if (result.count > 0) {
            socket.to(roomName).emit('chat:read_receipt', {
              conversationId,
              readBy: userId,
              readAt: readTimestamp.toISOString(),
            });
          }
          callback?.({ ok: true });
        } catch (err) {
          console.error('[Socket.io] Read receipt update error:', err);
          callback?.({ ok: false, error: 'Failed to update read status' });
        }
      },
    );

    // ── Event: Peer Presence Query & Relationship-Verified Subscription ───────
    socket.on(
      'presence:query',
      async (
        data: { userIds?: unknown[] },
        callback?: (res: Record<string, boolean> | { ok: false; error: string; deniedUserIds?: string[] }) => void,
      ) => {
        if (!Array.isArray(data?.userIds)) {
          socket.emit('presence:error', {
            status: 400,
            message: 'presence:query requires an array of userIds.',
          });
          callback?.({ ok: false, error: 'Invalid presence query' });
          return;
        }

        const trimmedIds: string[] = [];
        for (const raw of data.userIds.slice(0, 100)) {
          if (typeof raw !== 'string' || !isValidEntityId(raw.trim())) {
            socket.emit('presence:error', {
              status: 400,
              message: 'Invalid target user ID in presence query.',
            });
            callback?.({ ok: false, error: 'Invalid identifier format' });
            return;
          }
          trimmedIds.push(raw.trim());
        }

        const uniqueIds = Array.from(new Set(trimmedIds));
        if (uniqueIds.length === 0) {
          callback?.({});
          return;
        }

        try {
          const authorizedTargets = await authorizePresenceTargets(userId, uniqueIds);
          const deniedUserIds = uniqueIds.filter((targetId) => !authorizedTargets.has(targetId));

          if (deniedUserIds.length > 0) {
            socket.emit('presence:error', {
              status: 403,
              message: 'Forbidden. You can only subscribe to presence for active conversation peers.',
              deniedUserIds,
            });
            callback?.({ ok: false, error: 'Forbidden', deniedUserIds });
            return;
          }

          for (const targetId of uniqueIds) {
            await socket.join(`presence:${targetId}`);
          }

          callback?.(getOnlineUsers(uniqueIds));
        } catch (err) {
          console.error('[Socket.io] presence:query authorization error:', err);
          callback?.({ ok: false, error: 'Presence authorization check failed' });
        }
      },
    );

    // ── Event: Explicit Presence Unsubscribe ──────────────────────────────────
    socket.on(
      'presence:unsubscribe',
      (data?: { userIds?: unknown[] }, callback?: (ack: { ok: boolean }) => void) => {
        if (Array.isArray(data?.userIds)) {
          for (const rawId of data.userIds) {
            if (typeof rawId === 'string' && isValidEntityId(rawId.trim())) {
              void socket.leave(`presence:${rawId.trim()}`);
            }
          }
        } else {
          for (const room of socket.rooms) {
            if (room.startsWith('presence:')) {
              void socket.leave(room);
            }
          }
        }
        callback?.({ ok: true });
      },
    );

    // ── Event: Disconnection Cleanup Handler ──────────────────────────────────
    socket.on('disconnect', () => {
      const userConnections = userSockets.get(userId);
      if (userConnections) {
        userConnections.delete(socket.id);

        if (userConnections.size === 0) {
          userSockets.delete(userId);
          io?.to(`presence:${userId}`).emit('presence:update', { userId, isOnline: false });
        }
      }
    });
  });

  return io;
}

/**
 * Accessor: Returns the active SocketIOServer instance.
 */
export function getIO(): SocketIOServer {
  if (!io) {
    throw new Error('Socket.io server has not been initialized. Call initSocketServer(httpServer) first.');
  }
  return io;
}

/**
 * Sends a real-time event directly to all active devices/tabs of a specific user.
 */
export function emitToUser(userId: string, event: string, data: unknown): void {
  const socketIds = userSockets.get(userId);
  if (!socketIds || socketIds.size === 0) {
    return;
  }

  const ioInstance = getIO();
  for (const socketId of socketIds) {
    ioInstance.to(socketId).emit(event, data);
  }
}

/**
 * Broadcasts an event globally to all connected users.
 */
export function broadcastGlobal(event: string, data: unknown): void {
  const ioInstance = getIO();
  ioInstance.emit(event, data);
}
