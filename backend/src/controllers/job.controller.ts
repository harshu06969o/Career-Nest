/** Job listings, recruiter edits and dashboard counts. Routes enforce role access. */
import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';
import {
  ACTIVE_JOBS_INCLUDE,
  JOB_CACHE_KEYS,
  JOB_CACHE_TTL,
  getActiveJobsHttpResponse,
  invalidateJobCaches,
  safeRedisGet,
  safeRedisSetex,
} from '../services/jobCache.service.js';
import { parseJobDescription } from '../services/llm.service.js';

function jobId(req: Request): string {
  const id = req.params['id'];
  return (Array.isArray(id) ? id[0] : id) ?? '';
}

export async function getAllJobs(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });

  const bypassCache = process.env['ALLOW_CACHE_BYPASS'] === 'true' && req.query['nocache'] === 'true';
  try {
    const { bodyBuffer, contentEncoding } = await getActiveJobsHttpResponse({
      bypassCache,
      acceptsGzip: req.acceptsEncodings('gzip') === 'gzip',
    });
    // Vary keeps proxies from serving gzip to plain clients and preserves CORS's Origin header.
    res.vary('Accept-Encoding');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (contentEncoding) res.setHeader('Content-Encoding', contentEncoding);
    return res.send(bodyBuffer);
  } catch (error) {
    console.error('[getAllJobs]', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve job listings.' });
  }
}

export async function getJobById(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  const id = jobId(req).trim();
  if (!id) return res.status(400).json({ success: false, message: 'Job ID is required.' });

  const key = JOB_CACHE_KEYS.singleJob(id);
  const cached = await safeRedisGet(key);
  if (cached !== null) {
    try {
      return res.json({ success: true, source: 'cache', data: JSON.parse(cached) });
    } catch {
      await invalidateJobCaches(id);
    }
  }

  try {
    const job = await prisma.job.findUnique({ where: { id }, include: ACTIVE_JOBS_INCLUDE });
    if (!job) return res.status(404).json({ success: false, message: 'Job posting not found.' });

    await safeRedisSetex(key, JOB_CACHE_TTL.singleJob, JSON.stringify(job));
    return res.json({ success: true, source: 'database', data: job });
  } catch (error) {
    console.error('[getJobById]', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve job details.' });
  }
}

export async function createJob(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  const { title, description, minCgpa, minExperience } = req.body ?? {};
  if (typeof title !== 'string' || !title.trim() || typeof description !== 'string' || !description.trim()) {
    return res.status(400).json({
      success: false,
      message: 'Both "title" and "description" fields are required and must not be empty.',
    });
  }

  let criteria;
  try {
    criteria = await parseJobDescription(description);
  } catch (error) {
    console.error('[createJob] Description parsing failed.', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to parse job description with AI service. Please try again.',
    });
  }

  // A recruiter can override either AI suggestion, including with zero.
  const cgpa = Number.parseFloat(String(minCgpa));
  const experience = Number.parseFloat(String(minExperience));
  try {
    const job = await prisma.job.create({
      data: {
        recruiterId: req.user.userId,
        title: title.trim(),
        description: description.trim(),
        requiredSkills: criteria.requiredSkills,
        minCgpa: Number.isNaN(cgpa) ? criteria.minCgpa : cgpa,
        minExperience: Number.isNaN(experience) ? criteria.minExperience : experience,
        isActive: true,
      },
    });
    await invalidateJobCaches(job.id);
    return res.status(201).json({ success: true, message: 'Job posted and AI-parsed successfully.', data: job });
  } catch (error) {
    console.error('[createJob]', error);
    return res.status(500).json({ success: false, message: 'Failed to save job posting to database.' });
  }
}

interface JobChanges {
  title?: string;
  description?: string;
  minCgpa?: number;
  minExperience?: number;
  isActive?: boolean;
  requiredSkills?: string[];
}

// Only copy fields the recruiter is allowed to edit.
function parseChanges(body: Record<string, unknown>): JobChanges | string {
  const { title, description, minCgpa, minExperience, isActive } = body;
  const changes: JobChanges = {};

  if (title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) return 'Title must be a non-empty string.';
    changes.title = title.trim();
  }
  if (description !== undefined) {
    if (typeof description !== 'string' || !description.trim()) return 'Description must be a non-empty string.';
    changes.description = description.trim();
  }
  if (minCgpa !== undefined && String(minCgpa).trim()) {
    const cgpa = Number.parseFloat(String(minCgpa));
    if (!(cgpa >= 0 && cgpa <= 10)) return 'minCgpa must be a number between 0 and 10.';
    changes.minCgpa = cgpa;
  }
  if (minExperience !== undefined && String(minExperience).trim()) {
    const years = Number.parseFloat(String(minExperience));
    if (!Number.isFinite(years) || years < 0) return 'minExperience must be a non-negative number.';
    changes.minExperience = years;
  }
  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') return 'isActive must be a boolean.';
    changes.isActive = isActive;
  }
  if (!Object.keys(changes).length) return 'Provide at least one valid field to update.';
  return changes;
}

export async function updateJob(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  const id = jobId(req).trim();
  if (!id) return res.status(400).json({ success: false, message: 'Job ID is required.' });

  const changes = parseChanges(req.body ?? {});
  if (typeof changes === 'string') return res.status(400).json({ success: false, message: changes });

  try {
    const job = await prisma.job.findUnique({
      where: { id },
      select: { recruiterId: true, description: true },
    });
    if (!job) return res.status(404).json({ success: false, message: 'Job not found.' });
    if (req.user.role !== 'ADMIN' && job.recruiterId !== req.user.userId) {
      return res.status(403).json({ success: false, message: 'Forbidden. You cannot update this job.' });
    }

    // Avoid an AI call for edits that leave the description unchanged.
    if (changes.description && changes.description !== job.description) {
      try {
        const criteria = await parseJobDescription(changes.description);
        changes.requiredSkills = criteria.requiredSkills;
      } catch (error) {
        console.error('[updateJob] Description parsing failed.', error);
        return res.status(500).json({
          success: false,
          message: 'Failed to re-parse updated job description with AI service.',
        });
      }
    }

    const updated = await prisma.job.update({
      where: { id },
      data: changes,
      include: ACTIVE_JOBS_INCLUDE,
    });
    await invalidateJobCaches(id);
    return res.json({ success: true, message: 'Job posting updated successfully.', data: updated });
  } catch (error) {
    console.error('[updateJob]', error);
    return res.status(500).json({ success: false, message: 'Failed to update job posting.' });
  }
}

export async function deleteJob(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  const id = jobId(req);
  try {
    const job = await prisma.job.findUnique({ where: { id }, select: { recruiterId: true } });
    if (!job) return res.status(404).json({ success: false, message: 'Job not found.' });
    if (req.user.role !== 'ADMIN' && job.recruiterId !== req.user.userId) {
      return res.status(403).json({ success: false, message: 'Forbidden. You cannot delete this job.' });
    }
    await prisma.job.delete({ where: { id } });
    await invalidateJobCaches(id);
    return res.json({ success: true, message: 'Job successfully deleted.' });
  } catch (error) {
    console.error('[deleteJob]', error);
    return res.status(500).json({ success: false, message: 'Failed to delete job.' });
  }
}

export async function getMyJobs(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  try {
    const jobs = await prisma.job.findMany({
      where: { recruiterId: req.user.userId },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { applications: true } } },
    });
    return res.json({ success: true, source: 'database', data: jobs });
  } catch (error) {
    console.error('[getMyJobs]', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve your job postings.' });
  }
}

export async function getAdminStats(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  try {
    const [totalStudents, totalApplications, activeJobCount] = await Promise.all([
      prisma.studentProfile.count(),
      prisma.application.count(),
      prisma.job.count({ where: { isActive: true } }),
    ]);
    return res.json({ success: true, data: { totalStudents, totalApplications, activeJobCount } });
  } catch (error) {
    console.error('[getAdminStats]', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch admin statistics.' });
  }
}
