/** Switch dashboard views and open the shared PDF picker from the profile sidebar. */
import {
  UploadCloud, FileText, Briefcase, CheckCircle, Loader2, Target, LayoutDashboard,
  BarChart2,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { type StudentProfile, type ActiveView } from './types';

const navItems: { view: ActiveView; icon: React.ReactNode; label: string }[] = [
  { view: 'dashboard',         icon: <LayoutDashboard size={15} />, label: 'Dashboard'        },
  { view: 'matches',           icon: <Briefcase size={15} />,       label: 'Job Matches'       },
  { view: 'skill-development', icon: <Target size={15} />,          label: 'Skill Development' },
  { view: 'documents',         icon: <FileText size={15} />,        label: 'Documents'         },
  { view: 'analysis',          icon: <BarChart2 size={15} />,       label: 'My Analysis'       },
];

interface Props {
  profile: StudentProfile | null;
  displayName: string;
  loadingProfile: boolean;
  matchCount: number;
  activeView: ActiveView;
  setActiveView: (view: ActiveView) => void;
  uploading: boolean;
  fileRef: React.RefObject<HTMLInputElement | null>;
  handleUpload: (file: File) => void;
}

export default function StudentSidebar({
  profile, displayName, loadingProfile, matchCount, activeView, setActiveView,
  uploading, fileRef, handleUpload,
}: Props) {
  return (
    <aside className="w-56 shrink-0 hidden lg:flex flex-col gap-3 sticky top-24 self-start animate-slide-in-left">

      {/* Profile Card */}
      <div className="enterprise-card p-5 flex flex-col items-center text-center gap-3">
        <div className="w-14 h-14 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-md ring-4 ring-indigo-100">
          <span className="text-white font-black text-xl">
            {profile?.firstName?.[0]?.toUpperCase() ?? '?'}
          </span>
        </div>

        {loadingProfile ? (
          <div className="space-y-2 w-full">
            <div className="skeleton h-3.5 w-24 mx-auto" />
            <div className="skeleton h-3 w-32 mx-auto" />
          </div>
        ) : (
          <>
            <div>
              <p className="text-sm font-bold text-slate-900">{displayName}</p>
              <p className="text-xs text-slate-400 mt-0.5 truncate max-w-[180px]">{profile?.college ?? 'College not set'}</p>
            </div>
            <div className="flex items-center gap-2 flex-wrap justify-center">
              <span className="px-2.5 py-1 bg-indigo-50 border border-indigo-100 text-indigo-700 text-xs font-bold rounded-full">
                CGPA {profile?.cgpa.toFixed(1) ?? '—'}
              </span>
              <span className="px-2 py-1 bg-slate-100 text-slate-600 text-xs font-semibold rounded-full border border-slate-200">
                {profile?.experienceYears ?? 0} yrs
              </span>
            </div>
            <div className={cn(
              'w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-semibold',
              profile?.resumeUrl ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                                 : 'bg-red-50 text-red-600 border border-red-100',
            )}>
              {profile?.resumeUrl ? <><CheckCircle size={11} /> Resume Active</> : <><UploadCloud size={11} /> No Resume</>}
            </div>
          </>
        )}
      </div>

      {/* Sidebar Nav Buttons */}
      <div className="enterprise-card p-2 flex flex-col gap-0.5">
        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest px-3 py-1.5">Navigation</p>
        {navItems.map(({ view, icon, label }) => (
          <button
            key={view}
            onClick={() => setActiveView(view)}
            className={cn('nav-item w-full text-left', activeView === view && 'active')}
          >
            <span className="nav-icon text-slate-400">{icon}</span>
            <span>{label}</span>
            {view === 'matches' && matchCount > 0 && (
              <span className="ml-auto text-[10px] font-bold bg-indigo-100 text-indigo-600 px-1.5 py-0.5 rounded-full">
                {matchCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Resume Upload CTA Button */}
      <button
        onClick={() => { setActiveView('documents'); fileRef.current?.click(); }}
        disabled={uploading}
        className="flex items-center justify-center gap-2 w-full px-4 py-2.5 bg-indigo-600 text-white text-sm font-bold rounded-xl hover:bg-indigo-700 active:scale-[0.97] transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {uploading ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />}
        {uploading ? 'Parsing…' : profile?.resumeUrl ? 'Update Resume' : 'Upload Resume'}
      </button>

      {/* Hidden file input */}
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={e => {
          const chosenFile = e.target.files?.[0];
          if (chosenFile) void handleUpload(chosenFile);
          e.target.value = '';
        }}
      />
    </aside>
  );
}
