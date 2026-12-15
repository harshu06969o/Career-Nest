/** Describe the profile and match data the student views receive from the API. */
export interface StudentProfile {
  firstName: string;
  lastName: string;
  college: string;
  cgpa: number;
  experienceYears: number;
  resumeUrl: string | null;
  parsedSkills: string[];
}

export interface MatchedJob {
  matchScore: number;
  hasApplied: boolean;
  applicationStatus?: string | null;
  conversationId?: string | null;
  job: {
    id: string;
    title: string;
    description: string;
    requiredSkills: string[];
    minCgpa: number;
    minExperience: number;
    isActive?: boolean;
    createdAt?: string;
    recruiter?: {
      recruiterProfile?: { companyName: string; designation: string } | null;
    };
  };
}

export type ActiveView = 'dashboard' | 'matches' | 'skill-development' | 'documents' | 'analysis';
