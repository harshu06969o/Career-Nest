/** Keep the profile, resume progress and applications in sync across student dashboard views. */
import { useEffect, useState, useCallback } from 'react';
import { isAxiosError } from 'axios';
import toast from 'react-hot-toast';
import api from '../../lib/axios';
import { getSocket } from '../../lib/socket';
import { playNotificationChime } from '../../components/NotificationBell';
import { type StudentProfile, type MatchedJob } from './types';
import { uploadResume, validatePdf } from './resumeUpload';

export function useStudentData() {
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [matches, setMatches] = useState<MatchedJob[]>([]);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [loadingMatches, setLoadingMatches] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [activeParseJobId, setActiveParseJobId] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const [appliedJobs, setAppliedJobs] = useState<Set<string>>(new Set());

  const fetchProfile = useCallback(async () => {
    try {
      const response = await api.get<{ data: StudentProfile }>('/student/profile');
      setProfile(response.data.data);
    } catch {
      // 404 means the student has not yet created or uploaded a profile
    } finally {
      setLoadingProfile(false);
    }
  }, []);

  const fetchMatches = useCallback(async () => {
    setLoadingMatches(true);
    try {
      const response = await api.get<{ data: MatchedJob[] }>('/eligibility/matches');
      const fetchedMatches = response.data.data ?? [];
      setMatches(fetchedMatches);

      const appliedSet = new Set(
        fetchedMatches.filter(m => m.hasApplied).map(m => m.job.id)
      );
      setAppliedJobs(appliedSet);
    } catch {
      // Silently fail if student profile has not yet been parsed
    } finally {
      setLoadingMatches(false);
    }
  }, []);

  useEffect(() => {
    void fetchProfile();
    void fetchMatches();
  }, [fetchProfile, fetchMatches]);

  useEffect(() => {
    const socket = getSocket();

    const onResumeParsed = (data: {
      jobId?: string;
      parsedSkills: string[];
      experienceYears: number;
      cgpa: number;
      college: string;
      resumeUrl: string;
      skillCount: number;
    }) => {
      setProfile(prev => prev ? {
        ...prev,
        parsedSkills: data.parsedSkills,
        experienceYears: data.experienceYears > 0 ? data.experienceYears : prev.experienceYears,
        cgpa: data.cgpa > 0 ? data.cgpa : prev.cgpa,
        college: data.college || prev.college,
        resumeUrl: data.resumeUrl,
      } : prev);

      setActiveParseJobId(null);
      toast.success(`✨ AI extracted ${data.skillCount} skills from your resume!`, { duration: 5000 });

      void fetchMatches();
      void fetchProfile();
    };

    const onResumeParseFailed = (data: { jobId?: string; message: string }) => {
      setActiveParseJobId(null);
      setUploading(false);
      toast.error(data.message ?? 'AI parsing failed. Please try again.');
    };

    const onApplicationStatusChanged = (data: {
      applicationId: string;
      jobTitle: string;
      status: string;
      conversationId?: string;
    }) => {
      if (data.status === 'SHORTLISTED') {
        toast.success(`🎉 Congratulations! You have been Shortlisted for "${data.jobTitle}"! Live recruiter chat is now unlocked.`, { duration: 8000 });
        playNotificationChime();
      } else if (data.status === 'REJECTED') {
        toast(`Application update: Your application for "${data.jobTitle}" has been reviewed.`, { duration: 5000 });
      }

      void fetchMatches();
      void fetchProfile();
    };

    socket.on('resume:parsed', onResumeParsed);
    socket.on('resume:parse-failed', onResumeParseFailed);
    socket.on('application:status_changed', onApplicationStatusChanged);

    return () => {
      socket.off('resume:parsed', onResumeParsed);
      socket.off('resume:parse-failed', onResumeParseFailed);
      socket.off('application:status_changed', onApplicationStatusChanged);
    };
  }, [fetchMatches, fetchProfile]);

  // Check this upload's job if the socket misses the result. Older skills may still be on the profile.
  useEffect(() => {
    if (!activeParseJobId) return;

    let pollAttempts = 0;
    const maxPollAttempts = 12; // 12 attempts * 3s = 36s (covers retries)

    const intervalId = setInterval(async () => {
      pollAttempts++;
      try {
        const statusRes = await api.get<{
          data: { status: string; failedReason?: string };
        }>(`/student/resume-status/${activeParseJobId}`);
        const jobStatus = statusRes.data.data?.status;

        if (jobStatus === 'completed') {
          const profileRes = await api.get<{ data: StudentProfile }>('/student/profile');
          setProfile(profileRes.data.data);
          setActiveParseJobId(null);
          toast.success(
            `✨ AI extracted ${profileRes.data.data.parsedSkills.length} skills from your resume!`,
            { duration: 5000 },
          );
          void fetchMatches();
          clearInterval(intervalId);
          return;
        }

        if (jobStatus === 'failed') {
          setActiveParseJobId(null);
          toast.error(statusRes.data.data?.failedReason ?? 'AI parsing failed. Please try again.');
          clearInterval(intervalId);
          return;
        }
      } catch {
        // Silently retry next tick
      }

      if (pollAttempts >= maxPollAttempts) {
        setActiveParseJobId(null);
        void fetchProfile();
        void fetchMatches();
        clearInterval(intervalId);
      }
    }, 3000);

    return () => clearInterval(intervalId);
  }, [activeParseJobId, fetchMatches, fetchProfile]);

  async function handleUpload(file: File) {
    try {
      await validatePdf(file);
      setUploading(true);
      const { jobId, status } = await uploadResume(file);
      setUploading(false);

      if (status === 'completed') {
        void fetchProfile();
        void fetchMatches();
      } else {
        setActiveParseJobId(jobId);
        toast('📤 Resume received! Verifying & analyzing in background…', { icon: '🤖', duration: 4000 });
      }
    } catch (err: unknown) {
      const serverMessage = isAxiosError(err) ? err.response?.data?.message : undefined;
      toast.error(serverMessage ?? (err instanceof Error ? err.message : 'Upload failed.'));
      setUploading(false);
    }
  }

  function dismissAnalysis() {
    setActiveParseJobId(null);
    void fetchProfile();
    void fetchMatches();
  }

  const handleApply = async (jobId: string, jobTitle: string) => {
    setApplying(jobId);
    try {
      await api.post(`/eligibility/apply/${jobId}`);
      toast.success(`Successfully applied to "${jobTitle}"! 🎉`);
      // Copy the Set so React sees a new value and redraws the Apply button.
      setAppliedJobs(prev => new Set(prev).add(jobId));
    } catch (err: unknown) {
      const serverMessage = isAxiosError(err) ? err.response?.data?.message : undefined;
      toast.error(serverMessage ?? 'Application failed.');
    } finally {
      setApplying(null);
    }
  };

  return {
    profile, loadingProfile, matches, loadingMatches, fetchMatches,
    appliedJobs, applying, handleApply,
    uploading, isAnalyzing: activeParseJobId !== null, handleUpload, dismissAnalysis,
  };
}
