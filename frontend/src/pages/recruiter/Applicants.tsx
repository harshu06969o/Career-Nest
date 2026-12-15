/**
 * Search and filter candidates across postings.
 * JobPostings uses the same ApplicantRow for one job.
 */
import { useMemo } from 'react';
import { Users, Loader2, RefreshCw, Search, AlertCircle, Target } from 'lucide-react';
import { cn } from '../../lib/cn';
import { type RecruiterData } from './useRecruiterData';
import ApplicantRow from './ApplicantRow';

interface Props {
  jobCount: number;
  applicants: RecruiterData['applicants'];
  applicantActions: RecruiterData['applicantActions'];
  analytics: RecruiterData['analytics'];
}

export default function Applicants({ jobCount, applicants, applicantActions, analytics }: Props) {
  const {
    allApplicants, loadingAll, allLoaded, applicantsSearch, setApplicantsSearch,
    statusFilter, setStatusFilter, refresh,
  } = applicants;

  const filteredApplicants = useMemo(() => {
    let list = allApplicants;

    if (statusFilter !== 'ALL') {
      list = list.filter((a) => a.status === statusFilter);
    }

    if (!applicantsSearch.trim()) return list;

    const query = applicantsSearch.toLowerCase();
    return list.filter(
      (a) =>
        `${a.student.firstName} ${a.student.lastName}`.toLowerCase().includes(query) ||
        a.student.college.toLowerCase().includes(query) ||
        a.student.user.email.toLowerCase().includes(query) ||
        a.student.parsedSkills.some((s) => s.toLowerCase().includes(query))
    );
  }, [allApplicants, applicantsSearch, statusFilter]);

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1
              className="text-2xl font-black text-slate-900"
              style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.03em' }}
            >
              All Applicants
            </h1>
            <p className="text-slate-500 mt-0.5 text-sm">Every candidate who applied to your postings, AI-ranked</p>
          </div>
          <button
            onClick={refresh}
            disabled={loadingAll}
            className="p-2 rounded-xl border border-slate-200 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
          >
            <RefreshCw size={15} className={loadingAll ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Summary KPI Strip */}
      {!loadingAll && allLoaded && (
        <div className="grid grid-cols-3 gap-4 animate-view-enter">
          {[
            { label: 'Total Applicants', value: allApplicants.length, icon: <Users size={16} className="text-indigo-600" />, bg: 'bg-indigo-50' },
            { label: 'Avg Match Score',  value: `${analytics.avgScore}%`, icon: <Target size={16} className="text-emerald-600" />, bg: 'bg-emerald-50' },
            { label: 'Pending Review',   value: analytics.statusBreakdown['PENDING'] ?? 0, icon: <AlertCircle size={16} className="text-amber-600" />, bg: 'bg-amber-50' },
          ].map(({ label, value, icon, bg }) => (
            <div key={label} className="stat-card">
              <div className="flex items-center justify-between mb-2">
                <span className="type-label">{label}</span>
                <div className={cn('p-2 rounded-lg', bg)}>{icon}</div>
              </div>
              <p
                className="text-2xl font-black text-slate-900"
                style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
              >
                {value}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Search Input & Status Filter Pills */}
      {allLoaded && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 animate-view-enter stagger-2">
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search by name, college, skill, or email..."
              value={applicantsSearch}
              onChange={(e) => setApplicantsSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 transition-all"
            />
          </div>

          <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl border border-slate-200 overflow-x-auto no-scrollbar">
            {[
              { key: 'ALL', label: `All (${allApplicants.length})` },
              { key: 'PENDING', label: `Pending (${analytics.statusBreakdown['PENDING'] ?? 0})` },
              { key: 'SHORTLISTED', label: `Shortlisted (${analytics.statusBreakdown['SHORTLISTED'] ?? 0})` },
              { key: 'REJECTED', label: `Rejected (${analytics.statusBreakdown['REJECTED'] ?? 0})` },
            ].map(({ key, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key as typeof statusFilter)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-xs font-bold transition-all duration-150 whitespace-nowrap',
                  statusFilter === key
                    ? 'bg-white text-indigo-700 shadow-sm border border-indigo-100'
                    : 'text-slate-500 hover:text-slate-800'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Candidates Stream */}
      {loadingAll ? (
        <div className="enterprise-card p-12 flex flex-col items-center gap-4">
          <Loader2 size={28} className="animate-spin text-indigo-500" />
          <p className="text-sm font-medium text-slate-500">Fetching all applicants across {jobCount} postings...</p>
        </div>
      ) : !allLoaded ? (
        <div className="enterprise-card p-12 text-center">
          <Users size={32} className="text-slate-300 mx-auto mb-3" />
          <p className="font-semibold text-slate-600">No data loaded yet</p>
        </div>
      ) : filteredApplicants.length === 0 ? (
        <div className="enterprise-card p-12 text-center">
          <Search size={28} className="text-slate-300 mx-auto mb-3" />
          <p className="font-semibold text-slate-600">No applicants found</p>
          <p className="text-slate-400 text-sm mt-1">
            {applicantsSearch ? 'Try a different search term' : 'No one has applied yet'}
          </p>
        </div>
      ) : (
        <div className="enterprise-card p-6 animate-view-enter stagger-3">
          <h2 className="type-label mb-4 flex items-center gap-2">
            <Users size={12} className="text-indigo-400" />
            {filteredApplicants.length} Candidate{filteredApplicants.length !== 1 ? 's' : ''}
            {applicantsSearch && (
              <span className="normal-case text-slate-400 font-normal">matching "{applicantsSearch}"</span>
            )}
          </h2>

          <div className="space-y-3">
            {filteredApplicants.map((applicant, i) => (
              <div key={`${applicant.id}-${i}`} className={cn('animate-view-enter', `stagger-${Math.min(i + 1, 6)}`)}>
                <ApplicantRow applicant={applicant} {...applicantActions} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
