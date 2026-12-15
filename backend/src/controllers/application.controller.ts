/** Recruiters can review applications for their own jobs. Admins can review any job. */
import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';
import { emitToUser } from '../config/socketServer.js';
import { signCloudinaryResumeDeliveryUrl } from '../services/resumeUploadSecurity.service.js';

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export async function getJobApplicants(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  const jobId = firstParam(req.params['jobId']);
  if (!jobId?.trim()) return res.status(400).json({ success: false, message: 'jobId parameter is required.' });

  try {
    const job = await prisma.job.findUnique({
      where: { id: jobId },
      select: { title: true, recruiterId: true },
    });
    if (!job) return res.status(404).json({ success: false, message: 'Job posting not found.' });
    if (req.user.role !== 'ADMIN' && job.recruiterId !== req.user.userId) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. You can only view applicants for your own job postings.',
      });
    }

    const applications = await prisma.application.findMany({
      where: { jobId },
      orderBy: { matchScore: 'desc' },
      select: {
        id: true,
        matchScore: true,
        status: true,
        appliedAt: true,
        conversation: { select: { id: true } },
        student: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            college: true,
            cgpa: true,
            experienceYears: true,
            resumeUrl: true,
            parsedSkills: true,
            user: { select: { email: true } },
          },
        },
      },
    });
    const data = applications.map(({ conversation, student, ...application }) => ({
      ...application,
      conversationId: conversation?.id ?? null,
      student: { ...student, resumeUrl: signCloudinaryResumeDeliveryUrl(student.resumeUrl) },
    }));
    return res.json({ success: true, jobTitle: job.title, totalApplicants: data.length, data });
  } catch (error) {
    console.error('[getJobApplicants]', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve applicants for this job.' });
  }
}

export async function updateApplicationStatus(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  const applicationId = firstParam(req.params['id'] || req.params['applicationId']);
  const status: unknown = req.body?.status;
  if (!applicationId || (status !== 'PENDING' && status !== 'SHORTLISTED' && status !== 'REJECTED')) {
    return res.status(400).json({
      success: false,
      message: 'Valid applicationId and status (PENDING, SHORTLISTED, REJECTED) are required.',
    });
  }

  try {
    const application = await prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        job: { select: { id: true, title: true, recruiterId: true } },
        student: { select: { userId: true } },
        conversation: { select: { id: true } },
      },
    });
    if (!application) return res.status(404).json({ success: false, message: 'Application not found.' });
    const { job, student, conversation } = application;
    if (req.user.role !== 'ADMIN' && job.recruiterId !== req.user.userId) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. You do not have permission to manage this application.',
      });
    }

    const updated = await prisma.application.update({ where: { id: applicationId }, data: { status } });
    let conversationId = conversation?.id ?? null;
    if (status === 'SHORTLISTED') {
      // Repeated shortlists reuse the same chat. The chat participant is the student's user ID.
      // Repeated shortlist requests must keep the existing conversation and its messages.
      const chat = await prisma.conversation.upsert({
        where: { applicationId },
        create: { applicationId, recruiterId: job.recruiterId, studentId: student.userId },
        update: {},
        select: { id: true },
      });
      conversationId = chat.id;
    }

    if (status !== 'PENDING') {
      const notice = status === 'SHORTLISTED' ? {
        type: 'APPLICATION_SHORTLISTED' as const,
        title: 'You have been Shortlisted!',
        message: `Congratulations! Your application for "${job.title}" has been shortlisted. Direct chat with the recruiter is now open.`,
        linkUrl: `/student/dashboard?conversationId=${conversationId}`,
      } : {
        type: 'APPLICATION_REJECTED' as const,
        title: 'Application Status Update',
        message: `Your application for "${job.title}" has been reviewed. The recruiter has chosen to proceed with other candidates.`,
        linkUrl: '/student/dashboard',
      };
      const notification = await prisma.notification.create({ data: { userId: student.userId, ...notice } });
      emitToUser(student.userId, 'application:status_changed', {
        applicationId,
        jobId: job.id,
        jobTitle: job.title,
        status,
        ...(status === 'SHORTLISTED' ? { conversationId } : {}),
      });
      emitToUser(student.userId, 'notification:new', notification);
    }

    return res.json({
      success: true,
      message: `Application status updated to ${status}.`,
      data: { application: updated, conversationId },
    });
  } catch (error) {
    console.error('[updateApplicationStatus]', error);
    return res.status(500).json({ success: false, message: 'Failed to update application status.' });
  }
}
