/** Show the unread count and open the page or conversation linked to a notification. */
import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck } from 'lucide-react';
import { useChatStore } from '../store/chatStore';
import NotificationList from './notifications/NotificationList';
import { useNotifications, type AppNotification } from './notifications/useNotifications';

export { playNotificationChime, type AppNotification } from './notifications/useNotifications';

interface NotificationBellProps {
  onOpenChat?: (conversationId?: string) => void;
  className?: string;
}

export default function NotificationBell({ onOpenChat, className = '' }: NotificationBellProps) {
  const navigate = useNavigate();
  const openChatFromStore = useChatStore((s) => s.openChat);

  const [isOpen, setIsOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const dropdownRef = useRef<HTMLDivElement>(null);
  const {
    notifications, unreadCount, loading, fetchNotifications,
    markRead, handleMarkAllRead, deleteNotification,
  } = useNotifications();

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  async function handleNotificationClick(notif: AppNotification) {
    await markRead(notif);
    setIsOpen(false);

    const conversationId = notif.linkUrl?.match(/conversationId=([^&]+)/)?.[1];
    if (conversationId) {
      const openChat = onOpenChat ?? openChatFromStore;
      openChat(conversationId);
    } else if (notif.linkUrl) {
      navigate(notif.linkUrl);
    }
  }

  return (
    <div className={`relative ${className}`} ref={dropdownRef}>
      {/* Bell Trigger Button */}
      <button
        type="button"
        onClick={() => {
          setIsOpen(!isOpen);
          if (!isOpen) void fetchNotifications();
        }}
        className="relative p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
        title="Notifications"
        aria-label="View notifications"
      >
        <Bell size={19} className={unreadCount > 0 ? 'text-indigo-600 animate-wiggle' : ''} />
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 flex h-4 min-w-[16px] px-1 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-black text-white shadow-md shadow-indigo-500/30">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown Popover */}
      {isOpen && (
        <div
          className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl z-50 overflow-hidden animate-in fade-in zoom-in-95 duration-150"
          style={{
            boxShadow: '0 25px 50px -12px rgba(0,0,0,0.7), 0 0 30px rgba(99,102,241,0.15)',
          }}
        >
          {/* Header */}
          <div className="px-4 py-3.5 border-b border-slate-800 bg-slate-900/90 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span
                className="font-bold text-white text-sm"
                style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
              >
                Notifications
              </span>
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-400 text-[11px] font-bold">
                  {unreadCount} new
                </span>
              )}
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="text-[11px] font-semibold text-slate-400 hover:text-indigo-400 flex items-center gap-1 transition-colors"
                title="Mark all notifications as read"
              >
                <CheckCheck size={13} />
                Mark all read
              </button>
            )}
          </div>

          {/* Filter Bar */}
          <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                  filter === 'all'
                    ? 'bg-slate-800 text-white border border-slate-700'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                All ({notifications.length})
              </button>
              <button
                type="button"
                onClick={() => setFilter('unread')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                  filter === 'unread'
                    ? 'bg-slate-800 text-indigo-300 border border-slate-700'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Unread ({unreadCount})
              </button>
            </div>
            <span className="text-[10px] text-slate-500 font-medium">Real-time sync</span>
          </div>

          <NotificationList
            notifications={notifications}
            loading={loading}
            filter={filter}
            onSelect={handleNotificationClick}
            onDelete={deleteNotification}
          />
        </div>
      )}
    </div>
  );
}
