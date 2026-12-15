/** Show the other person, latest message and unread count for each conversation. */
import { MessageSquare, ShieldCheck } from 'lucide-react';
import type { ConversationItem } from './useConversations';

interface Props {
  conversations: ConversationItem[];
  loadingConv: boolean;
  currentUserRole?: string;
  onlineUsers: Set<string>;
  onSelect: (id: string) => void;
}

export default function ConversationList({
  conversations, loadingConv, currentUserRole, onlineUsers, onSelect,
}: Props) {
  return (
    <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60 p-2">
      {loadingConv ? (
        <div className="py-20 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
          <span className="w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <span>Syncing conversations...</span>
        </div>
      ) : conversations.length === 0 ? (
        <div className="py-24 text-center px-6 animate-in fade-in duration-300">
          <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shadow-inner">
            <MessageSquare size={26} />
          </div>
          <h3 className="font-bold text-white text-sm mb-1.5">No Active Chats Yet</h3>
          <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed">
            {currentUserRole === 'RECRUITER'
              ? 'Shortlist a candidate to unlock a private live chat channel with them!'
              : 'Once a recruiter shortlists your application, your live chat channel will appear here!'}
          </p>
          <div className="mt-5 inline-flex items-center gap-1.5 text-[11px] text-slate-500 bg-slate-800/50 px-3 py-1.5 rounded-full border border-slate-700/50">
            <ShieldCheck size={12} className="text-emerald-400" />
            <span>Real-time End-to-End WebSocket Channel</span>
          </div>
        </div>
      ) : (
        conversations.map((conv) => {
          const isStudent = currentUserRole === 'STUDENT';
          const name = isStudent
            ? conv.application.job.recruiter.recruiterProfile?.companyName || conv.application.job.recruiter.email
            : `${conv.application.student.firstName} ${conv.application.student.lastName}`.trim() ||
              conv.application.student.user.email;
          const jobTitle = conv.application.job.title;
          const lastMsg = conv.messages[0];
          const unread = conv._count?.messages ?? 0;
          const peerId = isStudent ? conv.recruiterId : conv.studentId;
          const isOnline = onlineUsers.has(peerId);

          return (
            <div
              key={conv.id}
              onClick={() => onSelect(conv.id)}
              className="p-3.5 rounded-xl cursor-pointer hover:bg-slate-800/50 transition-all flex items-center justify-between gap-3 group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="relative w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500/20 to-purple-500/20 border border-indigo-500/30 flex items-center justify-center font-bold text-indigo-300 text-sm flex-shrink-0 shadow-sm">
                  {name.charAt(0).toUpperCase()}
                  {isOnline && (
                    <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-emerald-500 border-2 border-slate-900 rounded-full" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-bold text-sm text-slate-100 truncate group-hover:text-indigo-300 transition-colors">
                      {name}
                    </p>
                    <span className="text-[10px] text-indigo-400 font-semibold bg-indigo-500/10 px-1.5 py-0.5 rounded border border-indigo-500/20 truncate">
                      {jobTitle}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 truncate mt-0.5">
                    {lastMsg ? lastMsg.content : 'Chat channel unlocked. Say hello!'}
                  </p>
                </div>
              </div>
              {unread > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-500 text-white text-[11px] font-bold shadow-md shadow-indigo-500/30 flex-shrink-0">
                  {unread}
                </span>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
