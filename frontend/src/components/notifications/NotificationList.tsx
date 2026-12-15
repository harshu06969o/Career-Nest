/**
 * Filter the inbox and display each alert.
 * The bell decides what happens when the user selects one.
 */
import {
  Bell, Sparkles, XCircle, FileText, MessageSquare, ExternalLink, Trash2, Check,
} from 'lucide-react';
import type { AppNotification } from './useNotifications';

function formatRelativeTime(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function getIcon(type: AppNotification['type']) {
  switch (type) {
    case 'APPLICATION_SHORTLISTED':
      return <Sparkles size={16} className="text-emerald-400 flex-shrink-0" />;
    case 'APPLICATION_REJECTED':
      return <XCircle size={16} className="text-rose-400 flex-shrink-0" />;
    case 'NEW_APPLICATION_RECEIVED':
      return <FileText size={16} className="text-indigo-400 flex-shrink-0" />;
    case 'NEW_CHAT_MESSAGE':
      return <MessageSquare size={16} className="text-sky-400 flex-shrink-0" />;
    default:
      return <Bell size={16} className="text-amber-400 flex-shrink-0" />;
  }
}

interface Props {
  notifications: AppNotification[];
  loading: boolean;
  filter: 'all' | 'unread';
  onSelect: (notification: AppNotification) => void;
  onDelete: (notification: AppNotification) => void;
}

export default function NotificationList({ notifications, loading, filter, onSelect, onDelete }: Props) {
  const filteredNotifications = filter === 'unread'
    ? notifications.filter((n) => !n.isRead)
    : notifications;

  return (
    <div className="max-h-[380px] overflow-y-auto divide-y divide-slate-800/60">
      {loading && notifications.length === 0 ? (
        <div className="py-12 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
          <span className="w-4 h-4 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <span>Loading notifications...</span>
        </div>
      ) : filteredNotifications.length === 0 ? (
        <div className="py-12 text-center px-4">
          <div className="w-10 h-10 mx-auto mb-2 rounded-xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-center text-slate-500">
            <Bell size={20} />
          </div>
          <p className="text-xs font-semibold text-slate-300">
            {filter === 'unread' ? 'No unread notifications' : 'All caught up!'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {filter === 'unread'
              ? 'You have read all your notifications.'
              : 'New alerts, shortlisted statuses, and chat messages will appear here.'}
          </p>
        </div>
      ) : (
        filteredNotifications.map((notif) => (
          <div
            key={notif.id}
            onClick={() => onSelect(notif)}
            className={`p-3.5 flex items-start gap-3 cursor-pointer transition-all group ${
              notif.isRead
                ? 'hover:bg-slate-800/40 opacity-75 hover:opacity-100'
                : 'bg-indigo-500/5 hover:bg-indigo-500/15 border-l-2 border-indigo-500'
            }`}
          >
            <div className="p-2 rounded-xl bg-slate-800 border border-slate-700/60 mt-0.5 flex-shrink-0 shadow-sm">
              {getIcon(notif.type)}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-1 mb-0.5">
                <p
                  className={`text-xs font-bold truncate ${
                    notif.isRead ? 'text-slate-300' : 'text-white'
                  }`}
                >
                  {notif.title}
                </p>
                <span className="text-[10px] text-slate-500 whitespace-nowrap">
                  {formatRelativeTime(notif.createdAt)}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed line-clamp-2">
                {notif.message}
              </p>
              {notif.linkUrl && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-400 mt-1 hover:text-indigo-300">
                  {notif.linkUrl.includes('conversationId=') ? 'Open live chat' : 'View details'}
                  <ExternalLink size={10} />
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-shrink-0 mt-1">
              {!notif.isRead ? (
                <span className="w-2 h-2 rounded-full bg-indigo-500 shadow-sm shadow-indigo-500/50" />
              ) : (
                <Check size={12} className="text-slate-600" />
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(notif);
                }}
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-rose-400 transition-all"
                title="Dismiss"
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
