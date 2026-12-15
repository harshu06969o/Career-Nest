/**
 * Render the ranked jobs passed in by the dashboard.
 * The server checks the score again on Apply.
 */
import {
  Briefcase, CheckCircle, Loader2, ChevronRight, Info, Building2, BookOpen,
  MessageSquare,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import CircularProgress from '../../components/CircularProgress';
import { type StudentProfile, type MatchedJob } from './types';
import { analyzeSkillGap, SKILL_ADVICE } from './skills';

export default function JobMatchList({
  matches,
  profile,
  loadingMatches,
  appliedJobs,
  applying,
  onApply,
  onViewDetails,
  onOpenChat,
}: {
  matches: MatchedJob[];
  profile: StudentProfile | null;
  loadingMatches: boolean;
  appliedJobs: Set<string>;
  applying: string | null;
  onApply: (id: string, title: string) => Promise<void>;
  onViewDetails: (m: MatchedJob) => void;
  onOpenChat?: (conversationId?: string) => void;
}) {
  // Skeleton loading placeholder
  if (loadingMatches) {
    return (
      <div className="space-y-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="border border-slate-200 rounded-xl p-5">
            <div className="skeleton h-4 w-1/2 mb-3" />
            <div className="skeleton h-3 w-1/3" />
          </div>
        ))}
      </div>
    );
  }

  // Empty state
  if (matches.length === 0) {
    return (
      <div className="text-center py-16">
        <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <Briefcase size={28} className="text-slate-400" />
        </div>
        <p className="font-semibold text-slate-700 text-base">No matches found</p>
        <p className="text-slate-400 text-sm mt-1">
          {!profile ? 'Upload your resume to start matching' : 'Try a different filter'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {matches.map((jobMatch, idx) => {
        const { matchScore, job, applicationStatus, conversationId } = jobMatch;
        const { matched, missing } = analyzeSkillGap(job.requiredSkills, profile?.parsedSkills ?? []);
        const isApplied = appliedJobs.has(job.id);
        const canApply = matchScore >= 50 && !isApplied;

        return (
          <div
            key={job.id}
            className={cn('job-card flex flex-col gap-4 animate-view-enter', idx < 6 && `stagger-${Math.min(idx + 1, 6)}`)}
          >
            <div className="flex flex-col sm:flex-row sm:items-start gap-4">

              {/* Match Score Gauge */}
              <div className="flex-shrink-0 flex flex-col items-center gap-1">
                <CircularProgress score={matchScore} size={72} stroke={7} />
                <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded-full',
                  matchScore >= 80 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : matchScore >= 50 ? 'bg-amber-50 text-amber-700 border border-amber-200'
                  : 'bg-red-50 text-red-700 border border-red-200')}>
                  {matchScore >= 80 ? 'Excellent' : matchScore >= 50 ? 'Good Fit' : 'Low Match'}
                </span>
              </div>

              {/* Job Details & Company Info */}
              <div className="flex-1 min-w-0">
                <h3 className="font-black text-slate-900 text-base leading-snug mb-0.5">{job.title}</h3>
                {job.recruiter?.recruiterProfile && (
                  <p className="text-sm text-slate-500 mb-2 flex items-center gap-1.5">
                    <Building2 size={12} className="text-slate-400" />
                    <span className="font-semibold text-slate-700">{job.recruiter.recruiterProfile.companyName}</span>
                    <span className="text-slate-300">·</span>
                    <span>{job.recruiter.recruiterProfile.designation}</span>
                  </p>
                )}
                {job.description && (
                  <p className="text-xs text-slate-500 leading-relaxed mb-2 line-clamp-2">
                    {job.description.slice(0, 120)}{job.description.length > 120 ? '…' : ''}
                  </p>
                )}
                <div className="flex flex-wrap gap-2 items-center">
                  <span className="text-xs bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1 font-medium text-slate-600">
                    Min CGPA: <span className="font-bold text-slate-800">{job.minCgpa}</span>
                  </span>
                  <span className="text-xs bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1 font-medium text-slate-600">
                    Exp: <span className="font-bold text-slate-800">{job.minExperience} yrs</span>
                  </span>
                  <button
                    onClick={() => onViewDetails(jobMatch)}
                    className="flex items-center gap-1 text-xs text-indigo-600 font-semibold hover:underline underline-offset-2 transition-colors"
                  >
                    <BookOpen size={11} />View Full Details
                  </button>
                </div>
              </div>

              {/* Action Buttons: Chat with Recruiter / Apply Now */}
              <div className="flex flex-col sm:flex-row items-center gap-2">
                {isApplied && applicationStatus === 'SHORTLISTED' && onOpenChat && (
                  <button
                    type="button"
                    onClick={() => onOpenChat(conversationId ?? undefined)}
                    className="flex-shrink-0 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white shadow-md shadow-indigo-600/30 transition-all duration-150 animate-pulse"
                    title="Live 1-on-1 Chat with Recruiter"
                  >
                    <MessageSquare size={13} />
                    Chat with Recruiter
                  </button>
                )}
                <button
                  onClick={() => void onApply(job.id, job.title)}
                  disabled={applying === job.id || !canApply}
                  className={cn(
                    'flex-shrink-0 flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold transition-all duration-150 w-full sm:w-auto',
                    isApplied ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-not-allowed'
                    : canApply ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm active:scale-[0.97]'
                    : 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200',
                    applying === job.id && 'opacity-70'
                  )}
                >
                  {applying === job.id ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : isApplied ? (
                    <CheckCircle size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                  {isApplied
                    ? (applicationStatus === 'SHORTLISTED' ? 'Shortlisted 🎉' : applicationStatus === 'REJECTED' ? 'Reviewed' : 'Applied')
                    : matchScore >= 50 ? 'Apply Now' : 'Below Threshold'}
                </button>
              </div>
            </div>

            {/* Skill Gap Pills & Advice */}
            <div className="pt-3 border-t border-slate-100">
              <div className="flex flex-wrap gap-1.5 mb-2">
                {matched.map(s => <span key={s} className="skill-matched">✓ {s}</span>)}
                {missing.map(s  => <span key={s} className="skill-missing">✗ {s}</span>)}
              </div>
              {missing.length === 0 && matched.length > 0 ? (
                <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3 flex items-center gap-2">
                  <CheckCircle size={13} className="text-emerald-600 flex-shrink-0" />
                  <p className="text-xs font-bold text-emerald-800">Perfect Match — all {matched.length} skills covered!</p>
                </div>
              ) : missing.length > 0 ? (
                <div className={cn('rounded-xl p-4 space-y-2 border',
                  missing.length <= 2 ? 'bg-amber-50 border-amber-100' : missing.length <= 5 ? 'bg-orange-50 border-orange-100' : 'bg-red-50 border-red-100')}>
                  <div className="flex items-center gap-2">
                    <Info size={13} className={missing.length <= 2 ? 'text-amber-600' : missing.length <= 5 ? 'text-orange-600' : 'text-red-500'} />
                    <p className={cn('text-xs font-bold uppercase tracking-wide', missing.length <= 2 ? 'text-amber-800' : missing.length <= 5 ? 'text-orange-800' : 'text-red-800')}>
                      {matched.length}/{matched.length + missing.length} matched · {missing.length} to build
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    {missing.slice(0, 3).map(skill => (
                      <div key={skill} className="flex items-start gap-2 bg-white/70 rounded-lg p-2">
                        <span className={cn('w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0', missing.length <= 2 ? 'bg-amber-400' : missing.length <= 5 ? 'bg-orange-400' : 'bg-red-400')} />
                        <div className="min-w-0">
                          <span className="text-xs font-bold text-slate-800 capitalize">{skill}</span>
                          <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                            {SKILL_ADVICE[skill.toLowerCase()] ?? `Build a project demonstrating ${skill}.`}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                  {missing.length > 3 && (
                    <p className={cn('text-xs font-medium pl-3', missing.length <= 5 ? 'text-orange-700' : 'text-red-700')}>
                      +{missing.length - 3} more — focus on above first.
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
