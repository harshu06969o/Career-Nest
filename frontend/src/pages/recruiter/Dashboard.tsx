/** Switch recruiter views and keep the job draft here so a tab change preserves unfinished work. */
import { useState, useMemo, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import api from '../../lib/axios';
import { type Job, type RecruiterView, type JobDraft } from './types';
import { useRecruiterData } from './useRecruiterData';
import RecruiterSidebar from './RecruiterSidebar';
import RecruiterOverview from './RecruiterOverview';
import JobPostings from './JobPostings';
import Applicants from './Applicants';
import HiringAnalytics from './HiringAnalytics';
import PostJob from './PostJob';
import JobDetailsModal from './JobDetailsModal';
import EditJobModal from './EditJobModal';

const emptyDraft: JobDraft = { title: '', description: '', minCgpa: '', minExp: '' };

export default function RecruiterDashboard() {
  const [activeView, setActiveView] = useState<RecruiterView>('dashboard');
  const [previewJob, setPreviewJob] = useState<Job | null>(null);
  const [editingJob, setEditingJob] = useState<Job | null>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [submitting, setSubmitting] = useState(false);
  const {
    jobs, loadingJobs, fetchJobs, updateJob, postings, applicants, applicantActions, analytics,
  } = useRecruiterData(activeView);

  const totalApps = jobs.reduce((sum, j) => sum + (j._count?.applications ?? 0), 0);
  const activeJobs = jobs.filter((j) => j.isActive).length;

  const avgDays = useMemo(() => {
    if (!jobs.length) return 0;
    return Math.round(
      jobs.reduce(
        (sum, j) => sum + Math.floor((Date.now() - new Date(j.createdAt).getTime()) / 86_400_000),
        0
      ) / jobs.length
    );
  }, [jobs]);
  const summary = { totalApps, activeJobs, avgDays };

  const handlePost = async (e: FormEvent) => {
    e.preventDefault();
    const { title, description, minCgpa, minExp } = draft;
    if (!title.trim() || !description.trim()) {
      toast.error('Title and description are required.');
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/jobs', {
        title: title.trim(),
        description: description.trim(),
        minCgpa: minCgpa.trim() ? parseFloat(minCgpa) : undefined,
        minExperience: minExp.trim() ? parseFloat(minExp) : undefined,
      });

      toast.success('Job posted! AI has extracted the hiring criteria.');
      setDraft(emptyDraft);
      setActiveView('postings');
      await fetchJobs();
    } catch {
      toast.error('Failed to post job.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex gap-6 items-start w-full">
      <RecruiterSidebar
        activeView={activeView}
        setActiveView={setActiveView}
        jobCount={jobs.length}
        summary={summary}
      />

      <main className="flex-1 min-w-0">
        {activeView === 'dashboard' && (
          <RecruiterOverview
            jobs={jobs}
            loadingJobs={loadingJobs}
            fetchJobs={fetchJobs}
            summary={summary}
            setActiveView={setActiveView}
          />
        )}

        {activeView === 'postings' && (
          <JobPostings
            jobs={jobs}
            activeJobs={activeJobs}
            loadingJobs={loadingJobs}
            fetchJobs={fetchJobs}
            postings={postings}
            applicantActions={applicantActions}
            onPost={() => setActiveView('post-job')}
            onPreview={setPreviewJob}
            onEdit={setEditingJob}
          />
        )}

        {activeView === 'applicants' && (
          <Applicants
            jobCount={jobs.length}
            applicants={applicants}
            applicantActions={applicantActions}
            analytics={analytics}
          />
        )}

        {activeView === 'analytics' && (
          <HiringAnalytics jobs={jobs} summary={summary} analytics={analytics} />
        )}

        {activeView === 'post-job' && (
          <PostJob
            draft={draft}
            setDraft={setDraft}
            submitting={submitting}
            onSubmit={handlePost}
            onCancel={() => setActiveView('dashboard')}
          />
        )}
      </main>

      {previewJob && (
        <JobDetailsModal job={previewJob} onClose={() => setPreviewJob(null)} />
      )}

      {editingJob && (
        <EditJobModal
          job={editingJob}
          onClose={() => setEditingJob(null)}
          onSaved={(updatedJob) => {
            updateJob(updatedJob);
            setEditingJob(null);
          }}
        />
      )}
    </div>
  );
}
