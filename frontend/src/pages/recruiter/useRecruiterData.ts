/** Load jobs and applicants, then update both applicant lists when a recruiter changes a status. */
import { useEffect, useState, useCallback, useMemo } from 'react';
import toast from 'react-hot-toast';
import api from '../../lib/axios';
import { getSocket } from '../../lib/socket';
import { useChatLink } from '../../components/chat/useChatLink';
import type { Applicant, Job, RecruiterView } from './types';

export function useRecruiterData(activeView: RecruiterView) {
  const openChat = useChatLink();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);

  // Lazy-loaded per-job applicants cache
  const [applicantsByJob, setApplicantsByJob] = useState<Record<string, Applicant[]>>({});
  const [loadingApplicantsFor, setLoadingApplicantsFor] = useState<string | null>(null);

  // All applicants view state
  const [allApplicants, setAllApplicants] = useState<Applicant[]>([]);
  const [loadingAll, setLoadingAll] = useState(false);
  const [allLoaded, setAllLoaded] = useState(false);
  const [applicantsSearch, setApplicantsSearch] = useState('');

  const [expandedJob, setExpandedJob] = useState<string | null>(null);

  // Action loading indicators
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [togglingJobId, setTogglingJobId] = useState<string | null>(null);
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'SHORTLISTED' | 'REJECTED'>('ALL');

  const fetchJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const { data } = await api.get<{ data: Job[] }>('/jobs/my-postings');
      setJobs(data.data ?? []);
    } catch {
      toast.error('Failed to load your job listings.');
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs]);

  useEffect(() => {
    const socket = getSocket();

    const handleNewApplicant = (data: {
      jobId: string;
      jobTitle: string;
      studentName: string;
      matchScore: number
    }) => {
      toast(`New Candidate: ${data.studentName} applied to "${data.jobTitle}" (${data.matchScore}% Match)!`, {
        icon: '🎯',
        duration: 6000,
      });

      void fetchJobs();

      // Drop just this job’s saved list so the next request includes the new applicant.
      setApplicantsByJob((prev) => {
        if (!prev[data.jobId]) return prev;
        const next = { ...prev };
        delete next[data.jobId];
        return next;
      });

      setAllLoaded(false);
    };

    socket.on('recruiter:new_applicant', handleNewApplicant);

    return () => {
      socket.off('recruiter:new_applicant', handleNewApplicant);
    };
  }, [fetchJobs]);

  const fetchApplicantsForJob = useCallback(async (jobId: string) => {
    if (applicantsByJob[jobId]) return; // Already cached
    setLoadingApplicantsFor(jobId);

    try {
      const { data } = await api.get<{ data: Applicant[] }>(`/jobs/${jobId}/applicants`);
      setApplicantsByJob((prev) => ({ ...prev, [jobId]: data.data ?? [] }));
    } catch {
      toast.error('Failed to load applicants.');
    } finally {
      setLoadingApplicantsFor(null);
    }
  }, [applicantsByJob]);

  const fetchAllApplicants = useCallback(async () => {
    if (allLoaded) return;
    setLoadingAll(true);

    try {
      const results = await Promise.all(
        jobs.map((j) =>
          api
            .get<{ data: Applicant[] }>(`/jobs/${j.id}/applicants`)
            .then((r) => r.data.data ?? [])
            .catch(() => [])
        )
      );

      setAllApplicants(results.flat());
      setAllLoaded(true);
    } catch {
      toast.error('Failed to load all applicants.');
    } finally {
      setLoadingAll(false);
    }
  }, [jobs, allLoaded]);

  // Load all applicants when navigating to the applicants view
  useEffect(() => {
    if (activeView === 'applicants' && !allLoaded && jobs.length > 0) {
      void fetchAllApplicants();
    }
  }, [activeView, allLoaded, jobs.length, fetchAllApplicants]);

  const handleStatusChange = async (applicantId: string, status: 'SHORTLISTED' | 'REJECTED') => {
    setStatusUpdatingId(applicantId);

    try {
      const res = await api.patch<{ success: boolean; data: { conversationId?: string } }>(
        `/jobs/applications/${applicantId}/status`,
        { status }
      );

      if (!res.data.success) return;

      toast.success(
        status === 'SHORTLISTED'
          ? 'Candidate Shortlisted! Direct 1-on-1 chat unlocked.'
          : 'Application marked as Rejected.'
      );

      // Keep the expanded job and the all-applicants list in sync.
      const { conversationId } = res.data.data;
      const update = (applicant: Applicant) =>
        applicant.id === applicantId ? { ...applicant, status, conversationId } : applicant;

      setApplicantsByJob((prev) => {
        const next = { ...prev };
        for (const jobId of Object.keys(next)) {
          next[jobId] = next[jobId].map(update);
        }
        return next;
      });
      setAllApplicants((prev) => prev.map(update));

      if (status === 'SHORTLISTED' && conversationId) openChat(conversationId);
    } catch {
      toast.error('Failed to update application status.');
    } finally {
      setStatusUpdatingId(null);
    }
  };

  function updateJob(updated: Job) {
    setJobs((prev) => prev.map((job) => job.id === updated.id ? { ...job, ...updated } : job));
  }

  const handleToggleJobActive = async (job: Job) => {
    setTogglingJobId(job.id);
    try {
      const { data } = await api.patch<{ success: boolean; data: Job }>(`/jobs/${job.id}`, {
        isActive: !job.isActive,
      });
      if (data.success && data.data) {
        updateJob(data.data);
        toast.success(data.data.isActive ? 'Job reopened and visible to students.' : 'Job paused and removed from student feed.');
      }
    } catch {
      toast.error('Failed to update job status.');
    } finally {
      setTogglingJobId(null);
    }
  };

  const handleDeleteJob = async (id: string) => {
    if (!window.confirm('Delete this job posting? This cannot be undone.')) return;

    try {
      await api.delete(`/jobs/${id}`);
      toast.success('Job deleted.');
      setJobs((prev) => prev.filter((j) => j.id !== id));
      if (expandedJob === id) setExpandedJob(null);
    } catch {
      toast.error('Failed to delete job.');
    }
  };

  const handleDownloadResume = async (resumeUrl: string, studentName: string, applicantId: string) => {
    setDownloadingId(applicantId);
    try {
      const res = await fetch(resumeUrl);
      if (!res.ok) throw new Error('Fetch failed');
      const blob = new Blob([await res.arrayBuffer()], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', `${studentName.replace(/\s+/g, '_')}_Resume.pdf`);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${studentName}'s resume`);
    } catch {
      toast.error('Failed to download resume.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleViewResume = async (resumeUrl: string, applicantId: string) => {
    setViewingId(applicantId);
    try {
      const res = await fetch(resumeUrl);
      const blob = new Blob([await res.arrayBuffer()], { type: 'application/pdf' });
      window.open(URL.createObjectURL(blob), '_blank', 'noopener,noreferrer');
    } catch {
      toast.error('Failed to open resume.');
    } finally {
      setViewingId(null);
    }
  };

  function toggleApplicants(jobId: string) {
    if (expandedJob === jobId) {
      setExpandedJob(null);
    } else {
      setExpandedJob(jobId);
      void fetchApplicantsForJob(jobId);
    }
  }

  const analytics = useMemo(() => {
    const skillFreq: Record<string, number> = {};
    jobs.forEach((j) =>
      j.requiredSkills.forEach((s) => {
        skillFreq[s] = (skillFreq[s] ?? 0) + 1;
      })
    );

    const topSkills = Object.entries(skillFreq)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([s, c]) => ({ skill: s, count: c }));

    const avgScore = allApplicants.length
      ? Math.round(allApplicants.reduce((sum, a) => sum + (a.matchScore ?? 0), 0) / allApplicants.length)
      : 0;

    const statusBreakdown = allApplicants.reduce<Record<string, number>>((acc, a) => {
      acc[a.status] = (acc[a.status] ?? 0) + 1;
      return acc;
    }, {});

    return { topSkills, avgScore, statusBreakdown };
  }, [jobs, allApplicants]);

  return {
    jobs, loadingJobs, fetchJobs, updateJob, analytics,
    postings: {
      expandedJob, toggleApplicants, applicantsByJob, loadingApplicantsFor,
      togglingJobId, handleToggleJobActive, handleDeleteJob,
    },
    applicants: {
      allApplicants, loadingAll, allLoaded, applicantsSearch, setApplicantsSearch,
      statusFilter, setStatusFilter,
      refresh() {
        setAllLoaded(false);
        void fetchAllApplicants();
      },
    },
    applicantActions: {
      onDownload: handleDownloadResume,
      onView: handleViewResume,
      downloadingId,
      viewingId,
      onStatusChange: handleStatusChange,
      onOpenChat: openChat,
      statusLoadingId: statusUpdatingId,
    },
  };
}

export type RecruiterData = ReturnType<typeof useRecruiterData>;
