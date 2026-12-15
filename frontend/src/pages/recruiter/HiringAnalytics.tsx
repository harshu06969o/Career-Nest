/** Turn posting and applicant data into charts of skill demand and hiring progress. */
import { Briefcase, Users, Clock, TrendingUp, CheckCircle, Zap, Award } from 'lucide-react';
import { cn } from '../../lib/cn';
import { type Job, type JobSummary } from './types';
import { type RecruiterData } from './useRecruiterData';

interface Props {
  jobs: Job[];
  summary: JobSummary;
  analytics: RecruiterData['analytics'];
}

export default function HiringAnalytics({ jobs, summary, analytics }: Props) {
  const { totalApps, activeJobs, avgDays } = summary;

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <h1
          className="text-2xl font-black text-slate-900"
          style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.03em' }}
        >
          Analytics
        </h1>
        <p className="text-slate-500 mt-0.5 text-sm">Aggregated insights from your postings</p>
      </div>

      {/* Overview Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 animate-view-enter">
        {[
          { label: 'Total Jobs',  value: jobs.length,  icon: <Briefcase size={16} className="text-indigo-600" />,  bg: 'bg-indigo-50' },
          { label: 'Active Jobs', value: activeJobs,   icon: <CheckCircle size={16} className="text-emerald-600" />, bg: 'bg-emerald-50' },
          { label: 'Total Apps',  value: totalApps,    icon: <Users size={16} className="text-violet-600" />,       bg: 'bg-violet-50' },
          { label: 'Avg Days Up', value: avgDays,      icon: <Clock size={16} className="text-amber-600" />,        bg: 'bg-amber-50' },
        ].map(({ label, value, icon, bg }, i) => (
          <div key={label} className={cn('stat-card animate-view-enter', `stagger-${i + 1}`)}>
            <div className="flex items-center justify-between mb-2">
              <span className="type-label">{label}</span>
              <div className={cn('p-2 rounded-lg', bg)}>{icon}</div>
            </div>
            <p
              className="text-3xl font-black text-slate-900"
              style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.04em' }}
            >
              {value}
            </p>
          </div>
        ))}
      </div>

      {/* Top Required Skills Frequency Chart */}
      <div className="enterprise-card p-6 animate-view-enter stagger-2">
        <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2 mb-5">
          <Zap size={15} className="text-indigo-500" />
          Top Required Skills
          <span className="type-label ml-1">across all postings</span>
        </h2>

        {analytics.topSkills.length === 0 ? (
          <p className="text-sm text-slate-400 text-center py-4">Post jobs to see skill trends</p>
        ) : (
          <div className="space-y-3">
            {analytics.topSkills.map(({ skill, count }, i) => {
              const pct = Math.round((count / jobs.length) * 100);
              return (
                <div key={skill} className={cn('animate-view-enter', `stagger-${Math.min(i + 1, 6)}`)}>
                  <div className="flex justify-between items-center mb-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-black text-slate-400 w-4">#{i + 1}</span>
                      <span className="text-sm font-semibold text-slate-700 capitalize">{skill}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-slate-400">{count}/{jobs.length} jobs</span>
                      <span className="text-sm font-black text-indigo-600">{pct}%</span>
                    </div>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full skill-bar-fill bg-gradient-to-r from-indigo-500 to-violet-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Job Performance Table */}
      {jobs.length > 0 && (
        <div className="enterprise-card p-6 animate-view-enter stagger-3">
          <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2 mb-4">
            <TrendingUp size={15} className="text-indigo-500" />
            Job Performance
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100">
                  {['Job Title', 'Posted', 'Applicants', 'Skills', 'Status'].map((h) => (
                    <th key={h} className="type-label pb-3 text-left pr-4 last:pr-0">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id} className="border-b border-slate-50 hover:bg-slate-50/50 transition-colors">
                    <td className="py-3 pr-4 font-semibold text-slate-900 max-w-[160px] truncate">{job.title}</td>
                    <td className="py-3 pr-4 text-slate-500 text-xs">
                      {new Date(job.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </td>
                    <td className="py-3 pr-4 font-bold text-indigo-600">{job._count?.applications ?? 0}</td>
                    <td className="py-3 pr-4 text-slate-500 text-xs">{job.requiredSkills.length} skills</td>
                    <td className="py-3">
                      <span className={cn(
                        'px-2 py-0.5 rounded-full text-[10px] font-bold border',
                        job.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'
                      )}>
                        {job.isActive ? 'Active' : 'Closed'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Applicant Status Breakdown */}
      {Object.keys(analytics.statusBreakdown).length > 0 && (
        <div className="enterprise-card p-6 animate-view-enter stagger-4">
          <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2 mb-4">
            <Award size={15} className="text-indigo-500" />
            Applicant Status Breakdown
          </h2>
          <div className="flex flex-wrap gap-3">
            {Object.entries(analytics.statusBreakdown).map(([status, count]) => (
              <div
                key={status}
                className={cn(
                  'px-4 py-3 rounded-xl border text-center min-w-[100px]',
                  status === 'PENDING' ? 'bg-amber-50 border-amber-200' :
                  status === 'SHORTLISTED' ? 'bg-emerald-50 border-emerald-200' : 'bg-slate-100 border-slate-200'
                )}
              >
                <p
                  className={cn(
                    'text-2xl font-black',
                    status === 'PENDING' ? 'text-amber-700' : status === 'SHORTLISTED' ? 'text-emerald-700' : 'text-slate-700'
                  )}
                  style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
                >
                  {count}
                </p>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mt-1">{status}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
