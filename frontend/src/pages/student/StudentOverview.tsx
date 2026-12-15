/** Show the student's profile, skill demand and a preview of the highest-ranked matches. */
import { useMemo } from 'react';
import {
  UploadCloud, Zap, Trophy, TrendingUp, Briefcase, CheckCircle, RefreshCw,
  GraduationCap, BarChart2, MessageSquare,
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import { cn } from '../../lib/cn';
import NotificationBell from '../../components/NotificationBell';
import { type StudentProfile, type MatchedJob } from './types';
import { normalizeSkill } from './skills';

interface Props {
  profile: StudentProfile | null;
  loadingProfile: boolean;
  displayName: string;
  matches: MatchedJob[];
  eligibleCount: number;
  loadingMatches: boolean;
  fetchMatches: () => void;
  showMatches: () => void;
  children: React.ReactNode;
}

export default function StudentOverview({
  profile, loadingProfile, displayName, matches, eligibleCount,
  loadingMatches, fetchMatches, showMatches, children,
}: Props) {
  const openChat = useChatStore((state) => state.openChat);
  const skillMastery = useMemo(() => {
    if (!profile?.parsedSkills.length) return [];
    return profile.parsedSkills.slice(0, 7).map(skill => {
      const normalized = normalizeSkill(skill);
      const demandCount = matches.filter(m =>
        m.job.requiredSkills.some(s => normalizeSkill(s) === normalized)
      ).length;
      const pct = matches.length > 0 ? Math.max(8, Math.round((demandCount / matches.length) * 100)) : 70;
      return { skill, pct };
    }).sort((a, b) => b.pct - a.pct);
  }, [profile, matches]);

  return (
    <div className="space-y-5 animate-view-enter">
      {/* Top Header */}
      <div className="section-header">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-2xl font-black text-slate-900">Student Talent Hub</h1>
            <p className="text-slate-500 mt-0.5 text-sm">
              Welcome back, <span className="font-semibold text-slate-700">{displayName}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openChat(null)}
              className="flex items-center gap-1.5 px-3 py-2 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-sm transition-all"
            >
              <MessageSquare size={14} className="text-indigo-600" />
              <span>Live Chat</span>
            </button>
            <NotificationBell onOpenChat={openChat} />
            {profile && (
              <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-1.5">
                <CheckCircle size={14} className="text-emerald-600" />
                <span className="text-xs font-semibold text-emerald-700">Profile Active</span>
              </div>
            )}
            <button
              onClick={() => void fetchMatches()}
              disabled={loadingMatches}
              className="p-2 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
            >
              <RefreshCw size={15} className={loadingMatches ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
      </div>

      {/* Quick Summary Metric Cards */}
      <div className="grid grid-cols-3 gap-4">
        {loadingProfile ? (
          Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="stat-card">
              <div className="skeleton h-3.5 w-20 mb-4" />
              <div className="skeleton h-8 w-14 mb-1" />
              <div className="skeleton h-3 w-24" />
            </div>
          ))
        ) : (
          [
            { label: 'Skills Parsed', value: profile?.parsedSkills.length ?? 0, sub: 'from your resume', icon: <Zap size={18} className="text-indigo-600" />, bg: 'bg-indigo-50' },
            { label: 'Job Matches',   value: matches.length,  sub: `${eligibleCount} eligible`, icon: <Trophy size={18} className="text-emerald-600" />, bg: 'bg-emerald-50' },
            { label: 'Top Score',     value: matches[0] ? `${matches[0].matchScore}%` : '—', sub: 'best AI match', icon: <TrendingUp size={18} className="text-violet-600" />, bg: 'bg-violet-50' },
          ].map(({ label, value, sub, icon, bg }, i) => (
            <div key={label} className={cn('stat-card animate-view-enter', i === 0 && 'stagger-1', i === 1 && 'stagger-2', i === 2 && 'stagger-3')}>
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">{label}</span>
                <div className={cn('p-2 rounded-lg', bg)}>{icon}</div>
              </div>
              <p className="text-3xl font-black text-slate-900 mb-0.5 animate-count">{value}</p>
              <p className="text-xs text-slate-400 font-medium">{sub}</p>
            </div>
          ))
        )}
      </div>

      {/* Profile Overview & Skill Mastery Breakdown */}
      {profile && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="enterprise-card p-5 animate-view-enter stagger-2">
            <h2 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-4 flex items-center gap-1.5">
              <GraduationCap size={13} className="text-indigo-400" />Profile Overview
            </h2>
            <div className="grid grid-cols-3 gap-2 mb-3">
              {[
                { label: 'CGPA',    value: profile.cgpa.toFixed(1),          accent: 'text-indigo-700' },
                { label: 'Exp.',    value: `${profile.experienceYears} yrs`,  accent: 'text-slate-800' },
                { label: 'Resume',  value: profile.resumeUrl ? 'Active ✓' : 'Missing ✗', accent: profile.resumeUrl ? 'text-emerald-700' : 'text-red-600' },
              ].map(({ label, value, accent }) => (
                <div key={label} className="bg-slate-50 rounded-xl p-3 border border-slate-200 text-center">
                  <p className="text-[10px] text-slate-400 uppercase tracking-wider mb-1 font-semibold">{label}</p>
                  <p className={cn('text-sm font-black truncate', accent)}>{value}</p>
                </div>
              ))}
            </div>
            <div className="bg-slate-50 rounded-xl p-3 border border-slate-200 mb-4">
              <p className="text-[10px] text-slate-400 uppercase tracking-wider mb-0.5 font-semibold">College</p>
              <p className="text-sm font-bold text-slate-800 truncate">{profile.college}</p>
            </div>
            {profile.parsedSkills.length > 0 && (
              <div>
                <p className="text-[10px] text-slate-400 uppercase tracking-widest mb-2 font-bold flex items-center gap-1">
                  <Zap size={10} className="text-indigo-400" />Parsed Skills
                </p>
                <div className="flex flex-wrap gap-1">
                  {profile.parsedSkills.slice(0, 12).map(skill => (
                    <span key={skill} className="px-2 py-0.5 bg-indigo-50 border border-indigo-100 text-indigo-700 text-[11px] font-semibold rounded-md">{skill}</span>
                  ))}
                  {profile.parsedSkills.length > 12 && (
                    <span className="text-xs text-slate-400 font-medium self-center">+{profile.parsedSkills.length - 12} more</span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Skill Demand vs Coverage Chart */}
          <div className="enterprise-card p-5 animate-view-enter stagger-3">
            <h2 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1.5">
              <BarChart2 size={13} className="text-indigo-400" />Skill Mastery
            </h2>
            <p className="text-[10px] text-slate-400 mb-4">% of available jobs requiring each skill</p>
            {skillMastery.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-28 text-center">
                <UploadCloud size={28} className="text-slate-300 mb-2" />
                <p className="text-sm text-slate-400">Upload resume to see skill demand</p>
              </div>
            ) : (
              <div className="space-y-3">
                {skillMastery.map(({ skill, pct }, i) => (
                  <div key={skill} className={cn('animate-view-enter', `stagger-${Math.min(i + 1, 6)}`)}>
                    <div className="flex justify-between items-center mb-1">
                      <span className="text-xs font-semibold text-slate-700 capitalize truncate max-w-[70%]">{skill}</span>
                      <span className="text-xs font-bold text-indigo-600 ml-2">{pct}%</span>
                    </div>
                    <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full skill-bar-fill',
                          pct >= 70 ? 'bg-gradient-to-r from-indigo-500 to-violet-500'
                          : pct >= 40 ? 'bg-gradient-to-r from-emerald-500 to-teal-500'
                          : 'bg-gradient-to-r from-amber-400 to-orange-400'
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quick Match Feed (Top 3 Jobs Preview) */}
      <div className="enterprise-card p-6 animate-view-enter stagger-4">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2">
            <Briefcase size={15} className="text-indigo-500" />Job Match Feed
            {matches.length > 0 && <span className="ml-1 px-2 py-0.5 bg-indigo-100 text-indigo-700 rounded-full text-xs font-bold">{matches.length}</span>}
          </h2>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold text-indigo-500 bg-indigo-50 border border-indigo-100 px-2 py-1 rounded-lg uppercase tracking-wide">AI Match</span>
            {matches.length > 3 && (
              <button onClick={showMatches} className="text-xs text-indigo-600 font-semibold hover:underline underline-offset-2">View All →</button>
            )}
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
