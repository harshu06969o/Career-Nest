/** Show the saved resume and pass a selected or dropped PDF to the same upload handler. */
import { useState } from 'react';
import { UploadCloud, FileText, Zap, Loader2, ExternalLink, AlertCircle } from 'lucide-react';
import { cn } from '../../lib/cn';
import { type StudentProfile } from './types';

// Raw Cloudinary PDFs can trigger a download. The viewer opens them inline.
function getViewableResumeUrl(url: string): string {
  if (!url) return url;
  return `https://docs.google.com/viewer?url=${encodeURIComponent(url)}&embedded=true`;
}

interface Props {
  profile: StudentProfile | null;
  uploading: boolean;
  chooseResume: () => void;
  handleUpload: (file: File) => void;
}

export default function Documents({ profile, uploading, chooseResume, handleUpload }: Props) {
  const [dragOver, setDragOver] = useState(false);

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <h1 className="text-2xl font-black text-slate-900">Documents</h1>
        <p className="text-slate-500 mt-0.5 text-sm">Manage your resume — the AI parses it on every upload</p>
      </div>

      {/* Current Resume Status Card */}
      {profile?.resumeUrl && (
        <div className="enterprise-card p-5 border-emerald-200 bg-emerald-50 animate-view-enter">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-emerald-100 rounded-xl flex items-center justify-center">
                <FileText size={20} className="text-emerald-600" />
              </div>
              <div>
                <p className="font-bold text-emerald-900">Resume Uploaded</p>
                <p className="text-sm text-emerald-700 mt-0.5">
                  {profile.parsedSkills.length} skills parsed successfully
                </p>
              </div>
            </div>
            <a
              href={getViewableResumeUrl(profile.resumeUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 px-4 py-2 bg-white border border-emerald-200 text-emerald-700 text-xs font-bold rounded-xl hover:bg-emerald-100 transition-colors flex-shrink-0"
            >
              <ExternalLink size={13} />View Resume
            </a>
          </div>
        </div>
      )}

      {/* Interactive Drag & Drop Upload Zone */}
      <div className="enterprise-card p-6 animate-view-enter stagger-2">
        <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2 mb-4">
          <UploadCloud size={15} className="text-indigo-500" />
          {profile?.resumeUrl ? 'Replace Resume' : 'Upload Resume'}
        </h2>
        <div
          onClick={() => !uploading && chooseResume()}
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => {
            e.preventDefault();
            setDragOver(false);
            const droppedFile = e.dataTransfer.files[0];
            if (droppedFile) void handleUpload(droppedFile);
          }}
          className={cn(
            'border-2 border-dashed rounded-2xl p-14 flex flex-col items-center gap-4 cursor-pointer transition-all duration-300',
            uploading ? 'border-indigo-300 bg-indigo-50/50 cursor-not-allowed'
            : dragOver  ? 'border-indigo-500 bg-indigo-50 scale-[1.01] shadow-lg'
            : 'border-slate-300 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50/30 hover:scale-[1.005]',
          )}
        >
          {uploading ? (
            <>
              <Loader2 size={40} className="text-indigo-500 animate-spin" />
              <div className="text-center">
                <p className="text-indigo-700 font-bold text-base">Uploading & Parsing…</p>
                <p className="text-indigo-400 text-sm mt-1">AI is extracting your skills</p>
              </div>
            </>
          ) : dragOver ? (
            <>
              <div className="w-16 h-16 bg-indigo-100 rounded-full flex items-center justify-center animate-scale-in">
                <UploadCloud size={32} className="text-indigo-600" />
              </div>
              <p className="text-indigo-700 font-bold text-base">Drop to upload!</p>
            </>
          ) : (
            <>
              <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center">
                <UploadCloud size={32} className="text-slate-400" />
              </div>
              <div className="text-center">
                <p className="text-slate-700 font-semibold text-base">Drop your PDF here</p>
                <p className="text-slate-500 text-sm mt-1">
                  or <span className="text-indigo-600 font-bold underline underline-offset-2">click to browse</span>
                </p>
                <p className="text-slate-400 text-xs mt-2">PDF only · Max 5 MB · AI skill extraction</p>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Parsed Skills Summary Badge View */}
      {profile?.parsedSkills && profile.parsedSkills.length > 0 && (
        <div className="enterprise-card p-5 animate-view-enter stagger-3">
          <h2 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-4 flex items-center gap-1.5">
            <Zap size={13} className="text-indigo-400" />AI-Parsed Skills ({profile.parsedSkills.length} found)
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {profile.parsedSkills.map(skill => (
              <span key={skill} className="skill-matched">{skill}</span>
            ))}
          </div>
        </div>
      )}

      {/* Tips for ATS and AI Parser Optimization */}
      <div className="enterprise-card p-4 border-amber-200 bg-amber-50 animate-view-enter stagger-4">
        <div className="flex items-start gap-3">
          <AlertCircle size={16} className="text-amber-600 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-bold text-amber-900">For best results</p>
            <p className="text-xs text-amber-700 mt-0.5 leading-relaxed">
              Use a text-based PDF (not a scanned image). Include a clear skills section listing tools, languages, and frameworks. Avoid tables in skill sections — plain text extracts most accurately.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
