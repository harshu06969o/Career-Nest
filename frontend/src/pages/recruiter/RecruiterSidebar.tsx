/** Let recruiters switch views and see posting and application totals at a glance. */
import { PlusCircle, Briefcase, Users, LayoutDashboard, BarChart2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { type RecruiterView, type JobSummary } from './types';

interface Props {
  activeView: RecruiterView;
  setActiveView: (view: RecruiterView) => void;
  jobCount: number;
  summary: JobSummary;
}

export default function RecruiterSidebar({ activeView, setActiveView, jobCount, summary }: Props) {
  const { totalApps, activeJobs, avgDays } = summary;
  const navItems: { view: RecruiterView; icon: React.ReactNode; label: string; badge?: number }[] = [
    { view: 'dashboard',  icon: <LayoutDashboard size={15} />, label: 'Overview' },
    { view: 'postings',   icon: <Briefcase size={15} />,       label: 'My Postings', badge: jobCount },
    { view: 'applicants', icon: <Users size={15} />,           label: 'All Applicants', badge: totalApps },
    { view: 'analytics',  icon: <BarChart2 size={15} />,       label: 'Analytics' },
    { view: 'post-job',   icon: <PlusCircle size={15} />,      label: 'Post a Job' },
  ];

  return (
    <aside className="w-56 shrink-0 hidden lg:flex flex-col gap-3 sticky top-24 self-start animate-slide-in-left">

      {/* Recruiter Identity Card */}
      <div className="enterprise-card p-5 flex flex-col items-center text-center gap-3">
        <div className="w-14 h-14 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-md ring-4 ring-indigo-100">
          <Briefcase size={24} className="text-white" />
        </div>
        <div>
          <p className="text-sm font-bold text-slate-900" style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}>
            Recruiter Portal
          </p>
          <p className="text-xs text-slate-400 mt-0.5">CareerNest ATS</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-2.5 py-1 bg-indigo-50 border border-indigo-100 text-indigo-700 text-xs font-bold rounded-full">
            {activeJobs} Active
          </span>
          <span className="px-2 py-1 bg-slate-100 text-slate-600 text-xs font-semibold rounded-full border border-slate-200">
            {totalApps} Apps
          </span>
        </div>
      </div>

      {/* View Switcher Menu */}
      <div className="enterprise-card p-2 flex flex-col gap-0.5">
        <p className="type-label px-3 py-1.5">Navigation</p>
        {navItems.map(({ view, icon, label, badge }) => (
          <button
            key={view}
            onClick={() => setActiveView(view)}
            className={cn(
              'nav-item w-full text-left',
              activeView === view && 'active',
              view === 'post-job' && activeView !== view && 'text-indigo-600 hover:bg-indigo-50'
            )}
          >
            <span className={cn('nav-icon text-slate-400', view === 'post-job' && 'text-indigo-500')}>
              {icon}
            </span>
            <span className={view === 'post-job' ? 'font-semibold' : ''}>{label}</span>
            {badge !== undefined && badge > 0 && (
              <span className="ml-auto text-[10px] font-bold bg-indigo-100 text-indigo-600 px-1.5 py-0.5 rounded-full">
                {badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Quick Summary Box */}
      <div className="enterprise-card p-4 space-y-3">
        <p className="type-label">Summary</p>
        {[
          { label: 'Active Jobs', value: activeJobs, color: 'text-emerald-700' },
          { label: 'Total Apps',  value: totalApps,  color: 'text-indigo-700' },
          { label: 'Avg Days Up', value: avgDays,    color: 'text-slate-700' },
        ].map(({ label, value, color }) => (
          <div key={label} className="flex items-center justify-between">
            <span className="text-xs text-slate-500 font-medium">{label}</span>
            <span className={cn('text-sm font-black', color)}>{value}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
