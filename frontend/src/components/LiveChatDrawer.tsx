/**
 * Show the inbox or one conversation.
 * Keep unsent text here so switching chats preserves each draft.
 */
import { useState } from 'react';
import { X, MessageSquare, ChevronLeft, Circle, Sparkles, FileText } from 'lucide-react';
import ConversationList from './chat/ConversationList';
import MessageList from './chat/MessageList';
import MessageComposer from './chat/MessageComposer';
import { useConversations } from './chat/useConversations';
import { useChatMessages } from './chat/useChatMessages';

export type { ConversationItem } from './chat/useConversations';
export type { ChatSender, ChatMessage } from './chatMessageUtils';

interface LiveChatDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  initialConversationId?: string | null;
}

export default function LiveChatDrawer({ isOpen, onClose, initialConversationId }: LiveChatDrawerProps) {
  const {
    conversations, setConversations, loadingConv, activeConvId, setActiveConvId,
    currentUserRole, onlineUsers, peerDetails,
  } = useConversations(isOpen, initialConversationId);
  const { messages, loadingMsg, peerTyping, messagesEndRef, currentUserId, sendMessage } =
    useChatMessages(isOpen, activeConvId, setConversations);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const inputValue = activeConvId ? drafts[activeConvId] ?? '' : '';

  function setInputValue(text: string) {
    if (activeConvId) setDrafts((prev) => ({ ...prev, [activeConvId]: text }));
  }

  function handleSendMessage(customContent?: string, retryTempId?: string) {
    const text = (customContent ?? inputValue).trim();
    if (!text || !activeConvId || !currentUserId) return;
    if (!customContent && !retryTempId) setInputValue('');
    setShowEmojiPicker(false);
    void sendMessage(text, retryTempId);
  }

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden flex justify-end">
      {/* Translucent Backdrop */}
      <div
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm transition-opacity animate-in fade-in duration-200"
        onClick={onClose}
      />

      {/* Main Drawer Panel */}
      <div
        className="relative w-full max-w-lg bg-slate-900 border-l border-slate-800 shadow-2xl flex flex-col h-full z-10 animate-in slide-in-from-right duration-300"
        style={{ boxShadow: '-12px 0 40px -5px rgba(0,0,0,0.8)' }}
      >
        {/* Header */}
        <div className="p-4 border-b border-slate-800/90 bg-slate-900/95 backdrop-blur-md flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            {activeConvId && (
              <button
                type="button"
                onClick={() => setActiveConvId(null)}
                className="p-1.5 -ml-1 text-slate-400 hover:text-white rounded-lg hover:bg-white/10 transition-colors flex-shrink-0"
                title="Back to conversations"
              >
                <ChevronLeft size={20} />
              </button>
            )}
            <div className="min-w-0">
              {peerDetails ? (
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className="font-bold text-white text-sm truncate max-w-[200px]"
                      style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
                    >
                      {peerDetails.name}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                        peerDetails.isOnline
                          ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20'
                          : 'text-slate-400 bg-slate-800 border-slate-700'
                      }`}
                    >
                      <Circle
                        size={5}
                        className={peerDetails.isOnline ? 'fill-emerald-400 animate-pulse' : 'fill-slate-500'}
                      />
                      {peerDetails.isOnline ? 'Online' : 'Offline'}
                    </span>
                    {peerDetails.matchScore !== null && (
                      <span className="text-[10px] font-bold text-indigo-400 bg-indigo-500/10 border border-indigo-500/20 px-1.5 py-0.5 rounded">
                        {peerDetails.matchScore}% Match
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 truncate mt-0.5">{peerDetails.subtitle}</p>
                </div>
              ) : (
                <div>
                  <h2
                    className="font-bold text-white text-base flex items-center gap-2"
                    style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
                  >
                    <MessageSquare size={17} className="text-indigo-400" />
                    Messages
                  </h2>
                  <p className="text-xs text-slate-400">Direct 1-on-1 recruiter channels</p>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            {/* Quick Resume Link for Recruiter */}
            {peerDetails?.resumeUrl && (
              <a
                href={peerDetails.resumeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden sm:flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 text-xs font-semibold transition-colors"
                title="Open Candidate's Resume"
              >
                <FileText size={12} />
                <span>Resume</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-white/10 transition-colors"
              title="Close chat"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {!activeConvId ? (
          <ConversationList
            conversations={conversations}
            loadingConv={loadingConv}
            currentUserRole={currentUserRole}
            onlineUsers={onlineUsers}
            onSelect={setActiveConvId}
          />
        ) : (
          <div className="flex-1 flex flex-col min-h-0 bg-slate-950/40">
            {/* Quick Response Suggestion Chips */}
            <div className="px-4 py-2 bg-slate-900/60 border-b border-slate-800/60 flex items-center gap-2 overflow-x-auto no-scrollbar">
              <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider flex items-center gap-1 flex-shrink-0">
                <Sparkles size={11} className="text-indigo-400" />
                Quick:
              </span>
              {(currentUserRole === 'RECRUITER'
                ? [
                    'Hi! We loved your profile.',
                    'When are you free for a call?',
                    'Here is our assignment repository.',
                    'Could you share your GitHub link?',
                  ]
                : [
                    'Thank you for shortlisting me!',
                    'I am available for an interview this week.',
                    'Here is my portfolio & project link.',
                    'Happy to answer any technical questions!',
                  ]
              ).map((chip, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleSendMessage(chip)}
                  className="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-indigo-600/30 text-slate-300 hover:text-indigo-200 text-[11px] font-medium border border-slate-700/60 hover:border-indigo-500/40 transition-colors whitespace-nowrap"
                >
                  {chip}
                </button>
              ))}
            </div>

            <MessageList
              messages={messages}
              currentUserId={currentUserId}
              loadingMsg={loadingMsg}
              peerTyping={peerTyping}
              messagesEndRef={messagesEndRef}
              onRetry={handleSendMessage}
            />
            <MessageComposer
              conversationId={activeConvId}
              inputValue={inputValue}
              setInputValue={setInputValue}
              showEmojiPicker={showEmojiPicker}
              toggleEmojiPicker={() => setShowEmojiPicker((prev) => !prev)}
              onSend={() => handleSendMessage()}
            />
          </div>
        )}
      </div>
    </div>
  );
}
