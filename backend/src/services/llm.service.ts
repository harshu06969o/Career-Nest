/**
 * @file llm.service.ts
 * @description Google Gemini AI Structured Extraction Service & PDF Text Parser.
 *
 * Architecture & Zero Recurring Token Cost Strategy:
 *   1. Resume Ingestion (`parseResumeWithLLM`):
 *      When a student uploads a resume, Gemini extracts technical skills, CGPA,
 *      experience duration, and college name into a strictly validated JSON schema.
 *   2. Job Ingestion (`parseJobDescription`):
 *      When a recruiter submits an unstructured job description, Gemini extracts
 *      the required skills, min CGPA, and min experience ONCE.
 *   3. Zero Ongoing AI Invocations:
 *      All structured criteria are saved directly in PostgreSQL. Subsequent candidate
 *      matching and ranking never invoke Gemini again, executing locally in memory
 *      via `matcher.service.ts` with zero latency and zero API cost.
 *
 * Controlled Generation:
 *   We use `@google/genai` with `responseMimeType: 'application/json'` and `responseSchema`.
 *   This forces Gemini to generate token-by-token according to our exact schema, eliminating
 *   markdown fences, hallucinations, and conversational chatter.
 */

import { readFile } from 'node:fs/promises';
import { GoogleGenAI, Type } from '@google/genai';
import { PDFParse } from 'pdf-parse';
import {
  PermanentResumeValidationError,
  downloadValidatedCloudinaryPdf,
  verifyPdfBufferContent,
} from './resumeUploadSecurity.service.js';

// =============================================================================
// Interfaces & Schemas
// =============================================================================

/**
 * Structured data extracted from a student's resume PDF.
 */
export interface ParsedResume {
  skills: string[];          // Normalized technical skills array (e.g. ['react', 'node.js'])
  experienceYears: number;   // Total professional experience in decimal years
  projects: string[];        // Notable project titles
  cgpa: number;              // Cumulative GPA on a 10.0 scale
  college: string;           // Name of university or institute
}

/**
 * Structured hiring requirements extracted from a recruiter's job description.
 */
export interface ParsedJobDescription {
  requiredSkills: string[];  // Required technologies and competencies
  minCgpa: number;           // Minimum required CGPA (0.0 if not specified)
  minExperience: number;     // Minimum required years of experience
}

// Configurable Gemini model name (defaults to existing repo model)
const GEMINI_MODEL = process.env['GEMINI_MODEL']?.trim() || 'gemini-3.1-flash-lite';

// Token budget guard: 8,000 characters ≈ 2,000 tokens, well within free-tier limits
const MAX_TEXT_CHARS = 8_000;

// =============================================================================
// Helper: PDF Text Extraction
// =============================================================================

/**
 * Validates binary PDF integrity and extracts cleaned plaintext directly from an in-memory Buffer.
 * Throws `PermanentResumeValidationError` if the payload is not a genuine, parseable PDF.
 */
export async function extractTextFromPdfBuffer(pdfBuffer: Buffer): Promise<string> {
  const validation = await verifyPdfBufferContent(pdfBuffer);
  if (!validation.valid) {
    throw new PermanentResumeValidationError(validation.reason);
  }

  const parser = new PDFParse({ data: pdfBuffer });
  let rawText = '';

  try {
    const result = await parser.getText();
    rawText = result.text;
  } catch {
    throw new PermanentResumeValidationError('Unable to extract readable text from corrupted PDF.');
  } finally {
    await parser.destroy().catch(() => {});
  }

  const cleanedText = rawText
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleanedText.slice(0, MAX_TEXT_CHARS);
}

/**
 * Reads a PDF file (from verified HTTPS Cloudinary URL or local filesystem path)
 * and extracts validated, normalized plaintext.
 */
export async function extractTextFromPdf(filePathOrUrl: string): Promise<string> {
  let pdfBuffer: Buffer;

  if (filePathOrUrl.startsWith('http://') || filePathOrUrl.startsWith('https://')) {
    const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
    pdfBuffer = await downloadValidatedCloudinaryPdf(filePathOrUrl, cloudName);
  } else {
    pdfBuffer = await readFile(filePathOrUrl);
  }

  return extractTextFromPdfBuffer(pdfBuffer);
}

// =============================================================================
// Gemini Controlled Generation: Resume Schema & Prompts
// =============================================================================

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

/**
 * Extracts structured candidate profile data from resume text using Gemini AI.
 *
 * @param rawText - Plaintext extracted from the candidate's PDF.
 * @returns Structured ParsedResume object.
 */
export async function parseResumeWithLLM(rawText: string): Promise<ParsedResume> {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error('Server configuration error: GEMINI_API_KEY is missing from environment.');
  }

  const ai = new GoogleGenAI({ apiKey });

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: `Extract structured data from this resume:\n\n${rawText}`,
    config: {
      systemInstruction: RESUME_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',  // Enforces raw JSON output
      responseSchema: RESUME_RESPONSE_SCHEMA, // Enforces exact schema at the decoding layer
      temperature: 0,                         // Deterministic zero-variance output
      maxOutputTokens: 1024,
    },
  });

  const rawJson = response.text;
  if (!rawJson) {
    throw new Error('Gemini returned an empty response. The prompt may have triggered safety filters.');
  }

  // Parse JSON safely
  let cleanedJson = rawJson.trim();
  const match = cleanedJson.match(/\{[\s\S]*\}/);
  if (match) {
    cleanedJson = match[0];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanedJson);
  } catch {
    throw new Error(`Failed to parse AI response as JSON: ${rawJson.slice(0, 200)}`);
  }

  // Schema validation type guard
  const record = parsed as Partial<ParsedResume>;
  if (
    !Array.isArray(record.skills) ||
    typeof record.experienceYears !== 'number' ||
    !Array.isArray(record.projects) ||
    typeof record.cgpa !== 'number' ||
    typeof record.college !== 'string'
  ) {
    throw new Error('AI output did not match expected schema format.');
  }

  // Normalize all skills to lowercase trimmed strings
  const normalizedSkills = record.skills
    .map((s) => s.toLowerCase().trim())
    .filter((s) => s.length > 0);

  return {
    skills: normalizedSkills,
    experienceYears: record.experienceYears,
    projects: record.projects,
    cgpa: record.cgpa,
    college: record.college,
  };
}

// =============================================================================
// Gemini Controlled Generation: Job Description Schema & Prompts
// =============================================================================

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

/**
 * Extracts structured hiring requirements from recruiter plaintext job description.
 * Executes ONCE at job creation time; results are saved to PostgreSQL.
 *
 * @param rawDescription - Plaintext job description entered by recruiter.
 * @returns Structured ParsedJobDescription object.
 */
export async function parseJobDescription(rawDescription: string): Promise<ParsedJobDescription> {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error('Server configuration error: GEMINI_API_KEY is missing from environment.');
  }

  const ai = new GoogleGenAI({ apiKey });

  const cleanedDescription = rawDescription
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4_000);

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: `Extract hiring requirements from this job description:\n\n${cleanedDescription}`,
    config: {
      systemInstruction: JOB_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseSchema: JOB_RESPONSE_SCHEMA,
      temperature: 0,
      maxOutputTokens: 1024,
    },
  });

  const rawJson = response.text;
  if (!rawJson) {
    throw new Error('Gemini returned an empty response for the job description.');
  }

  let cleanedJson = rawJson.trim();
  const match = cleanedJson.match(/\{[\s\S]*\}/);
  if (match) {
    cleanedJson = match[0];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanedJson);
  } catch {
    throw new Error(`Failed to parse job AI response as JSON: ${rawJson.slice(0, 200)}`);
  }

  const record = parsed as Partial<ParsedJobDescription>;
  if (
    !Array.isArray(record.requiredSkills) ||
    typeof record.minCgpa !== 'number' ||
    typeof record.minExperience !== 'number'
  ) {
    throw new Error('Job AI response schema mismatch.');
  }

  const normalizedSkills = record.requiredSkills
    .map((s) => s.toLowerCase().trim())
    .filter((s) => s.length > 0);

  return {
    requiredSkills: normalizedSkills,
    minCgpa: record.minCgpa,
    minExperience: record.minExperience,
  };
}
