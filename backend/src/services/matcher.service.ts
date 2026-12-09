/**
 * @file matcher.service.ts
 * @description In-Memory Candidate Matching & Scoring Engine.
 *
 * What is this engine?
 * This service calculates the compatibility match score (0% to 100%) between
 * a student's profile and a job posting's requirements.
 *
 * Algorithmic Efficiency ($O(1)$ in-memory execution):
 *   - Runs entirely in Node.js RAM using pre-parsed database fields.
 *   - Incurs ZERO external API calls, ZERO network latency, and ZERO costs.
 *   - Can evaluate millions of candidate-job matches per second.
 *
 * The Scoring Formula:
 *   Final Score = round(100 * (0.70 * Skill_Score + 0.15 * CGPA_Score + 0.15 * Experience_Score))
 *
 * Why Skill Recall instead of Jaccard Similarity?
 *   - Jaccard Similarity = (Intersection) / (Union).
 *     This formula penalizes students who know extra skills beyond what the job asked for!
 *   - Skill Recall = (Intersection) / (Job Required Skills).
 *     This measures how many of the required skills the student covers,
 *     without penalizing them for learning extra technologies.
 */

// =============================================================================
// Interfaces & Types
// =============================================================================

export interface StudentMatchInput {
  parsedSkills: string[];
  cgpa: number;
  experienceYears: number;
}

export interface PreparedStudentMatchInput {
  skillSet: Set<string>;
  cgpa: number;
  experienceYears: number;
}

export interface JobMatchInput {
  requiredSkills: string[];
  minCgpa: number;
  minExperience: number;
}

// Minimum match percentage required for a student to submit an application
export const APPLY_THRESHOLD = 50;

// Weight distribution (must sum to exactly 1.0)
const WEIGHTS = {
  SKILLS: 0.70,     // 70% of total score
  CGPA: 0.15,       // 15% of total score (binary pass/fail)
  EXPERIENCE: 0.15, // 15% of total score (proportional)
} as const;

// =============================================================================
// Skill Alias Normalization Dictionary
// =============================================================================
// Maps common shorthand, acronyms, and spelling variations to a canonical form.
// Both candidate skills and job requirements pass through this map before comparison,
// guaranteeing that "dsa" correctly matches "data structures and algorithms".
const SKILL_ALIASES: Record<string, string> = {
  // Computer Science Core
  'dsa':                         'data structures and algorithms',
  'data structures':             'data structures and algorithms',
  'data structure':              'data structures and algorithms',
  'algorithms':                  'data structures and algorithms',
  'ds & algorithms':             'data structures and algorithms',
  'oop':                         'object-oriented programming',
  'oops':                        'object-oriented programming',
  'object oriented programming': 'object-oriented programming',
  'object-oriented':             'object-oriented programming',
  'os':                          'operating system',
  'operating systems':           'operating system',
  'dbms':                        'database management system',
  'database management':         'database management system',
  'cn':                          'computer networks',
  'computer networking':         'computer networks',
  'networking':                  'computer networks',

  // Machine Learning & AI
  'ml':                          'machine learning',
  'dl':                          'deep learning',
  'ai':                          'artificial intelligence',
  'nlp':                         'natural language processing',
  'cv':                          'computer vision',
  'computer-vision':             'computer vision',

  // DevOps & Software Engineering
  'cicd':                        'ci cd',
  'ci/cd':                       'ci cd',
  'sdlc':                        'software development lifecycle',
  'stl':                         'standard template library',
  'orm':                         'orm',
  'mvc':                         'mvc',

  // API Technologies
  'restapi':                     'rest api',
  'rest apis':                   'rest api',
  'restful':                     'rest api',
  'restful api':                 'rest api',
  'restful apis':                'rest api',
  'rest':                        'rest api',
  'api':                         'rest api',

  // Programming Languages
  'js':                          'javascript',
  'ts':                          'typescript',

  // Web Frameworks
  'reactjs':                     'react',
  'react.js':                    'react',
  'vuejs':                       'vue.js',
  'vue':                         'vue.js',
  'angularjs':                   'angular',
  'nodejs':                      'node.js',
  'node js':                     'node.js',
  'nextjs':                      'next.js',
  'next js':                     'next.js',
  'expressjs':                   'express',
  'express.js':                  'express',

  // Databases
  'postgres':                    'postgresql',
  'mongo':                       'mongodb',
  'mysql server':                'mysql',

  // Cloud & Containers
  'gcp':                         'google cloud platform',
  'google cloud':                'google cloud platform',
  'k8s':                         'kubernetes',
  'kube':                        'kubernetes',

  // Data Science Packages
  'sklearn':                     'scikit-learn',
  'scikit learn':                'scikit-learn',
  'tensorflow':                  'tensorflow',
  'tf':                          'tensorflow',
  'pytorch':                     'pytorch',
  'torch':                       'pytorch',
};

/**
 * Normalizes a skill string into its canonical lowercase representation.
 */
function normalizeSkill(skill: string): string {
  const cleaned = skill.toLowerCase().trim();
  return SKILL_ALIASES[cleaned] ?? cleaned;
}

// =============================================================================
// Match Calculation Function
// =============================================================================

/**
 * Pre-normalizes a student's skill list into a canonical Set once,
 * avoiding repeated normalization when scoring one student against many jobs.
 */
export function prepareStudentMatcher(student: StudentMatchInput): PreparedStudentMatchInput {
  return {
    skillSet: new Set(
      student.parsedSkills
        .map(normalizeSkill)
        .filter((s) => s.length > 0)
    ),
    cgpa: Number.isFinite(student.cgpa) ? student.cgpa : 0,
    experienceYears: Number.isFinite(student.experienceYears) ? Math.max(student.experienceYears, 0) : 0,
  };
}

/**
 * Computes an integer match score between 0 and 100 from a pre-normalized student profile.
 */
export function calculateMatchScoreFromPrepared(
  student: PreparedStudentMatchInput,
  job: JobMatchInput,
): number {
  // ── 1. CGPA Weighted Component Score (0.0 or 1.0) ───────────────────────────
  const meetsCgpaRequirement = job.minCgpa <= 0 || student.cgpa >= job.minCgpa;
  const cgpaScore = meetsCgpaRequirement ? 1.0 : 0.0;

  // ── 2. Experience Weighted Component Score (0.0 to 1.0) ─────────────────────
  let expScore = 1.0;
  if (job.minExperience > 0) {
    expScore = Math.min(Math.max(student.experienceYears, 0) / job.minExperience, 1.0);
  }

  // ── 3. Skill Recall Score (0.0 to 1.0) ──────────────────────────────────────
  const jobSkillSet = new Set(
    job.requiredSkills
      .map(normalizeSkill)
      .filter((s) => s.length > 0)
  );

  let skillRecallScore = 0.0;

  if (jobSkillSet.size === 0) {
    skillRecallScore = 1.0;
  } else if (student.skillSet.size === 0) {
    skillRecallScore = 0.0;
  } else {
    let matchedSkillsCount = 0;
    for (const requiredSkill of jobSkillSet) {
      if (student.skillSet.has(requiredSkill)) {
        matchedSkillsCount++;
      }
    }
    skillRecallScore = matchedSkillsCount / jobSkillSet.size;
  }

  // ── 4. Weighted Total Calculation ───────────────────────────────────────────
  const rawScore =
    cgpaScore * WEIGHTS.CGPA +
    expScore * WEIGHTS.EXPERIENCE +
    skillRecallScore * WEIGHTS.SKILLS;

  const clampedScore = Math.min(Math.max(rawScore, 0.0), 1.0);
  return Math.round(clampedScore * 100);
}

/**
 * Computes an integer match score between 0 and 100.
 *
 * @param student - Student profile metrics (skills, CGPA, experience).
 * @param job - Job criteria (required skills, min CGPA, min experience).
 * @returns Integer percentage between 0 and 100.
 */
export function calculateMatchScore(student: StudentMatchInput, job: JobMatchInput): number {
  return calculateMatchScoreFromPrepared(prepareStudentMatcher(student), job);
}
