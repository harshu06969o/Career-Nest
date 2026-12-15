/** Load one chat's history and match each local message with its HTTP or socket confirmation. */
import React, { useState, useEffect, useRef } from 'react';
import api from '../../lib/axios';
import { getSocket } from '../../lib/socket';
import { useAuthStore } from '../../store/authStore';
import { playNotificationChime } from '../NotificationBell';
import {
  createOptimisticMessage, upsertReconciledMessage, markOptimisticMessageFailed,
  markOptimisticMessageRetrying, reconcileScopedHistoryFetch,
  reconcileScopedHttpSuccess, reconcileScopedHttpFailure, type ChatMessage,
} from '../chatMessageUtils';
import type { ConversationItem } from './useConversations';

type UpdateInbox = React.Dispatch<React.SetStateAction<ConversationItem[]>>;

export function useChatMessages(isOpen: boolean, activeConvId: string | null, setConversations: UpdateInbox) {
  const currentUserId = useAuthStore((s) => s.user?.userId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMsg, setLoadingMsg] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // A reply can arrive after the user has switched conversations or closed the drawer.
  const activeConvIdRef = useRef<string | null>(null);
  const draftsByConversation = useRef<Map<string, ChatMessage[]>>(new Map());
  activeConvIdRef.current = isOpen ? activeConvId : null;

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    messagesEndRef.current?.scrollIntoView({ behavior });
  };

  function removeDraft(convId: string, messageId: string, tempId?: string) {
    const drafts = draftsByConversation.current.get(convId);
    if (!drafts) return;
    const remaining = drafts.filter((draft) =>
      draft.id !== messageId && (tempId === undefined || (draft.tempId !== tempId && draft.id !== tempId))
    );
    if (remaining.length) draftsByConversation.current.set(convId, remaining);
    else draftsByConversation.current.delete(convId);
  }

  const fetchMessages = async (convId: string) => {
    try {
      setLoadingMsg(true);
      const res = await api.get<{ success: boolean; data: ChatMessage[] }>(`/chat/conversations/${convId}/messages`);
      if (res.data.success && activeConvIdRef.current === convId) {
        const storedPending = draftsByConversation.current.get(convId) ?? [];
        const mergedPending = storedPending.filter((d) => d.conversationId === convId);

        setMessages((prev) => {
          const isPending = (m: ChatMessage) =>
            m.conversationId === convId && (m.status === 'sending' || m.status === 'failed');
          const prevSameConvPending = prev.filter(isPending);
          const candidatePending =
            prevSameConvPending.length > 0 ? prevSameConvPending : mergedPending;

          const reconciled = reconcileScopedHistoryFetch({
            requestConvId: convId,
            activeConvId: activeConvIdRef.current,
            serverMessages: res.data.data,
            currentDisplayedMessages: candidatePending,
          });

          const stillPending = reconciled.filter(isPending);
          if (stillPending.length > 0) {
            draftsByConversation.current.set(convId, stillPending);
          } else {
            draftsByConversation.current.delete(convId);
          }
          return reconciled;
        });
        setTimeout(() => scrollToBottom('auto'), 80);
      }
    } catch (error) {
      console.warn('[LiveChatDrawer] Failed to load messages:', error);
    } finally {
      if (activeConvIdRef.current === convId) {
        setLoadingMsg(false);
      }
    }
  };

  useEffect(() => {
    if (!isOpen || !activeConvId) {
      activeConvIdRef.current = null;
      setPeerTyping(false);
      if (!activeConvId) setMessages([]);
      return undefined;
    }

    const convId = activeConvId;
    activeConvIdRef.current = convId;
    setPeerTyping(false);
    // Immediately reset view to only pending drafts belonging to this conversation
    setMessages(draftsByConversation.current.get(convId) ?? []);

    void fetchMessages(convId);

    const socket = getSocket();
    const joinAndSyncRoom = () => {
      if (activeConvIdRef.current !== convId) return;
      socket.emit('chat:join', { conversationId: convId }, (ack?: { ok: boolean }) => {
        if (ack?.ok !== false && activeConvIdRef.current === convId) {
          socket.emit('chat:mark_read', { conversationId: convId });
        }
      });
    };

    const handleReconnectSync = () => {
      if (activeConvIdRef.current !== convId) return;
      joinAndSyncRoom();
      void fetchMessages(convId);
    };

    joinAndSyncRoom();
    socket.on('connect', handleReconnectSync);

    return () => {
      socket.off('connect', handleReconnectSync);
      socket.emit('chat:leave', { conversationId: convId });
    };
  }, [isOpen, activeConvId]);

  useEffect(() => {
    const socket = getSocket();

    const handleNewMessage = (msg: ChatMessage) => {
      const msgTempId = msg.tempId ?? msg.clientMsgId ?? undefined;
      removeDraft(msg.conversationId, msg.id, msgTempId);

      if (msg.conversationId === activeConvIdRef.current) {
        setMessages((prev) => upsertReconciledMessage(prev, msg));
        scrollToBottom('smooth');

        if (msg.senderId !== currentUserId) {
          playNotificationChime();
          socket.emit('chat:mark_read', { conversationId: msg.conversationId });
        }
      } else {
        // Increment unread badge in inbox list
        setConversations((prev) =>
          prev.map((c) =>
            c.id === msg.conversationId
              ? { ...c, messages: [msg], _count: { messages: (c._count?.messages ?? 0) + 1 } }
              : c
          )
        );
        if (msg.senderId !== currentUserId) {
          playNotificationChime();
        }
      }
    };

    const handlePeerTyping = (data: { conversationId: string; userId: string; isTyping: boolean }) => {
      if (data.conversationId === activeConvIdRef.current && data.userId !== currentUserId) {
        setPeerTyping(data.isTyping);
      }
    };

    const handleReadReceipt = (data: { conversationId: string; readBy: string; readAt: string }) => {
      if (data.conversationId === activeConvIdRef.current) {
        setMessages((prev) =>
          prev.map((m) =>
            m.senderId === currentUserId ? { ...m, isRead: true, readAt: data.readAt } : m
          )
        );
      }
    };

    socket.on('chat:message', handleNewMessage);
    socket.on('chat:peer_typing', handlePeerTyping);
    socket.on('chat:read_receipt', handleReadReceipt);

    return () => {
      socket.off('chat:message', handleNewMessage);
      socket.off('chat:peer_typing', handlePeerTyping);
      socket.off('chat:read_receipt', handleReadReceipt);
    };
  }, [currentUserId, setConversations]);

  async function sendMessage(content: string, retryTempId?: string) {
    const targetConvId = activeConvIdRef.current;
    if (!content || !targetConvId || !currentUserId) return;

    // A retry represents the same send. The server uses this ID to prevent a duplicate row.
    const tempId =
      retryTempId ??
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `temp-${crypto.randomUUID()}`
        : `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

    const socket = getSocket();
    socket.emit('chat:typing', { conversationId: targetConvId, isTyping: false });

    // Add the same optimistic message to the visible list and to this conversation's drafts.
    const draft = createOptimisticMessage({
      tempId,
      conversationId: targetConvId,
      senderId: currentUserId,
      content,
    });
    const addDraft = (items: ChatMessage[]) =>
      retryTempId ? markOptimisticMessageRetrying(items, retryTempId) : [...items, draft];

    const pending = draftsByConversation.current.get(targetConvId) ?? [];
    draftsByConversation.current.set(targetConvId, addDraft(pending));
    setMessages(addDraft);
    setTimeout(() => scrollToBottom('smooth'), 10);

    try {
      const res = await api.post<{ success: boolean; data: ChatMessage }>(
        `/chat/conversations/${targetConvId}/messages`,
        { content, tempId }
      );

      if (res.data.success && res.data.data) {
        const persisted = res.data.data;
        removeDraft(targetConvId, persisted.id, tempId);

        setMessages((prev) =>
          reconcileScopedHttpSuccess({
            requestConvId: targetConvId,
            activeConvId: activeConvIdRef.current,
            persistedMessage: persisted,
            currentDisplayedMessages: prev,
          })
        );
        setConversations((prev) =>
          prev.map((c) =>
            c.id === targetConvId ? { ...c, messages: [persisted] } : c
          )
        );
      }
    } catch (error) {
      console.error('[LiveChatDrawer] Error sending message:', error);
      const drafts = draftsByConversation.current.get(targetConvId) ?? [];
      const updatedDrafts = markOptimisticMessageFailed(drafts, tempId);
      if (updatedDrafts.length > 0) draftsByConversation.current.set(targetConvId, updatedDrafts);

      setMessages((prev) =>
        reconcileScopedHttpFailure({
          requestConvId: targetConvId,
          activeConvId: activeConvIdRef.current,
          tempId,
          currentDisplayedMessages: prev,
        })
      );
    }
  }

  return { messages, loadingMsg, peerTyping, messagesEndRef, currentUserId, sendMessage };
}
