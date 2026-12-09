/**
 * Automated Tests for Frontend Optimistic Chat Delivery, Reconciliation, Failure/Retry,
 * Chronological Ordering, and Reconnect Server-History Merging.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createOptimisticMessage,
  upsertReconciledMessage,
  markOptimisticMessageFailed,
  markOptimisticMessageRetrying,
  mergeServerHistoryWithPending,
  reconcileScopedHistoryFetch,
  reconcileScopedHttpSuccess,
  reconcileScopedHttpFailure,
  type ChatMessage,
} from '../src/components/chatMessageUtils.ts';

describe('Optimistic Chat UI State & Reconciliation', () => {
  const convId = 'conv_123';
  const senderA = 'user_A';
  const senderB = 'user_B';

  it('renders immediately with tempId + sending status and deduplicates HTTP response + Socket.IO broadcast in both arrival orders', () => {
    const tempId = 'temp-uuid-1';
    const initial = [
      createOptimisticMessage({
        tempId,
        conversationId: convId,
        senderId: senderA,
        content: 'Hello recruiter!',
        createdAt: '2026-12-08T10:00:00.000Z',
      }),
    ];

    assert.equal(initial.length, 1);
    assert.equal(initial[0]!.status, 'sending');
    assert.equal(initial[0]!.id, tempId);

    const persisted: ChatMessage = {
      id: 'db_msg_1',
      tempId,
      conversationId: convId,
      senderId: senderA,
      content: 'Hello recruiter!',
      isRead: false,
      createdAt: '2026-12-08T10:00:00.200Z',
    };

    // Case 1: Socket event arrives BEFORE HTTP response, then HTTP resolves
    const afterSocket = upsertReconciledMessage(initial, persisted);
    assert.equal(afterSocket.length, 1);
    assert.equal(afterSocket[0]!.id, 'db_msg_1');
    assert.equal(afterSocket[0]!.status, 'sent');

    const afterHttp = upsertReconciledMessage(afterSocket, persisted);
    assert.equal(afterHttp.length, 1);
    assert.equal(afterHttp[0]!.id, 'db_msg_1');
  });

  it('marks failed state cleanly, supports retry with identical tempId, and preserves chronological ordering', () => {
    const temp1 = 'temp-retry-1';
    let list: ChatMessage[] = [
      {
        id: 'db_0',
        conversationId: convId,
        senderId: senderB,
        content: 'First peer message',
        isRead: true,
        createdAt: '2026-12-08T10:00:00.000Z',
        status: 'sent',
      },
      createOptimisticMessage({
        tempId: temp1,
        conversationId: convId,
        senderId: senderA,
        content: 'Failed message to retry',
        createdAt: '2026-12-08T10:00:01.000Z',
      }),
    ];

    list = markOptimisticMessageFailed(list, temp1);
    assert.equal(list[1]!.status, 'failed');

    // Peer sends a message while ours failed
    list = upsertReconciledMessage(list, {
      id: 'db_1',
      conversationId: convId,
      senderId: senderB,
      content: 'Second peer message',
      isRead: false,
      createdAt: '2026-12-08T10:00:02.000Z',
    });
    assert.equal(list.map((m) => m.id).join(','), `db_0,db_1,${temp1}`);

    // User retries with the SAME tempId
    list = markOptimisticMessageRetrying(list, temp1);
    assert.equal(list[2]!.status, 'sending');
    assert.equal(list[2]!.tempId, temp1);

    // Server returns persisted message cleanly reconciled
    list = upsertReconciledMessage(list, {
      id: 'db_2',
      tempId: temp1,
      conversationId: convId,
      senderId: senderA,
      content: 'Failed message to retry',
      isRead: false,
      createdAt: '2026-12-08T10:00:03.000Z',
    });

    assert.equal(list.length, 3);
    assert.deepEqual(
      list.map((m) => ({ id: m.id, senderId: m.senderId, status: m.status })),
      [
        { id: 'db_0', senderId: senderB, status: 'sent' },
        { id: 'db_1', senderId: senderB, status: 'sent' },
        { id: 'db_2', senderId: senderA, status: 'sent' },
      ],
    );
  });

  it('preserves pending/failed messages across reconnect history sync without reintroducing duplicates', () => {
    const pendingTemp = 'temp-pending-offline';
    const settledTemp = 'temp-already-persisted';

    const local: ChatMessage[] = [
      createOptimisticMessage({
        tempId: settledTemp,
        conversationId: convId,
        senderId: senderA,
        content: 'Persisted before reconnect',
        createdAt: '2026-12-08T10:00:05.000Z',
      }),
      markOptimisticMessageFailed(
        [
          createOptimisticMessage({
            tempId: pendingTemp,
            conversationId: convId,
            senderId: senderA,
            content: 'Still offline draft',
            createdAt: '2026-12-08T10:00:06.000Z',
          }),
        ],
        pendingTemp,
      )[0]!,
    ];

    const serverHistory: ChatMessage[] = [
      {
        id: 'db_hist_1',
        clientMsgId: settledTemp,
        conversationId: convId,
        senderId: senderA,
        content: 'Persisted before reconnect',
        isRead: false,
        createdAt: '2026-12-08T10:00:05.100Z',
      },
    ];

    const merged = mergeServerHistoryWithPending(serverHistory, local, convId);
    assert.equal(merged.length, 2);
    assert.equal(merged[0]!.id, 'db_hist_1');
    assert.equal(merged[0]!.status, 'sent');
    assert.equal(merged[1]!.id, pendingTemp);
    assert.equal(merged[1]!.status, 'failed');
  });

  it('prevents a late HTTP timeout from overwriting an already Socket-delivered sent message, while genuine failures remain retryable', () => {
    const tempId = 'temp-sock-race';
    // 1. Add optimistic message
    let state = [
      createOptimisticMessage({
        tempId,
        conversationId: convId,
        senderId: senderA,
        content: 'Delivered via Socket first',
        createdAt: '2026-12-08T10:00:00.000Z',
      }),
    ];
    assert.equal(state[0]!.status, 'sending');

    // 2. Receive persisted Socket.IO message before HTTP resolves & 3. Reconcile
    state = upsertReconciledMessage(state, {
      id: 'db_sock_settled_1',
      tempId,
      conversationId: convId,
      senderId: senderA,
      content: 'Delivered via Socket first',
      isRead: false,
      createdAt: '2026-12-08T10:00:00.050Z',
    });
    assert.equal(state[0]!.id, 'db_sock_settled_1');
    assert.equal(state[0]!.status, 'sent');

    // 4 & 5. Simulate HTTP timeout afterward and run failure handler
    state = markOptimisticMessageFailed(state, tempId);
    state = reconcileScopedHttpFailure({
      requestConvId: convId,
      activeConvId: convId,
      tempId,
      currentDisplayedMessages: state,
    });

    // Expected: retains DB ID, remains 'sent', single item
    assert.equal(state.length, 1);
    assert.equal(state[0]!.id, 'db_sock_settled_1');
    assert.equal(state[0]!.status, 'sent');

    // Normal failure BEFORE any Socket delivery MUST still mark 'failed' and allow retry
    const failedTemp = 'temp-true-fail';
    let normalFailState = [
      createOptimisticMessage({
        tempId: failedTemp,
        conversationId: convId,
        senderId: senderA,
        content: 'Network dropped before delivery',
        createdAt: '2026-12-08T10:01:00.000Z',
      }),
    ];
    normalFailState = markOptimisticMessageFailed(normalFailState, failedTemp);
    assert.equal(normalFailState[0]!.status, 'failed');

    normalFailState = markOptimisticMessageRetrying(normalFailState, failedTemp);
    assert.equal(normalFailState[0]!.status, 'sending');
    assert.equal(normalFailState[0]!.tempId, failedTemp);
  });

  it('isolates pending drafts per conversation and ignores stale HTTP successes/failures after switching conversations', () => {
    const convA = 'conv_A';
    const convB = 'conv_B';

    // 1. Create failed pending message in conversation A
    const draftA = markOptimisticMessageFailed(
      [
        createOptimisticMessage({
          tempId: 'temp-draft-A',
          conversationId: convA,
          senderId: senderA,
          content: 'Draft only for A',
          createdAt: '2026-12-08T11:00:00.000Z',
        }),
      ],
      'temp-draft-A',
    );
    assert.equal(draftA[0]!.status, 'failed');

    // 2 & 3. Switch to conversation B and load B's message history
    let activeConvId: string = convB;
    const convBHistory: ChatMessage[] = [
      {
        id: 'db_B_1',
        conversationId: convB,
        senderId: senderB,
        content: 'Message in B',
        isRead: true,
        createdAt: '2026-12-08T11:01:00.000Z',
      },
    ];
    let displayed = reconcileScopedHistoryFetch({
      requestConvId: convB,
      activeConvId,
      serverMessages: convBHistory,
      currentDisplayedMessages: draftA,
    });

    // 4. Confirm A's draft is NOT visible in B (including when B has empty history)
    assert.equal(displayed.length, 1);
    assert.equal(displayed[0]!.id, 'db_B_1');
    assert.equal(
      mergeServerHistoryWithPending([], draftA, convB).length,
      0,
    );

    // 5 & 6. Trigger late HTTP success from A while viewing B -> B unchanged
    displayed = reconcileScopedHttpSuccess({
      requestConvId: convA,
      activeConvId,
      persistedMessage: {
        id: 'db_A_settled_late',
        tempId: 'temp-draft-A',
        conversationId: convA,
        senderId: senderA,
        content: 'Draft only for A',
        isRead: false,
        createdAt: '2026-12-08T11:00:00.200Z',
      },
      currentDisplayedMessages: displayed,
    });
    assert.equal(displayed.length, 1);
    assert.equal(displayed[0]!.id, 'db_B_1');

    // 7 & 8. Trigger late HTTP failure from A while viewing B -> B unchanged
    displayed = reconcileScopedHttpFailure({
      requestConvId: convA,
      activeConvId,
      tempId: 'temp-draft-A',
      currentDisplayedMessages: displayed,
    });
    assert.equal(displayed.length, 1);
    assert.equal(displayed[0]!.id, 'db_B_1');

    // 9. Return to A and recover its persisted server messages
    activeConvId = convA;
    displayed = reconcileScopedHistoryFetch({
      requestConvId: convA,
      activeConvId,
      serverMessages: [
        {
          id: 'db_A_settled_late',
          clientMsgId: 'temp-draft-A',
          conversationId: convA,
          senderId: senderA,
          content: 'Draft only for A',
          isRead: false,
          createdAt: '2026-12-08T11:00:00.200Z',
        },
      ],
      currentDisplayedMessages: draftA,
    });
    assert.equal(displayed.length, 1);
    assert.equal(displayed[0]!.id, 'db_A_settled_late');
    assert.equal(displayed[0]!.status, 'sent');
  });
});
