/** Authenticate connections once. Only server-authorized conversations and peers get updates. */
import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import prisma from './prismaClient.js';

let io: SocketIOServer | undefined;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function entityId(value: unknown) {
  const id = typeof value === 'string' ? value.trim() : '';
  return SAFE_ID.test(id) ? id : null;
}

// Socket.IO acknowledgements are optional. Extra client arguments are not callbacks.
function reply(callback: unknown, payload: unknown) {
  if (typeof callback === 'function') callback(payload);
}

export interface SocketServerOptions {
  authorizeConversation?: (conversationId: string, userId: string) => Promise<boolean>;
  authorizePresenceTargets?: (requesterId: string, targetIds: string[]) => Promise<Set<string>>;
}

async function authorizeConversation(conversationId: string, userId: string): Promise<boolean> {
  const conv = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      OR: [{ recruiterId: userId }, { studentId: userId }],
    },
    select: { id: true },
  });
  return conv !== null;
}

async function authorizePresenceTargets(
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

function authenticate(socket: Socket, next: (error?: Error) => void) {
  const header = socket.handshake.headers.authorization;
  const token = socket.handshake.auth?.token || header?.replace(/^Bearer /, '');
  if (!token) return next(new Error('Authentication failed: Missing token.'));
  const secret = process.env['JWT_SECRET'];
  if (!secret) return next(new Error('Server configuration error: Missing JWT_SECRET.'));

  try {
    const payload = jwt.verify(token, secret);
    const userId = typeof payload === 'object' && payload.userId;
    if (typeof userId !== 'string' || !SAFE_ID.test(userId)) throw new Error('Invalid user ID');
    socket.data.userId = userId;
  } catch {
    return next(new Error('Authentication failed: Invalid or expired token.'));
  }
  next();
}

export function initSocketServer(httpServer: HttpServer, options: SocketServerOptions = {}): SocketIOServer {
  const allowedOrigins = [
    process.env['FRONTEND_URL'],
    process.env['CLIENT_URL'],
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'https://career-nest-sand.vercel.app',
  ];
  const server = new SocketIOServer(httpServer, {
    cors: {
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin) || origin.endsWith('.vercel.app') ||
            process.env['NODE_ENV'] !== 'production') {
          return callback(null, true);
        }
        callback(new Error(`CORS origin not allowed: ${origin}`));
      },
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    perMessageDeflate: false,
  });
  io = server;
  server.use(authenticate);
  server.on('connection', socket => {
    const userId: string = socket.data.userId;
    trackPresence(server, socket, userId);
    registerChat(socket, userId, options.authorizeConversation ?? authorizeConversation);
    registerPresence(socket, userId, options.authorizePresenceTargets ?? authorizePresenceTargets);
  });
  return server;
}

function trackPresence(server: SocketIOServer, socket: Socket, userId: string) {
  const room = `user:${userId}`;
  const rooms = server.sockets.adapter.rooms;
  // All tabs share a user room. Only the first tab and the last tab change presence.
  const firstConnection = !rooms.has(room);
  socket.join(room);
  if (firstConnection) server.to(`presence:${userId}`).emit('presence:update', { userId, isOnline: true });

  socket.on('disconnect', () => {
    // Socket.IO has already removed this socket from its rooms.
    if (!rooms.has(room)) server.to(`presence:${userId}`).emit('presence:update', { userId, isOnline: false });
  });
}

function registerChat(socket: Socket, userId: string, canAccess: typeof authorizeConversation) {
  async function participant(rawId: unknown, ack: unknown) {
    const id = entityId(rawId);
    if (!id) {
      reply(ack, { ok: false, error: 'Invalid conversationId' });
      return null;
    }
    if (await canAccess(id, userId)) return id;

    void socket.leave(`conversation:${id}`);
    socket.emit('chat:error', {
      conversationId: id,
      status: 403,
      message: 'Forbidden. You are not a participant in this conversation.',
    });
    reply(ack, { ok: false, error: 'Forbidden' });
    return null;
  }

  socket.on('chat:join', async (data, ack) => {
    try {
      const id = await participant(data?.conversationId, ack);
      if (!id || !socket.connected) return;
      await socket.join(`conversation:${id}`);
      reply(ack, { ok: true });
    } catch (error) {
      console.error('[chat:join]', error);
      reply(ack, { ok: false, error: 'Authorization check failed' });
    }
  });

  socket.on('chat:leave', data => {
    const id = entityId(data?.conversationId);
    if (id) void socket.leave(`conversation:${id}`);
  });

  // A burst shares a pending check. All its events resume in order when the lookup finishes.
  const typingChecks = new Map<string, Promise<string | null>>();
  socket.on('chat:typing', async data => {
    const conversationId = entityId(data?.conversationId);
    if (!conversationId) return;
    const room = `conversation:${conversationId}`;
    if (!socket.rooms.has(room)) return;

    try {
      let check = typingChecks.get(room);
      if (!check) {
        check = participant(conversationId, undefined).finally(() => typingChecks.delete(room));
        typingChecks.set(room, check);
      }
      const authorized = await check;
      if (!authorized || !socket.rooms.has(room)) return;
      socket.to(room).emit('chat:peer_typing', { conversationId, userId, isTyping: Boolean(data.isTyping) });
    } catch (error) {
      console.error('[chat:typing]', error);
    }
  });

  socket.on('chat:mark_read', async (data, ack) => {
    try {
      const conversationId = await participant(data?.conversationId, ack);
      if (!conversationId || !socket.connected) return;
      const readAt = new Date();
      const result = await prisma.chatMessage.updateMany({
        where: { conversationId, senderId: { not: userId }, isRead: false },
        data: { isRead: true, readAt },
      });
      if (result.count > 0) {
        socket.to(`conversation:${conversationId}`).emit('chat:read_receipt', {
          conversationId, readBy: userId, readAt: readAt.toISOString(),
        });
      }
      reply(ack, { ok: true });
    } catch (error) {
      console.error('[chat:mark_read]', error);
      reply(ack, { ok: false, error: 'Failed to update read status' });
    }
  });
}

function registerPresence(socket: Socket, userId: string, allowedPeers: typeof authorizePresenceTargets) {
  socket.on('presence:query', async (data, ack) => {
    if (!Array.isArray(data?.userIds)) {
      socket.emit('presence:error', { status: 400, message: 'presence:query requires an array of userIds.' });
      return reply(ack, { ok: false, error: 'Invalid presence query' });
    }
    const ids = new Set<string>();
    for (const raw of data.userIds.slice(0, 100)) {
      const id = entityId(raw);
      if (!id) {
        socket.emit('presence:error', { status: 400, message: 'Invalid target user ID in presence query.' });
        return reply(ack, { ok: false, error: 'Invalid identifier format' });
      }
      ids.add(id);
    }
    if (!ids.size) return reply(ack, {});

    try {
      // Check the entire batch first. A denied target must leave no partial subscriptions.
      const targets = [...ids];
      const allowed = await allowedPeers(userId, targets);
      if (!socket.connected) return;
      const deniedUserIds = targets.filter(id => !allowed.has(id));
      if (deniedUserIds.length) {
        socket.emit('presence:error', {
          status: 403,
          message: 'Forbidden. You can only subscribe to presence for active conversation peers.',
          deniedUserIds,
        });
        return reply(ack, { ok: false, error: 'Forbidden', deniedUserIds });
      }
      await socket.join(targets.map(id => `presence:${id}`));
      reply(ack, Object.fromEntries(targets.map(id => [id, isUserOnline(id)])));
    } catch (error) {
      console.error('[presence:query]', error);
      reply(ack, { ok: false, error: 'Presence authorization check failed' });
    }
  });

  socket.on('presence:unsubscribe', (data, ack) => {
    if (Array.isArray(data?.userIds)) {
      for (const raw of data.userIds) {
        const id = entityId(raw);
        if (id) void socket.leave(`presence:${id}`);
      }
    } else {
      for (const room of socket.rooms) {
        if (room.startsWith('presence:')) void socket.leave(room);
      }
    }
    reply(ack, { ok: true });
  });
}

export function isUserOnline(userId: string): boolean {
  return io?.sockets.adapter.rooms.has(`user:${userId}`) ?? false;
}

export function getIO(): SocketIOServer {
  if (!io) throw new Error('Socket.io server has not been initialized. Call initSocketServer(httpServer) first.');
  return io;
}

export function emitToUser(userId: string, event: string, data: unknown): void {
  io?.to(`user:${userId}`).emit(event, data);
}
