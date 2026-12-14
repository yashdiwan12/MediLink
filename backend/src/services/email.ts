import { Resend } from 'resend';
import { prisma } from '../db';
import { MAIL_FROM } from '../config';

const MAX_RETRIES = 5;
const BATCH_SIZE = 50;
// Resend's default rate limit is 2 requests/second.
const SEND_INTERVAL_MS = 600;

let resendClient: Resend | null = null;
const getClient = (): Resend | null => {
  if (!process.env.RESEND_API_KEY) return null;
  if (!resendClient) resendClient = new Resend(process.env.RESEND_API_KEY);
  return resendClient;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const textToHtml = (text: string) =>
  `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">${escapeHtml(text).replace(/\n/g, '<br>')}</div>`;

// Retry 2, 4, 8, 16 minutes after each failed attempt.
const backoffMs = (retries: number) => (retries === 0 ? 0 : 2 ** retries * 60_000);

type DeliveryResult =
  | { ok: true; id: string }
  | { ok: false; error: string; retryable: boolean };

const deliver = async (email: { to: string; subject: string; text: string; html: string | null }): Promise<DeliveryResult> => {
  const client = getClient();

  if (!client) {
    if (process.env.NODE_ENV === 'production') {
      return { ok: false, error: 'RESEND_API_KEY is not configured', retryable: false };
    }
    console.log(`[Mock Email] To: ${email.to} | Subject: ${email.subject}`);
    return { ok: true, id: 'mock' };
  }

  try {
    const { data, error } = await client.emails.send({
      from: MAIL_FROM,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html ?? textToHtml(email.text),
    });

    if (error) {
      // 4xx (other than 429) means the request itself is wrong (bad key, unverified
      // domain, invalid recipient); retrying will not help.
      const status = error.statusCode ?? 0;
      const retryable = status === 429 || status >= 500 || status === 0;
      return { ok: false, error: `${error.name}: ${error.message}`, retryable };
    }
    return { ok: true, id: data?.id ?? 'unknown' };
  } catch (err: any) {
    // Network errors / timeouts are transient.
    return { ok: false, error: err?.message || 'Unknown send error', retryable: true };
  }
};

const processBatch = async () => {
  const candidates = await prisma.emailQueue.findMany({
    where: { status: 'PENDING', retries: { lt: MAX_RETRIES } },
    orderBy: { createdAt: 'asc' },
    take: BATCH_SIZE,
  });

  const now = Date.now();
  const due = candidates.filter((e) => e.updatedAt.getTime() + backoffMs(e.retries) <= now);
  if (due.length === 0) return;

  console.log(`Processing ${due.length} queued email(s)...`);

  for (const email of due) {
    const result = await deliver(email);

    if (result.ok) {
      await prisma.emailQueue.update({
        where: { id: email.id },
        // The body is dropped once delivered: the queue keeps who/what/when for troubleshooting, but
        // not a plaintext copy of every message (reset links, appointment details) in the database.
        data: { status: 'SENT', sentAt: new Date(), providerId: result.id, lastError: null, text: '[body removed after delivery]', html: null },
      });
    } else {
      const retries = email.retries + 1;
      const failed = !result.retryable || retries >= MAX_RETRIES;
      await prisma.emailQueue.update({
        where: { id: email.id },
        data: { retries, status: failed ? 'FAILED' : 'PENDING', lastError: result.error.slice(0, 500) },
      });
      console.error(
        `Email ${email.id} to ${email.to} ${failed ? 'FAILED permanently' : `failed (attempt ${retries}/${MAX_RETRIES})`}: ${result.error}`
      );
    }

    if (getClient()) await sleep(SEND_INTERVAL_MS);
  }
};

// Only one worker pass runs at a time; calls made while one is running trigger a follow-up pass.
let processing = false;
let rerun = false;

export const processEmailQueue = async (): Promise<void> => {
  if (processing) {
    rerun = true;
    return;
  }
  processing = true;
  try {
    do {
      rerun = false;
      await processBatch();
    } while (rerun);
  } catch (error) {
    console.error('Error processing email queue:', error);
  } finally {
    processing = false;
  }
};

// Queues an email and kicks off delivery in the background. Resolves true once the
// email is safely stored in the queue (delivery status is tracked on the queue row).
export const sendEmail = async (to: string, subject: string, text: string, html?: string): Promise<boolean> => {
  try {
    await prisma.emailQueue.create({
      data: { to, subject, text, html, status: 'PENDING', retries: 0 },
    });
  } catch (error) {
    console.error(`Failed to queue email to ${to}:`, error);
    return false;
  }

  void processEmailQueue();
  return true;
};
