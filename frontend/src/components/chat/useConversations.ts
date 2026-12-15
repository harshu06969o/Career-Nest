/** Load the inbox and track which chat partners are online while the drawer is open. */
import { useState, useEffect, useRef } from 'react';
import api from '../../lib/axios';
import { getSocket } from '../../lib/socket';
import { useAuthStore } from '../../store/authStore';
import { type ChatMessage } from '../chatMessageUtils';

export interface ConversationItem {
  id: string;
  applicationId: string;
  recruiterId: string;
  studentId: string;
  createdAt: string;
  updatedAt: string;
  application: {
    id: string;
    status: string;
    matchScore: number | null;
    job: {
      id: string;
      title: string;
      recruiter: {
        id: string;
        email: string;
        recruiterProfile?: { companyName: string; designation: string } | null;
      };
    };
    student: {
      id: string;
      firstName: string;
      lastName: string;
      college: string;
      cgpa: number;
      resumeUrl: string | null;
      user: { id: string; email: string };
    };
  };
  messages: ChatMessage[];
  _count: { messages: number };
}

function getPeerDetails(conversation: ConversationItem, isStudent: boolean, onlineUsers: Set<string>) {
  const { student, job, matchScore } = conversation.application;
  const peerId = isStudent ? conversation.recruiterId : conversation.studentId;
  const name = isStudent
    ? job.recruiter.recruiterProfile?.companyName ?? job.recruiter.email
    : [student.firstName, student.lastName].join(' ').trim() || student.user.email;

  return {
    name,
    subtitle: isStudent ? job.title : `${job.title} · ${student.college}`,
    peerId,
    isOnline: onlineUsers.has(peerId),
    matchScore,
    resumeUrl: isStudent ? null : student.resumeUrl,
  };
}

export function useConversations(isOpen: boolean, initialConversationId?: string | null) {
  const currentUserRole = useAuthStore((s) => s.user?.role);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [loadingConv, setLoadingConv] = useState(false);
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());
  const subscribedPeersRef = useRef<Set<string>>(new Set());

  const queryAuthorizedPresence = (peerIds: string[]) => {
    const cleanIds = Array.from(new Set(peerIds.filter(Boolean)));
    if (cleanIds.length === 0) return;

    const socket = getSocket();
    // Track requests before the reply so closing the drawer also cleans up pending subscriptions.
    for (const id of cleanIds) subscribedPeersRef.current.add(id);
    socket.emit(
      'presence:query',
      { userIds: cleanIds },
      (res: Record<string, boolean> | { ok: false; error: string }) => {
        if (!res || 'error' in res) return;
        setOnlineUsers((prev) => {
          const next = new Set(prev);
          for (const [id, isOnline] of Object.entries(res)) {
            if (isOnline) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      }
    );
  };

  const fetchConversations = async () => {
    try {
      setLoadingConv(true);
      const res = await api.get<{ success: boolean; data: ConversationItem[] }>('/chat/conversations');
      if (res.data.success) {
        setConversations(res.data.data);
      }
    } catch (error) {
      console.warn('[LiveChatDrawer] Failed to fetch conversations:', error);
    } finally {
      setLoadingConv(false);
    }
  };

  const fetchSingleConversation = async (convId: string) => {
    try {
      const res = await api.get<{ success: boolean; data: ConversationItem }>(`/chat/conversations/${convId}`);
      if (res.data.success && res.data.data) {
        setConversations((prev) => {
          if (prev.some((c) => c.id === convId)) {
            return prev.map((c) => (c.id === convId ? res.data.data : c));
          }
          return [res.data.data, ...prev];
        });
      }
    } catch (error) {
      console.warn('[LiveChatDrawer] Failed to fetch single conversation:', error);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    void fetchConversations();
    if (initialConversationId) {
      setActiveConvId(initialConversationId);
    }
  }, [isOpen, initialConversationId]);

  useEffect(() => {
    if (!isOpen || !activeConvId) return;
    if (activeConvId === initialConversationId || !conversations.some((c) => c.id === activeConvId)) {
      void fetchSingleConversation(activeConvId);
    }
    setConversations((prev) =>
      prev.map((c) => (c.id === activeConvId ? { ...c, _count: { messages: 0 } } : c))
    );
  }, [isOpen, activeConvId]);

  const current = conversations.find((c) => c.id === activeConvId);
  const peerDetails = current ? getPeerDetails(current, currentUserRole === 'STUDENT', onlineUsers) : null;

  useEffect(() => {
    if (!isOpen) return;
    const peerIds = conversations.map((c) => currentUserRole === 'STUDENT' ? c.recruiterId : c.studentId);
    queryAuthorizedPresence(peerIds.filter((id) => !subscribedPeersRef.current.has(id)));
  }, [isOpen, conversations, currentUserRole]);

  useEffect(() => {
    if (!isOpen) return;
    const socket = getSocket();
    const peers = subscribedPeersRef.current;
    const refreshPresence = () => queryAuthorizedPresence([...peers]);

    const handlePresenceUpdate = (data: { userId: string; isOnline: boolean }) => {
      setOnlineUsers((prev) => {
        const next = new Set(prev);
        if (data.isOnline) next.add(data.userId);
        else next.delete(data.userId);
        return next;
      });
    };

    socket.on('connect', refreshPresence);
    socket.on('presence:update', handlePresenceUpdate);
    return () => {
      socket.off('connect', refreshPresence);
      socket.off('presence:update', handlePresenceUpdate);
      if (peers.size > 0) {
        socket.emit('presence:unsubscribe', { userIds: [...peers] });
        peers.clear();
      }
    };
  }, [isOpen]);

  return {
    conversations, setConversations, loadingConv, activeConvId, setActiveConvId,
    currentUserRole, onlineUsers, peerDetails,
  };
}
