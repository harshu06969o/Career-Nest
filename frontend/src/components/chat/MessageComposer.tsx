/**
 * Collect text and emoji.
 * A short pause tells the other person that typing has stopped.
 */
import React, { useEffect, useRef } from 'react';
import { Send, Smile } from 'lucide-react';
import { getSocket } from '../../lib/socket';

const QUICK_EMOJIS = ['👍', '🤝', '🎯', '🎉', '📅', '🚀', '💡'];

interface Props {
  conversationId: string;
  inputValue: string;
  setInputValue: (text: string) => void;
  showEmojiPicker: boolean;
  toggleEmojiPicker: () => void;
  onSend: () => void;
}

export default function MessageComposer({
  conversationId, inputValue, setInputValue, showEmojiPicker, toggleEmojiPicker, onSend,
}: Props) {
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focusTimer = setTimeout(() => inputRef.current?.focus(), 150);
    return () => {
      clearTimeout(focusTimer);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    };
  }, [conversationId]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInputValue(e.target.value);

    const socket = getSocket();
    socket.emit('chat:typing', { conversationId, isTyping: true });

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit('chat:typing', { conversationId, isTyping: false });
    }, 1500);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <>
      {/* Quick Emoji Reaction Palette */}
      {showEmojiPicker && (
        <div className="px-4 py-2 bg-slate-900/90 border-t border-slate-800 flex items-center gap-2 overflow-x-auto no-scrollbar animate-in slide-in-from-bottom-2 duration-150">
          <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">React:</span>
          {QUICK_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => {
                setInputValue(inputValue + emoji);
                inputRef.current?.focus();
              }}
              className="p-1 hover:bg-slate-800 rounded text-sm transition-transform active:scale-125"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {/* Bottom Input Field & Send Action */}
      <div className="p-3 border-t border-slate-800 bg-slate-900/95 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleEmojiPicker}
            className={`p-2.5 rounded-xl border transition-colors ${
              showEmojiPicker
                ? 'bg-indigo-600/20 text-indigo-400 border-indigo-500/40'
                : 'bg-slate-800 hover:bg-slate-750 text-slate-400 hover:text-slate-200 border-slate-700/80'
            }`}
            title="Emoji"
          >
            <Smile size={16} />
          </button>
          <input
            ref={inputRef}
            type="text"
            value={inputValue}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder="Type a message... (Press Enter to send)"
            className="flex-1 px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700/80 text-white placeholder-slate-500 text-xs focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all"
          />
          <button
            type="button"
            disabled={!inputValue.trim()}
            onClick={onSend}
            className="p-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40 disabled:hover:bg-indigo-600 transition-all shadow-md shadow-indigo-600/30 flex-shrink-0 active:scale-95"
          >
            <Send size={15} />
          </button>
        </div>
      </div>
    </>
  );
}
