/** Bind a signed upload to one student and one PDF. Only the worker reads the remote file. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { v2 as cloudinary } from 'cloudinary';
import { PDFParse } from 'pdf-parse';

export const RESUME_FOLDER = 'careernest_resumes';
export const MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB
const UPLOAD_TOKEN_TTL_MS = 15 * 60 * 1000;
const RESUME_DOWNLOAD_TIMEOUT_MS = 15_000;
const SAFE_ID = /^[A-Za-z0-9_-]+$/;
const SAFE_NONCE_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

interface SignedUploadTokenPayload {
  v: 1;
  userId: string;
  expectedPublicId: string;
  nonce: string;
  iat: number;
  exp: number;
}

export interface ValidatedCloudinaryTarget {
  resumeUrl: string;
  expectedPublicId: string;
  shortPublicId: string;
}

export interface VerifiedCloudinaryMetadata {
  publicId: string;
  resourceType: string;
  bytes: number;
  secureUrl: string;
  mockBuffer?: Buffer;
}
export type CloudinaryMetadataInspector = (
  expectedPublicId: string,
  cloudName: string,
) => Promise<VerifiedCloudinaryMetadata>;
export type ResumePdfDownloader = (url: string, cloudName: string) => Promise<Buffer>;

export class PermanentResumeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentResumeValidationError';
  }
}

function getUploadTokenSigningKey(): Buffer {
  const dedicatedSecret = process.env['RESUME_UPLOAD_SECRET']?.trim();
  if (dedicatedSecret) {
    return createHash('sha256').update(dedicatedSecret).digest();
  }
  const baseSecret =
    process.env['CLOUDINARY_API_SECRET']?.trim() || process.env['JWT_SECRET']?.trim();
  if (!baseSecret) {
    throw new Error(
      'Server configuration error: RESUME_UPLOAD_SECRET (or CLOUDINARY_API_SECRET/JWT_SECRET) is missing.',
    );
  }
  return createHmac('sha256', baseSecret)
    .update('careernest:resume-upload-token:v1')
    .digest();
}

function signPayload(encoded: string) {
  return createHmac('sha256', getUploadTokenSigningKey()).update(encoded).digest('base64url');
}

// A second submission of the same signed upload must point to the same queue job.
export function deriveDeterministicResumeJobId(nonce: string): string {
  const digest = createHash('sha256').update(nonce).digest('hex').slice(0, 32);
  return `resume-${digest}`;
}

export function issueSignedUploadIntent(userId: string) {
  const iat = Date.now();
  const timestamp = Math.round(iat / 1000);
  const nonce = randomBytes(16).toString('hex');
  const shortPublicId = `resume_${userId}_${timestamp}_${nonce.slice(0, 12)}.pdf`;
  const expectedPublicId = `${RESUME_FOLDER}/${shortPublicId}`;
  const exp = iat + UPLOAD_TOKEN_TTL_MS;
  const payload: SignedUploadTokenPayload = { v: 1, userId, expectedPublicId, nonce, iat, exp };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const uploadToken = `${encoded}.${signPayload(encoded)}`;
  return { timestamp, shortPublicId, expectedPublicId, uploadToken, expiresAt: exp };
}

export function canonicalizeStudentPublicId(raw: unknown, userId: string): string | null {
  if (typeof raw !== 'string' || !userId || !SAFE_ID.test(userId)) return null;
  const id = raw.trim();
  const folder = RESUME_FOLDER + '/';
  const file = id.startsWith(folder) ? id.slice(folder.length) : id;
  const prefix = `resume_${userId}_`;
  if (!file.startsWith(prefix) || !file.endsWith('.pdf')) return null;

  // Only the suffix may vary. No additional folders or query strings are allowed.
  const suffix = file.slice(prefix.length, -4);
  return SAFE_ID.test(suffix) ? folder + file : null;
}

function uploadTarget(raw: unknown, cloudName: string) {
  if (typeof raw !== 'string' || !cloudName) return null;
  // Reject traversal before URL parsing normalizes away dot segments.
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://res.cloudinary.com' || url.username || url.password ||
        url.search || url.hash || raw.includes('\\')) return null;

    const prefix = `/${cloudName}/raw/upload/`;
    const path = decodeURIComponent(url.pathname);
    if (!path.startsWith(prefix) || path.includes('..') || path.includes('\\')) return null;
    const publicId = path.slice(prefix.length).replace(/^v\d+\//, '');
    if (!publicId.startsWith(RESUME_FOLDER + '/') || !publicId.endsWith('.pdf')) return null;
    return { publicId, resumeUrl: url.origin + path };
  } catch {
    return null;
  }
}

export function validateCloudinaryTargetParams(
  rawUrl: unknown, rawPublicId: unknown, userId: string, cloudName: string,
): ValidatedCloudinaryTarget | null {
  const expectedPublicId = canonicalizeStudentPublicId(rawPublicId, userId);
  const target = uploadTarget(rawUrl, cloudName);
  if (!target || !expectedPublicId || target.publicId !== expectedPublicId) return null;
  const shortPublicId = expectedPublicId.slice(RESUME_FOLDER.length + 1);
  return { resumeUrl: target.resumeUrl, expectedPublicId, shortPublicId };
}

function rejectUpload(message: string, status: 400 | 403 = 403) {
  return { ok: false as const, status, message };
}

export function verifySignedUploadRequest(params: {
  uploadToken: unknown;
  rawPublicId: unknown;
  rawUrl?: unknown;
  userId: string;
  cloudName: string;
}):
  | { ok: true; expectedPublicId: string; nonce: string; jobId: string }
  | { ok: false; status: 400 | 403; message: string } {
  const { uploadToken, userId, rawPublicId, rawUrl, cloudName } = params;
  if (typeof uploadToken !== 'string' || !uploadToken.trim()) {
    return rejectUpload('A valid signed uploadToken is required.');
  }
  const [encoded, signature, extra] = uploadToken.trim().split('.');
  if (!encoded || !signature || extra !== undefined) return rejectUpload('Invalid uploadToken format.');

  // Authenticate the exact encoded bytes before parsing any claims.
  let expected: Buffer;
  try {
    expected = Buffer.from(signPayload(encoded));
  } catch {
    return rejectUpload('Upload verification secret is unavailable.');
  }
  const provided = Buffer.from(signature);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return rejectUpload('Invalid uploadToken signature.');
  }

  let claims: SignedUploadTokenPayload;
  try {
    claims = JSON.parse(Buffer.from(encoded, 'base64url').toString());
  } catch {
    return rejectUpload('Corrupted uploadToken payload.');
  }
  if (claims?.v !== 1 || typeof claims.userId !== 'string' || typeof claims.expectedPublicId !== 'string' ||
      typeof claims.nonce !== 'string' || !SAFE_NONCE_REGEX.test(claims.nonce) ||
      !Number.isFinite(claims.exp) || !Number.isFinite(claims.iat)) {
    return rejectUpload('Invalid uploadToken claims.');
  }

  const { expectedPublicId, nonce, iat, exp } = claims;
  const now = Date.now();
  if (now >= exp || iat > now + 60_000 || exp <= iat || exp - iat > UPLOAD_TOKEN_TTL_MS) {
    return rejectUpload('Upload token has expired. Please request a fresh upload signature.');
  }
  if (claims.userId !== userId) return rejectUpload('Upload token does not belong to the authenticated user.');
  if (canonicalizeStudentPublicId(expectedPublicId, userId) !== expectedPublicId) {
    return rejectUpload('Upload token publicId does not match user ownership rules.');
  }
  if (canonicalizeStudentPublicId(rawPublicId, userId) !== expectedPublicId) {
    return rejectUpload('Submitted publicId does not match the signed upload token.', 400);
  }
  if (rawUrl !== undefined && uploadTarget(rawUrl, cloudName)?.publicId !== expectedPublicId) {
    return rejectUpload('Invalid or unauthorized Cloudinary resume URL.', 400);
  }
  return { ok: true, expectedPublicId, nonce, jobId: deriveDeterministicResumeJobId(nonce) };
}

function configureCloudinary(cloudName: string) {
  const api_key = process.env['CLOUDINARY_API_KEY']?.trim();
  const api_secret = process.env['CLOUDINARY_API_SECRET']?.trim();
  if (!cloudName || !api_key || !api_secret) return false;
  cloudinary.config({ cloud_name: cloudName, api_key, api_secret });
  return true;
}

async function readMetadata(publicId: string, cloudName: string): Promise<VerifiedCloudinaryMetadata> {
  configureCloudinary(cloudName);
  const asset = await cloudinary.api.resource(publicId, { resource_type: 'raw' });
  if (typeof asset?.public_id !== 'string' || typeof asset.resource_type !== 'string' ||
      typeof asset.secure_url !== 'string') {
    throw new Error('Cloudinary resource API returned incomplete metadata.');
  }
  return {
    publicId: asset.public_id,
    resourceType: asset.resource_type,
    bytes: Number(asset.bytes ?? 0),
    secureUrl: asset.secure_url,
  };
}

export async function inspectCloudinaryAssetMetadata(
  expectedPublicId: string, userId: string, cloudName: string,
  inspector = metadataOverride ?? readMetadata,
): Promise<VerifiedCloudinaryMetadata> {
  const meta = await inspector(expectedPublicId, cloudName);
  if (meta?.resourceType !== 'raw' || meta.publicId !== expectedPublicId ||
      !Number.isFinite(meta.bytes) || meta.bytes <= 0 || meta.bytes > MAX_RESUME_BYTES) {
    throw new PermanentResumeValidationError(
      'Cloudinary asset metadata violates PDF resource_type, publicId, or 5 MB limits.',
    );
  }
  const target = validateCloudinaryTargetParams(meta.secureUrl, meta.publicId, userId, cloudName);
  if (!target || target.expectedPublicId !== expectedPublicId) {
    throw new PermanentResumeValidationError('Authoritative Cloudinary secure_url failed strict origin/ownership validation.');
  }
  return { ...meta, secureUrl: target.resumeUrl };
}

function signedDownload(publicId: string, cloudName: string, ttlSeconds: number) {
  if (!configureCloudinary(cloudName)) return null;
  const signed = cloudinary.utils.private_download_url(publicId, '', {
    resource_type: 'raw',
    type: 'upload',
    expires_at: Math.floor(Date.now() / 1000) + ttlSeconds,
  });
  const url = new URL(signed);
  if (url.origin !== 'https://api.cloudinary.com' || url.username || url.password || url.hash ||
      url.pathname !== `/v1_1/${cloudName}/raw/download`) {
    throw new PermanentResumeValidationError('Signed Cloudinary fallback URL failed origin validation.');
  }
  return signed;
}

export function signCloudinaryResumeDeliveryUrl(storedUrl: string | null | undefined, ttlSeconds = 3600) {
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  const target = uploadTarget(storedUrl, cloudName);
  if (!target) return storedUrl ?? null;
  return signedDownload(target.publicId, cloudName, ttlSeconds) ?? storedUrl ?? null;
}

function fetchPdf(url: string) {
  const request = fetchOverride ?? fetch;
  return request(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(RESUME_DOWNLOAD_TIMEOUT_MS) });
}

export async function downloadValidatedCloudinaryPdf(
  secureUrl: string, cloudName: string, customDownloader?: ResumePdfDownloader, fallbackPublicId?: string,
): Promise<Buffer> {
  const target = uploadTarget(secureUrl, cloudName);
  if (!target) {
    throw new PermanentResumeValidationError('Blocked download from untrusted host or unexpected Cloudinary path.');
  }
  const download = customDownloader ?? downloadOverride;
  if (download) {
    const buffer = await download(secureUrl, cloudName);
    if (!buffer.length || buffer.length > MAX_RESUME_BYTES) {
      throw new PermanentResumeValidationError('Downloaded resume size is empty or exceeds 5 MB limit.');
    }
    return buffer;
  }

  let response = await fetchPdf(secureUrl);
  // Some Cloudinary accounts block PDF delivery on the CDN. Sign only the exact verified asset.
  if ((response.status === 401 || response.status === 403) && fallbackPublicId === target.publicId) {
    await response.body?.cancel().catch(() => {});
    const signed = signedDownload(target.publicId, cloudName, 300);
    if (signed) response = await fetchPdf(signed);
  }
  return readBoundedPdfResponse(response);
}

async function readBoundedPdfResponse(response: Response): Promise<Buffer> {
  const { status, body } = response;
  const tooLarge = 'Remote resume exceeds the maximum 5 MB limit.';
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_RESUME_BYTES) {
    await body?.cancel().catch(() => {});
    if (response.ok) throw new PermanentResumeValidationError(tooLarge);
    if (status >= 300 && status < 400) {
      throw new PermanentResumeValidationError('Unsafe HTTP redirect blocked during resume download.');
    }
    if (status >= 400 && status < 500 && status !== 429) {
      throw new PermanentResumeValidationError(`Cloudinary asset download failed permanently: HTTP ${status}`);
    }
    throw new Error(`Failed to download resume from Cloudinary: HTTP ${status}`);
  }

  // Content-Length may be absent or incorrect. Enforce the limit as bytes arrive.
  if (!body) throw new PermanentResumeValidationError('Downloaded resume file is empty.');
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESUME_BYTES) {
        await reader.cancel().catch(() => {});
        throw new PermanentResumeValidationError(tooLarge);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!total) throw new PermanentResumeValidationError('Downloaded resume file is empty.');
  return Buffer.concat(chunks, total);
}

export function hasPdfMagicHeader(buffer: Buffer | undefined): boolean {
  return !!buffer && /^%PDF-(?:1\.[0-7]|2\.0)/.test(buffer.toString('latin1', 0, 8));
}

export async function verifyPdfBufferContent(
  buffer: Buffer, extractText = false,
): Promise<{ valid: true; pageCount: number; text?: string } | { valid: false; reason: string }> {
  if (!buffer.length) return { valid: false, reason: 'Uploaded PDF file is empty.' };
  if (buffer.length > MAX_RESUME_BYTES) return { valid: false, reason: 'Resume exceeds the maximum 5 MB limit.' };
  if (!hasPdfMagicHeader(buffer)) return { valid: false, reason: 'Invalid file content: missing valid PDF header signature.' };

  // Multipart validation only needs the page count. The worker reuses the parser for text.
  let parser: PDFParse | undefined;
  let failure = 'Invalid or corrupted PDF structure.';
  try {
    parser = new PDFParse({ data: buffer });
    const { total } = await parser.getInfo();
    if (!Number.isFinite(total) || total < 1) return { valid: false, reason: 'Uploaded PDF contains zero readable pages.' };
    if (!extractText) return { valid: true, pageCount: total };
    failure = 'Unable to extract readable text from corrupted PDF.';
    const { text } = await parser.getText();
    return { valid: true, pageCount: total, text };
  } catch {
    return { valid: false, reason: failure };
  } finally {
    await parser?.destroy().catch(() => {});
  }
}

// Offline tests can substitute provider I/O without weakening the validation steps.
let metadataOverride: CloudinaryMetadataInspector | null = null;
let downloadOverride: ResumePdfDownloader | null = null;
let fetchOverride: typeof fetch | null = null;

export function setResumeMetadataInspectorForTest(
  inspector: CloudinaryMetadataInspector | null,
): void {
  metadataOverride = inspector;
}

export function setResumeDownloaderForTest(downloader: ResumePdfDownloader | null): void {
  downloadOverride = downloader;
}

export function setResumeFetchForTest(fetchImpl: typeof fetch | null): void {
  fetchOverride = fetchImpl;
}
