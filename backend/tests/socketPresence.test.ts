/**
 * Tests for Socket.IO Presence Authorization, Room Spoofing Prevention, Unsubscribe,
 * and Disconnect Subscription Cleanup using the real `initSocketServer` implementation.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { io as ClientSocket, type Socket as ClientSocketType } from 'socket.io-client';

import { initSocketServer, isUserOnline } from '../src/config/socketServer.js';

const JWT_SECRET = process.env['JWT_SECRET'] || 'test-socket-presence-secret';
process.env['JWT_SECRET'] = JWT_SECRET;

function connectClient(port: number, userId: string): Promise<ClientSocketType> {
  const token = jwt.sign({ userId, role: 'STUDENT' }, JWT_SECRET, { expiresIn: '5m' });
  const sock = ClientSocket(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    auth: { token },
    forceNew: true,
  });
  return new Promise((resolve, reject) => {
    sock.on('connect', () => resolve(sock));
    sock.on('connect_error', reject);
  });
}

describe('Socket.IO Presence & Room Authorization', () => {
  let httpServer: HttpServer;
  let port = 0;
  let ioServer: ReturnType<typeof initSocketServer>;
  const openSockets: ClientSocketType[] = [];

  beforeEach(async () => {
    httpServer = createServer();
    // Permitted relationship rule: userA <-> userB share conversation "conv-ab";
    // userAttacker has NO shared conversation with userA or userB.
    ioServer = initSocketServer(httpServer, {
      authorizeConversation: async (conversationId, userId) =>
        conversationId === 'conv-ab' && (userId === 'userA' || userId === 'userB'),
      authorizePresenceTargets: async (requesterId, targetIds) => {
        const allowed = new Set<string>();
        for (const t of targetIds) {
          if (t === requesterId) allowed.add(t);
          if ((requesterId === 'userA' && t === 'userB') || (requesterId === 'userB' && t === 'userA')) {
            allowed.add(t);
          }
        }
        return allowed;
      },
    });
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
    port = (httpServer.address() as AddressInfo).port;
  });

  afterEach(async () => {
    while (openSockets.length > 0) {
      openSockets.pop()?.disconnect();
    }
    await new Promise<void>((r) => setTimeout(r, 30));
    httpServer.closeAllConnections?.();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });

  it('rejects unauthenticated WebSocket connections at handshake middleware', async () => {
    const rejected = await new Promise<boolean>((resolve) => {
      const sock = ClientSocket(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
      sock.on('connect_error', () => {
        sock.disconnect();
        resolve(true);
      });
      sock.on('connect', () => {
        sock.disconnect();
        resolve(false);
      });
    });
    assert.equal(rejected, true);
  });

  it('allows conversation participant to query and receive live presence updates', async () => {
    const sockA = await connectClient(port, 'userA');
    openSockets.push(sockA);

    // Query userB while offline -> returns false & subscribes to presence:userB
    const initialMap = await new Promise<Record<string, boolean>>((resolve) => {
      sockA.emit('presence:query', { userIds: ['userB'] }, resolve);
    });
    assert.deepEqual(initialMap, { userB: false });

    const wentOnlinePromise = new Promise<{ userId: string; isOnline: boolean }>((resolve) => {
      sockA.once('presence:update', resolve);
    });

    const sockB = await connectClient(port, 'userB');
    openSockets.push(sockB);
    const onlineEvt = await wentOnlinePromise;
    assert.deepEqual(onlineEvt, { userId: 'userB', isOnline: true });

    const wentOfflinePromise = new Promise<{ userId: string; isOnline: boolean }>((resolve) => {
      sockA.once('presence:update', resolve);
    });
    sockB.disconnect();
    const offlineEvt = await wentOfflinePromise;
    assert.deepEqual(offlineEvt, { userId: 'userB', isOnline: false });
  });

  it('rejects unrelated user presence subscriptions (single and mixed batches) and leaks zero updates', async () => {
    const sockAttacker = await connectClient(port, 'userAttacker');
    openSockets.push(sockAttacker);

    const errPromise = new Promise<{ status: number; deniedUserIds?: string[] }>((resolve) => {
      sockAttacker.once('presence:error', resolve);
    });

    const ack = await new Promise<{ ok: boolean; error?: string; deniedUserIds?: string[] }>((resolve) => {
      sockAttacker.emit('presence:query', { userIds: ['userA'] }, resolve);
    });

    const errEvt = await errPromise;
    assert.equal(ack.ok, false);
    assert.equal(ack.error, 'Forbidden');
    assert.deepEqual(ack.deniedUserIds, ['userA']);
    assert.equal(errEvt.status, 403);
    assert.equal(ioServer.sockets.adapter.rooms.has('presence:userA'), false);

    // Ensure mixed batch with [self, victim] ALSO rejects entirely without subscribing
    const mixedAck = await new Promise<{ ok: boolean; deniedUserIds?: string[] }>((resolve) => {
      sockAttacker.emit('presence:query', { userIds: ['userAttacker', 'userA'] }, resolve);
    });
    assert.equal(mixedAck.ok, false);
    assert.deepEqual(mixedAck.deniedUserIds, ['userA']);
    assert.equal(ioServer.sockets.adapter.rooms.has('presence:userA'), false);

    let leakedUpdate = false;
    sockAttacker.on('presence:update', () => {
      leakedUpdate = true;
    });
    const sockA = await connectClient(port, 'userA');
    openSockets.push(sockA);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(leakedUpdate, false);
  });

  it('rejects client-manipulated room names and colon-prefixed IDs in presence & chat events', async () => {
    const sockA = await connectClient(port, 'userA');
    openSockets.push(sockA);

    const badPresenceAck = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      sockA.emit('presence:query', { userIds: ['presence:userB'] }, resolve);
    });
    assert.equal(badPresenceAck.ok, false);
    assert.equal(badPresenceAck.error, 'Invalid identifier format');

    const badRoomAck = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      sockA.emit('chat:join', { conversationId: 'conversation:conv-ab' }, resolve);
    });
    assert.equal(badRoomAck.ok, false);
    assert.equal(badRoomAck.error, 'Invalid conversationId');
  });

  it('cleans up presence subscriptions on presence:unsubscribe and disconnect', async () => {
    const sockA = await connectClient(port, 'userA');
    openSockets.push(sockA);

    await new Promise((resolve) => {
      sockA.emit('presence:query', { userIds: ['userB'] }, resolve);
    });
    assert.equal(ioServer.sockets.adapter.rooms.get('presence:userB')?.size, 1);

    // Explicit unsubscribe leaves room cleanly
    await new Promise((resolve) => {
      sockA.emit('presence:unsubscribe', { userIds: ['userB'] }, resolve);
    });
    assert.equal(ioServer.sockets.adapter.rooms.has('presence:userB'), false);

    let receivedAfterUnsubscribe = false;
    sockA.on('presence:update', () => {
      receivedAfterUnsubscribe = true;
    });
    const sockB = await connectClient(port, 'userB');
    openSockets.push(sockB);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(receivedAfterUnsubscribe, false);

    // Disconnect removes user sockets map entry and room subscriptions
    await new Promise((resolve) => {
      sockA.emit('presence:query', { userIds: ['userB'] }, resolve);
    });
    assert.equal(isUserOnline('userA'), true);
    sockA.disconnect();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(isUserOnline('userA'), false);
    assert.equal(ioServer.sockets.adapter.rooms.has('presence:userB'), false);
  });
});
