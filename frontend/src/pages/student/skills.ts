/**
 * Group skill aliases for display and count gaps across jobs.
 * The backend calculates eligibility.
 */
import type { MatchedJob, StudentProfile } from './types';

// Match lowercase aliases to the skill names used by the matcher.
const SKILL_ALIASES: Record<string, string> = {
  'dsa': 'data structures and algorithms', 'data structures': 'data structures and algorithms',
  'data structure': 'data structures and algorithms', 'algorithms': 'data structures and algorithms',
  'ds & algorithms': 'data structures and algorithms', 'oop': 'object-oriented programming',
  'oops': 'object-oriented programming', 'object oriented programming': 'object-oriented programming',
  'object-oriented': 'object-oriented programming', 'os': 'operating system',
  'operating systems': 'operating system', 'dbms': 'database management system',
  'database management': 'database management system', 'cn': 'computer networks',
  'computer networking': 'computer networks', 'networking': 'computer networks',
  'ml': 'machine learning', 'dl': 'deep learning', 'ai': 'artificial intelligence',
  'nlp': 'natural language processing', 'cv': 'computer vision', 'computer-vision': 'computer vision',
  'cicd': 'ci cd', 'ci/cd': 'ci cd', 'restapi': 'rest api', 'rest apis': 'rest api',
  'restful': 'rest api', 'restful api': 'rest api', 'restful apis': 'rest api', 'rest': 'rest api',
  'js': 'javascript', 'ts': 'typescript', 'reactjs': 'react', 'react.js': 'react',
  'vuejs': 'vue.js', 'vue': 'vue.js', 'angularjs': 'angular', 'nodejs': 'node.js',
  'node js': 'node.js', 'nextjs': 'next.js', 'next js': 'next.js', 'expressjs': 'express',
  'express.js': 'express', 'postgres': 'postgresql', 'mongo': 'mongodb',
  'gcp': 'google cloud platform', 'google cloud': 'google cloud platform',
  'k8s': 'kubernetes', 'kube': 'kubernetes', 'sklearn': 'scikit-learn',
  'scikit learn': 'scikit-learn', 'tf': 'tensorflow', 'torch': 'pytorch',
};

export function normalizeSkill(skillName: string): string {
  const clean = skillName.toLowerCase().trim();
  return SKILL_ALIASES[clean] ?? clean;
}

export function analyzeSkillGap(requiredSkills: string[], studentSkills: string[]) {
  const studentSet = new Set(studentSkills.map(normalizeSkill));
  const matched: string[] = [];
  const missing: string[] = [];

  requiredSkills.forEach(skill => {
    const normalized = normalizeSkill(skill);
    if (studentSet.has(normalized)) {
      matched.push(skill);
    } else {
      missing.push(skill);
    }
  });

  return { matched, missing };
}

export const SKILL_ADVICE: Record<string, string> = {
  'data structures and algorithms': 'Practice on LeetCode — start with NeetCode 150 roadmap. Target 2–3 problems/day.',
  'react': 'Build a portfolio project: todo-app → weather dashboard → e-commerce. Official docs + Scrimba React cover 90% of interviews.',
  'node.js': 'Build a REST API with Express + MongoDB. Add JWT authentication to stand out.',
  'rest api': 'Create a CRUD API with Node.js + Express. Document with Postman/Swagger.',
  'express': 'Build 2–3 REST APIs. Middleware, routing, and error handling are the key interview topics.',
  'python': 'Complete Python basics on freeCodeCamp, then build a web scraper or data analysis script with pandas.',
  'machine learning': 'Start with Andrew Ng\'s ML Specialization on Coursera. Build a classification project with scikit-learn.',
  'deep learning': 'Complete fast.ai\'s Practical Deep Learning. Build an image classifier using PyTorch or TensorFlow.',
  'docker': 'Complete Docker\'s official "Get Started" guide (2 hrs). Containerize one of your existing projects.',
  'kubernetes': 'After Docker, do the official Kubernetes Basics tutorial. Focus on Pods, Services, and Deployments.',
  'ci cd': 'Set up a GitHub Actions pipeline: lint → test → build. This is a top hiring differentiator.',
  'sql': 'Complete SQLZoo or Mode Analytics SQL Tutorial. Practice JOINs, GROUP BY, and window functions.',
  'postgresql': 'Install Postgres locally, design a schema for a real project, practice complex queries and indexing.',
  'mongodb': 'Build a CRUD app with Mongoose + Express. Understand schema design and aggregation pipelines.',
  'typescript': 'Convert one of your JavaScript projects to TypeScript. Focus on interfaces, generics, and strict mode.',
  'javascript': 'Master async/await, closures, prototypes, and the event loop.',
  'java': 'Practice OOP design patterns (Singleton, Factory, Observer). These appear in almost every Java interview.',
  'spring': 'Build a Spring Boot REST API with JPA/Hibernate. Add Spring Security for authentication.',
  'aws': 'Get the AWS Cloud Practitioner certification. Set up an EC2 + S3 project.',
  'google cloud platform': 'Complete Google Cloud Skills Boost free labs. Build a basic Cloud Run deployment.',
  'system design': 'Study Grokking the System Design Interview. Practice designing URL shortener and Twitter feed.',
  'object-oriented programming': 'Study the SOLID principles and implement design patterns in your primary language.',
  'git': 'Practice branching strategies (GitFlow), pull requests, and conflict resolution.',
  'computer networks': 'Study OSI model, TCP/IP, HTTP/HTTPS, DNS, and sockets.',
  'operating system': 'Focus on process management, memory management, deadlocks, and threading.',
  'database management system': 'Study normalization (1NF–3NF–BCNF), ACID properties, transactions, and indexing.',
  'tensorflow': 'Complete TensorFlow\'s official tutorials. Build a CNN for image classification.',
  'pytorch': 'Complete fast.ai\'s PyTorch course. Build a custom neural network from scratch.',
  'scikit-learn': 'Build end-to-end ML pipelines: preprocessing → training → evaluation → tuning.',
  'next.js': 'Build a full-stack app using Next.js App Router with server components and API routes.',
  'graphql': 'Add a GraphQL API using Apollo Server. Compare REST vs GraphQL in your project README.',
  'redis': 'Implement caching and session management with Redis in a Node.js app.',
};

export function getMissingSkills(profile: StudentProfile | null, matches: MatchedJob[]) {
  if (!profile || !matches.length) return [];
  const missingFrequency: Record<string, number> = {};

  matches.forEach(match => {
    const { missing } = analyzeSkillGap(match.job.requiredSkills, profile.parsedSkills);
    missing.forEach(skill => {
      const key = skill.toLowerCase();
      missingFrequency[key] = (missingFrequency[key] ?? 0) + 1;
    });
  });

  return Object.entries(missingFrequency)
    .map(([skill, count]) => ({
      skill,
      count,
      jobsPct: Math.round((count / matches.length) * 100),
      advice: SKILL_ADVICE[skill] ?? `Build a hands-on project demonstrating ${skill} and document it on GitHub.`,
    }))
    .sort((a, b) => b.count - a.count);
}
