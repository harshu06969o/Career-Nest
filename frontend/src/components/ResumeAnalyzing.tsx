/**
 * ============================================================================
 * ASYNCHRONOUS RESUME ANALYSIS OVERLAY (ResumeAnalyzing.tsx)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Displays a full-screen, glassmorphic loading animation while the BullMQ
 *   background worker processes a student's uploaded PDF resume.
 * - Simulates the multi-stage extraction pipeline with animated icons and progress:
 *   1. Reading your PDF... (FileSearch icon)
 *   2. Extracting text content... (Brain icon)
 *   3. Gemini is analyzing skills... (Sparkles icon)
 *   4. Almost done... (CheckCircle2 icon)
 * - Automatically dismisses when the parent (`StudentDashboard`) receives the
 *   `resume:parsed` WebSocket event from the backend!
 * - Includes a 22-second safety timeout so the user is never trapped if network fails.
 * 
 * ARCHITECTURAL PURPOSE (UX FOR ASYNC BACKGROUND WORKERS):
 * - Because resume parsing takes 3-7 seconds (PDF extraction + Gemini LLM inference),
 *   blocking the HTTP request would freeze the browser and risk gateway timeouts (504).
 * - Instead, the API returns HTTP 202 Accepted in under 200ms, and this overlay
 *   entertains the candidate with an interactive visual progression while waiting
 *   for the real-time WebSocket push.
 * 
 * CONNECTS TO:
 * - Student Dashboard (`../pages/student/Dashboard.tsx`): Mounts this overlay
 * - WebSocket Client (`../lib/socket.ts`): Triggers dismissal via `resume:parsed`
 * ============================================================================
 */

import { useEffect, useState, useRef } from 'react';
import { Sparkles, Brain, FileSearch, CheckCircle2, X } from 'lucide-react';

interface ResumeAnalyzingProps {
  onComplete?: () => void;
  onDismiss?: () => void;
}

/**
 * Sequential processing phases simulated during background analysis.
 */
const PHASES = [
  { icon: FileSearch,   label: 'Reading your PDF...',          duration: 2500 },
  { icon: Brain,        label: 'Extracting text content...',   duration: 3000 },
  { icon: Sparkles,     label: 'Gemini is analyzing skills...', duration: 4500 },
  { icon: CheckCircle2, label: 'Finalizing parsed criteria...', duration: 15000 },
];

export default function ResumeAnalyzing({ onComplete, onDismiss }: ResumeAnalyzingProps) {
  const [phaseIdx, setPhaseIdx] = useState(0);
  const [progress, setProgress] = useState(0);
  const [exiting, setExiting] = useState(false);
  const doneCalledRef = useRef(false);

  /**
   * Smoothly triggers the exit animation and notifies parent.
   */
  const handleDone = () => {
    if (doneCalledRef.current) return;
    doneCalledRef.current = true;
    setProgress(100);
    setExiting(true);
    setTimeout(() => {
      onComplete?.();
      onDismiss?.();
    }, 500);
  };

  // Safety fallback: if processing takes > 22 seconds, auto-complete to avoid trapping user
  useEffect(() => {
    const safetyTimer = setTimeout(() => {
      console.log('[ResumeAnalyzing] Safety auto-complete timeout reached');
      handleDone();
    }, 22000);
    return () => clearTimeout(safetyTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Advance to next simulated phase based on duration
  useEffect(() => {
    if (phaseIdx >= PHASES.length - 1) return;
    const timer = setTimeout(() => {
      setPhaseIdx((prev) => prev + 1);
    }, PHASES[phaseIdx]?.duration ?? 3000);
    return () => clearTimeout(timer);
  }, [phaseIdx]);

  // Interpolate smooth progress bar percentage
  useEffect(() => {
    const target = phaseIdx === PHASES.length - 1 ? 95 : ((phaseIdx + 1) / PHASES.length) * 85;
    const step = (target - progress) / 35;
    const interval = setInterval(() => {
      setProgress((prev) => {
        const next = prev + step;
        if (Math.abs(next - target) < 0.5) {
          clearInterval(interval);
          return target;
        }
        return next;
      });
    }, 50);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phaseIdx]);

  const CurrentIcon = PHASES[phaseIdx]?.icon ?? Sparkles;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center transition-all duration-500 ${
        exiting ? 'opacity-0 scale-105' : 'opacity-100 scale-100'
      }`}
      style={{ background: 'rgba(15, 23, 42, 0.75)', backdropFilter: 'blur(20px)' }}
    >
      {/* Modal Dialog Card */}
      <div 
        className="relative w-full max-w-sm mx-4 overflow-hidden animate-view-enter"
        style={{ 
          background: 'rgba(255, 255, 255, 0.06)', 
          border: '1px solid rgba(255, 255, 255, 0.12)',
          borderRadius: '1.5rem', 
          padding: '2.5rem 2rem', 
          backdropFilter: 'blur(24px)' 
        }}
      >
        {/* Manual Dismiss Button */}
        <button
          onClick={handleDone}
          className="absolute top-4 right-4 z-10 p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
          title="Dismiss overlay"
        >
          <X size={16} />
        </button>

        {/* Radial Ambient Glow */}
        <div 
          className="absolute top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 w-48 h-48 pointer-events-none"
          style={{ 
            background: 'radial-gradient(circle, rgba(99, 102, 241, 0.35) 0%, transparent 70%)', 
            filter: 'blur(30px)' 
          }} 
        />

        {/* Phase Icon Container */}
        <div className="flex justify-center mb-6">
          <div 
            className="relative p-5 rounded-2xl"
            style={{ 
              background: 'rgba(99, 102, 241, 0.15)', 
              border: '1px solid rgba(99, 102, 241, 0.3)' 
            }}
          >
            <CurrentIcon 
              size={32} 
              className="text-indigo-300" 
              style={{ animation: 'radarPulse 1.8s ease-in-out infinite' }} 
            />
            {/* Spinning decorative ring */}
            <svg className="absolute inset-0 w-full h-full" viewBox="0 0 80 80">
              <circle cx="40" cy="40" r="36" fill="none" stroke="rgba(99,102,241,0.25)" strokeWidth="2" />
              <circle 
                cx="40" 
                cy="40" 
                r="36" 
                fill="none" 
                stroke="#6366f1" 
                strokeWidth="2"
                strokeDasharray="226" 
                strokeDashoffset="170"
                strokeLinecap="round"
                style={{ transformOrigin: 'center', animation: 'spin 2s linear infinite' }} 
              />
            </svg>
          </div>
        </div>

        {/* Title */}
        <h2 
          className="text-center text-white text-xl font-black mb-2"
          style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif', letterSpacing: '-0.03em' }}
        >
          AI is Analyzing Your Resume
        </h2>

        {/* Active Phase Label */}
        <p className="text-center text-indigo-300 text-sm font-medium mb-6 transition-all duration-300">
          {PHASES[phaseIdx]?.label}
        </p>

        {/* Progress Bar */}
        <div className="mb-4">
          <div className="flex justify-between text-xs text-slate-400 font-semibold mb-2">
            <span>Progress</span>
            <span>{Math.round(progress)}%</span>
          </div>
          <div className="h-2 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,0.08)' }}>
            <div 
              className="h-full rounded-full transition-all duration-500 ease-out"
              style={{ 
                width: `${progress}%`,
                background: 'linear-gradient(90deg, #6366f1, #8b5cf6, #a78bfa)',
                boxShadow: '0 0 12px rgba(99,102,241,0.6)' 
              }} 
            />
          </div>
        </div>

        {/* Phase Progress Step Dots */}
        <div className="flex justify-center gap-2">
          {PHASES.map((_, i) => (
            <div 
              key={i} 
              className="rounded-full transition-all duration-400"
              style={{
                width: i === phaseIdx ? '24px' : '8px',
                height: '8px',
                background: i <= phaseIdx ? '#6366f1' : 'rgba(255,255,255,0.12)',
              }} 
            />
          ))}
        </div>

        <p className="text-center text-slate-500 text-xs mt-5">
          Skills, CGPA, and years of experience are being extracted
        </p>

        {/* Development testing helper button */}
        {import.meta.env.DEV && (
          <button 
            onClick={handleDone}
            className="mt-4 w-full text-xs text-slate-600 hover:text-slate-400 transition-colors"
          >
            [DEV] Simulate Completion
          </button>
        )}
      </div>

      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
