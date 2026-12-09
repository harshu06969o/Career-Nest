/**
 * @file upload.middleware.ts
 * @description Memory-Buffered PDF Upload Middleware & Cloudinary Stream Helper.
 *
 * Supports two ingestion paths cleanly with ZERO local disk storage:
 *   1. Primary Production Path: Client uploads directly to Cloudinary via signed signature
 *      and sends `{ resumeUrl, publicId }` as JSON (`uploadResumeOptional` passes straight through).
 *   2. Multipart Fallback Path: Validates MIME type, PDF magic bytes (`%PDF-`), and 5 MB cap
 *      in memory before streaming directly to Cloudinary (`uploadBufferToCloudinary`).
 */

import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import type { Request, Response, NextFunction } from 'express';
import {
  RESUME_FOLDER,
  MAX_RESUME_BYTES,
  hasPdfMagicHeader,
  verifyPdfBufferContent,
} from '../services/resumeUploadSecurity.service.js';

cloudinary.config({
  cloud_name: process.env['CLOUDINARY_CLOUD_NAME'] ?? '',
  api_key: process.env['CLOUDINARY_API_KEY'] ?? '',
  api_secret: process.env['CLOUDINARY_API_SECRET'] ?? '',
});

const fileFilter = (
  _req: Request,
  file: Express.Multer.File,
  callback: multer.FileFilterCallback,
): void => {
  if (file.mimetype === 'application/pdf') {
    callback(null, true);
  } else {
    callback(new Error('Invalid file type. Only PDF files (.pdf) are accepted.'));
  }
};

const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: {
    fileSize: MAX_RESUME_BYTES, // 5 MB maximum
    files: 1,
  },
});

/**
 * Verifies the uploaded Buffer actually begins with the `%PDF-` magic header.
 */
export function hasPdfMagicBytes(buffer: Buffer | undefined): boolean {
  return hasPdfMagicHeader(buffer);
}

/**
 * Streams an in-memory PDF Buffer directly to Cloudinary `raw` storage (zero disk writes).
 */
export function uploadPdfBufferToCloudinary(
  buffer: Buffer,
  userId: string,
): Promise<{ secureUrl: string; publicId: string }> {
  const timestamp = Math.round(Date.now() / 1000);
  const publicId = `resume_${userId}_${timestamp}.pdf`;

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: RESUME_FOLDER,
        public_id: publicId,
        resource_type: 'raw',
      },
      (error, result) => {
        if (error || !result?.secure_url) {
          reject(error ?? new Error('Cloudinary upload failed without returning a URL.'));
          return;
        }
        resolve({
          secureUrl: result.secure_url,
          publicId: result.public_id,
        });
      },
    );

    stream.end(buffer);
  });
}

/**
 * Wraps `upload.single('resume')` with JSON error normalization and magic-byte validation.
 */
export const uploadResumeSingle = (req: Request, res: Response, next: NextFunction): void => {
  upload.single('resume')(req, res, async (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          success: false,
          message: 'File too large. Maximum allowed resume size is 5 MB.',
        });
        return;
      }
      res.status(400).json({
        success: false,
        message: `File upload error: ${err.message}`,
      });
      return;
    }

    if (err instanceof Error) {
      res.status(400).json({
        success: false,
        message: err.message,
      });
      return;
    }

    if (req.file) {
      const pdfCheck = await verifyPdfBufferContent(req.file.buffer);
      if (!pdfCheck.valid) {
        res.status(400).json({
          success: false,
          message: pdfCheck.reason,
        });
        return;
      }
    }

    next();
  });
};

/**
 * Runs multipart upload middleware only when the request carries `multipart/form-data`,
 * allowing JSON `{ resumeUrl, publicId }` requests from signed direct uploads to bypass Multer.
 */
export const uploadResumeOptional = (req: Request, res: Response, next: NextFunction): void => {
  if (req.is('multipart/form-data')) {
    uploadResumeSingle(req, res, next);
    return;
  }
  next();
};
