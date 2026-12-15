/**
 * Regression Tests for Chat Idempotency, Client ID Validation, Content Conflicts (409),
 * Atomic $transaction Rollback, Simultaneous Duplicate Safety, and Legacy Compatibility.
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express, { type Request, type Response } from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { handleSendMessage, type SendMessageDeps } from '../src/controllers/chat.controller.js';

interface StoredMessage {
  id: string;
  conversationId: string;
  senderId: string;
  clientMsgId: string | null;
  content: string;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
  sender: {
    id: string;
    email: string;
    role: 'STUDENT' | 'RECRUITER';
    studentProfile: { firstName: string; lastName: string } | null;
    recruiterProfile: { companyName: string; designation: string } | null;
  };
}

interface StoredNotification {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  linkUrl: string;
}

function createTransactionalInMemoryDb() {
  const recruiterId = 'recruiter_1';
  const studentId = 'student_1';
  const convId = 'conv_1';

  let conversationUpdatedAt = new Date('2026-12-08T00:00:00.000Z');
  let seq = 0;
  let txMutex = Promise.resolve();
  let messages: StoredMessage[] = [
    {
      id: 'legacy_msg_1',
      conversationId: convId,
      senderId: recruiterId,
      clientMsgId: null,
      content: 'Legacy message without clientMsgId',
      isRead: false,
      readAt: null,
      createdAt: new Date('2026-12-08T00:01:00.000Z'),
      sender: {
        id: recruiterId,
        email: 'recruiter@example.com',
        role: 'RECRUITER',
        studentProfile: null,
        recruiterProfile: { companyName: 'Acme', designation: 'EM' },
      },
    },
  ];
  let notifications: StoredNotification[] = [];
  let failNextNotificationWrite = false;
  let failNextConversationUpdate = false;

  const makeSender = (senderId: string): StoredMessage['sender'] =>
    senderId === recruiterId
      ? {
          id: recruiterId,
          email: 'recruiter@example.com',
          role: 'RECRUITER',
          studentProfile: null,
          recruiterProfile: { companyName: 'Acme', designation: 'EM' },
        }
      : {
          id: studentId,
          email: 'student@example.com',
          role: 'STUDENT',
          studentProfile: { firstName: 'Ada', lastName: 'Lovelace' },
          recruiterProfile: null,
        };

  const mockDb = {
    conversation: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        if (where.id !== convId) return null;
        return {
          id: convId,
          recruiterId,
          studentId,
          updatedAt: conversationUpdatedAt,
          application: { job: { title: 'Backend Engineer' } },
        };
      },
    },
    chatMessage: {
      findUnique: async ({
        where,
      }: {
        where: {
          conversationId_senderId_clientMsgId: {
            conversationId: string;
            senderId: string;
            clientMsgId: string;
          };
        };
      }) => {
        const key = where.conversationId_senderId_clientMsgId;
        return (
          messages.find(
            (m) =>
              m.conversationId === key.conversationId &&
              m.senderId === key.senderId &&
              m.clientMsgId === key.clientMsgId,
          ) ?? null
        );
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      // Serialize concurrent ACID transactions on the in-memory store, matching DB index locking
      const runTx = async (): Promise<T> => {
        const snapshotMessages = [...messages];
        const snapshotNotifications = [...notifications];
        const snapshotUpdatedAt = conversationUpdatedAt;

        const tx = {
          chatMessage: {
            create: async ({
              data,
            }: {
              data: { conversationId: string; senderId: string; clientMsgId?: string; content: string };
            }) => {
              await new Promise((r) => setTimeout(r, 2));
              if (data.clientMsgId) {
                const dup = messages.some(
                  (m) =>
                    m.conversationId === data.conversationId &&
                    m.senderId === data.senderId &&
                    m.clientMsgId === data.clientMsgId,
                );
                if (dup) {
                  throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
                }
              }
              seq += 1;
              const row: StoredMessage = {
                id: `msg_${seq}`,
                conversationId: data.conversationId,
                senderId: data.senderId,
                clientMsgId: data.clientMsgId ?? null,
                content: data.content,
                isRead: false,
                readAt: null,
                createdAt: new Date(),
                sender: makeSender(data.senderId),
              };
              messages.push(row);
              return row;
            },
          },
          conversation: {
            update: async ({ data }: { data: { updatedAt: Date } }) => {
              if (failNextConversationUpdate) {
                failNextConversationUpdate = false;
                throw new Error('Simulated DB error on conversation.update');
              }
              conversationUpdatedAt = data.updatedAt;
              return { id: convId, updatedAt: conversationUpdatedAt };
            },
          },
          notification: {
            create: async ({ data }: { data: Omit<StoredNotification, 'id'> }) => {
              if (failNextNotificationWrite) {
                failNextNotificationWrite = false;
                throw new Error('Simulated DB failure on notification.create');
              }
              const n: StoredNotification = { id: `notif_${notifications.length + 1}`, ...data };
              notifications.push(n);
              return n;
            },
          },
        };

        try {
          return await fn(tx);
        } catch (err) {
          messages = snapshotMessages;
          notifications = snapshotNotifications;
          conversationUpdatedAt = snapshotUpdatedAt;
          throw err;
        }
      };

      const queued = txMutex.then(runTx, runTx);
      txMutex = queued.then(
        () => undefined,
        () => undefined,
      );
      return queued;
    },
  };

  return {
    recruiterId,
    studentId,
    convId,
    db: mockDb as unknown as NonNullable<SendMessageDeps['db']>,
    getMessages: () => messages,
    getNotifications: () => notifications,
    failNextNotification: () => {
      failNextNotificationWrite = true;
    },
    failNextConversation: () => {
      failNextConversationUpdate = true;
    },
    resetNonLegacy: () => {
      messages = messages.filter((m) => m.id === 'legacy_msg_1');
      notifications = [];
    },
  };
}

describe('Chat Idempotency, Validation, Conflict (409) & Transactional Persistence', () => {
  let state = createTransactionalInMemoryDb();
  let broadcasts: Array<{ conversationId: string; payload: unknown }> = [];
  let userEvents: Array<{ userId: string; event: string; data: unknown }> = [];
  let server: HttpServer;
  let baseUrl = '';

  before(async () => {
    const app = express();
    app.use(express.json());
    app.post('/conversations/:conversationId/messages', (req: Request, res: Response) => {
      const headerUser = (req.headers['x-test-user'] as string) || state.recruiterId;
      const headerRole = ((req.headers['x-test-role'] as string) || 'RECRUITER') as
        | 'STUDENT'
        | 'RECRUITER';
      req.user = { userId: headerUser, email: `${headerUser}@example.com`, role: headerRole };
      void handleSendMessage(req, res, {
        db: state.db,
        emitBroadcast: (conversationId, payload) => broadcasts.push({ conversationId, payload }),
        emitUserEvent: (userId, event, data) => userEvents.push({ userId, event, data }),
      });
    });

    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    state.resetNonLegacy();
    broadcasts = [];
    userEvents = [];
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  async function postMessage(body: unknown, userId = state.recruiterId) {
    const res = await fetch(`${baseUrl}/conversations/${state.convId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': userId,
        'x-test-role': userId === state.studentId ? 'STUDENT' : 'RECRUITER',
      },
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      json: (await res.json()) as Record<string, unknown>,
    };
  }

  it('accepts valid tempId, clientMsgId fallback, and matching tempId + clientMsgId', async () => {
    const r1 = await postMessage({ content: 'Via tempId', tempId: 'valid-temp-1' });
    assert.equal(r1.status, 201);
    assert.equal((r1.json['data'] as { tempId: string }).tempId, 'valid-temp-1');
    assert.equal((r1.json['data'] as { clientMsgId: string }).clientMsgId, 'valid-temp-1');

    const r2 = await postMessage({ content: 'Via clientMsgId', clientMsgId: 'valid-client-2' });
    assert.equal(r2.status, 201);
    assert.equal((r2.json['data'] as { tempId: string }).tempId, 'valid-client-2');
    assert.equal((r2.json['data'] as { clientMsgId: string }).clientMsgId, 'valid-client-2');

    const r3 = await postMessage({
      content: 'Via both matching',
      tempId: 'same-id-3',
      clientMsgId: '  same-id-3  ',
    });
    assert.equal(r3.status, 201);
    assert.equal((r3.json['data'] as { clientMsgId: string }).clientMsgId, 'same-id-3');

    const max100 = 'a'.repeat(100);
    const r4 = await postMessage({ content: 'Max length 100', tempId: max100 });
    assert.equal(r4.status, 201);

    assert.equal(broadcasts.length, 4);
    assert.equal(state.getNotifications().length, 4);
  });

  it('rejects missing, conflicting, null, empty, whitespace, numeric, and >100-char IDs with HTTP 400 and zero side effects', async () => {
    const invalidPayloads: Array<{ label: string; body: Record<string, unknown> }> = [
      { label: 'conflicting tempId and clientMsgId', body: { content: 'hi', tempId: 'id-1', clientMsgId: 'id-2' } },
      { label: 'missing both IDs', body: { content: 'hi' } },
      { label: 'null tempId', body: { content: 'hi', tempId: null } },
      { label: 'null clientMsgId', body: { content: 'hi', clientMsgId: null } },
      { label: 'valid tempId with null clientMsgId', body: { content: 'hi', tempId: 'id-1', clientMsgId: null } },
      { label: 'empty string tempId', body: { content: 'hi', tempId: '' } },
      { label: 'empty string clientMsgId', body: { content: 'hi', clientMsgId: '' } },
      { label: 'whitespace-only tempId', body: { content: 'hi', tempId: '   \t  ' } },
      { label: 'numeric tempId', body: { content: 'hi', tempId: 12345 } },
      { label: 'numeric clientMsgId', body: { content: 'hi', clientMsgId: 67890 } },
      { label: 'tempId longer than 100 chars', body: { content: 'hi', tempId: 'x'.repeat(101) } },
      { label: 'clientMsgId longer than 100 chars', body: { content: 'hi', clientMsgId: 'y'.repeat(101) } },
    ];

    for (const tc of invalidPayloads) {
      const res = await postMessage(tc.body);
      assert.equal(res.status, 400, `Expected 400 for case: ${tc.label}`);
      assert.equal(res.json['success'], false);
    }

    // Legacy row untouched, zero new messages, zero notifications, zero broadcasts
    assert.equal(state.getMessages().length, 1);
    assert.equal(state.getNotifications().length, 0);
    assert.equal(broadcasts.length, 0);
    assert.equal(userEvents.length, 0);
  });

  it('deduplicates sequential and 5 simultaneous retries cleanly and returns HTTP 409 when content differs', async () => {
    // 5 simultaneous requests using same ID and same content
    const parallel = await Promise.all(
      Array.from({ length: 5 }, () =>
        postMessage({ content: 'Concurrent hello', tempId: 'parallel-race-id' }),
      ),
    );
    const statuses = parallel.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 200, 201]);

    const ids = new Set(parallel.map((r) => (r.json['data'] as { id: string }).id));
    assert.equal(ids.size, 1);

    // Sequential identical retry
    const retry = await postMessage({ content: 'Concurrent hello', tempId: 'parallel-race-id' });
    assert.equal(retry.status, 200);
    assert.equal(retry.json['deduplicated'], true);

    assert.equal(state.getMessages().filter((m) => m.id !== 'legacy_msg_1').length, 1);
    assert.equal(state.getNotifications().length, 1);
    assert.equal(broadcasts.length, 1);
    assert.equal(
      userEvents.filter((e) => e.event === 'notification:new').length,
      1,
    );

    // Reusing same tempId/clientMsgId with DIFFERENT content -> HTTP 409 Conflict
    const conflict = await postMessage({
      content: 'Altered content attempt',
      clientMsgId: 'parallel-race-id',
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json['success'], false);

    // Original persisted content and counts must remain untouched
    const persisted = state.getMessages().find((m) => m.clientMsgId === 'parallel-race-id');
    assert.equal(persisted?.content, 'Concurrent hello');
    assert.equal(state.getNotifications().length, 1);
    assert.equal(broadcasts.length, 1);
  });

  it('rolls back ChatMessage cleanly on notification write failure inside $transaction and allows clean retry', async () => {
    state.failNextNotification();
    const failed = await postMessage({ content: 'Needs atomic TX', tempId: 'tx-rollback-1' });
    assert.equal(failed.status, 500);

    // Nothing committed and nothing broadcast on rollback
    assert.equal(state.getMessages().filter((m) => m.id !== 'legacy_msg_1').length, 0);
    assert.equal(state.getNotifications().length, 0);
    assert.equal(broadcasts.length, 0);
    assert.equal(userEvents.length, 0);

    // Subsequent retry creates everything cleanly once
    const retried = await postMessage({ content: 'Needs atomic TX', tempId: 'tx-rollback-1' });
    assert.equal(retried.status, 201);
    assert.equal(state.getMessages().filter((m) => m.id !== 'legacy_msg_1').length, 1);
    assert.equal(state.getNotifications().length, 1);
    assert.equal(broadcasts.length, 1);
  });

  it('still blocks unauthorized non-participants with HTTP 403 when valid tempId is provided', async () => {
    const blocked = await postMessage(
      { content: 'Unauthorized attempt', tempId: 'intruder-1' },
      'unrelated_user_999',
    );
    assert.equal(blocked.status, 403);
    assert.equal(state.getMessages().filter((m) => m.id !== 'legacy_msg_1').length, 0);
    assert.equal(broadcasts.length, 0);
  });

  it('rolls back the message if the conversation timestamp cannot be updated', async () => {
    state.failNextConversation();
    const body = { content: 'Please confirm', tempId: 'timestamp-retry' };
    assert.equal((await postMessage(body)).status, 500);
    assert.equal(state.getMessages().some(message => message.clientMsgId === body.tempId), false);
    assert.equal(state.getNotifications().length, 0);
    assert.equal(userEvents.length, 0);
    assert.equal(broadcasts.length, 0);
    assert.equal((await postMessage(body)).status, 201);
    assert.equal(broadcasts.length, 1);
  });

  it('keeps identical client IDs independent across senders', async () => {
    const body = { content: 'Hello', clientMsgId: 'shared-client-id' };
    assert.equal((await postMessage(body, state.recruiterId)).status, 201);
    assert.equal((await postMessage(body, state.studentId)).status, 201);
    assert.equal(broadcasts.length, 2);
    assert.deepEqual(state.getNotifications().map(n => n.userId), [state.studentId, state.recruiterId]);
  });
});
