/**
 * List the recruiter's jobs.
 * Expanding a posting requests its applicants only when needed.
 */
import {
  PlusCircle, Briefcase, Users, Loader2, RefreshCw, Search, Trash2, BookOpen, Edit3,
  PauseCircle, PlayCircle,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { type Job } from './types';
import { type RecruiterData } from './useRecruiterData';
import ApplicantRow from './ApplicantRow';

interface Props {
  jobs: Job[];
  activeJobs: number;
  loadingJobs: boolean;
  fetchJobs: () => void;
  postings: RecruiterData['postings'];
  applicantActions: RecruiterData['applicantActions'];
  onPost: () => void;
  onPreview: (job: Job) => void;
  onEdit: (job: Job) => void;
}

export default function JobPostings({
  jobs, activeJobs, loadingJobs, fetchJobs, postings, applicantActions, onPost, onPreview, onEdit,
}: Props) {
  const {
    expandedJob, toggleApplicants, applicantsByJob, loadingApplicantsFor,
    togglingJobId, handleToggleJobActive, handleDeleteJob,
  } = postings;

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <div className="flex items-center justify-between">
          <div>
            <h1
              className="text-2xl font-black text-slate-900"
              style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.03em' }}
            >
              My Postings
            </h1>
            <p className="text-slate-500 mt-0.5 text-sm">{jobs.length} total · {activeJobs} active</p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={onPost}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white text-sm font-bold rounded-xl hover:bg-indigo-700 shadow-sm transition-all"
            >
              <PlusCircle size={14} />
              New Job
            </button>
            <button
              onClick={() => void fetchJobs()}
              disabled={loadingJobs}
              className="p-2 rounded-xl border border-slate-200 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
            >
              <RefreshCw size={15} className={loadingJobs ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
      </div>

      {loadingJobs ? (
        <div className="space-y-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="skeleton h-28 rounded-xl" />
          ))}
        </div>
      ) : jobs.length === 0 ? (
        <div className="enterprise-card p-14 text-center">
          <Briefcase size={36} className="text-slate-300 mx-auto mb-4" />
          <p className="font-bold text-slate-700 text-base">No postings yet</p>
          <p className="text-slate-400 text-sm mt-1">Post your first job to start receiving AI-ranked applicants</p>
          <button onClick={onPost} className="btn-primary mt-5">Post a Job</button>
        </div>
      ) : (
        <div className="space-y-4">
          {jobs.map((job, idx) => {
            const isExpanded = expandedJob === job.id;
            const jobApplicants = applicantsByJob[job.id] ?? [];

            return (
              <div key={job.id} className={cn('enterprise-card overflow-hidden animate-view-enter', `stagger-${Math.min(idx + 1, 6)}`)}>
                <div className="p-5">
                  <div className="flex items-start justify-between gap-4 mb-3">
                    <div className="flex-1 min-w-0">
                      <h3
                        className="font-bold text-slate-900 text-base truncate"
                        style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
                      >
                        {job.title}
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Posted {new Date(job.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                      </p>
                    </div>
                    <span className={cn(
                      'flex-shrink-0 px-2.5 py-1 rounded-full text-xs font-bold border',
                      job.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'
                    )}>
                      {job.isActive ? '● Active' : '● Closed'}
                    </span>
                  </div>

                  {/* Extracted Skills */}
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {job.requiredSkills.slice(0, 5).map((skill) => (
                      <span key={skill} className="px-2 py-0.5 bg-indigo-50 border border-indigo-100 text-indigo-700 text-[11px] font-semibold rounded-md">
                        {skill}
                      </span>
                    ))}
                    {job.requiredSkills.length > 5 && (
                      <span className="text-slate-400 text-xs font-medium self-center">
                        +{job.requiredSkills.length - 5} more
                      </span>
                    )}
                  </div>

                  {/* Footer Details & Action Buttons */}
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500 pt-3 border-t border-slate-100">
                    <span>CGPA ≥ <span className="font-bold text-slate-800">{job.minCgpa}</span></span>
                    <span>Exp ≥ <span className="font-bold text-slate-800">{job.minExperience} yrs</span></span>
                    <span className="font-semibold text-emerald-700">
                      {job._count?.applications ?? 0} Applicant{(job._count?.applications ?? 0) !== 1 ? 's' : ''}
                    </span>

                    <div className="ml-auto flex items-center gap-3">
                      <button
                        onClick={() => onPreview(job)}
                        className="flex items-center gap-1 text-slate-500 font-semibold hover:text-indigo-600 transition-colors"
                      >
                        <BookOpen size={13} />
                        View JD
                      </button>
                      <button
                        onClick={() => onEdit(job)}
                        className="flex items-center gap-1 text-slate-500 font-semibold hover:text-indigo-600 transition-colors"
                      >
                        <Edit3 size={13} />
                        Edit
                      </button>
                      <button
                        disabled={togglingJobId === job.id}
                        onClick={() => void handleToggleJobActive(job)}
                        className="flex items-center gap-1 text-amber-600 font-semibold hover:text-amber-700 transition-colors disabled:opacity-50"
                      >
                        {togglingJobId === job.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : job.isActive ? (
                          <PauseCircle size={13} />
                        ) : (
                          <PlayCircle size={13} />
                        )}
                        {job.isActive ? 'Pause' : 'Reopen'}
                      </button>
                      <button
                        onClick={() => void handleDeleteJob(job.id)}
                        className="flex items-center gap-1 text-red-400 font-semibold hover:text-red-700 transition-colors"
                      >
                        <Trash2 size={13} />
                        Delete
                      </button>
                      <button
                        onClick={() => toggleApplicants(job.id)}
                        className="flex items-center gap-1 text-indigo-600 font-semibold hover:text-indigo-800 transition-colors"
                      >
                        <Users size={13} />
                        {isExpanded ? 'Hide' : 'Applicants'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Expandable Applicant Roster */}
                {isExpanded && (
                  <div className="bg-slate-50 border-t border-slate-200 p-5 animate-slide-up">
                    <h4 className="type-label mb-4 flex items-center gap-2">
                      <Search size={12} className="text-indigo-500" />
                      AI Ranked Applicants
                      {!loadingApplicantsFor && (
                        <span className="ml-auto text-indigo-600 font-bold normal-case text-sm">
                          {jobApplicants.length}
                        </span>
                      )}
                    </h4>

                    {loadingApplicantsFor === job.id ? (
                      <div className="flex items-center justify-center py-8 gap-3 text-slate-400">
                        <Loader2 size={18} className="animate-spin text-indigo-500" />
                        <span className="text-sm">Loading applicants...</span>
                      </div>
                    ) : jobApplicants.length === 0 ? (
                      <div className="text-center py-8">
                        <Users size={22} className="text-slate-300 mx-auto mb-2" />
                        <p className="text-sm text-slate-400">No applications received yet</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {jobApplicants.map((applicant) => (
                            <ApplicantRow key={applicant.id} applicant={applicant} {...applicantActions} />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
