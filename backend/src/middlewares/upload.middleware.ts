/** Signed JSON uploads go straight to the controller. Multipart PDFs are checked in memory. */
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import type { RequestHandler } from 'express';
import {
  RESUME_FOLDER,
  MAX_RESUME_BYTES,
  verifyPdfBufferContent,
} from '../services/resumeUploadSecurity.service.js';

cloudinary.config({
  cloud_name: process.env['CLOUDINARY_CLOUD_NAME'] ?? '',
  api_key: process.env['CLOUDINARY_API_KEY'] ?? '',
  api_secret: process.env['CLOUDINARY_API_SECRET'] ?? '',
});

const receiveResume = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RESUME_BYTES, files: 1 },
  fileFilter(_req, file, callback) {
    if (file.mimetype === 'application/pdf') return callback(null, true);
    callback(new Error('Invalid file type. Only PDF files (.pdf) are accepted.'));
  },
}).single('resume');

export const uploadResumeOptional: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) return next();

  receiveResume(req, res, async (error: unknown) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        success: false,
        message: 'File too large. Maximum allowed resume size is 5 MB.',
      });
    }
    if (error instanceof Error) {
      const message = error instanceof multer.MulterError
        ? `File upload error: ${error.message}`
        : error.message;
      return res.status(400).json({ success: false, message });
    }
    if (error) return next(error);
    if (!req.file) return next();

    // The client controls the MIME type. Check the actual bytes and PDF structure.
    try {
      const check = await verifyPdfBufferContent(req.file.buffer);
      if (!check.valid) return res.status(400).json({ success: false, message: check.reason });
    } catch (cause) {
      return next(cause);
    }
    next();
  });
};

export function uploadPdfBufferToCloudinary(
  buffer: Buffer,
  userId: string,
): Promise<{ secureUrl: string; publicId: string }> {
  const publicId = `resume_${userId}_${Math.round(Date.now() / 1000)}.pdf`;

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: RESUME_FOLDER, public_id: publicId, resource_type: 'raw' },
      (error, result) => {
        if (error || !result?.secure_url) {
          return reject(error ?? new Error('Cloudinary upload failed without returning a URL.'));
        }
        resolve({ secureUrl: result.secure_url, publicId: result.public_id });
      },
    );
    stream.end(buffer);
  });
}
