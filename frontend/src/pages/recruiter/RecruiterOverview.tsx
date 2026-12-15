/** Summarize hiring activity and link recent postings to the full list. */
import { PlusCircle, Briefcase, Users, Sparkles, RefreshCw, Clock, MessageSquare } from 'lucide-react';
import { cn } from '../../lib/cn';
import NotificationBell from '../../components/NotificationBell';
import { useChatStore } from '../../store/chatStore';
import { type Job, type RecruiterView, type JobSummary } from './types';

interface Props {
  jobs: Job[];
  loadingJobs: boolean;
  fetchJobs: () => void;
  summary: JobSummary;
  setActiveView: (view: RecruiterView) => void;
}

export default function RecruiterOverview({ jobs, loadingJobs, fetchJobs, summary, setActiveView }: Props) {
  const openChat = useChatStore((state) => state.openChat);
  const { totalApps, activeJobs, avgDays } = summary;

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1
              className="text-2xl font-black text-slate-900"
              style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.03em' }}
            >
              Recruiter Dashboard
            </h1>
            <p className="text-slate-500 mt-0.5 text-sm">Manage job postings and review AI-scored applicants</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openChat(null)}
              className="flex items-center gap-1.5 px-3 py-2 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-sm transition-all"
            >
              <MessageSquare size={14} className="text-indigo-600" />
              <span>Live Chat</span>
            </button>
            <NotificationBell onOpenChat={openChat} />
            <button
              onClick={() => setActiveView('post-job')}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white text-sm font-bold rounded-xl hover:bg-indigo-700 shadow-sm transition-all active:scale-[0.97]"
            >
              <PlusCircle size={14} />
              Post a Job
            </button>
            <button
              onClick={() => void fetchJobs()}
              disabled={loadingJobs}
              className="p-2 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
            >
              <RefreshCw size={15} className={loadingJobs ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
      </div>

      {/* Metric KPI Cards */}
      <div className="grid grid-cols-3 gap-4">
        {loadingJobs ? (
          Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="stat-card">
              <div className="skeleton h-3.5 w-20 mb-4" />
              <div className="skeleton h-10 w-16 mb-1" />
              <div className="skeleton h-3 w-28" />
            </div>
          ))
        ) : (
          [
            { label: 'Active Postings',    value: activeJobs, sub: `${jobs.length - activeJobs} inactive`, icon: <Briefcase size={18} className="text-indigo-600" />, bg: 'bg-indigo-50' },
            { label: 'Total Applications', value: totalApps,  sub: 'across all postings',                   icon: <Users size={18} className="text-emerald-600" />,  bg: 'bg-emerald-50' },
            { label: 'Avg. Days Posted',   value: avgDays,    sub: 'avg time on market',                    icon: <Clock size={18} className="text-violet-600" />,   bg: 'bg-violet-50' },
          ].map(({ label, value, sub, icon, bg }, i) => (
            <div key={label} className={cn('stat-card animate-view-enter', `stagger-${i + 1}`)}>
              <div className="flex items-center justify-between mb-3">
                <span className="type-label">{label}</span>
                <div className={cn('p-2 rounded-lg', bg)}>{icon}</div>
              </div>
              <p
                className="text-4xl font-black text-slate-900 mb-0.5 animate-count"
                style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.05em' }}
              >
                {value}
              </p>
              <p className="text-xs text-slate-400 font-medium">{sub}</p>
            </div>
          ))
        )}
      </div>

      {/* Recent Postings Card */}
      <div className="enterprise-card p-6 animate-view-enter stagger-3">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2">
            <Briefcase size={15} className="text-indigo-500" />
            Recent Postings
          </h2>
          <button onClick={() => setActiveView('postings')} className="text-xs text-indigo-600 font-semibold hover:underline">
            View All →
          </button>
        </div>

        {loadingJobs ? (
          <div className="space-y-3">
            {Array.from({ length: 2 }).map((_, i) => (
              <div key={i} className="skeleton h-20 rounded-xl" />
            ))}
          </div>
        ) : jobs.length === 0 ? (
          <div className="text-center py-10">
            <Briefcase size={28} className="text-slate-300 mx-auto mb-3" />
            <p className="font-semibold text-slate-600">No jobs posted yet</p>
            <button onClick={() => setActiveView('post-job')} className="mt-3 text-sm text-indigo-600 font-semibold hover:underline">
              Post your first job →
            </button>
          </div>
        ) : (
          jobs.slice(0, 3).map((job) => (
            <div key={job.id} className="flex items-center justify-between py-3 border-b border-slate-100 last:border-0">
              <div>
                <p className="font-bold text-slate-900 text-sm">{job.title}</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  {new Date(job.createdAt).toLocaleDateString()} · {job._count?.applications ?? 0} applicants
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className={cn(
                  'px-2 py-0.5 rounded-full text-[10px] font-bold border',
                  job.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'
                )}>
                  {job.isActive ? '● Active' : '● Closed'}
                </span>
                <button onClick={() => setActiveView('postings')} className="text-xs text-indigo-600 font-semibold hover:underline">
                  Manage →
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Platform Hiring Tips */}
      <div className="enterprise-card p-5 border-indigo-100 bg-indigo-50/50 animate-view-enter stagger-4">
        <div className="flex items-start gap-3">
          <div className="p-2 bg-indigo-100 rounded-xl flex-shrink-0">
            <Sparkles size={16} className="text-indigo-600" />
          </div>
          <div>
            <p className="font-bold text-indigo-900 text-sm">Pro Tips</p>
            <ul className="mt-2 space-y-1 text-xs text-indigo-800">
              <li>• Write comprehensive job descriptions for more accurate skill extraction.</li>
              <li>• Candidates are ranked by algorithmic match score (Skills 70% + CGPA 15% + Experience 15%).</li>
              <li>• Shortlisting immediately unlocks a real-time 1-on-1 chat drawer with the candidate.</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
