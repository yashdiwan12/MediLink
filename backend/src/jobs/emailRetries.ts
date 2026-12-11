import cron from 'node-cron';
import { processEmailQueue } from '../services/email';

// Sweeps the queue every minute to retry emails whose backoff has elapsed.
// New emails are also dispatched immediately when queued (see services/email.ts).
export const startEmailQueueJob = () => {
  if (!process.env.RESEND_API_KEY) {
    console.warn(
      process.env.NODE_ENV === 'production'
        ? 'RESEND_API_KEY is not set: emails will be marked FAILED.'
        : 'RESEND_API_KEY is not set: emails are logged (mock) instead of sent.'
    );
  }

  cron.schedule('* * * * *', () => {
    void processEmailQueue();
  });

  console.log('Email Queue cron job initialized.');
};
