/**
 * Estimate overall profile strength for feedback.
 * Each job has its own eligibility score from the API.
 */
import { useMemo } from 'react';
import { Zap, Trophy, CheckCircle, Building2, Target, BarChart2, Star, Clock } from 'lucide-react';
import { cn } from '../../lib/cn';
import CircularProgress from '../../components/CircularProgress';
import { type StudentProfile, type MatchedJob } from './types';
import { analyzeSkillGap, getMissingSkills } from './skills';
import RadarChart from './RadarChart';

interface Props {
  profile: StudentProfile | null;
  matches: MatchedJob[];
  appliedJobs: Set<string>;
  uploadResume: () => void;
}

export default function ProfileAnalysis({ profile, matches, appliedJobs, uploadResume }: Props) {
  const missingSkills = getMissingSkills(profile, matches);
  const analysisData = useMemo(() => {
    if (!profile) return null;

    const totalRequired = matches.reduce((sum, m) => sum + m.job.requiredSkills.length, 0);
    const totalMatched = matches.reduce((sum, m) => sum + analyzeSkillGap(m.job.requiredSkills, profile.parsedSkills).matched.length, 0);
    const skillMatchPct = totalRequired > 0 ? Math.round((totalMatched / totalRequired) * 100) : 0;
    const cgpaPct = Math.min(100, Math.round((profile.cgpa / 10) * 100));
    const maxExpReq = matches.length > 0 ? Math.max(...matches.map(m => m.job.minExperience)) : 1;
    const expPct = maxExpReq > 0 ? Math.min(100, Math.round(((profile.experienceYears + 0.5) / Math.max(maxExpReq, 1)) * 100)) : 75;
    const appliedCount = appliedJobs.size;
    const topScore = matches[0]?.matchScore ?? 0;
    // The 50/30/20 weights summarize the profile. Job eligibility uses 70/15/15 on the server.
    const overallScore = Math.round((skillMatchPct * 0.5) + (cgpaPct * 0.3) + (expPct * 0.2));

    let recommendation = 'Early stage. Upload an updated resume with more technical skills to improve match rate.';
    if (overallScore >= 75) {
      recommendation = 'Excellent profile. You are highly competitive for most available roles. Apply confidently.';
    } else if (overallScore >= 55) {
      recommendation = 'Strong profile. Focus on 2–3 missing skills to unlock significantly more opportunities.';
    } else if (overallScore >= 35) {
      recommendation = 'Developing profile. Prioritize building the top missing skills shown in Skill Development.';
    }

    return {
      skillMatchPct,
      cgpaPct,
      expPct,
      appliedCount,
      topScore,
      overallScore,
      recommendation,
      appliedJobs: matches.filter(m => appliedJobs.has(m.job.id)),
    };
  }, [profile, matches, appliedJobs]);

  return (
    <div className="space-y-5 animate-view-enter">
      <div className="section-header">
        <h1 className="text-2xl font-black text-slate-900">Detailed Candidate Analysis</h1>
        <p className="text-slate-500 mt-0.5 text-sm">In-depth profile breakdown — your competitive positioning</p>
      </div>

      {!profile || !analysisData ? (
        <div className="enterprise-card p-12 text-center">
          <BarChart2 size={36} className="text-slate-300 mx-auto mb-3" />
          <p className="font-semibold text-slate-700">Upload resume to unlock analysis</p>
          <p className="text-slate-400 text-sm mt-1">We need your profile data to generate this report</p>
          <button onClick={uploadResume} className="btn-primary mt-4">Upload Resume</button>
        </div>
      ) : (
        <>
          {/* Top Section: Overall Score + Radar Chart + Metric Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">

            {/* 1. Overall Score Circular Gauge */}
            <div className="enterprise-card p-6 flex flex-col items-center text-center gap-4 animate-view-enter stagger-1">
              <div className="relative">
                <CircularProgress score={analysisData.overallScore} size={110} stroke={9} />
              </div>
              <div>
                <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">Overall AI Score</p>
                <p className={cn('text-base font-black mt-1',
                  analysisData.overallScore >= 75 ? 'text-emerald-700'
                  : analysisData.overallScore >= 55 ? 'text-amber-700' : 'text-red-600')}>
                  {analysisData.overallScore >= 75 ? 'Excellent' : analysisData.overallScore >= 55 ? 'Good' : analysisData.overallScore >= 35 ? 'Developing' : 'Early Stage'}
                </p>
              </div>
              <div className="w-full text-left space-y-2 pt-3 border-t border-slate-100">
                {[
                  { label: 'Skills Match', value: analysisData.skillMatchPct },
                  { label: 'CGPA Score',   value: analysisData.cgpaPct },
                  { label: 'Experience',   value: analysisData.expPct },
                ].map(({ label, value }) => (
                  <div key={label}>
                    <div className="flex justify-between text-xs mb-0.5">
                      <span className="text-slate-500 font-medium">{label}</span>
                      <span className="font-bold text-indigo-600">{value}%</span>
                    </div>
                    <div className="h-1 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-gradient-to-r from-indigo-500 to-violet-500 rounded-full skill-bar-fill" style={{ width: `${value}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 2. SVG Polar Radar Chart */}
            <div className="enterprise-card p-6 flex flex-col items-center gap-4 animate-view-enter stagger-2">
              <p className="text-xs font-bold text-slate-400 uppercase tracking-widest self-start">Skill Radar</p>
              <RadarChart size={190} values={[
                { label: 'Skills',       value: analysisData.skillMatchPct },
                { label: 'CGPA',         value: analysisData.cgpaPct },
                { label: 'Experience',   value: analysisData.expPct },
                { label: 'Applications', value: Math.min(100, analysisData.appliedCount * 20) },
              ]} />
              <p className="text-[10px] text-slate-400 text-center leading-relaxed">
                Radar shows your strength across 4 dimensions relative to job requirements
              </p>
            </div>

            {/* 3. Quick Stats Column */}
            <div className="flex flex-col gap-3 animate-view-enter stagger-3">
              {[
                { label: 'Top Match Score', value: `${analysisData.topScore}%`,        icon: <Trophy size={16} className="text-indigo-600" />,   bg: 'bg-indigo-50' },
                { label: 'Jobs Applied',    value: analysisData.appliedCount,          icon: <CheckCircle size={16} className="text-emerald-600" />, bg: 'bg-emerald-50' },
                { label: 'Skills Parsed',   value: profile.parsedSkills.length,        icon: <Zap size={16} className="text-violet-600" />,       bg: 'bg-violet-50' },
                { label: 'Skills to Build', value: missingSkills.length,        icon: <Target size={16} className="text-amber-600" />,      bg: 'bg-amber-50' },
              ].map(({ label, value, icon, bg }) => (
                <div key={label} className="enterprise-card p-4 flex items-center gap-4">
                  <div className={cn('p-2.5 rounded-xl flex-shrink-0', bg)}>{icon}</div>
                  <div>
                    <p className="text-xl font-black text-slate-900">{value}</p>
                    <p className="text-xs text-slate-400 font-medium">{label}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* AI Recommendation Banner */}
          <div className={cn('enterprise-card p-5 flex items-start gap-4 animate-view-enter stagger-4',
            analysisData.overallScore >= 75 ? 'border-emerald-200 bg-emerald-50'
            : analysisData.overallScore >= 55 ? 'border-amber-200 bg-amber-50'
            : 'border-red-200 bg-red-50')}>
            <div className={cn('p-2.5 rounded-xl flex-shrink-0',
              analysisData.overallScore >= 75 ? 'bg-emerald-100' : analysisData.overallScore >= 55 ? 'bg-amber-100' : 'bg-red-100')}>
              <Star size={18} className={analysisData.overallScore >= 75 ? 'text-emerald-600' : analysisData.overallScore >= 55 ? 'text-amber-600' : 'text-red-500'} />
            </div>
            <div>
              <p className="font-bold text-slate-900 text-sm">Overall Recommendation</p>
              <p className="text-sm text-slate-700 mt-1 leading-relaxed">{analysisData.recommendation}</p>
            </div>
          </div>

          {/* Applied Jobs Timeline */}
          {analysisData.appliedJobs.length > 0 && (
            <div className="enterprise-card p-6 animate-view-enter stagger-5">
              <h2 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-5 flex items-center gap-1.5">
                <Clock size={13} className="text-indigo-400" />Application Timeline
              </h2>
              <div className="relative pl-5">
                {/* Vertical connector line */}
                <div className="absolute left-1.5 top-0 bottom-0 w-0.5 bg-gradient-to-b from-indigo-300 to-slate-200 rounded-full" />
                <div className="space-y-5">
                  {analysisData.appliedJobs.map(({ job, matchScore }, i) => (
                    <div key={job.id} className={cn('relative flex items-start gap-4 animate-view-enter', `stagger-${Math.min(i + 1, 6)}`)}>
                      {/* Dot on the timeline */}
                      <div className="absolute -left-[18px] top-1.5 w-3 h-3 rounded-full bg-indigo-500 border-2 border-white shadow-sm timeline-dot" />
                      <div className="flex-1 bg-slate-50 border border-slate-200 rounded-xl p-4 hover:border-indigo-200 hover:shadow-card transition-all duration-200">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="font-bold text-slate-900 text-sm">{job.title}</p>
                            {job.recruiter?.recruiterProfile && (
                              <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1">
                                <Building2 size={10} />{job.recruiter.recruiterProfile.companyName}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600 border border-indigo-100">
                              {matchScore}% match
                            </span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Applied ✓
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Skill Comparison Table (Top 3 Matches) */}
          <div className="enterprise-card p-6 animate-view-enter stagger-6">
            <h2 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-5 flex items-center gap-1.5">
              <BarChart2 size={13} className="text-indigo-400" />Skills Comparison — Your Profile vs. Job Requirements
            </h2>
            {matches.slice(0, 3).map(({ job, matchScore }) => {
              const { matched, missing } = analyzeSkillGap(job.requiredSkills, profile.parsedSkills);
              return (
                <div key={job.id} className="mb-5 last:mb-0 pb-5 last:pb-0 border-b last:border-0 border-slate-100">
                  <div className="flex items-center justify-between mb-3">
                    <p className="font-bold text-slate-800 text-sm">{job.title}</p>
                    <span className="text-xs font-bold text-indigo-600">{matchScore}% match</span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden mb-2">
                    <div
                      className="h-full bg-gradient-to-r from-indigo-500 to-violet-500 rounded-full skill-bar-fill"
                      style={{ width: `${Math.round((matched.length / Math.max(job.requiredSkills.length, 1)) * 100)}%` }}
                    />
                  </div>
                  <p className="text-xs text-slate-500">
                    {matched.length}/{job.requiredSkills.length} skills matched · {missing.length} to build
                  </p>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
