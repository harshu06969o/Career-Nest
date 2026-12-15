/**
 * Edit a copy of a posting.
 * Send the saved changes back to the dashboard after the API accepts them.
 */
import { useState, type FormEvent } from 'react';
import { Loader2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../lib/axios';
import { type Job } from './types';

export default function EditJobModal({
  job,
  onClose,
  onSaved,
}: {
  job: Job;
  onClose: () => void;
  onSaved: (updated: Job) => void;
}) {
  const [title, setTitle] = useState(job.title);
  const [description, setDescription] = useState(job.description);
  const [minCgpa, setMinCgpa] = useState(String(job.minCgpa));
  const [minExperience, setMinExperience] = useState(String(job.minExperience));
  const [isActive, setIsActive] = useState(job.isActive);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim()) {
      toast.error('Title and description cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      const { data } = await api.patch<{ success: boolean; data: Job }>(`/jobs/${job.id}`, {
        title: title.trim(),
        description: description.trim(),
        minCgpa: parseFloat(minCgpa),
        minExperience: parseFloat(minExperience),
        isActive,
      });
      if (data.success && data.data) {
        toast.success('Job updated & cache invalidated.');
        onSaved(data.data);
      }
    } catch {
      toast.error('Failed to update job.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in"
    >
      <div className="relative bg-white w-full sm:max-w-2xl max-h-[90vh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col animate-slide-up overflow-hidden">
        <div className="flex items-center justify-between p-6 border-b border-slate-200 flex-shrink-0">
          <h2 className="text-lg font-black text-slate-900" style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}>
            Edit Job Posting
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={(e) => { void handleSubmit(e); }} className="flex-1 overflow-y-auto p-6 space-y-4">
          <div>
            <label className="type-label block mb-1.5">Job Title *</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              className="w-full bg-white border border-slate-300 rounded-xl px-4 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div>
            <label className="type-label block mb-1.5">Description *</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={6}
              required
              className="w-full bg-white border border-slate-300 rounded-xl px-4 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            />
            <p className="text-[11px] text-slate-400 mt-1">Modifying description automatically re-extracts required skills via AI.</p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="type-label block mb-1.5">Min CGPA</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="10"
                value={minCgpa}
                onChange={(e) => setMinCgpa(e.target.value)}
                required
                className="w-full bg-white border border-slate-300 rounded-xl px-4 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="type-label block mb-1.5">Min Experience (yrs)</label>
              <input
                type="number"
                step="0.5"
                min="0"
                value={minExperience}
                onChange={(e) => setMinExperience(e.target.value)}
                required
                className="w-full bg-white border border-slate-300 rounded-xl px-4 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700 font-medium pt-1">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Active (visible in student job discovery feed)
          </label>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving && <Loader2 size={14} className="animate-spin" />}
              Save Changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
