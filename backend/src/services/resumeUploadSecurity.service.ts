/**
 * ============================================================================
 * RESUME UPLOAD SECURITY & WORKER FIREWALL (resumeUploadSecurity.service.ts)
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * Separates fast HTTP admission (<1ms crypto checks) from heavy binary verification
 * inside the background BullMQ worker so neither speed nor security is compromised:
 *
 * 1. Constants, Signing Keys & Test Overrides
 * 2. Binary PDF Content Verification (`%PDF-` magic bytes + `pdf-parse` text integrity)
 * 3. API-Layer HMAC-SHA256 Upload Tokens & Deterministic Job IDs
 * 4. Worker-Layer Cloudinary Metadata Checks, Signed Delivery URLs & SSRF Download Firewall
 * ============================================================================
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { v2 as cloudinary } from 'cloudinary';
import { PDFParse } from 'pdf-parse';

export const RESUME_FOLDER = 'careernest_resumes';
export const MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB
export const UPLOAD_TOKEN_TTL_SECONDS = 900; // 15 minutes
export const RESUME_DOWNLOAD_TIMEOUT_MS = 15_000;

const SAFE_SUFFIX_REGEX = /^[A-Za-z0-9_-]+$/;
const SAFE_NONCE_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export interface SignedUploadTokenPayload {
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
  /** Optional inline buffer used exclusively by isolated test mocks to bypass network fetch. */
  mockBuffer?: Buffer;
}

export type CloudinaryMetadataInspector = (
  expectedPublicId: string,
  cloudName: string,
) => Promise<VerifiedCloudinaryMetadata>;

export type ResumePdfDownloader = (url: string, cloudName: string) => Promise<Buffer>;

/**
 * Typed error representing non-retryable security or malformed-asset violations
 * so the BullMQ worker maps them straight to `UnrecoverableError` (0 retries).
 */
export class PermanentResumeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentResumeValidationError';
  }
}

let activeMetadataInspectorOverride: CloudinaryMetadataInspector | null = null;
let activeDownloaderOverride: ResumePdfDownloader | null = null;
let activeFetchOverride: typeof fetch | null = null;

/**
 * Registers or clears a Cloudinary metadata inspector override strictly for tests.
 */
export function setResumeMetadataInspectorForTest(
  inspector: CloudinaryMetadataInspector | null,
): void {
  activeMetadataInspectorOverride = inspector;
}

/**
 * Registers or clears a PDF download override strictly for isolated worker tests.
 */
export function setResumeDownloaderForTest(downloader: ResumePdfDownloader | null): void {
  activeDownloaderOverride = downloader;
}

/**
 * Registers or clears a `fetch` implementation override for testing redirect / streaming guards.
 */
export function setResumeFetchForTest(fetchImpl: typeof fetch | null): void {
  activeFetchOverride = fetchImpl;
}

function ensureCloudinaryConfigured(): { cloudName: string; apiKey: string; apiSecret: string } {
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  const apiKey = process.env['CLOUDINARY_API_KEY']?.trim() ?? '';
  const apiSecret = process.env['CLOUDINARY_API_SECRET']?.trim() ?? '';

  if (cloudName && apiKey && apiSecret) {
    cloudinary.config({
      cloud_name: cloudName,
      api_key: apiKey,
      api_secret: apiSecret,
    });
  }

  return { cloudName, apiKey, apiSecret };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

  // Domain-separated derived key so JWT and upload tokens cannot cross-verify
  return createHmac('sha256', baseSecret)
    .update('careernest:resume-upload-token:v1')
    .digest();
}

// ============================================================================
// 2. BINARY PDF CONTENT VERIFICATION
// ============================================================================

/**
 * Checks that buffer starts with valid `%PDF-1.x` or `%PDF-2.0` magic bytes.
 */
export function hasPdfMagicHeader(buffer: Buffer | undefined): boolean {
  if (!buffer || buffer.length < 8) return false;
  const header = buffer.subarray(0, 8).toString('ascii');
  return /^%PDF-(?:1\.[0-7]|2\.0)/.test(header);
}

/**
 * Validates actual binary PDF content (size bounds, `%PDF-` header, and structural parse
 * via pdf-parse) so non-PDF or corrupt files never reach Gemini or get persisted.
 */
export async function verifyPdfBufferContent(
  buffer: Buffer,
): Promise<{ valid: true; pageCount: number } | { valid: false; reason: string }> {
  if (buffer.length === 0) {
    return { valid: false, reason: 'Uploaded PDF file is empty.' };
  }
  if (buffer.length > MAX_RESUME_BYTES) {
    return { valid: false, reason: 'Resume exceeds the maximum 5 MB limit.' };
  }
  if (!hasPdfMagicHeader(buffer)) {
    return { valid: false, reason: 'Invalid file content: missing valid PDF header signature.' };
  }

  const parser = new PDFParse({ data: buffer });
  try {
    const info = await parser.getInfo();
    if (!Number.isFinite(info.total) || info.total < 1) {
      return { valid: false, reason: 'Uploaded PDF contains zero readable pages.' };
    }
    return { valid: true, pageCount: info.total };
  } catch {
    return { valid: false, reason: 'Invalid or corrupted PDF structure.' };
  } finally {
    await parser.destroy().catch(() => {});
  }
}

// ============================================================================
// 3. API-LAYER HMAC UPLOAD TOKENS & DETERMINISTIC BULLMQ JOB IDS
// ============================================================================

/**
 * Derives a colon-free deterministic BullMQ jobId from a token nonce so duplicate
 * submissions map atomically to one queue job for the duration of job retention.
 */
export function deriveDeterministicResumeJobId(nonce: string): string {
  const digest = createHash('sha256').update(nonce).digest('hex').slice(0, 32);
  return `resume-${digest}`;
}

/**
 * Issues a cryptographically signed HMAC-SHA256 upload token bound strictly to
 * authenticated `userId`, expected Cloudinary `publicId`, random `nonce`, and `exp`.
 * Executes locally in <0.1ms with zero Redis or DB round trips.
 */
export function issueSignedUploadIntent(userId: string): {
  timestamp: number;
  shortPublicId: string;
  expectedPublicId: string;
  uploadToken: string;
  expiresAt: number;
} {
  const signingKey = getUploadTokenSigningKey();
  const iat = Date.now();
  const timestamp = Math.round(iat / 1000);
  const nonce = randomBytes(16).toString('hex');
  const shortPublicId = `resume_${userId}_${timestamp}_${nonce.slice(0, 12)}.pdf`;
  const expectedPublicId = `${RESUME_FOLDER}/${shortPublicId}`;
  const exp = iat + UPLOAD_TOKEN_TTL_SECONDS * 1000;

  const payload: SignedUploadTokenPayload = {
    v: 1,
    userId,
    expectedPublicId,
    nonce,
    iat,
    exp,
  };

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', signingKey).update(encoded).digest('base64url');

  return {
    timestamp,
    shortPublicId,
    expectedPublicId,
    uploadToken: `${encoded}.${sig}`,
    expiresAt: exp,
  };
}

/**
 * Normalizes a Cloudinary `publicId` and rejects traversal, arbitrary folders, non-PDF extensions,
 * or IDs not scoped to `userId`.
 */
export function canonicalizeStudentPublicId(rawPublicId: unknown, userId: string): string | null {
  if (typeof rawPublicId !== 'string' || !userId) return null;
  const trimmed = rawPublicId.trim();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes('\\')
  ) {
    return null;
  }

  const withFolderPrefix = trimmed.startsWith(`${RESUME_FOLDER}/`)
    ? trimmed.slice(RESUME_FOLDER.length + 1)
    : trimmed;

  const expectedPrefix = `resume_${userId}_`;
  if (
    withFolderPrefix.includes('/') ||
    !withFolderPrefix.startsWith(expectedPrefix) ||
    !withFolderPrefix.endsWith('.pdf')
  ) {
    return null;
  }

  const suffix = withFolderPrefix.slice(expectedPrefix.length, -4);
  if (!SAFE_SUFFIX_REGEX.test(suffix)) {
    return null;
  }

  return `${RESUME_FOLDER}/${withFolderPrefix}`;
}

/**
 * Validates that a Cloudinary URL points strictly to HTTPS `res.cloudinary.com/<cloudName>/raw/upload/...`
 * matching the canonical PDF `publicId` with zero query/hash/userinfo/traversal smuggling.
 */
export function validateCloudinaryTargetParams(
  rawUrl: unknown,
  rawPublicId: unknown,
  userId: string,
  cloudName: string,
): ValidatedCloudinaryTarget | null {
  if (typeof rawUrl !== 'string' || typeof rawPublicId !== 'string' || !cloudName) {
    return null;
  }

  const canonicalBodyPublicId = canonicalizeStudentPublicId(rawPublicId, userId);
  if (!canonicalBodyPublicId) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'res.cloudinary.com' ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (decodedPath.includes('..') || decodedPath.includes('\\')) {
    return null;
  }

  const pathRegex = new RegExp(
    `^\\/${escapeRegExp(cloudName)}\\/raw\\/upload\\/(?:v\\d+\\/)?(${escapeRegExp(RESUME_FOLDER)}\\/resume_${escapeRegExp(userId)}_[A-Za-z0-9_-]+\\.pdf)$`,
  );
  const match = pathRegex.exec(decodedPath);
  if (!match || !match[1]) {
    return null;
  }

  const urlPublicId = match[1];
  if (urlPublicId !== canonicalBodyPublicId) {
    return null;
  }

  const shortPublicId = urlPublicId.slice(RESUME_FOLDER.length + 1);
  return {
    resumeUrl: `https://res.cloudinary.com${decodedPath}`,
    expectedPublicId: urlPublicId,
    shortPublicId,
  };
}

/**
 * Verifies a submitted direct-upload request locally in <1ms (zero external I/O):
 *   - Signature authenticity via `crypto.timingSafeEqual`
 *   - Token expiration & structure
 *   - Authenticated `userId` binding
 *   - Client `publicId` parity with signed `expectedPublicId`
 *   - Rejects tampered client-supplied URL hints (never trusts client URL as download source)
 */
export function verifySignedUploadRequest(params: {
  uploadToken: unknown;
  rawPublicId: unknown;
  rawUrl?: unknown;
  userId: string;
  cloudName: string;
}):
  | { ok: true; expectedPublicId: string; nonce: string; jobId: string }
  | { ok: false; status: 400 | 403; message: string } {
  if (typeof params.uploadToken !== 'string' || !params.uploadToken.trim()) {
    return {
      ok: false,
      status: 403,
      message: 'A valid signed uploadToken is required.',
    };
  }

  const tokenParts = params.uploadToken.trim().split('.');
  if (tokenParts.length !== 2 || !tokenParts[0] || !tokenParts[1]) {
    return {
      ok: false,
      status: 403,
      message: 'Invalid uploadToken format.',
    };
  }

  const [encodedPayload, providedSig] = tokenParts;
  let signingKey: Buffer;
  try {
    signingKey = getUploadTokenSigningKey();
  } catch {
    return {
      ok: false,
      status: 403,
      message: 'Upload verification secret is unavailable.',
    };
  }

  const expectedSig = createHmac('sha256', signingKey)
    .update(encodedPayload)
    .digest('base64url');
  const providedSigBuf = Buffer.from(providedSig, 'utf8');
  const expectedSigBuf = Buffer.from(expectedSig, 'utf8');

  if (
    providedSigBuf.length !== expectedSigBuf.length ||
    !timingSafeEqual(providedSigBuf, expectedSigBuf)
  ) {
    return {
      ok: false,
      status: 403,
      message: 'Invalid uploadToken signature.',
    };
  }

  let parsedPayload: SignedUploadTokenPayload;
  try {
    const rawJson = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    parsedPayload = JSON.parse(rawJson) as SignedUploadTokenPayload;
  } catch {
    return {
      ok: false,
      status: 403,
      message: 'Corrupted uploadToken payload.',
    };
  }

  if (
    !parsedPayload ||
    parsedPayload.v !== 1 ||
    typeof parsedPayload.userId !== 'string' ||
    typeof parsedPayload.expectedPublicId !== 'string' ||
    typeof parsedPayload.nonce !== 'string' ||
    !SAFE_NONCE_REGEX.test(parsedPayload.nonce) ||
    !Number.isFinite(parsedPayload.exp) ||
    !Number.isFinite(parsedPayload.iat)
  ) {
    return {
      ok: false,
      status: 403,
      message: 'Invalid uploadToken claims.',
    };
  }

  const now = Date.now();
  if (now > parsedPayload.exp || parsedPayload.iat > now + 60_000) {
    return {
      ok: false,
      status: 403,
      message: 'Upload token has expired. Please request a fresh upload signature.',
    };
  }

  if (parsedPayload.userId !== params.userId) {
    return {
      ok: false,
      status: 403,
      message: 'Upload token does not belong to the authenticated user.',
    };
  }

  const canonicalExpected = canonicalizeStudentPublicId(parsedPayload.expectedPublicId, params.userId);
  if (!canonicalExpected || canonicalExpected !== parsedPayload.expectedPublicId) {
    return {
      ok: false,
      status: 403,
      message: 'Upload token publicId does not match user ownership rules.',
    };
  }

  const canonicalSubmitted = canonicalizeStudentPublicId(params.rawPublicId, params.userId);
  if (!canonicalSubmitted || canonicalSubmitted !== canonicalExpected) {
    return {
      ok: false,
      status: 400,
      message: 'Submitted publicId does not match the signed upload token.',
    };
  }

  // If client optionally included resumeUrl, reject tampered non-Cloudinary or wrong-asset URLs immediately
  if (params.rawUrl !== undefined) {
    const checkedUrl = validateCloudinaryTargetParams(
      params.rawUrl,
      canonicalExpected,
      params.userId,
      params.cloudName,
    );
    if (!checkedUrl) {
      return {
        ok: false,
        status: 400,
        message: 'Invalid or unauthorized Cloudinary resume URL.',
      };
    }
  }

  return {
    ok: true,
    expectedPublicId: canonicalExpected,
    nonce: parsedPayload.nonce,
    jobId: deriveDeterministicResumeJobId(parsedPayload.nonce),
  };
}

// ============================================================================
// 4. WORKER CLOUDINARY METADATA, SIGNED VIEWING URLS & SSRF DOWNLOAD FIREWALL
// ============================================================================

/**
 * Fetches authoritative Cloudinary resource metadata for a server-issued `publicId`.
 * Runs strictly inside the BullMQ worker to keep HTTP 202 enqueue fast and non-blocking.
 */
export async function inspectCloudinaryAssetMetadata(
  expectedPublicId: string,
  userId: string,
  cloudName: string,
  customInspector?: CloudinaryMetadataInspector,
): Promise<VerifiedCloudinaryMetadata> {
  const inspector =
    customInspector ?? activeMetadataInspectorOverride ?? defaultCloudinaryMetadataInspector;

  const meta = await inspector(expectedPublicId, cloudName);

  if (
    !meta ||
    meta.resourceType !== 'raw' ||
    meta.publicId !== expectedPublicId ||
    !Number.isFinite(meta.bytes) ||
    meta.bytes <= 0 ||
    meta.bytes > MAX_RESUME_BYTES
  ) {
    throw new PermanentResumeValidationError(
      'Cloudinary asset metadata violates PDF resource_type, publicId, or 5 MB limits.',
    );
  }

  const validatedTarget = validateCloudinaryTargetParams(
    meta.secureUrl,
    meta.publicId,
    userId,
    cloudName,
  );
  if (!validatedTarget || validatedTarget.expectedPublicId !== expectedPublicId) {
    throw new PermanentResumeValidationError(
      'Authoritative Cloudinary secure_url failed strict origin/ownership validation.',
    );
  }

  return {
    ...meta,
    secureUrl: validatedTarget.resumeUrl,
  };
}

async function defaultCloudinaryMetadataInspector(
  expectedPublicId: string,
): Promise<VerifiedCloudinaryMetadata> {
  ensureCloudinaryConfigured();
  const resource = (await cloudinary.api.resource(expectedPublicId, {
    resource_type: 'raw',
  })) as {
    public_id?: string;
    resource_type?: string;
    bytes?: number;
    secure_url?: string;
  };

  if (
    !resource ||
    typeof resource.public_id !== 'string' ||
    typeof resource.resource_type !== 'string' ||
    typeof resource.secure_url !== 'string'
  ) {
    throw new Error('Cloudinary resource API returned incomplete metadata.');
  }

  return {
    publicId: resource.public_id,
    resourceType: resource.resource_type,
    bytes: Number(resource.bytes ?? 0),
    secureUrl: resource.secure_url,
  };
}

function isTrustedCloudinaryUrl(
  parsed: URL,
  expectedCloudName: string,
  allowAuthenticatedApiDownload: boolean,
): boolean {
  if (
    parsed.protocol !== 'https:' ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hash !== ''
  ) {
    return false;
  }

  if (
    parsed.hostname === 'res.cloudinary.com' &&
    parsed.search === '' &&
    parsed.pathname.startsWith(`/${expectedCloudName}/raw/upload/`)
  ) {
    return true;
  }

  if (
    allowAuthenticatedApiDownload &&
    parsed.hostname === 'api.cloudinary.com' &&
    parsed.pathname === `/v1_1/${expectedCloudName}/raw/download`
  ) {
    return true;
  }

  return false;
}

async function readBoundedPdfResponse(response: Response): Promise<Buffer> {
  if (response.status >= 300 && response.status < 400) {
    throw new PermanentResumeValidationError('Unsafe HTTP redirect blocked during resume download.');
  }

  if (!response.ok) {
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      throw new PermanentResumeValidationError(
        `Cloudinary asset download failed permanently: HTTP ${response.status}`,
      );
    }
    throw new Error(`Failed to download resume from Cloudinary: HTTP ${response.status}`);
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_RESUME_BYTES) {
    throw new PermanentResumeValidationError('Remote resume exceeds the maximum 5 MB limit.');
  }

  if (!response.body) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > MAX_RESUME_BYTES) {
      throw new PermanentResumeValidationError(
        'Remote resume is empty or exceeds the maximum 5 MB limit.',
      );
    }
    return Buffer.from(ab);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_RESUME_BYTES) {
          await reader.cancel();
          throw new PermanentResumeValidationError('Remote resume exceeds the maximum 5 MB limit.');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  if (buffer.length === 0) {
    throw new PermanentResumeValidationError('Downloaded resume file is empty.');
  }
  return buffer;
}

/**
 * Generates a short-lived signed Cloudinary `raw/download` URL for canonical `.pdf` resumes
 * stored in PostgreSQL so browser viewing works even when Cloudinary's default account security
 * blocks unauthenticated PDF CDN delivery (`HTTP 401 deny or ACL failure`).
 */
export function signCloudinaryResumeDeliveryUrl(
  storedUrl: string | null | undefined,
  ttlSeconds = 3600,
): string | null {
  if (!storedUrl) return storedUrl ?? null;

  const { cloudName, apiKey, apiSecret } = ensureCloudinaryConfigured();
  if (!cloudName || !apiKey || !apiSecret) {
    return storedUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(storedUrl);
  } catch {
    return storedUrl;
  }

  if (!isTrustedCloudinaryUrl(parsed, cloudName, false)) {
    return storedUrl;
  }

  const uploadPrefix = `/${cloudName}/raw/upload/`;
  const remainder = parsed.pathname.slice(uploadPrefix.length);
  const versionMatch = remainder.match(/^v\d+\/(.+)$/);
  const publicId = decodeURIComponent(versionMatch ? versionMatch[1]! : remainder);

  if (!publicId.startsWith(`${RESUME_FOLDER}/`) || !publicId.endsWith('.pdf')) {
    return storedUrl;
  }

  return cloudinary.utils.private_download_url(publicId, '', {
    resource_type: 'raw',
    type: 'upload',
    expires_at: Math.floor(Date.now() / 1000) + ttlSeconds,
  });
}

/**
 * Downloads PDF bytes strictly from an authoritative Cloudinary HTTPS URL (`res.cloudinary.com`
 * CDN or, on `401/403` blocked-PDF accounts, a short-lived signed `api.cloudinary.com` download URL)
 * with explicit redirect rejection (`redirect: 'manual'`), 15s timeout, and 5 MB streaming limit.
 */
export async function downloadValidatedCloudinaryPdf(
  secureUrl: string,
  expectedCloudName: string,
  customDownloader?: ResumePdfDownloader,
  authenticatedFallbackPublicId?: string,
): Promise<Buffer> {
  let parsed: URL;
  try {
    parsed = new URL(secureUrl);
  } catch {
    throw new PermanentResumeValidationError('Invalid download URL.');
  }

  if (!isTrustedCloudinaryUrl(parsed, expectedCloudName, false)) {
    throw new PermanentResumeValidationError(
      'Blocked download from untrusted host or unexpected Cloudinary path.',
    );
  }

  const downloader = customDownloader ?? activeDownloaderOverride;
  if (downloader) {
    const buf = await downloader(secureUrl, expectedCloudName);
    if (buf.length === 0 || buf.length > MAX_RESUME_BYTES) {
      throw new PermanentResumeValidationError(
        'Downloaded resume size is empty or exceeds 5 MB limit.',
      );
    }
    return buf;
  }

  const fetchImpl = activeFetchOverride ?? fetch;
  const response = await fetchImpl(secureUrl, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(RESUME_DOWNLOAD_TIMEOUT_MS),
  });

  if (
    (response.status === 401 || response.status === 403) &&
    authenticatedFallbackPublicId &&
    authenticatedFallbackPublicId.startsWith(`${RESUME_FOLDER}/`)
  ) {
    await response.body?.cancel().catch(() => {});
    const { apiKey, apiSecret } = ensureCloudinaryConfigured();
    if (apiKey && apiSecret) {
      cloudinary.config({
        cloud_name: expectedCloudName,
        api_key: apiKey,
        api_secret: apiSecret,
      });
      const signedDownloadUrl = cloudinary.utils.private_download_url(
        authenticatedFallbackPublicId,
        '',
        {
          resource_type: 'raw',
          type: 'upload',
          expires_at: Math.floor(Date.now() / 1000) + 300,
        },
      );
      const signedParsed = new URL(signedDownloadUrl);
      if (!isTrustedCloudinaryUrl(signedParsed, expectedCloudName, true)) {
        throw new PermanentResumeValidationError(
          'Signed Cloudinary fallback URL failed origin validation.',
        );
      }

      const authResp = await fetchImpl(signedDownloadUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(RESUME_DOWNLOAD_TIMEOUT_MS),
      });
      return readBoundedPdfResponse(authResp);
    }
  }

  return readBoundedPdfResponse(response);
}
