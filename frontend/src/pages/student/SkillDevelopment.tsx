/** Rank missing skills by how often they appear in the student's current matches. */
import { UploadCloud, Briefcase, CheckCircle, Target, Lightbulb, Star } from 'lucide-react';
import { cn } from '../../lib/cn';
import { type StudentProfile, type MatchedJob } from './types';
import { getMissingSkills } from './skills';

interface Props {
  profile: StudentProfile | null;
  matches: MatchedJob[];
  chooseResume: () => void;
}

export default function SkillDevelopment({ profile, matches, chooseResume }: Props) {
  const missingSkills = getMissingSkills(profile, matches);

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <h1 className="text-2xl font-black text-slate-900">Skill Development</h1>
        <p className="text-slate-500 mt-0.5 text-sm">
          Prioritised learning roadmap based on {matches.length} available job{matches.length !== 1 ? 's' : ''}
        </p>
      </div>

      {!profile ? (
        <div className="enterprise-card p-12 text-center">
          <UploadCloud size={36} className="text-slate-300 mx-auto mb-3" />
          <p className="font-semibold text-slate-700">Upload your resume first</p>
          <p className="text-slate-400 text-sm mt-1">We need your parsed skills to generate a roadmap</p>
          <button onClick={chooseResume} className="btn-primary mt-4">Upload Resume</button>
        </div>
      ) : missingSkills.length === 0 && matches.length === 0 ? (
        <div className="enterprise-card p-12 text-center">
          <Briefcase size={36} className="text-slate-300 mx-auto mb-3" />
          <p className="font-semibold text-slate-700">No job matches to analyse yet</p>
          <p className="text-slate-400 text-sm mt-1">Job matches drive the skill gap analysis</p>
        </div>
      ) : missingSkills.length === 0 ? (
        <div className="enterprise-card p-8 text-center border-emerald-200 bg-emerald-50">
          <CheckCircle size={36} className="text-emerald-500 mx-auto mb-3" />
          <p className="font-bold text-emerald-800 text-lg">You cover all required skills! 🎉</p>
          <p className="text-emerald-700 text-sm mt-1">Your resume matches every required skill across all available jobs.</p>
        </div>
      ) : (
        <>
          {/* Summary Metrics */}
          <div className="grid grid-cols-3 gap-4">
            {[
              { label: 'Skills to Build', value: missingSkills.length, icon: <Target size={18} className="text-red-500" />, bg: 'bg-red-50' },
              { label: 'Skills You Have', value: profile.parsedSkills.length, icon: <CheckCircle size={18} className="text-emerald-600" />, bg: 'bg-emerald-50' },
              { label: 'Top Priority',    value: missingSkills[0]?.skill ?? '—', icon: <Star size={18} className="text-amber-500" />, bg: 'bg-amber-50', small: true },
            ].map(({ label, value, icon, bg, small }) => (
              <div key={label} className="stat-card animate-view-enter">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">{label}</span>
                  <div className={cn('p-2 rounded-lg', bg)}>{icon}</div>
                </div>
                <p className={cn('font-black text-slate-900 mb-0.5', small ? 'text-base capitalize truncate' : 'text-3xl')}>{value}</p>
              </div>
            ))}
          </div>

          {/* Ranked Missing Skills List */}
          <div className="enterprise-card p-6">
            <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2 mb-5">
              <Lightbulb size={15} className="text-amber-500" />
              Skills to Build — Prioritised by Market Demand
            </h2>
            <div className="space-y-4">
              {missingSkills.map(({ skill, jobsPct, advice }, i) => (
                <div
                  key={skill}
                  className={cn(
                    'border border-slate-200 rounded-xl p-5 hover:border-indigo-200 hover:shadow-card transition-all duration-200 animate-view-enter',
                    `stagger-${Math.min(i + 1, 6)}`
                  )}
                >
                  <div className="flex items-start justify-between gap-4 mb-3">
                    <div className="flex items-center gap-3">
                      <div className={cn(
                        'w-8 h-8 rounded-lg flex items-center justify-center text-xs font-black text-white',
                        i === 0 ? 'bg-red-500' : i === 1 ? 'bg-orange-500' : i <= 4 ? 'bg-amber-500' : 'bg-slate-400'
                      )}>
                        #{i + 1}
                      </div>
                      <div>
                        <p className="font-bold text-slate-900 capitalize">{skill}</p>
                        <p className="text-xs text-slate-400 mt-0.5">{Math.round((jobsPct / 100) * matches.length)} of {matches.length} jobs require this</p>
                      </div>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="text-lg font-black text-indigo-600">{jobsPct}%</p>
                      <p className="text-[10px] text-slate-400 font-medium">demand</p>
                    </div>
                  </div>

                  {/* Demand Bar */}
                  <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden mb-3">
                    <div
                      className={cn(
                        'h-full rounded-full skill-bar-fill',
                        jobsPct >= 70 ? 'bg-gradient-to-r from-red-500 to-red-400'
                        : jobsPct >= 40 ? 'bg-gradient-to-r from-orange-400 to-amber-400'
                        : 'bg-gradient-to-r from-slate-400 to-slate-300'
                      )}
                      style={{ width: `${jobsPct}%` }}
                    />
                  </div>

                  {/* Practical Action Advice */}
                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3 flex items-start gap-2">
                    <Lightbulb size={13} className="text-amber-500 mt-0.5 flex-shrink-0" />
                    <p className="text-xs text-slate-600 leading-relaxed">{advice}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Existing Skills Badge List */}
          {profile.parsedSkills.length > 0 && (
            <div className="enterprise-card p-5">
              <h2 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-4 flex items-center gap-1.5">
                <CheckCircle size={13} className="text-emerald-500" />Your Existing Skills
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {profile.parsedSkills.map(skill => (
                  <span key={skill} className="skill-matched">{skill}</span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
