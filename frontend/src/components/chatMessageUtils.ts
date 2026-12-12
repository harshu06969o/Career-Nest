/**
 * ============================================================================
 * OPTIMISTIC CHAT STATE UTILITIES (chatMessageUtils.ts)
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * - Pure, framework-free state transitions for optimistic messaging in `LiveChatDrawer`:
 *   1. `createOptimisticMessage`: Renders user input instantly using a client `tempId` (`status: 'sending'`).
 *   2. `upsertReconciledMessage`: Reconciles `tempId` with the persisted Postgres `id` cleanly
 *      whether the HTTP response OR the Socket.IO `chat:message` broadcast arrives first.
 *   3. `markOptimisticMessageFailed` / `Retrying`: Prevents late HTTP errors from overwriting
 *      messages already confirmed `'sent'` via Socket.IO, and retries under the same `tempId`.
 *   4. `reconcileScopedHistoryFetch` / `HttpSuccess` / `HttpFailure`: Drops stale async
 *      responses if the user switched conversations mid-flight.
 *
 * CONNECTS TO:
 * - `LiveChatDrawer.tsx`: Consumes all reconciliation helpers
 * - `frontend/tests/chatMessageUtils.test.ts`: Tests every race condition offline
 * ============================================================================
 */

export interface ChatSender {
  id: string;
  email: string;
  role: 'STUDENT' | 'RECRUITER' | 'ADMIN';
  studentProfile?: { firstName: string; lastName: string } | null;
  recruiterProfile?: { companyName: string; designation: string } | null;
}

export interface ChatMessage {
  id: string;
  tempId?: string;
  clientMsgId?: string | null;
  status?: 'sending' | 'sent' | 'failed';
  conversationId: string;
  senderId: string;
  content: string;
  isRead: boolean;
  readAt?: string | null;
  createdAt: string;
  sender?: ChatSender;
}

export function createOptimisticMessage(params: {
  tempId: string;
  conversationId: string;
  senderId: string;
  content: string;
  createdAt?: string;
}): ChatMessage {
  return {
    id: params.tempId,
    tempId: params.tempId,
    status: 'sending',
    conversationId: params.conversationId,
    senderId: params.senderId,
    content: params.content,
    isRead: false,
    createdAt: params.createdAt ?? new Date().toISOString(),
  };
}

function normalizePersistedMessage(msg: ChatMessage): ChatMessage {
  const tempId = msg.tempId ?? msg.clientMsgId ?? undefined;
  return {
    ...msg,
    ...(tempId !== undefined && { tempId }),
    status: 'sent',
  };
}

/**
 * Reconciles an incoming persisted message (from HTTP response or Socket.IO broadcast)
 * against optimistic in-flight messages using `id`, `tempId`, or `clientMsgId` to ensure zero duplicates
 * and deterministic chronological ordering of settled messages.
 */
export function upsertReconciledMessage(prev: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const normalized = normalizePersistedMessage(incoming);
  const incomingTempId = normalized.tempId;

  const matchIdx = prev.findIndex(
    (m) =>
      m.id === normalized.id ||
      (incomingTempId !== undefined && (m.tempId === incomingTempId || m.id === incomingTempId)),
  );

  let next: ChatMessage[];
  if (matchIdx === -1) {
    next = [...prev, normalized];
  } else {
    const prevMsg = prev[matchIdx]!;
    const mergedIsRead = Boolean(normalized.isRead || prevMsg.isRead);
    const mergedReadAt = normalized.readAt ?? prevMsg.readAt;
    next = prev.map((m, idx) =>
      idx === matchIdx
        ? {
            ...normalized,
            tempId: m.tempId ?? normalized.tempId,
            isRead: mergedIsRead,
            ...(mergedReadAt !== undefined && { readAt: mergedReadAt }),
          }
        : m,
    );
  }

  return sortChatMessages(next);
}

/**
 * Marks an in-flight optimistic message cleanly as `'failed'` ONLY while still `'sending'`.
 * Already-settled (`'sent'`) messages must never regress to `'failed'` on late HTTP errors.
 */
export function markOptimisticMessageFailed(prev: ChatMessage[], tempId: string): ChatMessage[] {
  return prev.map((m) =>
    (m.tempId === tempId || m.id === tempId) && m.status === 'sending'
      ? { ...m, status: 'failed' }
      : m,
  );
}

/**
 * Re-queues a failed message under the SAME `tempId` so retries preserve order
 * and send the identical idempotency key to the server.
 */
export function markOptimisticMessageRetrying(prev: ChatMessage[], tempId: string): ChatMessage[] {
  return prev.map((m) =>
    (m.tempId === tempId || m.id === tempId) && m.status === 'failed'
      ? { ...m, status: 'sending', createdAt: new Date().toISOString() }
      : m,
  );
}

/**
 * Merges freshly loaded server history with local `'sending'` / `'failed'` drafts
 * strictly scoped to `activeConversationId` so drafts never leak across conversations
 * and settled messages never reintroduce duplicates.
 */
export function mergeServerHistoryWithPending(
  serverMessages: ChatMessage[],
  localMessages: ChatMessage[],
  activeConversationId?: string,
): ChatMessage[] {
  const scopedServer = activeConversationId
    ? serverMessages.filter((m) => m.conversationId === activeConversationId)
    : serverMessages;
  const normalizedServer = scopedServer.map(normalizePersistedMessage);
  const serverIds = new Set(normalizedServer.map((m) => m.id));
  const serverTempIds = new Set(
    normalizedServer.map((m) => m.tempId).filter((id): id is string => Boolean(id)),
  );
  const resolvedConvId = activeConversationId ?? normalizedServer[0]?.conversationId;

  const unsentLocal = localMessages.filter((m) => {
    const isPending = m.status === 'sending' || m.status === 'failed';
    if (!isPending) return false;
    if (resolvedConvId && m.conversationId !== resolvedConvId) return false;
    if (serverIds.has(m.id)) return false;
    if (m.tempId && serverTempIds.has(m.tempId)) return false;
    return true;
  });

  return sortChatMessages([...normalizedServer, ...unsentLocal]);
}

/**
 * Applies fetched conversation history only if the caller is still viewing `requestConvId`.
 */
export function reconcileScopedHistoryFetch(params: {
  requestConvId: string;
  activeConvId: string | null;
  serverMessages: ChatMessage[];
  currentDisplayedMessages: ChatMessage[];
}): ChatMessage[] {
  if (params.activeConvId !== params.requestConvId) {
    return params.currentDisplayedMessages;
  }
  return mergeServerHistoryWithPending(
    params.serverMessages,
    params.currentDisplayedMessages,
    params.requestConvId,
  );
}

/**
 * Applies a persisted HTTP response only if the caller is still viewing `requestConvId`.
 */
export function reconcileScopedHttpSuccess(params: {
  requestConvId: string;
  activeConvId: string | null;
  persistedMessage: ChatMessage;
  currentDisplayedMessages: ChatMessage[];
}): ChatMessage[] {
  if (params.activeConvId !== params.requestConvId) {
    return params.currentDisplayedMessages;
  }
  return upsertReconciledMessage(params.currentDisplayedMessages, params.persistedMessage);
}

/**
 * Applies an HTTP send failure only if the caller is still viewing `requestConvId`
 * and the message is still in `'sending'` state.
 */
export function reconcileScopedHttpFailure(params: {
  requestConvId: string;
  activeConvId: string | null;
  tempId: string;
  currentDisplayedMessages: ChatMessage[];
}): ChatMessage[] {
  if (params.activeConvId !== params.requestConvId) {
    return params.currentDisplayedMessages;
  }
  return markOptimisticMessageFailed(params.currentDisplayedMessages, params.tempId);
}

function sortChatMessages(list: ChatMessage[]): ChatMessage[] {
  const settled: ChatMessage[] = [];
  const pending: ChatMessage[] = [];

  for (const m of list) {
    if (m.status === 'sending' || m.status === 'failed') {
      pending.push(m);
    } else {
      settled.push(m);
    }
  }

  settled.sort((a, b) => {
    const tA = Date.parse(a.createdAt);
    const tB = Date.parse(b.createdAt);
    if (Number.isFinite(tA) && Number.isFinite(tB) && tA !== tB) {
      return tA - tB;
    }
    return a.id.localeCompare(b.id);
  });

  return [...settled, ...pending];
}
