/** Load saved alerts, listen for new ones and keep the unread count in sync with user actions. */
import { useState, useEffect } from 'react';
import api from '../../lib/axios';
import { getSocket } from '../../lib/socket';

export interface AppNotification {
  id: string;
  type:
    | 'APPLICATION_SHORTLISTED'
    | 'APPLICATION_REJECTED'
    | 'NEW_APPLICATION_RECEIVED'
    | 'NEW_CHAT_MESSAGE'
    | 'CAMPUS_ANNOUNCEMENT';
  title: string;
  message: string;
  linkUrl?: string | null;
  isRead: boolean;
  createdAt: string;
}

export function playNotificationChime(): void {
  try {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;

    const ctx = new AudioContextClass();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.type = 'sine';
    // Frequency sequence: D5 note transitioning to A5 note
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.08);

    // Smooth exponential volume ramp-down to eliminate audio clicks
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);

    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // Gracefully ignore autoplay permission blocks
  }
}

export function useNotifications() {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);

  const fetchNotifications = async () => {
    try {
      setLoading(true);
      const res = await api.get<{
        success: boolean;
        data: { notifications: AppNotification[]; unreadCount: number };
      }>('/notifications');

      if (res.data.success) {
        setNotifications(res.data.data.notifications);
        setUnreadCount(res.data.data.unreadCount);
      }
    } catch (error) {
      console.warn('[NotificationBell] Failed to fetch notifications:', error);
    } finally {
      setLoading(false);
    }
  };

  // Initial load and WebSocket subscription
  useEffect(() => {
    void fetchNotifications();

    const socket = getSocket();

    // The same alert may already be in the list returned by the API.
    const handleNewNotification = (notif: AppNotification) => {
      setNotifications((prev) => [notif, ...prev.filter((n) => n.id !== notif.id)]);
      setUnreadCount((prev) => prev + 1);
      playNotificationChime();
    };

    socket.on('notification:new', handleNewNotification);

    return () => {
      socket.off('notification:new', handleNewNotification);
    };
  }, []);

  async function markRead(notif: AppNotification) {
    if (notif.isRead) return;
    try {
      await api.patch(`/notifications/${notif.id}/read`);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (error) {
      console.error('[NotificationBell] Failed to mark notification as read:', error);
    }
  }

  const handleMarkAllRead = async () => {
    try {
      await api.patch('/notifications/mark-all-read');
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch (error) {
      console.error('[NotificationBell] Failed to mark all read:', error);
    }
  };

  async function deleteNotification(notif: AppNotification) {
    try {
      await api.delete(`/notifications/${notif.id}`);
      setNotifications((prev) => prev.filter((n) => n.id !== notif.id));
      if (!notif.isRead) setUnreadCount((count) => Math.max(0, count - 1));
    } catch (error) {
      console.error('[NotificationBell] Failed to delete notification:', error);
    }
  }

  return {
    notifications, unreadCount, loading, fetchNotifications,
    markRead, handleMarkAllRead, deleteNotification,
  };
}
