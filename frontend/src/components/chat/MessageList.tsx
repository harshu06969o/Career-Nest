/**
 * Group messages by day and show delivery status.
 * Retry reuses the temporary ID from the first attempt.
 */
import React, { useMemo } from 'react';
import { Check, CheckCheck, Briefcase, ExternalLink, Clock, AlertCircle } from 'lucide-react';
import { type ChatMessage } from '../chatMessageUtils';

function renderMessageContent(content: string) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = content.split(urlRegex);

  return parts.map((part, idx) => {
    if (urlRegex.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="underline text-indigo-300 hover:text-white font-medium break-all transition-colors inline-flex items-center gap-0.5"
        >
          {part}
          <ExternalLink size={10} className="inline ml-0.5" />
        </a>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function formatDateSeparator(dateStr: string): string {
  const messageDate = new Date(dateStr);
  const today = new Date();

  if (messageDate.toDateString() === today.toDateString()) {
    return 'Today';
  }

  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (messageDate.toDateString() === yesterday.toDateString()) {
    return 'Yesterday';
  }

  return messageDate.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

interface Props {
  messages: ChatMessage[];
  currentUserId?: string;
  loadingMsg: boolean;
  peerTyping: boolean;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
  onRetry: (content: string, tempId?: string) => void;
}

export default function MessageList({
  messages, currentUserId, loadingMsg, peerTyping, messagesEndRef, onRetry,
}: Props) {
  const messageGroups = useMemo(() => {
    const groups: { date: string; items: ChatMessage[] }[] = [];
    messages.forEach((msg) => {
      const dateKey = formatDateSeparator(msg.createdAt);
      const lastGroup = groups[groups.length - 1];

      if (lastGroup && lastGroup.date === dateKey) {
        lastGroup.items.push(msg);
      } else {
        groups.push({ date: dateKey, items: [msg] });
      }
    });
    return groups;
  }, [messages]);

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {loadingMsg ? (
        <div className="py-16 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
          <span className="w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <span>Connecting to secure chat channel...</span>
        </div>
      ) : messages.length === 0 ? (
        <div className="py-20 text-center animate-in fade-in duration-300">
          <div className="inline-flex p-3 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 mb-2">
            <Briefcase size={22} />
          </div>
          <p className="text-xs font-semibold text-slate-200">Private hiring channel established</p>
          <p className="text-[11px] text-slate-400 mt-1 max-w-xs mx-auto leading-relaxed">
            Say hello to discuss role expectations, project assignments, or interview timings.
          </p>
        </div>
      ) : (
        messageGroups.map((group, gIdx) => (
          <div key={gIdx} className="space-y-3">
            {/* Date Badge */}
            <div className="flex items-center justify-center my-3">
              <span className="px-3 py-1 rounded-full bg-slate-800/80 border border-slate-700/60 text-[10px] font-semibold text-slate-400 uppercase tracking-wider shadow-sm">
                {group.date}
              </span>
            </div>

            {/* Grouped Messages */}
            {group.items.map((msg) => {
              const isMine = msg.senderId === currentUserId;
              const time = new Date(msg.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              });

              return (
                <div key={msg.tempId ?? msg.id} className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-sm break-words transition-all ${
                      isMine
                        ? msg.status === 'failed'
                          ? 'bg-rose-700/90 text-white rounded-tr-none border border-rose-400/40'
                          : msg.status === 'sending'
                            ? 'bg-indigo-600/80 text-white rounded-tr-none shadow-indigo-600/15'
                            : 'bg-gradient-to-r from-indigo-600 to-indigo-700 text-white rounded-tr-none shadow-indigo-600/20'
                        : 'bg-slate-800 border border-slate-700/60 text-slate-100 rounded-tl-none shadow-slate-900/30'
                    }`}
                  >
                    <div>{renderMessageContent(msg.content)}</div>
                    <div
                      className={`flex items-center justify-end gap-1 mt-1 text-[9px] ${
                        isMine ? 'text-indigo-200' : 'text-slate-400'
                      }`}
                    >
                      <span>{time}</span>
                      {isMine &&
                        (msg.status === 'failed' ? (
                          <button
                            type="button"
                            onClick={() => void onRetry(msg.content, msg.tempId)}
                            className="inline-flex items-center gap-0.5 text-rose-200 hover:text-white underline font-semibold ml-1"
                            title="Retry sending"
                          >
                            <AlertCircle size={11} />
                            Retry
                          </button>
                        ) : msg.status === 'sending' ? (
                          <span title="Sending">
                            <Clock size={11} className="text-indigo-200/80" />
                          </span>
                        ) : msg.isRead ? (
                          <span title="Read">
                            <CheckCheck size={12} className="text-sky-300 font-bold" />
                          </span>
                        ) : (
                          <span title="Sent">
                            <Check size={12} className="text-indigo-200" />
                          </span>
                        ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ))
      )}

      {/* Peer Typing Animation Waves */}
      {peerTyping && (
        <div className="flex items-center gap-2 text-slate-400 text-xs pl-1 animate-in fade-in duration-150">
          <div className="flex gap-1 items-center bg-slate-800/90 px-3 py-1.5 rounded-full border border-slate-700/60 shadow-sm">
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce" style={{ animationDelay: '0ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce" style={{ animationDelay: '150ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce" style={{ animationDelay: '300ms' }} />
            <span className="ml-1.5 text-[11px] font-medium text-slate-300">typing...</span>
          </div>
        </div>
      )}
      <div ref={messagesEndRef} />
    </div>
  );
}
