/** Compare one job's requirements with the student's profile and show the available next action. */
import { useEffect } from 'react';
import {
  FileText, Zap, Briefcase, CheckCircle, Loader2, ChevronRight, Info, Building2, X,
  Award, MessageSquare,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import CircularProgress from '../../components/CircularProgress';
import { type StudentProfile, type MatchedJob } from './types';
import { analyzeSkillGap, SKILL_ADVICE } from './skills';

export default function JobDetailsModal({
  match,
  profile,
  applying,
  appliedJobs,
  onApply,
  onClose,
  onOpenChat,
}: {
  match: MatchedJob;
  profile: StudentProfile | null;
  applying: string | null;
  appliedJobs: Set<string>;
  onApply: (id: string, title: string) => Promise<void>;
  onClose: () => void;
  onOpenChat?: (conversationId?: string) => void;
}) {
  const { matchScore, job, applicationStatus, conversationId } = match;
  const isApplied   = appliedJobs.has(job.id);
  const canApply    = matchScore >= 50 && !isApplied;
  const company     = job.recruiter?.recruiterProfile?.companyName;
  const designation = job.recruiter?.recruiterProfile?.designation;
  const { matched, missing } = analyzeSkillGap(job.requiredSkills, profile?.parsedSkills ?? []);

  // Keyboard accessibility: Close on Escape key press
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Lock background scrolling while modal is open
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  return (
    <div
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in"
    >
      <div className="relative bg-white w-full sm:max-w-2xl max-h-[92vh] sm:max-h-[85vh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col animate-slide-up overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 p-6 border-b border-slate-200 flex-shrink-0">
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-black text-slate-900">{job.title}</h2>
            {company && (
              <p className="text-sm text-slate-500 mt-1 flex items-center gap-1.5">
                <Building2 size={13} className="text-slate-400" />
                <span className="font-semibold text-slate-700">{company}</span>
                {designation && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span>{designation}</span>
                  </>
                )}
              </p>
            )}
          </div>
          <div className="flex flex-col items-center gap-1 flex-shrink-0">
            <CircularProgress score={matchScore} size={60} stroke={6} />
            <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded-full',
              matchScore >= 80 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              : matchScore >= 50 ? 'bg-amber-50 text-amber-700 border border-amber-200'
              : 'bg-red-50 text-red-700 border border-red-200')}>
              {matchScore >= 80 ? 'Excellent' : matchScore >= 50 ? 'Good Fit' : 'Low Match'}
            </span>
          </div>
          <button
            onClick={onClose}
            className="flex-shrink-0 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Body Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <div className="flex flex-wrap gap-2">
            <span className="flex items-center gap-1.5 bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-700">
              <Award size={12} className="text-indigo-500" />
              Min CGPA: <span className="text-indigo-700 font-black ml-0.5">{job.minCgpa}</span>
            </span>
            <span className="flex items-center gap-1.5 bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-700">
              <Briefcase size={12} className="text-indigo-500" />
              Min Experience: <span className="text-indigo-700 font-black ml-0.5">{job.minExperience} yrs</span>
            </span>
          </div>

          <div>
            <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-3 flex items-center gap-1.5">
              <FileText size={12} className="text-indigo-400" />Job Description
            </h3>
            <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">{job.description}</p>
          </div>

          <div>
            <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-3 flex items-center gap-1.5">
              <Zap size={12} className="text-indigo-400" />Required Skills
              <span className="ml-auto text-[10px] font-bold text-slate-400 normal-case">{matched.length}/{job.requiredSkills.length} matched</span>
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {job.requiredSkills.map(skill => {
                const isMatched = matched.map(s => s.toLowerCase()).includes(skill.toLowerCase());
                return (
                  <span
                    key={skill}
                    className={cn('px-2.5 py-1 rounded-md text-xs font-semibold border',
                      isMatched ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-600 border-red-200')}
                  >
                    {isMatched ? '✓' : '✗'} {skill}
                  </span>
                );
              })}
            </div>
          </div>

          {missing.length > 0 && (
            <div className={cn('rounded-xl p-4 space-y-3 border',
              missing.length <= 2 ? 'bg-amber-50 border-amber-100' : missing.length <= 5 ? 'bg-orange-50 border-orange-100' : 'bg-red-50 border-red-100')}>
              <div className="flex items-center gap-2">
                <Info size={14} className={missing.length <= 2 ? 'text-amber-600' : missing.length <= 5 ? 'text-orange-600' : 'text-red-500'} />
                <p className={cn('text-xs font-bold uppercase tracking-wide', missing.length <= 2 ? 'text-amber-800' : missing.length <= 5 ? 'text-orange-800' : 'text-red-800')}>
                  {missing.length} skill{missing.length !== 1 ? 's' : ''} to build
                </p>
              </div>
              <div className="space-y-2">
                {missing.map(skill => (
                  <div key={skill} className="flex items-start gap-2.5 bg-white/70 rounded-lg p-2.5">
                    <span className={cn('w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0', missing.length <= 2 ? 'bg-amber-400' : missing.length <= 5 ? 'bg-orange-400' : 'bg-red-400')} />
                    <div>
                      <span className="text-xs font-bold text-slate-800 capitalize">{skill}</span>
                      <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                        {SKILL_ADVICE[skill.toLowerCase()] ?? `Build a hands-on project demonstrating ${skill}.`}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {matched.length === job.requiredSkills.length && job.requiredSkills.length > 0 && (
            <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3 flex items-start gap-2.5">
              <CheckCircle size={15} className="text-emerald-600 mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-bold text-emerald-800">Perfect Skill Match! 🎉</p>
                <p className="text-xs text-emerald-700 mt-0.5">Your resume covers every required skill.</p>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex-shrink-0 border-t border-slate-200 p-5 bg-white flex items-center gap-3">
          {isApplied && applicationStatus === 'SHORTLISTED' && onOpenChat && (
            <button
              type="button"
              onClick={() => onOpenChat(conversationId ?? undefined)}
              className="flex items-center justify-center gap-1.5 px-4 py-3 rounded-xl text-sm font-bold bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white shadow-md shadow-indigo-600/30 transition-all duration-150 animate-pulse"
            >
              <MessageSquare size={15} />
              Chat with Recruiter
            </button>
          )}
          <button
            onClick={() => void onApply(job.id, job.title)}
            disabled={applying === job.id || !canApply}
            className={cn(
              'flex-1 flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-sm font-bold transition-all duration-150',
              isApplied ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-not-allowed'
              : canApply ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm active:scale-[0.97]'
              : 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200',
              applying === job.id && 'opacity-70 cursor-not-allowed'
            )}
          >
            {applying === job.id ? <Loader2 size={16} className="animate-spin" /> : isApplied ? <CheckCircle size={16} /> : <ChevronRight size={16} />}
            {isApplied ? 'Already Applied' : matchScore >= 50 ? 'Apply Now' : 'Score Below Threshold (50%)'}
          </button>
          <button
            onClick={onClose}
            className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 text-sm font-semibold transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
