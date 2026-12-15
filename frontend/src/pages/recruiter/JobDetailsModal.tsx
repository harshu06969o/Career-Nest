/** Preview a posting's description and requirements without leaving the postings list. */
import { useEffect } from 'react';
import { FileText, X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { type Job } from './types';

export default function JobDetailsModal({ job, onClose }: { job: Job; onClose: () => void }) {
  // ESC key listener to close modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Lock body scroll while modal is visible
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in"
    >
      <div className="relative bg-white w-full sm:max-w-2xl max-h-[90vh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col animate-slide-up overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 p-6 border-b border-slate-200 flex-shrink-0">
          <div>
            <h2
              className="text-lg font-black text-slate-900"
              style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
            >
              {job.title}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Posted {new Date(job.createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          <div className="flex flex-wrap gap-2">
            <span className="bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-700">
              Min CGPA: <span className="text-indigo-700 font-black ml-0.5">{job.minCgpa}</span>
            </span>
            <span className="bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-700">
              Min Experience: <span className="text-indigo-700 font-black ml-0.5">{job.minExperience} yrs</span>
            </span>
            <span className={cn(
              'px-3 py-1.5 rounded-lg text-xs font-bold border',
              job.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'
            )}>
              {job.isActive ? '● Active' : '● Closed'}
            </span>
          </div>

          <div>
            <p className="type-label mb-2">AI-Extracted Required Skills</p>
            <div className="flex flex-wrap gap-1.5">
              {job.requiredSkills.map((skill) => (
                <span key={skill} className="px-2.5 py-1 bg-indigo-50 border border-indigo-100 text-indigo-700 text-xs font-semibold rounded-md">
                  {skill}
                </span>
              ))}
            </div>
          </div>

          <div>
            <p className="type-label mb-3 flex items-center gap-1.5">
              <FileText size={11} className="text-indigo-400" />
              Full Job Description
            </p>
            <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">{job.description}</p>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex-shrink-0 border-t border-slate-200 p-5 bg-white">
          <button
            onClick={onClose}
            className="w-full py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-sm font-semibold transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
