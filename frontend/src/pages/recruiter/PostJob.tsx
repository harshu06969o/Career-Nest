/**
 * Collect a job description and optional requirements.
 * The dashboard submits the draft.
 */
import { type FormEvent } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { type JobDraft } from './types';

interface Props {
  draft: JobDraft;
  setDraft: (draft: JobDraft) => void;
  submitting: boolean;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
}

export default function PostJob({ draft, setDraft, submitting, onSubmit, onCancel }: Props) {
  const { title, description, minCgpa, minExp } = draft;

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <h1
          className="text-2xl font-black text-slate-900"
          style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.03em' }}
        >
          Post a New Job
        </h1>
        <p className="text-slate-500 mt-0.5 text-sm flex items-center gap-1.5">
          <Sparkles size={13} className="text-indigo-500" />
          AI will automatically extract required skills and criteria from your description
        </p>
      </div>

      <div className="enterprise-card p-8 animate-view-enter stagger-1">
        <form onSubmit={onSubmit} className="space-y-6 max-w-2xl">
          {/* Job Title */}
          <div>
            <label className="type-label block mb-2">Job Title *</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              required
              placeholder="e.g. Full Stack Developer Intern"
              className="w-full bg-white border border-slate-300 rounded-xl px-4 py-3 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all"
            />
          </div>

          {/* Job Description */}
          <div>
            <label className="type-label block mb-2">Job Description *</label>
            <div className="relative">
              <textarea
                value={description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                required
                rows={8}
                placeholder={`Describe the role and requirements.\n\nExample:\nWe are looking for a React/Node.js developer...\n\nRequired Skills: React, TypeScript, PostgreSQL, REST APIs\nMin CGPA: 7.5\nExperience: 1+ year`}
                className="w-full bg-white border border-slate-300 rounded-xl px-4 py-3 text-sm text-slate-900 placeholder-slate-400 resize-y focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all"
              />
              {description.length > 0 && (
                <span className="absolute bottom-3 right-3 text-[10px] text-slate-400 font-medium">
                  {description.length} chars
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1.5 flex items-center gap-1">
              <Sparkles size={10} className="text-indigo-400" />
              The more detail you provide, the more accurately AI extracts required technical skills
            </p>
          </div>

          {/* Optional Overrides for CGPA and Experience */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="type-label block mb-2">
                Min CGPA <span className="normal-case font-normal text-slate-400">(optional)</span>
              </label>
              <input
                type="number"
                value={minCgpa}
                onChange={(e) => setDraft({ ...draft, minCgpa: e.target.value })}
                step="0.1"
                min="0"
                max="10"
                placeholder="e.g. 7.0 — or leave blank for AI"
                className="w-full bg-white border border-slate-300 rounded-xl px-4 py-3 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all"
              />
            </div>
            <div>
              <label className="type-label block mb-2">
                Min Experience <span className="normal-case font-normal text-slate-400">(years, optional)</span>
              </label>
              <input
                type="number"
                value={minExp}
                onChange={(e) => setDraft({ ...draft, minExp: e.target.value })}
                step="0.5"
                min="0"
                placeholder="e.g. 1 — or leave blank"
                className="w-full bg-white border border-slate-300 rounded-xl px-4 py-3 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all"
              />
            </div>
          </div>

          {/* Explanatory Info Card */}
          <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 flex items-start gap-3">
            <Sparkles size={14} className="text-indigo-600 mt-0.5 flex-shrink-0" />
            <p className="text-xs text-indigo-700 leading-relaxed">
              <strong>AI Skill Extraction:</strong> Our Gemini-powered engine reads your description and pulls out exact technical skills, frameworks, and tools. Students will be ranked by how well their parsed resume matches these skills.
            </p>
          </div>

          {/* Form Buttons */}
          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 px-7 py-3 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 active:scale-[0.97] transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
            >
              {submitting ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
              {submitting ? 'Posting & Parsing...' : 'Post Job with AI'}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 text-sm font-semibold transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
