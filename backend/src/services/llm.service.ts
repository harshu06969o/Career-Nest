/** Validate and bound the input before asking Gemini for structured resume or job data. */
import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { PermanentResumeValidationError, verifyPdfBufferContent } from './resumeUploadSecurity.service.js';

export interface ParsedResume {
  skills: string[];
  experienceYears: number;
  projects: string[];
  cgpa: number;
  college: string;
}

export interface ParsedJobDescription {
  requiredSkills: string[];
  minCgpa: number;
  minExperience: number;
}

const GEMINI_MODEL = process.env['GEMINI_MODEL']?.trim() || 'gemini-3.1-flash-lite';

function cleanText(text: string, limit: number) {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit);
}

export async function extractTextFromPdfBuffer(buffer: Buffer): Promise<string> {
  const pdf = await verifyPdfBufferContent(buffer, true);
  if (!pdf.valid) throw new PermanentResumeValidationError(pdf.reason);
  return cleanText(pdf.text ?? '', 8_000);
}

async function generateJson(contents: string, systemInstruction: string, responseSchema: Schema) {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) throw new Error('Server configuration error: GEMINI_API_KEY is missing from environment.');

  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents,
    config: {
      systemInstruction,
      responseSchema,
      responseMimeType: 'application/json',
      temperature: 0,
      maxOutputTokens: 1024,
    },
  });

  // Tolerate surrounding markdown, but never log private resume data on a parse failure.
  const text = response.text;
  if (!text) throw new Error('Gemini returned an empty response.');
  const json = text.match(/\{[\s\S]*\}/)?.[0] ?? text;
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new Error('Failed to parse AI response as JSON.');
  }
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function normalizeSkills(skills: string[]) {
  return skills.map(skill => skill.toLowerCase().trim()).filter(Boolean);
}

export async function parseResumeWithLLM(rawText: string): Promise<ParsedResume> {
  const result = await generateJson(
    `Extract structured data from this resume:\n\n${rawText}`,
    RESUME_SYSTEM_INSTRUCTION,
    RESUME_RESPONSE_SCHEMA,
  );
  const { skills, experienceYears, projects, cgpa, college } = result ?? {};
  if (!isStringList(skills) || !isStringList(projects) || typeof college !== 'string' ||
      typeof experienceYears !== 'number' || typeof cgpa !== 'number') {
    throw new Error('AI output did not match expected schema format.');
  }
  return { skills: normalizeSkills(skills), experienceYears, projects, cgpa, college };
}

export async function parseJobDescription(description: string): Promise<ParsedJobDescription> {
  const result = await generateJson(
    `Extract hiring requirements from this job description:\n\n${cleanText(description, 4_000)}`,
    JOB_SYSTEM_INSTRUCTION,
    JOB_RESPONSE_SCHEMA,
  );
  const { requiredSkills, minCgpa, minExperience } = result ?? {};
  if (!isStringList(requiredSkills) || typeof minCgpa !== 'number' || typeof minExperience !== 'number') {
    throw new Error('Job AI response schema mismatch.');
  }
  return { requiredSkills: normalizeSkills(requiredSkills), minCgpa, minExperience };
}

const RESUME_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    skills: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Exhaustive list of every technical skill, programming language, framework, database, or tool mentioned. Lowercase.',
    },
    experienceYears: {
      type: Type.NUMBER,
      description: 'Total professional experience in decimal years (internships + jobs). 0.0 for students/freshers.',
    },
    projects: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Named project titles only.',
    },
    cgpa: {
      type: Type.NUMBER,
      description: 'CGPA or Cumulative GPA on a 10.0 scale. Convert 4.0 scales to 10.0 proportionally. Default 0.0.',
    },
    college: {
      type: Type.STRING,
      description: 'Name of university, institute, or college attended.',
    },
  },
  required: ['skills', 'experienceYears', 'projects', 'cgpa', 'college'],
};

const RESUME_SYSTEM_INSTRUCTION = `You are a stateless resume-to-JSON compiler. Extract structured data from resume text.
RULES:
1. Output valid JSON matching the schema with zero markdown, zero code fences, and zero extra conversational text.
2. skills: Extract ALL programming languages, frameworks, databases, cloud platforms, and DevOps tools mentioned. Normalize to lowercase.
3. Acronym Expansions:
   - "DSA" -> "data structures and algorithms"
   - "OOP" or "OOPS" -> "object-oriented programming"
   - "OS" -> "operating system"
   - "DBMS" -> "database management system"
   - "CN" -> "computer networks"
   - "ML" -> "machine learning"
   - "DL" -> "deep learning"
   - "AI" -> "artificial intelligence"
   - "REST API" or "RESTful" -> "rest api"
   - "k8s" -> "kubernetes"
4. Variant Normalization:
   - "Node.js" or "NodeJS" -> "node.js"
   - "ReactJS" or "React.js" -> "react"
   - "PostgreSQL" or "Postgres" -> "postgresql"
   - "MongoDB" or "Mongo" -> "mongodb"
5. Context-Aware Extraction:
   Extract skills referenced in project bullets and achievement statements (e.g. "Solved 500+ LeetCode DSA questions" implies "data structures and algorithms").
6. Defaults:
   If a field cannot be found, return its empty default: [] for arrays, 0.0 for numbers, "" for strings.`;

const JOB_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    requiredSkills: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'All technical skills, frameworks, and tools required for the role. Lowercase.',
    },
    minCgpa: {
      type: Type.NUMBER,
      description: 'Minimum required CGPA on a 10.0 scale. Convert 4.0 scales proportionally. 0.0 if not mentioned.',
    },
    minExperience: {
      type: Type.NUMBER,
      description: 'Minimum required years of experience as a decimal number. 0.0 for freshers.',
    },
  },
  required: ['requiredSkills', 'minCgpa', 'minExperience'],
};

const JOB_SYSTEM_INSTRUCTION = `You are a technical recruiter and a job-description-to-JSON compiler.
Extract all hiring requirements from the job description text.
RULES:
1. Output valid JSON matching the schema with zero markdown, zero code fences, and zero extra conversational text.
2. requiredSkills: Extract all technical skills and tools. Normalize to lowercase canonical forms.
3. Acronym Expansions:
   - "DSA" -> "data structures and algorithms"
   - "OOP" or "OOPS" -> "object-oriented programming"
   - "REST API" or "RESTful" -> "rest api"
   - "ML" -> "machine learning"
   - "AI" -> "artificial intelligence"
   - "k8s" -> "kubernetes"
4. Normalization:
   - "Node.js" or "NodeJS" -> "node.js"
   - "ReactJS" or "React.js" -> "react"
   - "PostgreSQL" or "Postgres" -> "postgresql"
   - "MongoDB" or "Mongo" -> "mongodb"
5. Defaults: minCgpa = 0.0 if not mentioned, minExperience = 0.0 if not mentioned.`;
