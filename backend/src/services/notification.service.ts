/**
 * @file notification.service.ts
 * @description Outbound Transactional Email (Nodemailer) & WhatsApp Alert Service.
 *
 * What is this service?
 * Handles off-platform communications when key events occur, such as when a student
 * successfully applies for a job.
 *
 * Architectural Invariant (Fire-and-Forget):
 *   Email delivery is secondary infrastructure. The database record is ALREADY committed
 *   before this function is triggered.
 *   If the SMTP server is down or credentials are not configured, this function logs the
 *   warning and returns safely. It NEVER throws or crashes the HTTP response cycle.
 */

import nodemailer from 'nodemailer';

// =============================================================================
// Nodemailer SMTP Transporter (Singleton)
// =============================================================================
// Reuses the underlying SMTP connection pool across all outbound emails.
const transporter = nodemailer.createTransport({
  host: process.env['SMTP_HOST'] ?? 'smtp.gmail.com',
  port: Number(process.env['SMTP_PORT'] ?? 587),
  secure: Number(process.env['SMTP_PORT'] ?? 587) === 465, // true for port 465 (SSL/TLS)
  auth: {
    user: process.env['SMTP_USER'] ?? '',
    pass: process.env['SMTP_PASS'] ?? '',
  },
});

/**
 * Builds a responsive, inline-styled HTML email confirmation.
 * Inline CSS is used because major email clients (Gmail, Outlook) strip external stylesheets.
 */
function buildApplicationHtml(jobTitle: string, matchScore: number): string {
  const scoreColor =
    matchScore >= 80 ? '#22c55e' : matchScore >= 60 ? '#f59e0b' : '#ef4444';

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>Application Confirmed — CareerNest</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:40px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0"
               style="background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#6366f1 0%,#8b5cf6 100%);padding:36px 40px;text-align:center;">
              <h1 style="margin:0;color:#ffffff;font-size:26px;font-weight:700;">🎓 CareerNest</h1>
              <p style="margin:8px 0 0;color:rgba(255,255,255,0.85);font-size:14px;">Campus Placement & Recruitment Portal</p>
            </td>
          </tr>
          <!-- Content Body -->
          <tr>
            <td style="padding:40px;">
              <h2 style="margin:0 0 16px;color:#1e293b;font-size:22px;font-weight:600;">✅ Application Submitted!</h2>
              <p style="margin:0 0 24px;color:#475569;font-size:15px;line-height:1.6;">
                Your application has been received and is now available in the recruiter's applicant pipeline.
              </p>
              <!-- Job Detail Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
                     style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin-bottom:28px;">
                <tr>
                  <td style="padding:20px;">
                    <p style="margin:0 0 4px;color:#94a3b8;font-size:12px;font-weight:600;text-transform:uppercase;">Position</p>
                    <p style="margin:0;color:#1e293b;font-size:18px;font-weight:700;">${jobTitle}</p>
                  </td>
                </tr>
              </table>
              <!-- Match Score -->
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin-bottom:28px;">
                <tr>
                  <td style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:20px 28px;text-align:center;">
                    <p style="margin:0 0 4px;color:#94a3b8;font-size:12px;font-weight:600;text-transform:uppercase;">Calculated Match Score</p>
                    <p style="margin:0;font-size:44px;font-weight:800;color:${scoreColor};">${matchScore}%</p>
                  </td>
                </tr>
              </table>
              <p style="color:#64748b;font-size:13px;line-height:1.6;">
                You will receive a notification if the recruiter shortlists your profile for direct chat and interviews.
              </p>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background:#f8fafc;padding:20px 40px;border-top:1px solid #e2e8f0;text-align:center;">
              <p style="margin:0;color:#94a3b8;font-size:12px;">© CareerNest · Automated Campus Placement Platform</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

/**
 * Sends a transactional confirmation email to a candidate after applying.
 *
 * @param studentEmail - Recipient email address.
 * @param jobTitle - Title of the applied job.
 * @param matchScore - Algorithmic match percentage.
 */
export async function sendApplicationConfirmation(
  studentEmail: string,
  jobTitle: string,
  matchScore: number,
): Promise<void> {
  // If SMTP credentials are not configured, skip cleanly without throwing
  if (!process.env['SMTP_USER'] || !process.env['SMTP_PASS']) {
    console.warn('[Notification] SMTP credentials not set — skipping email dispatch.');
    return;
  }

  try {
    const info = await transporter.sendMail({
      from: `"CareerNest" <${process.env['SMTP_USER']}>`,
      to: studentEmail,
      subject: `✅ Application Confirmed: ${jobTitle} — CareerNest`,
      html: buildApplicationHtml(jobTitle, matchScore),
      text: `CareerNest — Application Confirmed for ${jobTitle}. Your match score: ${matchScore}%. Track status on your dashboard.`,
    });

    console.log(`[Notification] Confirmation email delivered to ${studentEmail} (ID: ${info.messageId})`);
  } catch (error) {
    // Log failure but DO NOT rethrow — ensures HTTP response remains successful
    console.error('[Notification] Failed to send confirmation email:', error);
  }
}

/**
 * Optional WhatsApp alert dispatcher via Twilio API.
 * In development, simply logs to the console to preserve API credits.
 */
export async function sendWhatsAppAlert(phoneNumber: string, message: string): Promise<void> {
  if (process.env['NODE_ENV'] === 'production') {
    const accountSid = process.env['TWILIO_ACCOUNT_SID'];
    const authToken = process.env['TWILIO_AUTH_TOKEN'];
    const fromNumber = process.env['TWILIO_PHONE_NUMBER'];

    if (!accountSid || !authToken || !fromNumber) {
      console.warn('[Notification] Twilio credentials missing — WhatsApp alert skipped.');
      return;
    }

    try {
      // Dynamic import keeps twilio as an optional dependency
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const twilioModule = (await import('twilio' as string)) as any;
      const client = (twilioModule.default ?? twilioModule)(accountSid, authToken);

      await client.messages.create({
        from: `whatsapp:${fromNumber}`,
        to: `whatsapp:${phoneNumber}`,
        body: message,
      });
      console.log(`[Notification] WhatsApp alert dispatched to ${phoneNumber}`);
    } catch (error) {
      console.error('[Notification] Twilio WhatsApp dispatch error:', error);
    }
  } else {
    // Development environment mock logger
    console.log(`[MOCK WHATSAPP ALERT to ${phoneNumber}]: ${message}`);
  }
}
