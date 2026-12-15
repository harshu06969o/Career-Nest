/** Rank jobs locally using skills (70 points), CGPA (15) and experience (15). */
export const APPLY_THRESHOLD = 50;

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

function normalizedSkills(skills: string[]): Set<string> {
  const unique = new Set<string>();
  for (const skill of skills) {
    const name = skill.toLowerCase().trim();
    if (name) unique.add(SKILL_ALIASES[name] ?? name);
  }
  return unique;
}

// A dashboard ranks many jobs for the same student. Normalize their profile once.
export function prepareStudentMatcher(student: StudentMatchInput): PreparedStudentMatchInput {
  return {
    skillSet: normalizedSkills(student.parsedSkills),
    cgpa: Number.isFinite(student.cgpa) ? student.cgpa : 0,
    experienceYears: Number.isFinite(student.experienceYears) ? Math.max(0, student.experienceYears) : 0,
  };
}

function skillRecall(studentSkills: Set<string>, requiredSkills: string[]): number {
  const required = normalizedSkills(requiredSkills);
  // With no required skills, every student earns all 70 skill points.
  if (required.size === 0) return 1;

  let matches = 0;
  for (const skill of required) {
    if (studentSkills.has(skill)) matches++;
  }
  return matches / required.size;
}

export function calculateMatchScoreFromPrepared(
  student: PreparedStudentMatchInput,
  job: JobMatchInput,
): number {
  const cgpa = job.minCgpa <= 0 || student.cgpa >= job.minCgpa ? 1 : 0;
  const experience = job.minExperience > 0
    ? Math.min(Math.max(0, student.experienceYears) / job.minExperience, 1)
    : 1;
  const skills = skillRecall(student.skillSet, job.requiredSkills);

  // Round only the final score, since a single point can change eligibility.
  return Math.round(15 * cgpa + 15 * experience + 70 * skills);
}

export function calculateMatchScore(student: StudentMatchInput, job: JobMatchInput): number {
  return calculateMatchScoreFromPrepared(prepareStudentMatcher(student), job);
}

const SKILL_ALIASES: Record<string, string> = {
  // Computer Science Core
  'dsa': 'data structures and algorithms',
  'data structures': 'data structures and algorithms',
  'data structure': 'data structures and algorithms',
  'algorithms': 'data structures and algorithms',
  'ds & algorithms': 'data structures and algorithms',
  'oop': 'object-oriented programming',
  'oops': 'object-oriented programming',
  'object oriented programming': 'object-oriented programming',
  'object-oriented': 'object-oriented programming',
  'os': 'operating system',
  'operating systems': 'operating system',
  'dbms': 'database management system',
  'database management': 'database management system',
  'cn': 'computer networks',
  'computer networking': 'computer networks',
  'networking': 'computer networks',

  // Machine Learning & AI
  'ml': 'machine learning',
  'dl': 'deep learning',
  'ai': 'artificial intelligence',
  'nlp': 'natural language processing',
  'cv': 'computer vision',
  'computer-vision': 'computer vision',

  // DevOps & Software Engineering
  'cicd': 'ci cd',
  'ci/cd': 'ci cd',
  'sdlc': 'software development lifecycle',
  'stl': 'standard template library',

  // API Technologies
  'restapi': 'rest api',
  'rest apis': 'rest api',
  'restful': 'rest api',
  'restful api': 'rest api',
  'restful apis': 'rest api',
  'rest': 'rest api',
  'api': 'rest api',

  // Programming Languages
  'js': 'javascript',
  'ts': 'typescript',

  // Web Frameworks
  'reactjs': 'react',
  'react.js': 'react',
  'vuejs': 'vue.js',
  'vue': 'vue.js',
  'angularjs': 'angular',
  'nodejs': 'node.js',
  'node js': 'node.js',
  'nextjs': 'next.js',
  'next js': 'next.js',
  'expressjs': 'express',
  'express.js': 'express',

  // Databases
  'postgres': 'postgresql',
  'mongo': 'mongodb',
  'mysql server': 'mysql',

  // Cloud & Containers
  'gcp': 'google cloud platform',
  'google cloud': 'google cloud platform',
  'k8s': 'kubernetes',
  'kube': 'kubernetes',

  // Data Science Packages
  'sklearn': 'scikit-learn',
  'scikit learn': 'scikit-learn',
  'tf': 'tensorflow',
  'torch': 'pytorch',
};
