/**
 * Describe the data shared by recruiter pages.
 * A draft keeps form values as text until submission.
 */
export interface Job {
  id: string;
  title: string;
  description: string;
  requiredSkills: string[];
  minCgpa: number;
  minExperience: number;
  isActive: boolean;
  createdAt: string;
  _count?: { applications: number };
}

export interface Applicant {
  id: string;
  matchScore: number | null;
  status: string;
  appliedAt: string;
  conversationId?: string | null;
  student: {
    id: string;
    firstName: string;
    lastName: string;
    college: string;
    cgpa: number;
    experienceYears: number;
    resumeUrl: string | null;
    parsedSkills: string[];
    user: { email: string };
  };
}

export type RecruiterView = 'dashboard' | 'postings' | 'applicants' | 'analytics' | 'post-job';

export interface JobSummary {
  totalApps: number;
  activeJobs: number;
  avgDays: number;
}

export interface JobDraft {
  title: string;
  description: string;
  minCgpa: string;
  minExp: string;
}
