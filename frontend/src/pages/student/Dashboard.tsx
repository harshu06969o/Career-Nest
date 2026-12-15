/** Choose the visible student view and share the selected job, filters and file picker across views. */
import { useRef, useState, useMemo } from 'react';
import { RefreshCw } from 'lucide-react';
import { cn } from '../../lib/cn';
import ResumeAnalyzing from '../../components/ResumeAnalyzing';
import { type MatchedJob, type ActiveView } from './types';
import { useChatLink } from '../../components/chat/useChatLink';
import { useStudentData } from './useStudentData';
import StudentSidebar from './StudentSidebar';
import StudentOverview from './StudentOverview';
import JobMatchList from './JobMatchList';
import JobDetailsModal from './JobDetailsModal';
import SkillDevelopment from './SkillDevelopment';
import Documents from './Documents';
import ProfileAnalysis from './ProfileAnalysis';

export default function StudentDashboard() {
  const [selectedJob, setSelectedJob] = useState<MatchedJob | null>(null);
  const [activeView, setActiveView] = useState<ActiveView>('dashboard');
  const [matchFilter, setMatchFilter] = useState<'all' | 'eligible' | 'applied'>('all');

  const fileRef = useRef<HTMLInputElement>(null);
  const openChat = useChatLink();
  const {
    profile, loadingProfile, matches, loadingMatches, fetchMatches,
    appliedJobs, applying, handleApply, uploading, isAnalyzing, handleUpload, dismissAnalysis,
  } = useStudentData();

  const displayName = profile ? `${profile.firstName}${profile.lastName ? ' ' + profile.lastName : ''}`.trim() : 'Student';
  const eligibleCount = matches.filter(m => m.matchScore >= 50).length;
  const filteredMatches = useMemo(() => {
    if (matchFilter === 'eligible') return matches.filter(m => m.matchScore >= 50);
    if (matchFilter === 'applied')  return matches.filter(m => appliedJobs.has(m.job.id));
    return matches;
  }, [matches, matchFilter, appliedJobs]);

  function chooseResume() {
    fileRef.current?.click();
  }

  // The preview and the full list use the same handlers and application state.
  const jobListProps = {
    profile, loadingMatches, appliedJobs, applying,
    onApply: handleApply,
    onViewDetails: setSelectedJob,
    onOpenChat: openChat,
  };

  return (
    <div className="flex gap-6 items-start w-full">
      {isAnalyzing && (
        <ResumeAnalyzing onComplete={dismissAnalysis} onDismiss={dismissAnalysis} />
      )}

      <StudentSidebar
        profile={profile}
        displayName={displayName}
        loadingProfile={loadingProfile}
        matchCount={matches.length}
        activeView={activeView}
        setActiveView={setActiveView}
        uploading={uploading}
        fileRef={fileRef}
        handleUpload={handleUpload}
      />

      <main className="flex-1 min-w-0">
        {activeView === 'dashboard' && (
          <StudentOverview
            profile={profile}
            displayName={displayName}
            loadingProfile={loadingProfile}
            matches={matches}
            eligibleCount={eligibleCount}
            loadingMatches={loadingMatches}
            fetchMatches={fetchMatches}
            showMatches={() => setActiveView('matches')}
          >
            <JobMatchList matches={matches.slice(0, 3)} {...jobListProps} />
          </StudentOverview>
        )}

        {activeView === 'matches' && (
          <div className="space-y-5 animate-view-enter">
            <div className="section-header">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <h1 className="text-2xl font-black text-slate-900">Job Matches</h1>
                  <p className="text-slate-500 mt-0.5 text-sm">AI-ranked roles based on your skills, CGPA and experience</p>
                </div>
                <button
                  onClick={() => void fetchMatches()}
                  disabled={loadingMatches}
                  className="p-2 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                >
                  <RefreshCw size={15} className={loadingMatches ? 'animate-spin' : ''} />
                </button>
              </div>
            </div>

            {/* Filter Tabs: All, Eligible (>= 50%), Applied */}
            <div className="flex items-center gap-2 p-1 bg-slate-100 rounded-xl w-fit border border-slate-200">
              {([['all', 'All'], ['eligible', `Eligible (${eligibleCount})`], ['applied', `Applied (${appliedJobs.size})`]] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setMatchFilter(key)}
                  className={cn(
                    'px-4 py-2 rounded-lg text-xs font-bold transition-all duration-200',
                    matchFilter === key ? 'bg-white text-indigo-700 shadow-sm border border-indigo-100' : 'text-slate-500 hover:text-slate-700'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <JobMatchList matches={filteredMatches} {...jobListProps} />
          </div>
        )}

        {activeView === 'skill-development' && (
          <SkillDevelopment profile={profile} matches={matches} chooseResume={chooseResume} />
        )}

        {activeView === 'documents' && (
          <Documents
            profile={profile}
            uploading={uploading}
            chooseResume={chooseResume}
            handleUpload={handleUpload}
          />
        )}

        {activeView === 'analysis' && (
          <ProfileAnalysis
            profile={profile}
            matches={matches}
            appliedJobs={appliedJobs}
            uploadResume={() => {
              setActiveView('documents');
              chooseResume();
            }}
          />
        )}
      </main>

      {selectedJob && (
        <JobDetailsModal
          match={selectedJob}
          profile={profile}
          applying={applying}
          appliedJobs={appliedJobs}
          onApply={handleApply}
          onClose={() => setSelectedJob(null)}
          onOpenChat={(convId) => {
            setSelectedJob(null);
            openChat(convId ?? null);
          }}
        />
      )}
    </div>
  );
}
