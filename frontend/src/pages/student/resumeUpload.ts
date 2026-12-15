/** Check the PDF, send it to Cloudinary and ask the API to queue it for verification and parsing. */
import api from '../../lib/axios';

export async function validatePdf(file: File) {
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('Please upload a PDF file.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('File size must be under 5 MB.');
  }

  let header: string;
  try {
    // File names can be misleading. A PDF starts with the characters %PDF-.
    header = await file.slice(0, 5).text();
  } catch {
    throw new Error('Unable to inspect selected file.');
  }
  if (header !== '%PDF-') {
    throw new Error('Invalid PDF file signature. Please upload a genuine PDF document.');
  }
}

export async function uploadResume(file: File) {
  // Request a signed upload, then send the PDF directly to Cloudinary.
  const sigRes = await api.get<{
    data: {
      apiKey: string;
      timestamp: number;
      signature: string;
      folder: string;
      publicId: string;
      expectedPublicId?: string;
      uploadToken: string;
      uploadUrl: string;
    };
  }>('/student/resume-signature');

  const sig = sigRes.data.data;
  const cloudFormData = new FormData();
  cloudFormData.append('file', file);
  cloudFormData.append('api_key', sig.apiKey);
  cloudFormData.append('timestamp', String(sig.timestamp));
  cloudFormData.append('signature', sig.signature);
  cloudFormData.append('folder', sig.folder);
  cloudFormData.append('public_id', sig.publicId);

  const cloudResp = await fetch(sig.uploadUrl, {
    method: 'POST',
    body: cloudFormData,
  });

  if (!cloudResp.ok) {
    throw new Error('Cloudinary upload failed.');
  }

  const cloudJson = (await cloudResp.json()) as { secure_url?: string; public_id?: string };
  if (!cloudJson.secure_url) {
    throw new Error('Cloudinary did not return a secure file URL.');
  }

  // Only the signed identifiers go back to the server for parsing.
  const enqueueRes = await api.post<{
    data: { jobId: string; status: string };
  }>('/student/resume', {
    publicId: cloudJson.public_id ?? sig.expectedPublicId ?? `${sig.folder}/${sig.publicId}`,
    uploadToken: sig.uploadToken,
  });

  return enqueueRes.data.data;
}
